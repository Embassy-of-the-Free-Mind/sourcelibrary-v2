import { describe, it, expect, beforeEach } from 'vitest';
import { GetObjectCommand, HeadObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { listMovedUnits, listMovedMarkers, movedVerdict, movedMissLabel, boxStore, s3Store, _resetMasterRead } from '../../scripts/lib/master-read.mjs';
import { markerKeyFor } from '../../scripts/lib/moved-masters.mjs';
import { folderProblems, unmappedProblem } from '../../scripts/audit/moved-masters-agree.mjs';
import { movedMasterAlarm, judgeMovedFullMiss } from '../../scripts/workers/r2-coverage-snapshot.mjs';
import { labelMovedFailures } from '../../scripts/audit/broken-image-reports.mjs';
import { classifyPagePreservation, PreservationState, jpegDims } from '../../scripts/lib/archive-coverage.mjs';

const err = (code: number, name: string) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: code } });

class FakeBucket {
  objects = new Map<string, Buffer>();
  async send(cmd: { input: Record<string, any> }) {
    const i = cmd.input;
    if (cmd instanceof ListObjectsV2Command) {
      const keys = [...this.objects.keys()].filter((k) => k.startsWith(i.Prefix)).sort();
      return { Contents: keys.map((k) => ({ Key: k, Size: this.objects.get(k)!.length, ETag: '"0123456789abcdef0123456789abcdef"' })), IsTruncated: false };
    }
    const b = this.objects.get(i.Key);
    if (!b) throw err(404, cmd instanceof HeadObjectCommand ? 'NotFound' : 'NoSuchKey');
    if (cmd instanceof HeadObjectCommand) return { ContentLength: b.length };
    if (cmd instanceof GetObjectCommand) return { Body: { transformToByteArray: async () => new Uint8Array(b) } };
    throw new Error('read only');
  }
}
function fakeBox(files: Record<string, number>) {
  const exec = async (remote: string) => {
    let m = remote.match(/^stat -c %s '(.+)'$/);
    if (m) return files[m[1]] ? { code: 0, stdout: Buffer.from(`${files[m[1]]}\n`), stderr: '' } : { code: 1, stdout: Buffer.alloc(0), stderr: `stat: cannot statx '${m[1]}': No such file or directory` };
    m = remote.match(/^stat -c '%s\|%n' '(.+)'\*$/);
    if (m) { const dir = m[1]; const hits = Object.entries(files).filter(([p]) => p.startsWith(dir) && !p.slice(dir.length).includes('/')); return { code: hits.length ? 0 : 1, stdout: Buffer.from(hits.map(([p, s]) => `${s}|${p}`).join('\n')), stderr: '' }; }
    return { code: 2, stdout: Buffer.alloc(0), stderr: 'not allowed' };
  };
  return boxStore({ user: 'u', host: 'h.example', exec, backoffMs: 1 });
}

const UNIT = 'archived/_e2-control/';
let r2: FakeBucket, e2: FakeBucket;
beforeEach(() => { r2 = new FakeBucket(); e2 = new FakeBucket(); _resetMasterRead(); });

describe('listMovedUnits / movedVerdict', () => {
  it('reads the record with one LIST, and is null (unknown, not empty) without R2', async () => {
    r2.objects.set(markerKeyFor(UNIT), Buffer.from('{}'));
    r2.objects.set('moved-masters/not-a-unit.txt', Buffer.from('x'));
    const units = await listMovedUnits({ stores: { r2: s3Store('r2', r2, 'b') } });
    expect([...units!]).toEqual([UNIT]);
    expect(await listMovedUnits({ stores: { r2: { name: 'r2', skip: 'no env' } } })).toBeNull();
  });

  it('a marker that names no movable folder (moved-masters/pages/…) is reported, not dropped (#1665)', async () => {
    r2.objects.set(markerKeyFor(UNIT), Buffer.from('{}'));
    r2.objects.set('moved-masters/pages/6a4d624d90e0adc9f14b2eb9.json', Buffer.from('{}'));
    const got = await listMovedMarkers({ stores: { r2: s3Store('r2', r2, 'b') } });
    expect([...got!.units]).toEqual([UNIT]);
    expect(got!.unmapped).toEqual(['moved-masters/pages/6a4d624d90e0adc9f14b2eb9.json']);
    expect(unmappedProblem(got!.unmapped[0])).toMatch(/^unmapped-marker: moved-masters\/pages\/.*pages\/ is not/);
    expect(await listMovedMarkers({ stores: { r2: { name: 'r2', skip: 'no env' } } })).toBeNull();
  });

  it('a folder not recorded as moved is an ordinary miss (null); a moved one names the store that holds it', async () => {
    const stores = { box: fakeBox({ [`r2/${UNIT}1.jpg`]: 5 }), e2: s3Store('e2', e2, 'e') };
    const moved = new Set([UNIT]);
    expect(await movedVerdict('archived/other/1.jpg', { movedUnits: moved, stores })).toBeNull();
    expect(await movedVerdict(`${UNIT}1.jpg`, { movedUnits: moved, stores })).toMatchObject({ store: 'sl-masters-1', size: 5 });
    e2.objects.set(`${UNIT}2.jpg`, Buffer.from('abc'));
    expect(await movedVerdict(`${UNIT}2.jpg`, { movedUnits: moved, stores })).toMatchObject({ store: 'e2', size: 3 });
    const lost = await movedVerdict(`${UNIT}3.jpg`, { movedUnits: moved, stores });
    expect(lost).toMatchObject({ store: null, unsure: false });
    // a store this box cannot ask makes the verdict unsure, never a confident "absent"
    const half = await movedVerdict(`${UNIT}3.jpg`, { movedUnits: moved, stores: { box: { name: 'sl-masters-1', skip: 'no env' }, e2: stores.e2 } });
    expect(half).toMatchObject({ store: null, unsure: true });
  });
});

describe('moved-masters-agree folderProblems', () => {
  const fp = 'f'.repeat(64);
  const rec = { unit: UNIT, objects: 2, bytes: 10, fingerprint: fp, stores: { e2: { fingerprint: fp } } };
  const two = [{ key: `${UNIT}1.jpg`, size: 4 }, { key: `${UNIT}2.jpg`, size: 6 }];
  it('agrees when R2 is empty and both stores hold the count and bytes', () => {
    expect(folderProblems(rec, { r2: [], box: two, e2: two })).toEqual([]);
  });
  it('names R2 objects still present, a short store and a byte mismatch', () => {
    const p = folderProblems(rec, { r2: [two[0]], box: [two[0]], e2: [two[0], { ...two[1], size: 7 }] });
    expect(p[0]).toMatch(/^r2-still-holds: 1/);
    expect(p).toContain(`sl-masters-1: 1 object(s), record says 2`);
    expect(p).toContain(`e2: 11 bytes, record says 10`);
  });
});

describe('r2-coverage-snapshot movedMasterAlarm', () => {
  it('silent at zero; pages with the sure keys when a moved master is in no store', () => {
    expect(movedMasterAlarm({ variant_coverage: { library: { full_moved_absent: 0 } } })).toEqual([]);
    const lines = movedMasterAlarm({ variant_coverage: { library: { full_moved_absent: 2, full_moved_unsure: 1 }, moved_absent_keys: ['archived/a/1.jpg', 'archived/b/2.jpg'], moved_absent_sure_keys: ['archived/b/2.jpg'] } });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^1 sampled master\(s\) recorded as MOVED.*each answered absent.*archived\/b\/2\.jpg/);
  });

  it('unsure only (a store errored or is not configured): counted, no page (#1665 finding 1)', () => {
    expect(movedMasterAlarm({ variant_coverage: { library: { full_moved_absent: 3, full_moved_unsure: 3 }, moved_absent_keys: ['archived/a/1.jpg'] } })).toEqual([]);
  });
});

describe('a moved master the public URL did not serve is never present (#1665 finding 4)', () => {
  const movedUnits = new Set([UNIT]);
  const held = async () => ({ label: 'moved-held-not-served', store: 'sl-masters-1', tried: [], sure: true });
  const lostSure = async () => ({ label: 'moved-absent', store: null, tried: [{ store: 'sl-masters-1', outcome: 'absent' }, { store: 'e2', outcome: 'absent' }], sure: true });
  const lostUnsure = async () => ({ label: 'moved-absent-unsure', store: null, tried: [{ store: 'sl-masters-1', outcome: 'not configured' }], sure: false });

  it('movedMissLabel: held elsewhere is moved-held-not-served; absent is sure only when every store said so', async () => {
    const stores = { box: fakeBox({ [`r2/${UNIT}1.jpg`]: 5 }), e2: s3Store('e2', e2, 'e') };
    expect(await movedMissLabel(`${UNIT}1.jpg`, { movedUnits, stores })).toMatchObject({ label: 'moved-held-not-served', store: 'sl-masters-1' });
    expect(await movedMissLabel(`${UNIT}9.jpg`, { movedUnits, stores })).toMatchObject({ label: 'moved-absent', sure: true });
    expect(await movedMissLabel(`${UNIT}9.jpg`, { movedUnits, stores: { box: { name: 'sl-masters-1', skip: 'not configured' }, e2: stores.e2 } })).toMatchObject({ label: 'moved-absent-unsure', sure: false });
    expect(await movedMissLabel('archived/other/1.jpg', { movedUnits, stores })).toBeNull();
  });

  it('r2-coverage-snapshot: held in the box but a 404 for readers is not ok, and counts as held_not_served', async () => {
    const urls = [`https://images.sourcelibrary.org/${UNIT}1.jpg`];
    expect(await judgeMovedFullMiss(urls, { movedUnits, label: held })).toMatchObject({ ok: false, moved: 'held_not_served' });
    expect(await judgeMovedFullMiss(urls, { movedUnits, label: lostSure })).toMatchObject({ ok: false, moved: 'absent', unsure: false });
    expect(await judgeMovedFullMiss(urls, { movedUnits, label: lostUnsure })).toMatchObject({ ok: false, moved: 'absent', unsure: true });
    expect(await judgeMovedFullMiss(urls, { movedUnits, label: async () => null })).toBeNull();
  });

  it('broken-image-reports: a held master stays failing under its own label; an unsure loss is not a sure one', async () => {
    const failing = [{ url: `https://images.sourcelibrary.org/${UNIT}1.jpg`, status: '404' }, { url: `https://images.sourcelibrary.org/${UNIT}2.jpg`, status: '404' }];
    const label = async (k: string) => (k.endsWith('1.jpg') ? held() : lostUnsure());
    const { movedHeld, movedLost } = await labelMovedFailures(failing, { movedUnits, label });
    expect(failing).toHaveLength(2);
    expect(failing[0].status).toBe('404 moved-held-not-served (sl-masters-1)');
    expect(failing[1].status).toBe('404 moved-absent-unsure');
    expect(movedHeld.map((m: any) => m.key)).toEqual([`${UNIT}1.jpg`]);
    expect(movedLost).toMatchObject([{ key: `${UNIT}2.jpg`, unsure: true }]);
  });
});

describe('archive-coverage classifyPagePreservation with storedMiss', () => {
  // A minimal JPEG header: SOI, then SOF0 with height 300, width 200.
  const jpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x01, 0x2C, 0x00, 0xC8, 0x03, 0, 0, 0, 0, 0, 0, 0, 0]);
  const page = { archived_photo: 'https://images.sourcelibrary.org/archived/b1/1.jpg' };
  const fetch404 = async () => new Response(null, { status: 404 });
  it('jpegDims reads the SOF', () => expect(jpegDims(jpeg)).toEqual({ width: 200, height: 300 }));
  it('a moved master held elsewhere is measured from that store and says so', async () => {
    const orig = globalThis.fetch; globalThis.fetch = fetch404 as any;
    try {
      const r = await classifyPagePreservation(page, { storedMiss: async () => ({ dims: { width: 200, height: 300 }, store: 'e2' }) });
      expect(r).toMatchObject({ state: PreservationState.MASTER, storedWidth: 200, moved: 'e2' });
      const lost = await classifyPagePreservation(page, { storedMiss: async () => ({ absent: true, key: 'archived/b1/1.jpg' }) });
      expect(lost).toMatchObject({ state: PreservationState.UNKNOWN, reason: 'moved-absent' });
      const plain = await classifyPagePreservation(page, { storedMiss: async () => null });
      expect(plain).toMatchObject({ state: PreservationState.UNKNOWN, reason: 'stored-unreadable' });
    } finally { globalThis.fetch = orig; }
  });
});

describe('boxStore.list: every file at any depth, as the R2 and e2 LISTs are (#1665 finding 5)', () => {
  /**
   * The box's restricted shell, for `stat -c '%s|%n' '<a>'* '<b>'*\/`: each quoted prefix followed by `*` expands
   * to every entry directly under it (files and directories, no slash), and by `*` + `/` to its directories only
   * (with a trailing slash), as sh globbing does. A directory's size is its entry size (4096), never its content.
   */
  function globShell(files: Record<string, number>) {
    const dirs = new Set<string>();
    for (const p of Object.keys(files)) { const parts = p.split('/'); for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/')); }
    const entries = new Map<string, number>([...Object.entries(files), ...[...dirs].map((d) => [d, 4096] as [string, number])]);
    const calls: string[] = [];
    const exec = async (remote: string) => {
      calls.push(remote);
      if (!remote.startsWith("stat -c '%s|%n' ")) return { code: 2, stdout: Buffer.alloc(0), stderr: 'not allowed' };
      const lines: string[] = []; let missed = false;
      for (const [, pre, slash] of remote.matchAll(/'([^']*)'\*(\/?)/g)) {
        const hits = [...entries].filter(([p]) => p.startsWith(pre) && p.length > pre.length && !p.slice(pre.length).includes('/') && (!slash || dirs.has(p)));
        if (!hits.length) missed = true;
        for (const [p, size] of hits.sort()) lines.push(`${size}|${p}${slash}`);
      }
      return { code: missed ? 1 : 0, stdout: Buffer.from(lines.join('\n')), stderr: missed ? 'stat: cannot statx: No such file or directory' : '' };
    };
    return { store: boxStore({ user: 'u', host: 'h.example', exec, backoffMs: 1 }), calls };
  }

  it('a folder with a subfolder: the files inside it are listed, the subfolder is not an object', async () => {
    const box = globShell({ [`r2/${UNIT}1.jpg`]: 5, [`r2/${UNIT}2.jpg`]: 7, [`r2/${UNIT}sub/3.jpg`]: 11, [`r2/${UNIT}sub/deeper/4.jpg`]: 13, 'r2/archived/_e2-control-other/9.jpg': 1 });
    const got = await box.store.list(UNIT);
    expect(got.sort((a: any, b: any) => (a.key < b.key ? -1 : 1))).toEqual([
      { key: `${UNIT}1.jpg`, size: 5 }, { key: `${UNIT}2.jpg`, size: 7 },
      { key: `${UNIT}sub/3.jpg`, size: 11 }, { key: `${UNIT}sub/deeper/4.jpg`, size: 13 },
    ]);
    // Agrees with an e2 LIST of the same four objects; one level deep it read 3 objects (a 4096-byte "sub").
    const four = got.map((o: any) => ({ key: o.key, size: o.size, etag: '"0123456789abcdef0123456789abcdef"' }));
    const rec = { unit: UNIT, objects: 4, bytes: 36, fingerprint: 'f'.repeat(64) };
    expect(folderProblems(rec, { r2: [], box: got, e2: four }).filter((p: string) => p.startsWith('sl-masters-1'))).toEqual([]);
  });

  it('a flat folder is one stat; an absent folder is []', async () => {
    const box = globShell({ [`r2/${UNIT}1.jpg`]: 5 });
    expect(await box.store.list(UNIT)).toEqual([{ key: `${UNIT}1.jpg`, size: 5 }]);
    expect(box.calls).toHaveLength(1);
    expect(await box.store.list('archived/nothing-here/')).toEqual([]);
  });
});
