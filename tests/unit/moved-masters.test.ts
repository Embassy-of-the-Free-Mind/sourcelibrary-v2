import { describe, it, expect, beforeEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { PutObjectCommand, CopyObjectCommand, HeadObjectCommand, GetObjectCommand, CreateMultipartUploadCommand } from '@aws-sdk/client-s3';
import {
  unitOfKey, markerKeyFor, unitOfMarkerKey, validateMovedRecord, readMovedRecord, writeMovedRecord,
  movedRecordCache, MovedRecordCache, isMovedMaster, NEGATIVE_TTL_MS, MOVE_SETTLE_MS, STORES,
} from '../../scripts/lib/moved-masters.mjs';
import { installMasterGuard, freezeExisting, freezeLog } from '../../scripts/lib/master-freeze.mjs';

const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex');
const err = (code: number, name: string) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: code } });

// The same in-memory R2 as master-freeze.test.ts (If-Match / If-None-Match honoured), plus multipart create.
class FakeR2 {
  store = new Map<string, { body: Buffer; etag: string }>();
  calls: string[] = [];
  config = { endpoint: async () => ({ hostname: 'acct.r2.cloudflarestorage.com' }) };
  async send(cmd: { input: Record<string, unknown> }) {
    const i = cmd.input as Record<string, any>;
    const cur = this.store.get(i.Key);
    if (cmd instanceof HeadObjectCommand) {
      this.calls.push(`HEAD ${i.Key}`);
      if (!cur) throw err(404, 'NotFound');
      return { ETag: cur.etag, ContentLength: cur.body.length, ContentType: 'image/jpeg' };
    }
    if (cmd instanceof GetObjectCommand) {
      this.calls.push(`GET ${i.Key}`);
      if (!cur) throw err(404, 'NoSuchKey');
      return { Body: { transformToByteArray: async () => new Uint8Array(cur.body) }, ETag: cur.etag };
    }
    if (cmd instanceof PutObjectCommand || cmd instanceof CopyObjectCommand || cmd instanceof CreateMultipartUploadCommand) {
      this.calls.push(`PUT ${i.Key}`);
      if (i.IfNoneMatch === '*' && cur) throw err(412, 'PreconditionFailed');
      if (i.IfMatch && (!cur || cur.etag !== i.IfMatch)) throw err(412, 'PreconditionFailed');
      const body = Buffer.from(i.Body ?? '');
      this.store.set(i.Key, { body, etag: `"${md5(body)}"` });
      return { ETag: `"${md5(body)}"` };
    }
    throw new Error('unexpected command');
  }
}
installMasterGuard(FakeR2 as never);

const B = 'b', BOOK = '6a4d624d90e0adc9f14b2eb9', OTHER = '6a4d624d90e0adc9f14b2eba';
const FP = 'a'.repeat(64);
const record = (unit: string, over: Record<string, unknown> = {}) => ({
  unit, fingerprint: FP, objects: 3, bytes: 1234, moved_at: '2027-01-01T00:00:00Z', tool: 'delete-r2-masters (test)',
  stores: { 'sl-masters-1': { fingerprint: FP, verified_at: '2026-12-20T00:00:00Z' } },
  ...over,
});
/** Put a marker straight into the fake store, as the delete tool would (bypassing the writer's checks on purpose). */
const plant = (c: FakeR2, unit: string, body: unknown = record(unit)) =>
  c.store.set(markerKeyFor(unit), { body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)), etag: '"m"' });
const put = (c: FakeR2, key: string, body: string) => c.send(new PutObjectCommand({ Bucket: B, Key: key, Body: Buffer.from(body) }));
const send = (c: FakeR2) => (cmd: never) => FakeR2.prototype.send.call(c, cmd);

describe('moved-masters: units and marker keys', () => {
  it('a key belongs to its book folder, the unit the copy ledgers use', () => {
    expect(unitOfKey(`archived/${BOOK}/7.jpg`)).toBe(`archived/${BOOK}/`);
    expect(unitOfKey(`/archive/${BOOK}/sub/0001.jp2`)).toBe(`archive/${BOOK}/`);
    // pages/ is not movable (#1665): display keys stay on R2 and no route serves a moved pages/ key.
    expect(unitOfKey(`pages/${BOOK}/0007-full.jpg`)).toBeNull();
    for (const k of [`archived/${BOOK}-0007.jpg`, `gallery/${BOOK}/a.jpg`, 'archived/undefined/31.jpg', `archived/${BOOK}/`, 'archived/', 42]) {
      expect(unitOfKey(k as string), String(k)).toBeNull();
    }
  });
  it('marker keys round-trip and refuse anything that is not a folder', () => {
    expect(markerKeyFor(`archived/${BOOK}/`)).toBe(`moved-masters/archived/${BOOK}.json`);
    expect(unitOfMarkerKey(`moved-masters/archive/${BOOK}.json`)).toBe(`archive/${BOOK}/`);
    expect(unitOfMarkerKey(`moved-masters/gallery/${BOOK}.json`)).toBeNull();
    expect(() => markerKeyFor(`archived/${BOOK}`)).toThrow(/not a book folder/);
    expect(() => markerKeyFor('archived/undefined/')).toThrow(/not a book folder/);
    // The writer refuses a pages/ unit, and a pages/ marker maps to no folder (#1665).
    expect(() => markerKeyFor(`pages/${BOOK}/`)).toThrow(/not a book folder/);
    expect(unitOfMarkerKey(`moved-masters/pages/${BOOK}.json`)).toBeNull();
  });
});

describe('moved-masters: a record names the Storage Box(es) that hold it, at the same fingerprint (#1832)', () => {
  const U = `archived/${BOOK}/`;
  const at = '2026-12-20T00:00:00Z';
  it('the stores are the two Storage Boxes; e2 is not one (cancelled, #1832)', () => {
    expect(STORES).toEqual(['sl-masters-1', 'sl-masters-2']);
  });
  it('accepts a record held on either box, or on both', () => {
    expect(validateMovedRecord(record(U))).toBeTruthy();
    expect(validateMovedRecord(record(U, { stores: { 'sl-masters-2': { fingerprint: FP, verified_at: at } } }))).toBeTruthy();
    expect(validateMovedRecord(record(U, { stores: { 'sl-masters-1': { fingerprint: FP, verified_at: at }, 'sl-masters-2': { fingerprint: FP, verified_at: at } } }))).toBeTruthy();
  });
  it('refuses a record naming no store, e2, an unknown store, or a store that verified other bytes', () => {
    expect(() => validateMovedRecord(record(U, { stores: {} }))).toThrow(/names no store/);
    expect(() => validateMovedRecord(record(U, { stores: undefined }))).toThrow(/stores is missing/);
    expect(() => validateMovedRecord(record(U, { stores: { e2: { fingerprint: FP, verified_at: at } } }))).toThrow(/unknown store e2/);
    // e2 next to a box is refused too: a marker may only name stores a reader can ask.
    expect(() => validateMovedRecord(record(U, { stores: { 'sl-masters-1': { fingerprint: FP, verified_at: at }, e2: { fingerprint: FP, verified_at: at } } }))).toThrow(/unknown store e2/);
    expect(() => validateMovedRecord(record(U, { stores: { 'sl-masters-3': { fingerprint: FP, verified_at: at } } }))).toThrow(/unknown store sl-masters-3/);
    const drift = record(U); (drift.stores as any)['sl-masters-1'].fingerprint = 'b'.repeat(64);
    expect(() => validateMovedRecord(drift)).toThrow(/store sl-masters-1 verified fingerprint/);
    expect(() => validateMovedRecord(record(U, { stores: { 'sl-masters-1': { fingerprint: FP } } }))).toThrow(/no verified_at/);
    expect(() => validateMovedRecord(record(U), { r2Fingerprint: 'c'.repeat(64) })).toThrow(/R2 now lists/);
    expect(() => validateMovedRecord(record(U, { objects: 0 }))).toThrow(/objects/);
  });
});

describe('master-freeze refuses a write into a moved folder (#1637)', () => {
  let c: FakeR2;
  beforeEach(() => { c = new FakeR2(); movedRecordCache.clear(); freezeLog.write = () => {}; });

  it('a moved master key that R2 no longer holds is "moved", not "empty": the write is refused and nothing is created', async () => {
    plant(c, `archived/${BOOK}/`);
    // The exact key adjust-images rewrites (src/app/api/books/[id]/adjust-images/route.ts).
    const K = `archived/${BOOK}/7.jpg`;
    const e = await put(c, K, 'adjusted').catch((x) => x);
    expect(isMovedMaster(e)).toBe(true);
    expect(e.message).toMatch(/refusing to write .*7\.jpg.*left R2.*held in sl-masters-1 \(marker/);
    expect(c.store.has(K)).toBe(false);
    expect(c.calls.filter((x) => x.startsWith('PUT'))).toEqual([]);
    expect(await freezeExisting(send(c), B, K)).toMatchObject({ state: 'moved' });
  });

  it('a write with If-None-Match (a fresh archive) is refused too: it is how a deleted master would be re-created', async () => {
    plant(c, `archived/${BOOK}/`);
    const K = `archived/${BOOK}/7.jpg`;
    await expect(c.send(new PutObjectCommand({ Bucket: B, Key: K, Body: Buffer.from('x'), IfNoneMatch: '*' }))).rejects.toThrow(/refusing to write/);
    expect(c.store.has(K)).toBe(false);
  });

  it('a master still in R2 inside a moved folder (delete in progress) is not overwritten', async () => {
    const K = `archived/${BOOK}/7.jpg`;
    await put(c, K, 'original');
    movedRecordCache.clear();
    plant(c, `archived/${BOOK}/`);
    await expect(put(c, K, 'new')).rejects.toThrow(/refusing to write/);
    expect(c.store.get(K)!.body.toString()).toBe('original');
  });

  it('BPH archive/ JP2 keys and multipart uploads are covered', async () => {
    plant(c, `archive/${BOOK}/`);
    await expect(put(c, `archive/${BOOK}/0001.jp2`, 'jp2')).rejects.toThrow(/refusing to write/);
    plant(c, `archived/${BOOK}/`);
    await expect(c.send(new CreateMultipartUploadCommand({ Bucket: B, Key: `archived/${BOOK}/9.jpg` }))).rejects.toThrow(/refusing to write/);
  });

  it('CONTROL: a folder never moved writes exactly as before (empty key If-None-Match, overwrite frozen, archive/ passes)', async () => {
    plant(c, `archived/${OTHER}/`); // a neighbour's marker must not leak onto this book
    const K = `archived/${BOOK}/7.jpg`;
    await put(c, K, 'one');
    await put(c, K, 'two');
    expect(c.store.get(K)!.body.toString()).toBe('two');
    expect([...c.store.keys()].filter((k) => k.startsWith('frozen/'))).toHaveLength(1);
    await put(c, `archive/${BOOK}/0001.jp2`, 'jp2');
    expect(c.store.get(`archive/${BOOK}/0001.jp2`)!.body.toString()).toBe('jp2');
    // Display keys are not consulted at all.
    const before = c.calls.length;
    await put(c, `pages/${BOOK}/0007.jpg`, 'display');
    expect(c.calls.slice(before)).toEqual([`PUT pages/${BOOK}/0007.jpg`]);
  });

  it('a pages/ master write never consults the record: pages/ is not movable (#1665)', async () => {
    const before = c.calls.length;
    await put(c, `pages/${BOOK}/0007-full.jpg`, 'full');
    expect(c.calls.slice(before).filter((x) => x.includes('moved-masters/'))).toEqual([]);
    expect(c.store.get(`pages/${BOOK}/0007-full.jpg`)!.body.toString()).toBe('full');
  });

  it('the record is read once per folder per process, not once per write', async () => {
    for (let n = 1; n <= 5; n++) await put(c, `archived/${BOOK}/${n}.jpg`, `p${n}`);
    expect(c.calls.filter((x) => x.startsWith('GET moved-masters/'))).toEqual([`GET moved-masters/archived/${BOOK}.json`]);
  });

  it('a damaged marker stops the write rather than letting it in', async () => {
    plant(c, `archived/${BOOK}/`, '{not json');
    await expect(put(c, `archived/${BOOK}/7.jpg`, 'x')).rejects.toThrow(/not JSON/);
    movedRecordCache.clear();
    plant(c, `archived/${BOOK}/`, record(`archived/${OTHER}/`));
    await expect(put(c, `archived/${BOOK}/7.jpg`, 'x')).rejects.toThrow(/names unit/);
    expect(c.store.has(`archived/${BOOK}/7.jpg`)).toBe(false);
  });
});

describe('moved-masters: the cache and the writer', () => {
  it('"not moved" expires after NEGATIVE_TTL_MS, and the delete tool waits longer than that', async () => {
    let t = 0;
    const cache = new MovedRecordCache({ now: () => t });
    const c = new FakeR2();
    const U = `archived/${BOOK}/`;
    expect(await readMovedRecord(send(c), B, U, { cache })).toBeNull();
    plant(c, U);
    t = NEGATIVE_TTL_MS - 1;
    expect(await readMovedRecord(send(c), B, U, { cache })).toBeNull();
    t = NEGATIVE_TTL_MS + 1;
    expect(await readMovedRecord(send(c), B, U, { cache })).toMatchObject({ unit: U });
    expect(MOVE_SETTLE_MS).toBeGreaterThan(NEGATIVE_TTL_MS);
  });

  it('writeMovedRecord validates against R2\'s fingerprint now, never replaces a marker, and reads it back', async () => {
    const c = new FakeR2();
    const U = `archived/${BOOK}/`;
    await expect(writeMovedRecord(send(c), B, record(U), { r2Fingerprint: 'c'.repeat(64) })).rejects.toThrow(/R2 now lists/);
    expect(c.store.size).toBe(0);
    expect(await writeMovedRecord(send(c), B, record(U), { r2Fingerprint: FP })).toBe(markerKeyFor(U));
    await expect(writeMovedRecord(send(c), B, record(U), { r2Fingerprint: FP })).rejects.toThrow(/PreconditionFailed/);
  });

  it('nothing but the delete tool may write the record: no other file outside moved-masters.mjs calls writeMovedRecord', () => {
    // --untracked so a new file is caught before it is committed; exit 1 is "no match".
    const r = spawnSync('git', ['grep', '-l', '--untracked', 'writeMovedRecord', '--', 'scripts', 'src', 'workers'], { encoding: 'utf8' });
    expect(r.status === 0 || r.status === 1).toBe(true);
    const hits = r.stdout
      .split('\n').filter(Boolean).filter((f) => f !== 'scripts/lib/moved-masters.mjs');
    // The delete tool is the one writer (#1976; its first batch waits on Derek's yes on #1613).
    expect(hits).toEqual(['scripts/maintenance/r2-delete-moved-masters.mjs']);
  });
});
