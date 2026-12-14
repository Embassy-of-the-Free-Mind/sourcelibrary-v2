// The R2 delete tool for page-image masters (#1976, parent #1613), on fake stores only: an in-memory R2, in-memory
// Storage Boxes, a fake clock. Nothing here reaches R2, a box or Mongo.
import { describe, it, expect, beforeEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PutObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, DeleteObjectsCommand, DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import {
  runBatch, restoreFolders, refusals, parseObjects, parseBatch, idOfUnit, resumePoint, TIER0_PROVIDERS,
} from '../../scripts/maintenance/r2-delete-moved-masters.mjs';
import { markerKeyFor, MOVE_SETTLE_MS, movedRecordCache } from '../../scripts/lib/moved-masters.mjs';
import { fingerprintOf } from '../../scripts/lib/object-copy-helpers.mjs';
import { readMaster, s3Store, _resetMasterRead } from '../../scripts/lib/master-read.mjs';

const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex');
const err = (code: number, name: string) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: code } });

class FakeR2 {
  store = new Map<string, { body: Buffer; etag: string }>();
  calls: string[] = [];
  failDeleteOnce = false;
  t: () => number = () => 0;
  callTimes: { call: string; at: number }[] = [];
  async send(cmd: any) {
    const i = cmd.input as Record<string, any>;
    const note = (c: string) => { this.calls.push(c); this.callTimes.push({ call: c, at: this.t() }); };
    if (cmd instanceof ListObjectsV2Command) {
      note(`LIST ${i.Prefix}`);
      const Contents = [...this.store.entries()].filter(([k]) => k.startsWith(i.Prefix)).sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([Key, v]) => ({ Key, Size: v.body.length, ETag: v.etag }));
      return { Contents, IsTruncated: false };
    }
    if (cmd instanceof HeadObjectCommand) {
      note(`HEAD ${i.Key}`);
      const cur = this.store.get(i.Key); if (!cur) throw err(404, 'NotFound');
      return { ETag: cur.etag, ContentLength: cur.body.length };
    }
    if (cmd instanceof GetObjectCommand) {
      note(`GET ${i.Key}`);
      const cur = this.store.get(i.Key); if (!cur) throw err(404, 'NoSuchKey');
      return { Body: { transformToByteArray: async () => new Uint8Array(cur.body), transformToString: async () => cur.body.toString() }, ETag: cur.etag };
    }
    if (cmd instanceof PutObjectCommand) {
      note(`PUT ${i.Key}`);
      if (i.IfNoneMatch === '*' && this.store.has(i.Key)) throw err(412, 'PreconditionFailed');
      const body = Buffer.from(i.Body ?? '');
      this.store.set(i.Key, { body, etag: `"${md5(body)}"` });
      return {};
    }
    if (cmd instanceof DeleteObjectsCommand) {
      const keys = i.Delete.Objects.map((o: any) => o.Key);
      note(`DELETE ${keys.join(',')}`);
      if (this.failDeleteOnce) { this.failDeleteOnce = false; for (const k of keys.slice(0, 1)) this.store.delete(k); throw err(500, 'InternalError'); }
      for (const k of keys) this.store.delete(k);
      return { Deleted: keys.map((Key: string) => ({ Key })) };
    }
    if (cmd instanceof DeleteObjectCommand) { note(`DELETE1 ${i.Key}`); this.store.delete(i.Key); return {}; }
    throw new Error(`unexpected ${cmd.constructor.name}`);
  }
}

const B = 'bucket';
const ID1 = '6953ab3677f38f6761bd6ab2', ID2 = '6990694d2f82e0fda48068c9', ID3 = '6991ec07e93551dd846a7e2c';
const U1 = `archived/${ID1}/`, U2 = `archived/${ID2}/`, U3 = `archived/${ID3}/`;

let r2: FakeR2, boxes: Record<string, Map<string, Buffer>>, ledgerLines: any[], t: number, sleeps: number[];
let folders: any[], objectsByUnit: Map<string, any[]>, books: Record<string, any[]>, deleted: Set<string>;

/** Put a folder on R2 and on a box; return its batch line and objects-file lines. */
function seed(unit: string, box: string, n: number) {
  const objs = [];
  for (let k = 1; k <= n; k++) {
    const key = `${unit}${k}.jpg`, body = Buffer.from(`${unit}-page-${k}`);
    r2.store.set(key, { body, etag: `"${md5(body)}"` });
    boxes[box].set(`r2/${key}`, body);
    objs.push({ key, size: body.length, md5: md5(body), box });
  }
  const listing = [...r2.store.entries()].filter(([k]) => k.startsWith(unit)).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, v]) => ({ key, size: v.body.length, etag: v.etag }));
  const id = unit.split('/')[1];
  return { folder: { unit, box, objects: n, bytes: objs.reduce((a, o) => a + o.size, 0), fingerprint: fingerprintOf(listing), book_id: id, provider: 'internet_archive' }, objs };
}

function deps(extra: Record<string, any> = {}) {
  const r2dep = {
    send: (c: any) => r2.send(c), bucket: B,
    list: async (p: string) => (await r2.send(new ListObjectsV2Command({ Bucket: B, Prefix: p }))).Contents.map((o: any) => ({ key: o.Key, size: o.Size, etag: o.ETag })),
  };
  const boxStoreOf = (name: string) => ({ name, get: async (key: string) => boxes[name].get(`r2/${key}`) ? { bytes: boxes[name].get(`r2/${key}`)!, contentType: null } : 'absent' });
  const stores = { r2: s3Store('r2', { send: (c: any) => r2.send(c) } as any, B), box: boxStoreOf('sl-masters-1'), box2: boxStoreOf('sl-masters-2') };
  return {
    r2: r2dep,
    ledger: { text: () => ledgerLines.map((l) => JSON.stringify(l)).join('\n'), append: (o: any) => ledgerLines.push(o) },
    lookupBooks: async (id: string) => books[id] ?? [],
    isDeleted: async (id: string) => deleted.has(id),
    boxFacts: async (box: string, keys: string[]) => {
      const sizes = new Map(), md5s = new Map();
      for (const k of keys) { const b = boxes[box].get(`r2/${k}`); if (b) { sizes.set(`r2/${k}`, b.length); md5s.set(`r2/${k}`, md5(b)); } }
      return { sizes, md5s };
    },
    // The real read path: master-read, R2 miss → marker → the boxes.
    readBack: async (key: string) => readMaster(key, { stores, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'r2del-')), notify: async () => {} }),
    now: () => t,
    sleep: async (ms: number) => { sleeps.push(ms); t += ms; },
    ...extra,
  };
}
const stages = (unit: string) => ledgerLines.filter((l) => l.unit === unit).map((l) => l.stage);
const run = (o: Record<string, any> = {}) => runBatch({ folders, objectsByUnit, deps: deps(o.deps), apply: true, approvedBy: 'test, #1976', batchName: 'batch-test', ...o });

beforeEach(() => {
  r2 = new FakeR2(); t = Date.parse('2026-12-09T09:00:00Z'); r2.t = () => t;
  boxes = { 'sl-masters-1': new Map(), 'sl-masters-2': new Map() };
  ledgerLines = []; sleeps = [];
  movedRecordCache.clear(); _resetMasterRead();
  const a = seed(U1, 'sl-masters-1', 3), b = seed(U2, 'sl-masters-2', 2);
  folders = [a.folder, b.folder];
  objectsByUnit = new Map([[U1, a.objs], [U2, b.objs]]);
  books = { [ID1]: [{ _id: ID1, visible: false, image_source: { provider: 'internet_archive' } }], [ID2]: [{ _id: ID2, id: ID2, visible: false, image_source: { provider: 'mdz' } }] };
  deleted = new Set();
  // Neighbours that must survive: another prefix of the same book, a flat legacy key, and a folder not in the batch.
  for (const k of [`pages/${ID1}/0001-full.jpg`, `archived/${ID1}-0001.jpg`, `${U3}1.jpg`]) r2.store.set(k, { body: Buffer.from(k), etag: `"${md5(Buffer.from(k))}"` });
});

describe('dry run', () => {
  it('reads only: no PUT and no DELETE, nothing in the ledger, and every folder would be deleted', async () => {
    const res = await runBatch({ folders, objectsByUnit, deps: deps(), apply: false, checkBox: true });
    expect(r2.calls.filter((c) => !c.startsWith('LIST'))).toEqual([]);
    expect(ledgerLines).toEqual([]);
    expect(res.refused).toEqual([]);
    expect(res.byBox['sl-masters-1']['would-delete']).toMatchObject({ folders: 1, objects: 3 });
    expect(res.byBox['sl-masters-2']['would-delete']).toMatchObject({ folders: 1, objects: 2 });
  });
  it('--apply without --batch-approved-by is refused before anything is asked', async () => {
    await expect(runBatch({ folders, objectsByUnit, deps: deps(), apply: true })).rejects.toThrow(/batch-approved-by/);
    expect(r2.calls).toEqual([]);
  });
});

describe('apply: marker first, settle, delete exactly the listed keys, read back', () => {
  it('per folder: checked → marked → deleting → deleted → done, and the marker precedes every delete by MOVE_SETTLE_MS', async () => {
    const res = await run();
    expect(res.refused).toEqual([]);
    for (const u of [U1, U2]) {
      expect(stages(u)).toEqual(['checked', 'marked', 'deleting', 'deleted', 'done']);
      const put = r2.callTimes.find((c) => c.call === `PUT ${markerKeyFor(u)}`)!;
      const del = r2.callTimes.find((c) => c.call.startsWith('DELETE ') && c.call.includes(u))!;
      expect(put).toBeTruthy();
      expect(r2.calls.indexOf(put.call)).toBeLessThan(r2.calls.indexOf(del.call));
      expect(del.at - put.at).toBeGreaterThanOrEqual(MOVE_SETTLE_MS);
    }
    // One wait for both folders, not one per folder.
    expect(sleeps).toHaveLength(1);
    // The marker names the box that holds the folder, the batch and who approved it.
    const m2 = JSON.parse(r2.store.get(markerKeyFor(U2))!.body.toString());
    expect(Object.keys(m2.stores)).toEqual(['sl-masters-2']);
    expect(m2).toMatchObject({ approved_by: 'test, #1976', batch: 'batch-test', fingerprint: folders[1].fingerprint, objects: 2 });
    // The read-back came from the box, through master-read.
    expect(ledgerLines.find((l) => l.unit === U2 && l.stage === 'done').readback.store).toBe('sl-masters-2');
  });

  it('deletes exactly the objects file\'s keys: the same book\'s other prefixes, flat keys and unbatched folders stay', async () => {
    await run();
    const deletedKeys = r2.calls.filter((c) => c.startsWith('DELETE ')).flatMap((c) => c.slice(7).split(','));
    expect(deletedKeys.sort()).toEqual([...objectsByUnit.get(U1)!, ...objectsByUnit.get(U2)!].map((o) => o.key).sort());
    for (const k of [`pages/${ID1}/0001-full.jpg`, `archived/${ID1}-0001.jpg`, `${U3}1.jpg`]) expect(r2.store.has(k)).toBe(true);
    expect([...r2.store.keys()].filter((k) => k.startsWith(U1) || k.startsWith(U2))).toEqual([]);
  });

  it('a fingerprint mismatch stops that folder before its marker; the other folder goes on', async () => {
    r2.store.set(`${U1}99.jpg`, { body: Buffer.from('new'), etag: '"x"' }); // written on R2 after the batch was drawn
    const res = await run();
    expect(stages(U1)).toEqual(['failed']);
    expect(ledgerLines.find((l) => l.unit === U1).why).toMatch(/R2 fingerprint/);
    expect(r2.store.has(markerKeyFor(U1))).toBe(false);
    expect(r2.calls.some((c) => c.startsWith('DELETE') && c.includes(U1))).toBe(false);
    expect(stages(U2).at(-1)).toBe('done');
    expect(res.refused.map((r: any) => r.unit)).toEqual([U1]);
  });

  it('a box copy that differs (MD5 or missing) stops the folder before its marker', async () => {
    // Same size, other bytes: only the box's MD5 can tell.
    boxes['sl-masters-2'].set(`r2/${U2}1.jpg`, Buffer.alloc(boxes['sl-masters-2'].get(`r2/${U2}1.jpg`)!.length, 'x'));
    boxes['sl-masters-1'].delete(`r2/${U1}2.jpg`);
    await run();
    expect(ledgerLines.find((l) => l.unit === U1).why).toMatch(/is not on sl-masters-1/);
    expect(ledgerLines.find((l) => l.unit === U2).why).toMatch(/MD5 on sl-masters-2 is/);
    expect(r2.calls.filter((c) => c.startsWith('PUT') || c.startsWith('DELETE'))).toEqual([]);
  });

  it('an R2 ETag that is not the objects file\'s MD5 stops the folder; apply cannot skip the box check', async () => {
    const o = objectsByUnit.get(U1)![0];
    objectsByUnit.set(U1, [{ ...o, md5: 'f'.repeat(32) }, ...objectsByUnit.get(U1)!.slice(1)]);
    boxes['sl-masters-1'].set(`r2/${o.key}`, boxes['sl-masters-1'].get(`r2/${o.key}`)!); // box agrees with itself, not with R2
    await run();
    expect(ledgerLines.find((l) => l.unit === U1).why).toMatch(/R2 ETag of .* is .*objects file MD5 f{32}/);
    expect(r2.store.has(markerKeyFor(U1))).toBe(false);
    await expect(runBatch({ folders, objectsByUnit, deps: deps(), apply: true, approvedBy: 'x, y', checkBox: false })).rejects.toThrow(/always checks the box/);
  });

  it('a rerun from marked asks the box again before deleting', async () => {
    const d = deps();
    d.sleep = async () => { throw new Error('stop here'); }; // the first run dies during the settle wait
    await runBatch({ folders: [folders[0]], objectsByUnit, deps: d, apply: true, approvedBy: 'x, y' }).catch(() => {});
    expect(stages(U1)).toEqual(['checked', 'marked']);
    boxes['sl-masters-1'].delete(`r2/${U1}3.jpg`); // the box lost a file since
    t += MOVE_SETTLE_MS;
    await runBatch({ folders: [folders[0]], objectsByUnit, deps: deps(), apply: true, approvedBy: 'x, y' });
    expect(stages(U1).at(-1)).toBe('failed');
    expect(ledgerLines.at(-1).why).toMatch(/not on sl-masters-1: nothing deleted/);
    expect(r2.calls.some((c) => c.startsWith('DELETE '))).toBe(false);
  });

  it('a book made visible (or deleted) after the check keeps its master: Mongo is asked again before the delete', async () => {
    const d = deps();
    const realSleep = d.sleep;
    d.sleep = async (ms: number) => { books[ID1][0].visible = true; deleted.add(ID2); await realSleep(ms); };
    await runBatch({ folders, objectsByUnit, deps: d, apply: true, approvedBy: 'x, y' });
    expect(stages(U1)).toEqual(['checked', 'marked', 'failed']);
    expect(stages(U2)).toEqual(['checked', 'marked', 'failed']);
    expect(ledgerLines.find((l) => l.unit === U1 && l.stage === 'failed').why).toMatch(/refused at delete time: .*visible: true.*nothing deleted/);
    expect(ledgerLines.find((l) => l.unit === U2 && l.stage === 'failed').why).toMatch(/deleted_books/);
    expect(r2.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('a Mongo error at delete time deletes nothing', async () => {
    let calls = 0;
    const d = deps({ lookupBooks: async (id: string) => { if (++calls > 2) throw new Error('timed out'); return books[id] ?? []; } });
    await runBatch({ folders, objectsByUnit, deps: d, apply: true, approvedBy: 'x, y' });
    expect(ledgerLines.filter((l) => l.stage === 'failed').map((l) => l.why)).toEqual([expect.stringMatching(/Mongo re-check: timed out/), expect.stringMatching(/Mongo re-check: timed out/)]);
    expect(r2.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('R2 changing between marker and delete stops the delete', async () => {
    const d = deps();
    const realSleep = d.sleep;
    d.sleep = async (ms: number) => { r2.store.set(`${U1}2.jpg`, { body: Buffer.from('changed'), etag: '"y"' }); await realSleep(ms); };
    await runBatch({ folders, objectsByUnit, deps: d, apply: true, approvedBy: 'x, y' });
    expect(stages(U1)).toEqual(['checked', 'marked', 'failed']);
    expect(r2.calls.some((c) => c.startsWith('DELETE') && c.includes(U1))).toBe(false);
  });
});

describe('refusals', () => {
  const refusedWhy = async () => {
    const res = await runBatch({ folders, objectsByUnit, deps: deps(), apply: false });
    return Object.fromEntries(res.refused.map((r: any) => [r.unit, r.why.join('; ')]));
  };
  it('tier-0 providers, in Mongo or in the batch line', async () => {
    expect(TIER0_PROVIDERS).toEqual(['bph', 'cmc_kloss', 'allard_pierson']);
    books[ID1][0].image_source.provider = 'cmc_kloss';
    folders[1].provider = 'bph';
    const why = await refusedWhy();
    expect(why[U1]).toMatch(/tier-0 provider cmc_kloss \(books record\)/);
    expect(why[U2]).toMatch(/tier-0 provider bph \(batch line\)/);
    expect(r2.calls).toEqual([]); // nothing listed for a refused folder
  });
  it('a visible book, no book, two books, a deleted_books id', async () => {
    books[ID1][0].visible = true;
    books[ID2] = [];
    let why = await refusedWhy();
    expect(why[U1]).toMatch(/visible: true/);
    expect(why[U2]).toMatch(/no books record/);
    books[ID1] = [{ _id: 'a', visible: false }, { _id: 'b', visible: false }];
    deleted.add(ID2); books[ID2] = [{ _id: ID2, visible: false }];
    why = await refusedWhy();
    expect(why[U1]).toMatch(/2 books records/);
    expect(why[U2]).toMatch(/deleted_books/);
  });
  it('a key outside archived/<id>/, a unit that is not archived/<id>/, counts that disagree, a box that is not a store', () => {
    const f = { ...folders[0] }, objs = objectsByUnit.get(U1)!;
    expect(refusals(f, [...objs.slice(0, 2), { ...objs[2], key: `pages/${ID1}/3.jpg` }], { books: books[ID1] }).join()).toMatch(/outside archived/);
    expect(refusals(f, [...objs.slice(0, 2), { ...objs[2], key: `${U3}3.jpg` }], { books: books[ID1] }).join()).toMatch(/outside archived/);
    expect(refusals({ ...f, unit: `archive/${ID1}/` }, objs, { books: books[ID1] })[0]).toMatch(/not an archived\/<id>\/ folder/);
    expect(refusals({ ...f, unit: 'archived/../' }, objs, { books: books[ID1] })[0]).toMatch(/not an archived/);
    expect(refusals(f, objs.slice(0, 2), { books: books[ID1] }).join()).toMatch(/2 key\(s\), batch says 3/);
    expect(refusals({ ...f, box: 'e2' }, objs, { books: books[ID1] }).join()).toMatch(/not a moved-masters store/);
    expect(refusals(f, objs, { books: books[ID1] })).toEqual([]);
    expect(idOfUnit(`archived/${ID1}/`)).toBe(ID1);
    expect(idOfUnit(`archived/${ID1}`)).toBeNull();
  });
  it('a folder in the objects file but not in the batch is never touched', async () => {
    objectsByUnit.set(U3, [{ key: `${U3}1.jpg`, size: 10, md5: 'a'.repeat(32), box: 'sl-masters-1' }]);
    await run();
    expect(r2.calls.some((c) => c.includes(U3))).toBe(false);
    expect(r2.store.has(`${U3}1.jpg`)).toBe(true);
  });
  it('the CLI refuses --units naming a folder not in the batch, before any connection (exit 2)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r2del-cli-'));
    fs.writeFileSync(path.join(dir, 'b.folders.jsonl'), folders.map((f) => JSON.stringify(f)).join('\n'));
    fs.writeFileSync(path.join(dir, 'b.objects.tsv'), [...objectsByUnit.values()].flat().map((o) => [o.key, o.size, o.md5, o.box].join('\t')).join('\n'));
    const r = spawnSync(process.execPath, ['scripts/maintenance/r2-delete-moved-masters.mjs', '--batch', path.join(dir, 'b.folders.jsonl'),
      '--objects', path.join(dir, 'b.objects.tsv'), '--units', U3], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/not in the batch file/);
    const r2x = spawnSync(process.execPath, ['scripts/maintenance/r2-delete-moved-masters.mjs', '--batch', path.join(dir, 'b.folders.jsonl'),
      '--objects', path.join(dir, 'b.objects.tsv'), '--apply'], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    expect(r2x.status).toBe(2);
    expect(r2x.stderr).toMatch(/batch-approved-by/);
  });
});

describe('resume from the ledger', () => {
  it('a delete cut short resumes from the ledger and finishes; a rerun after done does nothing', async () => {
    r2.failDeleteOnce = true;
    await runBatch({ folders: [folders[0]], objectsByUnit, deps: deps(), apply: true, approvedBy: 'x, y' });
    expect(stages(U1)).toEqual(['checked', 'marked', 'deleting', 'failed']);
    expect(resumePoint(deps().ledger.text(), U1)).toMatchObject({ stage: 'deleting' });
    const putsBefore = r2.calls.filter((c) => c.startsWith('PUT')).length;
    await runBatch({ folders: [folders[0]], objectsByUnit, deps: deps(), apply: true, approvedBy: 'x, y' });
    expect(stages(U1).slice(-3)).toEqual(['deleting', 'deleted', 'done']);
    expect(r2.calls.filter((c) => c.startsWith('PUT')).length).toBe(putsBefore); // no second marker
    const n = r2.calls.length;
    const res = await runBatch({ folders: [folders[0]], objectsByUnit, deps: deps(), apply: true, approvedBy: 'x, y' });
    expect(res.results[0].status).toBe('done-before');
    expect(r2.calls.length).toBe(n);
  });

  it('a marker written before the run died (no ledger line) is adopted only if it names this folder\'s bytes and box', async () => {
    const fp = folders[0].fingerprint, at = new Date(t - 60_000).toISOString();
    const mk = (box: string, f = fp) => ({ unit: U1, fingerprint: f, objects: 3, bytes: folders[0].bytes, moved_at: at, tool: 't', stores: { [box]: { fingerprint: f, verified_at: at } } });
    r2.store.set(markerKeyFor(U1), { body: Buffer.from(JSON.stringify(mk('sl-masters-1'))), etag: '"m"' });
    await runBatch({ folders: [folders[0]], objectsByUnit, deps: deps(), apply: true, approvedBy: 'x, y' });
    expect(stages(U1)).toEqual(['checked', 'marked', 'deleting', 'deleted', 'done']);
    expect(ledgerLines.find((l) => l.stage === 'marked').moved_at).toBe(at);

    r2.store.set(markerKeyFor(U2), { body: Buffer.from(JSON.stringify({ ...mk('sl-masters-1'), unit: U2 })), etag: '"m"' }); // names the wrong box
    await runBatch({ folders: [folders[1]], objectsByUnit, deps: deps(), apply: true, approvedBy: 'x, y' });
    expect(stages(U2)).toEqual(['checked', 'failed']);
    expect(r2.calls.some((c) => c.startsWith('DELETE ') && c.includes(U2))).toBe(false);
  });

  it('a marker gone by delete time means nothing is deleted', async () => {
    const d = deps();
    const realSleep = d.sleep;
    d.sleep = async (ms: number) => { r2.store.delete(markerKeyFor(U1)); await realSleep(ms); };
    await runBatch({ folders: [folders[0]], objectsByUnit, deps: d, apply: true, approvedBy: 'x, y' });
    expect(stages(U1).at(-1)).toBe('failed');
    expect(ledgerLines.at(-1).why).toMatch(/no marker/);
    expect(r2.calls.some((c) => c.startsWith('DELETE '))).toBe(false);
  });
});

describe('restore (fixture): box → R2, check, then remove the marker', () => {
  const copyBoxToR2 = (mutate?: (b: Buffer) => Buffer) => async (box: string, keys: string[]) => {
    for (const k of keys) { if (r2.store.has(k)) continue; const b = boxes[box].get(`r2/${k}`)!; const body = mutate ? mutate(b) : b; r2.store.set(k, { body, etag: `"${md5(body)}"` }); }
  };
  const rdeps = (copy: any) => ({ ...deps(), copyBoxToR2: copy, md5OfR2: async () => 'never' });

  it('puts every key back with the objects file\'s size and MD5, then removes the marker', async () => {
    await run();
    expect(r2.store.has(markerKeyFor(U2))).toBe(true);
    const dry = await restoreFolders({ units: [U2], objectsByUnit, deps: rdeps(copyBoxToR2()), apply: false });
    expect(dry[0]).toMatchObject({ status: 'would-restore', box: 'sl-masters-2', objects: 2 });
    expect(r2.store.has(`${U2}1.jpg`)).toBe(false);
    const out = await restoreFolders({ units: [U2], objectsByUnit, deps: rdeps(copyBoxToR2()), apply: true });
    expect(out[0]).toMatchObject({ status: 'restored', box: 'sl-masters-2', objects: 2 });
    for (const o of objectsByUnit.get(U2)!) expect(md5(r2.store.get(o.key)!.body)).toBe(o.md5);
    expect(r2.store.has(markerKeyFor(U2))).toBe(false);
    expect(stages(U2).at(-1)).toBe('restored');
    expect(resumePoint(deps().ledger.text(), U2)).toBeNull();
  });

  it('a plain restore starts the folder over: the next run deletes it again (the restore proof)', async () => {
    await run();
    await restoreFolders({ units: [U2], objectsByUnit, deps: rdeps(copyBoxToR2()), apply: true });
    await run();
    expect(r2.store.has(`${U2}1.jpg`)).toBe(false);
    expect(stages(U2).at(-1)).toBe('done');
  });

  it('restore --keep withdraws the folder: no later run checks, marks or deletes it, whatever lines follow (#2230)', async () => {
    await run();
    const out = await restoreFolders({ units: [U2], objectsByUnit, deps: rdeps(copyBoxToR2()), apply: true, keep: 'a public page draws it' });
    expect(out[0]).toMatchObject({ status: 'withdrawn' });
    expect(stages(U2).slice(-2)).toEqual(['restored', 'withdrawn']);
    ledgerLines.push({ unit: U2, stage: 'restored' }); // a later plain restore does not undo it
    const before = ledgerLines.length;
    const res = await run();
    expect(res.results.find((x: any) => x.unit === U2)!.status).toBe('withdrawn');
    expect(res.refused).toEqual([]);
    expect(ledgerLines.length).toBe(before);
    for (const o of objectsByUnit.get(U2)!) expect(r2.store.has(o.key)).toBe(true);
    expect(r2.store.has(markerKeyFor(U2))).toBe(false);
    const dry = await runBatch({ folders, objectsByUnit, deps: deps(), apply: false });
    expect(dry.byBox['sl-masters-2'].withdrawn).toMatchObject({ folders: 1 });
  });

  it('a folder withdrawn while its run waits for the marker to settle is not deleted', async () => {
    const sleep = async (ms: number) => { t += ms; if (!stages(U1).includes('withdrawn')) ledgerLines.push({ unit: U1, stage: 'withdrawn', why: 'x' }); };
    const res = await run({ deps: deps({ sleep }) });
    expect(res.results.find((x: any) => x.unit === U1)!.status).toBe('withdrawn');
    expect(r2.store.has(`${U1}1.jpg`)).toBe(true);
    expect(stages(U2).at(-1)).toBe('done');
  });

  it('the CLI refuses --keep without a reason, or outside restore, before any connection (exit 2)', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r2del-')), 'o.tsv'); fs.writeFileSync(f, '');
    for (const a of [['restore', '--objects', f, '--units', U1, '--keep'], ['restore', '--objects', f, '--units', U1, '--keep', '--apply'], ['--objects', f, '--batch', f, '--keep', 'why']]) {
      const r = spawnSync(process.execPath, ['scripts/maintenance/r2-delete-moved-masters.mjs', ...a], { encoding: 'utf8', env: { PATH: process.env.PATH! } });
      expect(r.status, a.join(' ')).toBe(2);
      expect(r.stderr).toContain('--keep');
    }
  });

  it('a copy that comes back wrong keeps the marker (readers still go to the box)', async () => {
    await run();
    const out = await restoreFolders({ units: [U1], objectsByUnit, deps: rdeps(copyBoxToR2((b) => Buffer.concat([b, Buffer.from('!')]))), apply: true });
    expect(out[0].status).toBe('failed');
    expect(r2.store.has(markerKeyFor(U1))).toBe(true);
  });
});

describe('input files', () => {
  it('parses the batch and the objects file as committed', () => {
    const dir = 'scripts/maintenance/r2-delete-batches';
    const batch = parseBatch(fs.readFileSync(`${dir}/batch-1-1613.folders.jsonl`, 'utf8'));
    expect(batch).toHaveLength(298);
    const objs = parseObjects(require('node:zlib').gunzipSync(fs.readFileSync(`${dir}/batch-1-1613.objects.tsv.gz`)).toString());
    expect(objs.has('')).toBe(false);
    for (const f of batch) {
      expect(idOfUnit(f.unit)).toBe(f.book_id);
      expect(refusals(f, objs.get(f.unit)!, { books: [{ visible: false, image_source: { provider: f.provider } }] })).toEqual([]);
    }
  });
});
