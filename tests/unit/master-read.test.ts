import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import {
  readMaster, fetchPageImage, masterKeyOfUrl, boxStore, s3Store, loadStores, isMasterUnreadable, masterDay,
  _resetMasterRead, _boxConnectionsMax, ABSENT_TTL_MS,
} from '../../scripts/lib/master-read.mjs';
import { movedRecordCache, markerKeyFor } from '../../scripts/lib/moved-masters.mjs';

const err = (code: number, name: string) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: code } });

/** A bucket: GET only (master-read never writes). */
class FakeBucket {
  objects = new Map<string, Buffer>();
  calls: string[] = [];
  failWith: Error | null = null;
  /** Never answers; rejects only when the caller's abortSignal fires (a hung e2 or R2). */
  hang = false;
  async send(cmd: { input: Record<string, any> }, o?: { abortSignal?: AbortSignal }) {
    if (!(cmd instanceof GetObjectCommand)) throw new Error('master-read must only GET');
    this.calls.push(cmd.input.Key);
    if (this.hang) {
      return new Promise((_, rej) => o?.abortSignal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    }
    if (this.failWith) throw this.failWith;
    const b = this.objects.get(cmd.input.Key);
    if (!b) throw err(404, 'NoSuchKey');
    return { Body: { transformToByteArray: async () => new Uint8Array(b) }, ContentType: 'image/jpeg' };
  }
}

/** The box's restricted shell: answers `cat '<path>'` from a map. */
function fakeBox(files: Record<string, Buffer>, { failTimes = 0 } = {}) {
  const calls: string[] = [];
  let fails = failTimes;
  const exec = async (remote: string) => {
    calls.push(remote);
    if (fails > 0) { fails--; return { code: 255, stdout: Buffer.alloc(0), stderr: 'ssh: connect to host box.example port 23: Connection refused by u000@box.example' }; }
    const m = remote.match(/^cat '(.+)'$/);
    if (!m) return { code: 2, stdout: Buffer.alloc(0), stderr: 'not allowed' };
    const f = files[m[1]];
    return f ? { code: 0, stdout: f, stderr: '' } : { code: 1, stdout: Buffer.alloc(0), stderr: `cat: ${m[1]}: No such file or directory` };
  };
  return { store: boxStore({ user: 'u000', host: 'box.example', exec, backoffMs: 1 }), calls };
}

const KEY = 'archived/_e2-control/control-1.jpg';
const MISSING = 'archived/_e2-control/absent-everywhere.jpg';
const R2_BYTES = Buffer.from('r2-bytes'), BOX_BYTES = Buffer.from('box-bytes'), E2_BYTES = Buffer.from('e2-bytes');

let r2: FakeBucket, e2: FakeBucket, dir: string, pages: string[];
const stores = (box: any) => ({ r2: s3Store('r2', r2, 'sl'), box, e2: s3Store('e2', e2, 'e2b') });

beforeEach(() => {
  r2 = new FakeBucket(); e2 = new FakeBucket();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'master-read-'));
  pages = [];
  movedRecordCache.clear();
  _resetMasterRead();
});
const opts = (box: any) => ({ stores: stores(box), dir, notify: async (b: string) => { pages.push(b); } });
const UNIT = 'archived/_e2-control/';
/** Record UNIT as moved off R2: only then may the box and e2 be asked (#1665 finding 3). */
function markMoved(unit = UNIT) {
  const fp = 'a'.repeat(64), at = '2026-12-03T00:00:00Z';
  r2.objects.set(markerKeyFor(unit), Buffer.from(JSON.stringify({
    unit, fingerprint: fp, objects: 2, bytes: 10, tool: 'test', moved_at: at,
    stores: { 'sl-masters-1': { fingerprint: fp, verified_at: at }, e2: { fingerprint: fp, verified_at: at } },
  })));
}

describe('readMaster: each store in turn', () => {
  it('R2 first, and nothing else is asked', async () => {
    r2.objects.set(KEY, R2_BYTES); e2.objects.set(KEY, E2_BYTES);
    const box = fakeBox({ [`r2/${KEY}`]: BOX_BYTES });
    const got = await readMaster(KEY, opts(box.store));
    expect(got.store).toBe('r2');
    expect(got.bytes.equals(R2_BYTES)).toBe(true);
    expect(box.calls).toEqual([]);
    expect(e2.calls).toEqual([]);
    expect(masterDay(undefined, { dir }).fallback).toEqual({});
  });

  it('the Storage Box when R2 lacks it and the folder is recorded as moved, and counts the fallback', async () => {
    markMoved();
    e2.objects.set(KEY, E2_BYTES);
    const box = fakeBox({ [`r2/${KEY}`]: BOX_BYTES });
    const got = await readMaster(KEY, opts(box.store));
    expect(got.store).toBe('sl-masters-1');
    expect(got.bytes.equals(BOX_BYTES)).toBe(true);
    expect(got.contentType).toBe('image/jpeg');
    expect(got.tried).toEqual([{ store: 'r2', outcome: 'absent' }]);
    expect(e2.calls).toEqual([]);
    expect(masterDay(undefined, { dir }).fallback).toEqual({ 'sl-masters-1': 1 });
  });

  it('e2 when R2 and the box lack it', async () => {
    markMoved();
    e2.objects.set(KEY, E2_BYTES);
    const box = fakeBox({});
    const got = await readMaster(KEY, opts(box.store));
    expect(got.store).toBe('e2');
    expect(got.bytes.equals(E2_BYTES)).toBe(true);
    expect(got.tried.map((t: any) => t.outcome)).toEqual(['absent', 'absent']);
    expect(r2.calls).toEqual([KEY, markerKeyFor(UNIT)]);
  });

  it('a box without the env file degrades to R2 then e2, naming the skipped store', async () => {
    markMoved();
    e2.objects.set(KEY, E2_BYTES);
    const got = await readMaster(KEY, opts({ name: 'sl-masters-1', skip: 'not configured on this box (no /root/.storage-box-masters.env)' }));
    expect(got.store).toBe('e2');
    expect(got.tried[1]).toEqual({ store: 'sl-masters-1', outcome: 'not configured on this box (no /root/.storage-box-masters.env)' });
  });

  it('retries an ssh failure (exit 255) and scrubs the host and user from what it says', async () => {
    markMoved();
    const box = fakeBox({ [`r2/${KEY}`]: BOX_BYTES }, { failTimes: 2 });
    expect((await readMaster(KEY, opts(box.store))).store).toBe('sl-masters-1');
    expect(box.calls).toHaveLength(3);

    _resetMasterRead();
    markMoved();
    const dead = fakeBox({}, { failTimes: 99 });
    e2.objects.set(KEY, E2_BYTES);
    const got = await readMaster(KEY, opts(dead.store));
    expect(got.store).toBe('e2');
    const said = got.tried[1].outcome;
    expect(said).toMatch(/^error: ssh exit 255/);
    expect(said).not.toContain('box.example');
    expect(said).not.toContain('u000');
  });

  it('refuses a key that is not plain before asking any store', async () => {
    await expect(readMaster('archived/../etc/passwd', opts(fakeBox({}).store))).rejects.toThrow(/\. or \.\./);
    expect(r2.calls).toEqual([]);
  });
});

describe('readMaster: absent everywhere', () => {
  it('a never-moved key: an error naming the key and every store, counted, no page', async () => {
    const box = fakeBox({});
    const e = await readMaster(MISSING, opts(box.store)).catch((x) => x);
    expect(isMasterUnreadable(e)).toBe(true);
    expect(e.message).toContain(MISSING);
    expect(e.message).toContain('r2: absent; moved-masters: folder not recorded as moved: sl-masters-1 and e2 not asked');
    expect(e.moved).toBeNull();
    // #1665 finding 3: no marker, so no Storage Box session and no e2 request.
    expect(box.calls).toEqual([]);
    expect(e2.calls).toEqual([]);
    const day = masterDay(undefined, { dir });
    expect(day.unreadable).toBe(1);
    expect(day.unreadable_moved).toBe(0);
    expect(day.keys[0].key).toBe(MISSING);
    expect(pages).toEqual([]);
    // asked once: the absence is remembered for ABSENT_TTL_MS
    const callsBefore = r2.calls.length;
    await expect(readMaster(MISSING, opts(box.store))).rejects.toThrow();
    expect(r2.calls.length).toBe(callsBefore);
    await expect(readMaster(MISSING, { ...opts(box.store), now: Date.now() + ABSENT_TTL_MS + 1 })).rejects.toThrow();
    expect(r2.calls.length).toBeGreaterThan(callsBefore);
  });

  it('a key whose folder is recorded as moved: the error says so and it pages once a day', async () => {
    markMoved();
    const e = await readMaster(MISSING, opts(fakeBox({}).store)).catch((x) => x);
    expect(e.moved?.unit).toBe(UNIT);
    expect(e.message).toMatch(/RECORDED AS MOVED/);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toContain(MISSING);
    _resetMasterRead();
    await readMaster(MISSING, opts(fakeBox({}).store)).catch(() => {});
    expect(pages).toHaveLength(1);
    expect(masterDay(undefined, { dir }).unreadable_moved).toBe(2);
  });

  it('a store that errors is not "absent": the error names it', async () => {
    markMoved();
    e2.failWith = err(500, 'InternalError');
    const e = await readMaster(MISSING, opts(fakeBox({}).store)).catch((x) => x);
    expect(e.message).toContain('e2: error: InternalError');
  });
});

describe('a page only for a SURE loss (#1665 findings 1, 2)', () => {
  const NOT_CONFIGURED = { name: 'sl-masters-1', skip: 'not configured on this box (no /root/.storage-box-masters.env)' };

  it('moved, but this box has no Storage Box values: counted as unsure, no page', async () => {
    markMoved();
    const e = await readMaster(MISSING, opts(NOT_CONFIGURED)).catch((x) => x);
    expect(e.moved?.unit).toBe(UNIT);
    expect(e.unsure).toBe(true);
    expect(pages).toEqual([]);
    const day = masterDay(undefined, { dir });
    expect(day.unreadable_moved).toBe(1);
    expect(day.unreadable_unsure).toBe(1);
    expect(day.paged).toEqual([]);
  });

  it('moved, and a store errored: counted as unsure, no page, and asked again next time', async () => {
    markMoved();
    e2.failWith = err(500, 'InternalError');
    const e = await readMaster(MISSING, opts(fakeBox({}).store)).catch((x) => x);
    expect(e.unsure).toBe(true);
    expect(pages).toEqual([]);
    const before = e2.calls.length;
    await readMaster(MISSING, opts(fakeBox({}).store)).catch(() => {});
    expect(e2.calls.length).toBe(before + 1);
  });

  it('moved, and every store answered absent: sure, and it pages', async () => {
    markMoved();
    const e = await readMaster(MISSING, opts(fakeBox({}).store)).catch((x) => x);
    expect(e.unsure).toBe(false);
    expect(pages).toHaveLength(1);
  });

  it('the R2 404 a caller already had counts as R2 answering absent', async () => {
    markMoved();
    const e = await readMaster(MISSING, { ...opts(fakeBox({}).store), skipR2: 'absent (404)' }).catch((x) => x);
    expect(e.unsure).toBe(false);
    expect(pages).toHaveLength(1);
  });

  it('a marker that cannot be read (R2 down): moved is unknown, counted, no page, not remembered', async () => {
    r2.failWith = err(503, 'ServiceUnavailable');
    const e = await readMaster(MISSING, { ...opts(fakeBox({}).store), skipR2: 'absent (404)' }).catch((x) => x);
    expect(isMasterUnreadable(e)).toBe(true);
    expect(e.moved?.moved_at).toBe('unknown');
    expect(e.unsure).toBe(true);
    expect(e.message).toMatch(/UNKNOWN \(marker unreadable\)/);
    expect(e.message).not.toMatch(/RECORDED AS MOVED/);
    expect(pages).toEqual([]);
    expect(masterDay(undefined, { dir }).unreadable_unsure).toBe(1);
    // R2 is back: the next read asks again instead of replaying the outage for ten minutes.
    r2.failWith = null;
    r2.objects.set(MISSING, R2_BYTES);
    expect((await readMaster(MISSING, opts(fakeBox({}).store))).store).toBe('r2');
  });

  it('an R2 GET error is not remembered as an absence', async () => {
    r2.failWith = err(500, 'InternalError');
    await readMaster(MISSING, opts(fakeBox({}).store)).catch(() => {});
    r2.failWith = null;
    r2.objects.set(MISSING, R2_BYTES);
    expect((await readMaster(MISSING, opts(fakeBox({}).store))).store).toBe('r2');
  });
});

describe('fetchPageImage', () => {
  const url = `https://images.sourcelibrary.org/${KEY}`;
  const fetch404 = async () => new Response('nope', { status: 404 });

  it('a 200 is passed through untouched; no store is asked', async () => {
    const body = Buffer.from('served');
    const res = await fetchPageImage(url, {}, { ...opts(fakeBox({}).store), fetchImpl: async () => new Response(body, { status: 200 }) });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-sl-store')).toBeNull();
    expect(r2.calls).toEqual([]);
  });

  it('a 404 for a master in a moved folder is answered from the box; R2 is asked only for the marker', async () => {
    markMoved();
    const res = await fetchPageImage(url, {}, { ...opts(fakeBox({ [`r2/${KEY}`]: BOX_BYTES }).store), fetchImpl: fetch404 });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-sl-store')).toBe('sl-masters-1');
    expect(Buffer.from(await res.arrayBuffer()).equals(BOX_BYTES)).toBe(true);
    expect(r2.calls).toEqual([markerKeyFor(UNIT)]);
  });

  it('a 404 for a master with NO marker asks the marker and nothing else: no box session, no e2 request (#1665)', async () => {
    const box = fakeBox({ [`r2/${KEY}`]: BOX_BYTES });
    e2.objects.set(KEY, E2_BYTES);
    const res = await fetchPageImage(url, {}, { ...opts(box.store), fetchImpl: fetch404 });
    expect(res.status).toBe(404);
    expect(r2.calls).toEqual([markerKeyFor(UNIT)]);
    expect(box.calls).toEqual([]);
    expect(e2.calls).toEqual([]);
  });

  it('a 404 everywhere stays a 404 for the caller, after it is counted', async () => {
    const res = await fetchPageImage(`https://images.sourcelibrary.org/${MISSING}`, {}, { ...opts(fakeBox({}).store), fetchImpl: fetch404 });
    expect(res.status).toBe(404);
    expect(res.headers.get('x-sl-store')).toBe('none');
    expect(masterDay(undefined, { dir }).unreadable).toBe(1);
  });

  // From the Worker review (#1665): the archived-fallback Worker answers 502 `x-sl-store: e2-error` after an R2 miss
  // when it cannot ask e2. The box's own route must still be tried.
  const fetch502 = (store: string | null) => async () => new Response('cold store unreachable', { status: 502, headers: store ? { 'x-sl-store': store } : {} });

  it("the Worker's 502 e2-error for a master in a moved folder is answered from the box", async () => {
    markMoved();
    const res = await fetchPageImage(url, {}, { ...opts(fakeBox({ [`r2/${KEY}`]: BOX_BYTES }).store), fetchImpl: fetch502('e2-error') });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-sl-store')).toBe('sl-masters-1');
    expect(Buffer.from(await res.arrayBuffer()).equals(BOX_BYTES)).toBe(true);
    expect(r2.calls).toEqual([markerKeyFor(UNIT)]);
  });

  it("the Worker's 502 e2-error with no marker: the 502 comes back as it was, no box session", async () => {
    const box = fakeBox({ [`r2/${KEY}`]: BOX_BYTES });
    const res = await fetchPageImage(url, {}, { ...opts(box.store), fetchImpl: fetch502('e2-error') });
    expect(res.status).toBe(502);
    expect(res.headers.get('x-sl-store')).toBe('e2-error');
    expect(box.calls).toEqual([]);
  });

  it('any other 502 is returned untouched and asks nothing', async () => {
    markMoved();
    for (const store of [null, 'r2']) {
      const res = await fetchPageImage(url, {}, { ...opts(fakeBox({ [`r2/${KEY}`]: BOX_BYTES }).store), fetchImpl: fetch502(store) });
      expect(res.status).toBe(502);
    }
    expect(r2.calls).toEqual([]);
  });

  it('other hosts, resized proxies and display keys are left alone', async () => {
    for (const u of ['https://example.org/archived/b/1.jpg', `https://sourcelibrary.org/api/image?url=${encodeURIComponent(url)}&w=800`, 'https://images.sourcelibrary.org/cropped/b/1.jpg']) {
      const res = await fetchPageImage(u, {}, { ...opts(fakeBox({}).store), fetchImpl: fetch404 });
      expect(res.status).toBe(404);
    }
    expect(masterDay(undefined, { dir }).unreadable).toBe(0);
  });
});

describe('bounded: every store call has a deadline (#1665 finding 3)', () => {
  it('a hung e2 gives up at the read deadline and names it', async () => {
    markMoved();
    e2.hang = true;
    const t0 = Date.now();
    const e = await readMaster(MISSING, { ...opts(fakeBox({}).store), deadlineMs: 150 }).catch((x) => x);
    expect(isMasterUnreadable(e)).toBe(true);
    expect(e.message).toContain('e2: error: the read deadline passed');
    expect(Date.now() - t0).toBeLessThan(2000);
  }, 3000);

  it('a hung marker GET gives up at the deadline, and no other store is asked', async () => {
    r2.hang = true;
    const box = fakeBox({ [`r2/${KEY}`]: BOX_BYTES });
    const e = await readMaster(KEY, { ...opts(box.store), skipR2: 'absent (404)', deadlineMs: 150 }).catch((x) => x);
    expect(isMasterUnreadable(e)).toBe(true);
    expect(e.message).toMatch(/moved-masters: error: .*sl-masters-1 and e2 not asked/);
    expect(box.calls).toEqual([]);
    expect(e2.calls).toEqual([]);
  }, 3000);

  it("fetchPageImage honours the caller's signal: a hung box throws the caller's abort, as fetch would", async () => {
    markMoved();
    const exec = (_r: string, o: { signal?: AbortSignal }) => new Promise<any>((res) => o?.signal?.addEventListener('abort', () => res({ code: -1, stdout: Buffer.alloc(0), stderr: 'killed' })));
    const box = boxStore({ user: 'u', host: 'h', exec: exec as any, backoffMs: 1 });
    const t0 = Date.now();
    const e = await fetchPageImage(`https://images.sourcelibrary.org/${KEY}`, { signal: AbortSignal.timeout(150) }, { ...opts(box), fetchImpl: async () => new Response('nope', { status: 404 }) }).catch((x) => x);
    expect(e?.name).toBe('TimeoutError');
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(masterDay(undefined, { dir }).unreadable).toBe(0); // a caller's timeout is not an unreadable master
  }, 3000);
});

describe('one Storage Box connection per process (#1665 finding 3)', () => {
  it('two store instances read one at a time', async () => {
    _boxConnectionsMax({ reset: true });
    let open = 0, most = 0;
    const exec = async () => { open++; most = Math.max(most, open); await new Promise((r) => setTimeout(r, 30)); open--; return { code: 0, stdout: Buffer.from('7'), stderr: '' }; };
    const a = boxStore({ user: 'u', host: 'h', exec }), b = boxStore({ user: 'u', host: 'h', exec });
    await Promise.all([a.get('archived/b/1.jpg'), b.get('archived/b/2.jpg'), a.head('archived/b/3.jpg'), b.list('archived/b/')]);
    expect(most).toBe(1);
    expect(_boxConnectionsMax()).toBe(1);
  });

  it('a read whose deadline passes while it waits for the connection never opens one', async () => {
    const asked: string[] = [];
    const exec = async (r: string) => { asked.push(r); await new Promise((res) => setTimeout(res, 200)); return { code: 0, stdout: Buffer.from('x'), stderr: '' }; };
    const a = boxStore({ user: 'u', host: 'h', exec });
    const first = a.get('archived/b/1.jpg');
    const second = await a.get('archived/b/2.jpg', { signal: AbortSignal.timeout(50) }).catch((x) => x);
    expect(second?.name).toBe('TimeoutError');
    await first;
    await a.get('archived/b/3.jpg'); // the queue still moves
    expect(asked).toEqual(["cat 'r2/archived/b/1.jpg'", "cat 'r2/archived/b/3.jpg'"]);
  });
});

describe('allStores: live checks with control keys, which have no marker', () => {
  it('asks the box without consulting the marker', async () => {
    const box = fakeBox({ [`r2/${KEY}`]: BOX_BYTES });
    const got = await readMaster(KEY, { ...opts(box.store), allStores: true });
    expect(got.store).toBe('sl-masters-1');
    expect(r2.calls).toEqual([KEY]);
  });
});

describe('masterKeyOfUrl', () => {
  it('maps public-host master URLs to keys and nothing else', () => {
    expect(masterKeyOfUrl('https://images.sourcelibrary.org/archived/abc/12.jpg')).toBe('archived/abc/12.jpg');
    // pages/ is not movable (#1665), so a pages/ 404 is an ordinary 404: no marker, no box, no e2.
    expect(masterKeyOfUrl('https://images.sourcelibrary.org/pages/abc/12-full.jpg')).toBeNull();
    expect(masterKeyOfUrl('https://images.sourcelibrary.org/archived/a%20b/1.jpg')).toBe('archived/a b/1.jpg');
    expect(masterKeyOfUrl('https://images.sourcelibrary.org/archived/abc/12.jpg?v=2')).toBeNull();
    expect(masterKeyOfUrl('https://images.sourcelibrary.org/archived/flat-0001.jpg')).toBeNull();
    expect(masterKeyOfUrl('not a url')).toBeNull();
  });
});

describe('the box readers from the #1613 table read through master-read', () => {
  // A reader that goes back to a bare fetch or a bare R2 GET skips a moved master silently again.
  const READERS = [
    'scripts/batch/cli-ocr.mjs', 'scripts/batch/cli-ocr-lane.mjs', 'scripts/batch/english-repair-lane.mjs',
    'scripts/workers/pipeline-orchestrator.mjs', 'scripts/maintenance/backfill-stored-dimensions.mjs',
    'scripts/maintenance/bake-provenance-mark.mjs',
  ];
  it.each(READERS)('%s', (f) => {
    const src = fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
    expect(src).toMatch(/from '\.\.\/lib\/master-read\.mjs'/);
    expect(src).not.toMatch(/fetchMindingErara\(/);
  });
});

describe('loadStores', () => {
  it('names each missing store and never throws', () => {
    const s = loadStores({ env: {}, boxEnvFile: '/nonexistent/box.env', e2EnvFile: '/nonexistent/e2.env' });
    expect(s.r2.skip).toMatch(/R2_/);
    expect(s.box.skip).toMatch(/no \/nonexistent\/box.env/);
    expect(s.e2.skip).toMatch(/no \/nonexistent\/e2.env/);
  });
  it('takes a control box root and refuses any other root before connecting', () => {
    expect(() => loadStores({ env: {}, boxEnvFile: '/nonexistent/box.env', boxRoot: 'r2/_control' })).not.toThrow();
    expect(() => loadStores({ env: {}, boxEnvFile: '/nonexistent/box.env', boxRoot: 'masters' })).toThrow(/box root/);
  });
});

describe('boxStore control root', () => {
  it('reads r2/_control/<key> when given that root, and r2/<key> by default', async () => {
    const asked: string[] = [];
    const exec = async (cmd: string) => { asked.push(cmd); return { code: 0, stdout: Buffer.from('x'), stderr: '' }; };
    await boxStore({ user: 'u', host: 'h', root: 'r2/_control', exec }).get('archived/_e2-control/c.jpg');
    await boxStore({ user: 'u', host: 'h', exec }).get('archived/b/p.jpg');
    expect(asked).toEqual(["cat 'r2/_control/archived/_e2-control/c.jpg'", "cat 'r2/archived/b/p.jpg'"]);
  });
});
