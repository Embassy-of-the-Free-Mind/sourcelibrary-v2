import { describe, it, expect, beforeEach } from 'vitest';
import { GetObjectCommand, HeadObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { listMovedUnits, listMovedMarkers, movedVerdict, movedMissLabel, boxStore, s3Store, _resetMasterRead } from '../../scripts/lib/master-read.mjs';
import { markerKeyFor, movedRecordCache } from '../../scripts/lib/moved-masters.mjs';
import { folderProblems, unmappedProblem, judgeFolder, nextStreak, plannedCalls, IN_FLIGHT_MS } from '../../scripts/audit/moved-masters-agree.mjs';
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
    const stores = { box: fakeBox({ [`r2/${UNIT}1.jpg`]: 5 }), box2: s3Store('sl-masters-2', e2, 'e') };
    const moved = new Set([UNIT]);
    expect(await movedVerdict('archived/other/1.jpg', { movedUnits: moved, stores })).toBeNull();
    expect(await movedVerdict(`${UNIT}1.jpg`, { movedUnits: moved, stores })).toMatchObject({ store: 'sl-masters-1', size: 5 });
    e2.objects.set(`${UNIT}2.jpg`, Buffer.from('abc'));
    expect(await movedVerdict(`${UNIT}2.jpg`, { movedUnits: moved, stores })).toMatchObject({ store: 'sl-masters-2', size: 3 });
    const lost = await movedVerdict(`${UNIT}3.jpg`, { movedUnits: moved, stores });
    expect(lost).toMatchObject({ store: null, unsure: false });
    // a store this box cannot ask makes the verdict unsure, never a confident "absent"
    const half = await movedVerdict(`${UNIT}3.jpg`, { movedUnits: moved, stores: { box: { name: 'sl-masters-1', skip: 'no env' }, box2: stores.box2 } });
    expect(half).toMatchObject({ store: null, unsure: true });
  });
});

describe('moved-masters-agree folderProblems', () => {
  const fp = 'f'.repeat(64);
  const v = { fingerprint: fp, verified_at: '2026-12-08T00:00:00Z' };
  const rec = { unit: UNIT, objects: 2, bytes: 10, fingerprint: fp, stores: { 'sl-masters-1': v, 'sl-masters-2': v } };
  const two = [{ key: `${UNIT}1.jpg`, size: 4 }, { key: `${UNIT}2.jpg`, size: 6 }];
  it('agrees when R2 is empty and every named box holds the count and bytes', () => {
    expect(folderProblems(rec, { r2: [], held: { 'sl-masters-1': two, 'sl-masters-2': two } })).toEqual([]);
    // One checked box copy is the layout (#1832): a record naming one box is judged on that box alone.
    expect(folderProblems({ ...rec, stores: { 'sl-masters-2': v } }, { r2: [], held: { 'sl-masters-2': two } })).toEqual([]);
  });
  it('names R2 objects still present, a short box, a byte mismatch and a named box not listed', () => {
    const p = folderProblems(rec, { r2: [two[0]], held: { 'sl-masters-1': [two[0]], 'sl-masters-2': [two[0], { ...two[1], size: 7 }] } });
    expect(p[0]).toMatch(/^r2-still-holds: 1/);
    expect(p).toContain(`sl-masters-1: 1 object(s), record says 2`);
    expect(p).toContain(`sl-masters-2: 11 bytes, record says 10`);
    expect(folderProblems(rec, { r2: [], held: { 'sl-masters-1': two } })).toEqual(['sl-masters-2: not listed']);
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

describe('a name the moved folder never held is not a lost master (#2371)', () => {
  // The case of 2026-12-13: 79 scans (1.jpg..79.jpg) split into 237 pages; an audit asked for 119.jpg and 237.jpg.
  const FP = 'f'.repeat(64);
  const marker = (objects: number, bytes: number, store = 'sl-masters-1') => Buffer.from(JSON.stringify({
    unit: UNIT, fingerprint: FP, objects, bytes, moved_at: '2026-12-12T12:10:49.114Z', tool: 'r2-delete-moved-masters',
    stores: { [store]: { fingerprint: FP, verified_at: '2026-12-12T12:10:49.114Z' } },
  }));
  // A store that answers like a Storage Box: head by name, list by folder.
  const box = (name: string, files: Record<string, number>, { listThrows = false } = {}) => ({
    name,
    head: async (k: string) => (files[k] ? { size: files[k] } : 'absent'),
    list: async (unit: string) => { if (listThrows) throw new Error('ssh exit 255'); return Object.entries(files).filter(([k]) => k.startsWith(unit)).map(([key, size]) => ({ key, size })); },
  });
  const movedUnits = new Set([UNIT]);
  // A marker read is cached per process (a hit for good, a miss for ten minutes), so each change forgets it.
  const setMarker = (body: Buffer | null) => { movedRecordCache.clear(); if (body) r2.objects.set(markerKeyFor(UNIT), body); else r2.objects.delete(markerKeyFor(UNIT)); };
  beforeEach(() => movedRecordCache.clear());
  const whole = { [`${UNIT}1.jpg`]: 5, [`${UNIT}2.jpg`]: 7, [`${UNIT}3.jpg`]: 9 };
  const storesWith = (files: Record<string, number>, opts = {}) => ({ r2: s3Store('r2', r2, 'b'), box: box('sl-masters-1', files, opts), box2: box('sl-masters-2', {}) });

  it('the box holds the folder whole (the marker\'s count and bytes): moved-never-held, and no alarm line', async () => {
    setMarker(marker(3, 21));
    const stores = storesWith(whole);
    expect(await movedVerdict(`${UNIT}119.jpg`, { movedUnits, stores })).toMatchObject({ store: null, unsure: false, neverHeld: { store: 'sl-masters-1', objects: 3 } });
    const v = await movedMissLabel(`${UNIT}119.jpg`, { movedUnits, stores });
    expect(v).toMatchObject({ label: 'moved-never-held', store: null, sure: true });
    // the snapshot counts it apart from a loss, so movedMasterAlarm stays silent
    const label = (k: string, o: any) => movedMissLabel(k, { ...o, stores });
    const judged = await judgeMovedFullMiss([`https://images.sourcelibrary.org/${UNIT}119.jpg`], { movedUnits, label });
    expect(judged).toMatchObject({ ok: false, moved: 'never_held' });
    expect(movedMasterAlarm({ variant_coverage: { library: { full_moved_absent: 0, full_moved_unsure: 0, full_moved_never_held: 2 }, moved_absent_sure_keys: [] } })).toEqual([]);
    // broken-image-reports: labelled, still failing for the reader, and not in movedLost
    const failing = [{ url: `https://images.sourcelibrary.org/${UNIT}119.jpg`, status: '404' }];
    const { movedHeld, movedLost } = await labelMovedFailures(failing, { movedUnits, label });
    expect(failing[0].status).toBe('404 moved-never-held');
    expect(movedHeld).toEqual([]);
    expect(movedLost).toEqual([]);
  });

  it('a folder one object or one byte short on its box is still a loss, and pages', async () => {
    setMarker(marker(4, 30)); // the marker says 4 objects left R2; the box lists 3
    expect(await movedVerdict(`${UNIT}4.jpg`, { movedUnits, stores: storesWith(whole) })).toEqual(expect.not.objectContaining({ neverHeld: expect.anything() }));
    expect(await movedMissLabel(`${UNIT}4.jpg`, { movedUnits, stores: storesWith(whole) })).toMatchObject({ label: 'moved-absent', sure: true });
    setMarker(marker(3, 22)); // same count, one byte more than the box holds
    expect(await movedMissLabel(`${UNIT}4.jpg`, { movedUnits, stores: storesWith(whole) })).toMatchObject({ label: 'moved-absent', sure: true });
  });

  it('every doubt keeps the loss: no marker, a marker that does not validate, a box that cannot be listed, no R2', async () => {
    const lost = { label: 'moved-absent', sure: true };
    expect(await movedMissLabel(`${UNIT}9.jpg`, { movedUnits, stores: storesWith(whole) })).toMatchObject(lost); // no marker in R2
    setMarker(Buffer.from('{}'));
    expect(await movedMissLabel(`${UNIT}9.jpg`, { movedUnits, stores: storesWith(whole) })).toMatchObject(lost); // invalid marker
    setMarker(marker(3, 21));
    expect(await movedMissLabel(`${UNIT}9.jpg`, { movedUnits, stores: storesWith(whole, { listThrows: true }) })).toMatchObject(lost);
    const { r2: _no, ...boxesOnly } = storesWith(whole);
    expect(await movedMissLabel(`${UNIT}9.jpg`, { movedUnits, stores: boxesOnly })).toMatchObject(lost);
    // the marker names box 2, which holds nothing: box 1 being whole proves nothing about this record
    setMarker(marker(3, 21, 'sl-masters-2'));
    expect(await movedMissLabel(`${UNIT}9.jpg`, { movedUnits, stores: storesWith(whole) })).toMatchObject(lost);
  });
});

describe('a moved master the public URL did not serve is never present (#1665 finding 4)', () => {
  const movedUnits = new Set([UNIT]);
  const held = async () => ({ label: 'moved-held-not-served', store: 'sl-masters-1', tried: [], sure: true });
  const lostSure = async () => ({ label: 'moved-absent', store: null, tried: [{ store: 'sl-masters-1', outcome: 'absent' }, { store: 'e2', outcome: 'absent' }], sure: true });
  const lostUnsure = async () => ({ label: 'moved-absent-unsure', store: null, tried: [{ store: 'sl-masters-1', outcome: 'not configured' }], sure: false });

  it('movedMissLabel: held elsewhere is moved-held-not-served; absent is sure only when every store said so', async () => {
    const stores = { box: fakeBox({ [`r2/${UNIT}1.jpg`]: 5 }), box2: s3Store('sl-masters-2', e2, 'e') };
    expect(await movedMissLabel(`${UNIT}1.jpg`, { movedUnits, stores })).toMatchObject({ label: 'moved-held-not-served', store: 'sl-masters-1' });
    expect(await movedMissLabel(`${UNIT}9.jpg`, { movedUnits, stores })).toMatchObject({ label: 'moved-absent', sure: true });
    expect(await movedMissLabel(`${UNIT}9.jpg`, { movedUnits, stores: { box: { name: 'sl-masters-1', skip: 'not configured' }, box2: stores.box2 } })).toMatchObject({ label: 'moved-absent-unsure', sure: false });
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
    // Agrees with a record of the same four objects; one level deep it read 3 objects (a 4096-byte "sub").
    const rec = { unit: UNIT, objects: 4, bytes: 36, fingerprint: 'f'.repeat(64), stores: { 'sl-masters-1': { fingerprint: 'f'.repeat(64) } } };
    expect(folderProblems(rec, { r2: [], held: { 'sl-masters-1': got } })).toEqual([]);
  });

  it('a flat folder is one stat; an absent folder is []', async () => {
    const box = globShell({ [`r2/${UNIT}1.jpg`]: 5 });
    expect(await box.store.list(UNIT)).toEqual([{ key: `${UNIT}1.jpg`, size: 5 }]);
    expect(box.calls).toHaveLength(1);
    expect(await box.store.list('archived/nothing-here/')).toEqual([]);
  });
});

describe('moved-masters-agree daily rules (#2282)', () => {
  const fp = 'f'.repeat(64);
  const checked = '2026-12-11T10:00:00Z';
  const rec = { unit: UNIT, objects: 2, bytes: 10, fingerprint: fp, moved_at: '2026-12-11T10:05:00Z', stores: { 'sl-masters-1': { fingerprint: fp, verified_at: checked } } };
  const july = Date.parse('2026-07-21T00:00:00Z') / 1000;
  const two = [{ key: `${UNIT}1.jpg`, size: 4, mtime: july }, { key: `${UNIT}2.jpg`, size: 6, mtime: july }];
  const at = (h: number) => Date.parse(rec.moved_at) + h * 3600e3;

  it('a marked folder whose R2 objects are not yet deleted is in flight for a day, then a finding', () => {
    expect(judgeFolder(rec, { r2: [two[0]], held: { 'sl-masters-1': two }, now: at(3) })).toEqual({ problems: [], inflight: true });
    const late = judgeFolder(rec, { r2: [two[0]], held: { 'sl-masters-1': two }, now: at(25) });
    expect(late.inflight).toBe(false);
    expect(late.problems[0]).toMatch(/^r2-still-holds: 1 object\(s\).*marked 25\.0 h ago/);
    expect(IN_FLIGHT_MS).toBe(24 * 3600e3);
    // without `now` (the pre-#2282 call) R2 objects are always a finding
    expect(folderProblems(rec, { r2: [two[0]], held: { 'sl-masters-1': two } })[0]).toMatch(/^r2-still-holds/);
    // a marker dated in the future is not "in flight"
    expect(judgeFolder(rec, { r2: [two[0]], held: { 'sl-masters-1': two }, now: at(-1) }).problems[0]).toMatch(/^r2-still-holds/);
  });

  it('an in-flight folder is still held to the box count and bytes', () => {
    const v = judgeFolder(rec, { r2: [two[0]], held: { 'sl-masters-1': [two[0]] }, now: at(1) });
    expect(v.inflight).toBe(true);
    expect(v.problems).toEqual(['sl-masters-1: 1 object(s), record says 2']);
  });

  it('a box file modified after the copy was hashed is a finding; R2 upload times (older) are not', () => {
    expect(judgeFolder(rec, { r2: [], held: { 'sl-masters-1': two }, now: at(48) }).problems).toEqual([]);
    const later = Date.parse('2026-12-11T12:00:00Z') / 1000;
    const p = judgeFolder(rec, { r2: [], held: { 'sl-masters-1': [two[0], { ...two[1], mtime: later }] }, now: at(48) }).problems;
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(/^sl-masters-1: modified-after-check: 1 file\(s\).*2\.jpg at 2026-12-11T12:00:00/);
    // within the clock slack is not a finding
    expect(judgeFolder(rec, { r2: [], held: { 'sl-masters-1': [two[0], { ...two[1], mtime: Date.parse(checked) / 1000 + 60 }] } }).problems).toEqual([]);
  });

  it('three could-not-run runs in a row page; a measured run resets the streak', () => {
    let s = nextStreak(null, 'blind');
    expect(s).toEqual({ streak: 1, page: false });
    s = nextStreak(s, 'blind'); expect(s.page).toBe(false);
    s = nextStreak(s, 'blind'); expect(s).toEqual({ streak: 3, page: true });
    s = nextStreak(s, 'blind'); expect(s).toEqual({ streak: 4, page: true });
    expect(nextStreak(s, 'measured')).toEqual({ streak: 0, page: false });
  });
});

describe('boxStore.listMany: many folders per stat, with modification times (#2282)', () => {
  function mtimeShell(files: Record<string, number>) {
    const dirs = new Set<string>();
    for (const p of Object.keys(files)) { const parts = p.split('/'); for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/')); }
    const entries = new Map<string, number>([...Object.entries(files), ...[...dirs].map((d) => [d, 4096] as [string, number])]);
    const calls: string[] = [];
    const exec = async (remote: string) => {
      calls.push(remote);
      if (!remote.startsWith("stat -c '%s|%Y|%n' ")) return { code: 2, stdout: Buffer.alloc(0), stderr: 'not allowed' };
      const lines: string[] = []; let missed = false;
      for (const [, pre, slash] of remote.matchAll(/'([^']*)'\*(\/?)/g)) {
        const hits = [...entries].filter(([p]) => p.startsWith(pre) && p.length > pre.length && !p.slice(pre.length).includes('/') && (!slash || dirs.has(p)));
        if (!hits.length) missed = true;
        for (const [p, size] of hits.sort()) lines.push(`${size}|1784599713|${p}${slash}`);
      }
      return { code: missed ? 1 : 0, stdout: Buffer.from(lines.join('\n')), stderr: missed ? 'stat: cannot statx: No such file or directory' : '' };
    };
    return { store: boxStore({ user: 'u', host: 'h.example', exec, backoffMs: 1 }), calls };
  }
  const A = 'archived/aaaaaa1/', B = 'archived/bbbbbb2/', C = 'archived/cccccc3/';

  it('one call for a group, subfolders walked, each file under its own folder, an absent folder is []', async () => {
    const box = mtimeShell({ [`r2/${A}1.jpg`]: 5, [`r2/${A}sub/2.jpg`]: 7, [`r2/${B}1.jpg`]: 11 });
    const got = await box.store.listMany([A, B, C]);
    expect(got.get(A)).toEqual([{ key: `${A}1.jpg`, size: 5, mtime: 1784599713 }, { key: `${A}sub/2.jpg`, size: 7, mtime: 1784599713 }]);
    expect(got.get(B)).toEqual([{ key: `${B}1.jpg`, size: 11, mtime: 1784599713 }]);
    expect(got.get(C)).toEqual([]);
    expect(box.calls).toHaveLength(2); // the three folders, then A's subfolder
  });

  it('groups are cut by expected files and by folder count', async () => {
    const box = mtimeShell({ [`r2/${A}1.jpg`]: 5, [`r2/${B}1.jpg`]: 5, [`r2/${C}1.jpg`]: 5 });
    await box.store.listMany([A, B, C], { expect: new Map([[A, 3000], [B, 3000], [C, 10]]), maxFiles: 5000 });
    expect(box.calls).toHaveLength(2);
    const box2 = mtimeShell({ [`r2/${A}1.jpg`]: 5, [`r2/${B}1.jpg`]: 5, [`r2/${C}1.jpg`]: 5 });
    await box2.store.listMany([A, B, C], { maxFolders: 1 });
    expect(box2.calls).toHaveLength(3);
  });

  it('a refused call throws (could not run); it never reads as folders gone empty', async () => {
    const exec = async () => ({ code: 1, stdout: Buffer.alloc(0), stderr: 'Argument list too long' });
    const store = boxStore({ user: 'u123', host: 'h.example', exec, backoffMs: 1 });
    await expect(store.listMany([A, B])).rejects.toThrow(/Argument list too long/);
    const mixed = async () => ({ code: 1, stdout: Buffer.alloc(0), stderr: 'stat: cannot statx: No such file or directory\nPermission denied' });
    await expect(boxStore({ user: 'u', host: 'h.example', exec: mixed, backoffMs: 1 }).listMany([A])).rejects.toThrow();
  });

  it('a call killed mid-listing (code null) throws even when its stderr says "No such file"', async () => {
    const killed = async () => ({ code: null, stdout: Buffer.from(`5|1784599713|r2/${A}1.jpg`), stderr: 'stat: cannot statx: No such file or directory' });
    await expect(boxStore({ user: 'u123', host: 'h.example', exec: killed, backoffMs: 1 }).listMany([A])).rejects.toThrow();
  });
});

describe('moved-masters-agree: R2 calls per folder (#2282 review)', () => {
  const rec = { unit: 'archived/x/' };
  it('a new or rewritten marker is fetched and its folder listed', () => {
    expect(plannedCalls('"e1"', undefined)).toEqual({ get: true, list: true });
    expect(plannedCalls('"e2"', { etag: '"e1"', rec, r2_empty_at: '2026-12-11T00:00:00Z' })).toEqual({ get: true, list: true });
    expect(plannedCalls(undefined, { etag: '"e1"', rec, r2_empty_at: '2026-12-11T00:00:00Z' })).toEqual({ get: true, list: true });
  });
  it('an unchanged marker is not fetched; its folder is listed until once seen empty', () => {
    expect(plannedCalls('"e1"', { etag: '"e1"', rec, r2_empty_at: null })).toEqual({ get: false, list: true });
    expect(plannedCalls('"e1"', { etag: '"e1"', rec, r2_empty_at: '2026-12-11T00:00:00Z' })).toEqual({ get: false, list: false });
  });
  it('--full re-reads everything', () => {
    expect(plannedCalls('"e1"', { etag: '"e1"', rec, r2_empty_at: '2026-12-11T00:00:00Z' }, { full: true })).toEqual({ get: true, list: true });
  });
});
