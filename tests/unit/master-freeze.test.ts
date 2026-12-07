import { describe, it, expect, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import { PutObjectCommand, CopyObjectCommand, HeadObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { masterBookId, isMasterKey, frozenKeyFor, installMasterGuard, freezeLog } from '../../scripts/lib/master-freeze.mjs';

const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const err = (code: number, name: string) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: code } });

// An in-memory bucket that honours If-Match / If-None-Match the way R2 does (measured 2026-11-21: 412 on both).
class FakeR2 {
  store = new Map<string, { body: Buffer; etag: string; meta?: Record<string, string> }>();
  failPrefix: string | null = null;
  beforePut: ((key: string) => void) | null = null;
  calls: string[] = [];
  config: { endpoint: () => Promise<{ hostname: string }> };
  constructor(host = 'acct.r2.cloudflarestorage.com') { this.config = { endpoint: async () => ({ hostname: host }) }; }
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
      if (i.IfMatch && i.IfMatch !== cur.etag) throw err(412, 'PreconditionFailed');
      return { Body: { transformToByteArray: async () => new Uint8Array(cur.body) }, ETag: cur.etag };
    }
    if (cmd instanceof PutObjectCommand || cmd instanceof CopyObjectCommand) {
      this.calls.push(`PUT ${i.Key}`);
      this.beforePut?.(i.Key);
      if (this.failPrefix && String(i.Key).startsWith(this.failPrefix)) throw err(500, 'InternalError');
      const now = this.store.get(i.Key);
      if (i.IfNoneMatch === '*' && now) throw err(412, 'PreconditionFailed');
      if (i.IfMatch && (!now || now.etag !== i.IfMatch)) throw err(412, 'PreconditionFailed');
      const body = cmd instanceof CopyObjectCommand ? this.store.get(String(i.CopySource).split('/').slice(1).join('/'))!.body : Buffer.from(i.Body);
      const etag = `"${md5(body)}"`;
      this.store.set(i.Key, { body, etag, meta: i.Metadata });
      return { ETag: etag };
    }
    throw new Error('unexpected command');
  }
}
installMasterGuard(FakeR2 as never);

const B = 'b', BOOK = '6a4d624d90e0adc9f14b2eb9', K = `pages/${BOOK}/0007-full.jpg`;
const put = (c: FakeR2, key: string, body: string) => c.send(new PutObjectCommand({ Bucket: B, Key: key, Body: Buffer.from(body) }));
const frozen = (c: FakeR2) => [...c.store.keys()].filter((k) => k.startsWith('frozen/'));

describe('master-freeze: which keys are masters (v2#4406)', () => {
  it('names the three master shapes and nothing else', () => {
    expect(masterBookId(`archived/${BOOK}/12.jpg`)).toBe(BOOK);
    expect(masterBookId(`archived/${BOOK}-0012.jpg`)).toBe(BOOK);
    expect(masterBookId(`pages/${BOOK}/0012-full.jpg`)).toBe(BOOK);
    expect(masterBookId(`/pages/${BOOK}/0012-full.jpg`)).toBe(BOOK);
    for (const k of [`pages/${BOOK}/0012.jpg`, `pages/${BOOK}/0012-thumb.jpg`, `pages/${BOOK}/0012-marked.jpg`,
      `archived/${BOOK}/12-thumb.jpg`, `frozen/${BOOK}/${sha('x')}.jpg`, `gallery/${BOOK}/a-full.jpg`,
      'archived/undefined/31.jpg', `archived/${BOOK}/12.json`]) {
      expect(isMasterKey(k), k).toBe(false);
    }
  });
  it('frozen keys are content-named and carry the book id', () => {
    expect(frozenKeyFor(`archived/${BOOK}/12.JPG`, sha('x'))).toBe(`frozen/${BOOK}/${sha('x')}.jpg`);
    expect(() => frozenKeyFor(`pages/${BOOK}/0012.jpg`, sha('x'))).toThrow(/not a master/);
    expect(() => frozenKeyFor(K, 'abc')).toThrow(/sha256/);
  });
});

describe('master-freeze: a write to a master keeps the old bytes or is refused', () => {
  let c: FakeR2;
  const logs: string[] = [];
  beforeEach(() => { c = new FakeR2(); logs.length = 0; freezeLog.write = (l: string) => { logs.push(l); }; });

  it('a write to an empty key freezes nothing and goes out If-None-Match', async () => {
    await put(c, K, 'one');
    expect(c.store.get(K)!.body.toString()).toBe('one');
    expect(frozen(c)).toEqual([]);
  });

  it('rewriting identical bytes freezes nothing', async () => {
    await put(c, K, 'one');
    await put(c, K, 'one');
    expect(frozen(c)).toEqual([]);
    // (the folder's moved-masters record, #1637, is the only read: no GET of the master itself)
    expect(c.calls.filter((x) => x.startsWith('GET') && !x.startsWith('GET moved-masters/'))).toEqual([]);
  });

  it('an overwrite keeps the old bytes under frozen/<book>/<sha256>, with the original key recorded', async () => {
    await put(c, K, 'one');
    await put(c, K, 'two');
    const fk = `frozen/${BOOK}/${sha('one')}.jpg`;
    expect(frozen(c)).toEqual([fk]);
    expect(c.store.get(fk)!.body.toString()).toBe('one');
    expect(c.store.get(fk)!.meta!['original-key']).toBe(K);
    expect(c.store.get(K)!.body.toString()).toBe('two');
    expect(logs.join('\n')).toMatch(/kept pages\/.*0007-full\.jpg → frozen\//);
    await put(c, K, 'three');
    await put(c, K, 'one'); // back to bytes already frozen: no second copy of them
    expect(frozen(c).sort()).toEqual([fk, `frozen/${BOOK}/${sha('two')}.jpg`, `frozen/${BOOK}/${sha('three')}.jpg`].sort());
  });

  it('REFUSES the overwrite when the old bytes cannot be kept, and the master is unchanged', async () => {
    await put(c, K, 'one');
    c.failPrefix = 'frozen/';
    await expect(put(c, K, 'two')).rejects.toThrow(/refusing to overwrite master/);
    expect(c.store.get(K)!.body.toString()).toBe('one');
  });

  it('a writer that changes the master between our freeze and our write cannot slip past: the new bytes are frozen too', async () => {
    await put(c, K, 'one');
    let raced = false;
    c.beforePut = (key) => {
      if (key === K && !raced) { raced = true; c.store.set(K, { body: Buffer.from('rival'), etag: `"${md5(Buffer.from('rival'))}"` }); }
    };
    await put(c, K, 'two');
    expect(c.store.get(K)!.body.toString()).toBe('two');
    expect(frozen(c).sort()).toEqual([`frozen/${BOOK}/${sha('one')}.jpg`, `frozen/${BOOK}/${sha('rival')}.jpg`].sort());
  });

  it('a streamed body that loses the race is refused, not re-sent empty, and the rival bytes stay', async () => {
    await put(c, K, 'one');
    c.beforePut = (key) => { if (key === K) c.store.set(K, { body: Buffer.from('rival'), etag: `"${md5(Buffer.from('rival'))}"` }); };
    const stream = { async *[Symbol.asyncIterator]() { yield Buffer.from('two'); } };
    await expect(c.send(new PutObjectCommand({ Bucket: B, Key: K, Body: stream as never }))).rejects.toThrow(/cannot be sent twice/);
    expect(c.store.get(K)!.body.toString()).toBe('rival');
    expect(frozen(c)).toEqual([`frozen/${BOOK}/${sha('one')}.jpg`]);
  });

  it('a copy onto a master freezes the master first', async () => {
    await put(c, K, 'one');
    await put(c, `pages/${BOOK}/0007.jpg`, 'display');
    await c.send(new CopyObjectCommand({ Bucket: B, Key: K, CopySource: `${B}/pages/${BOOK}/0007.jpg` }));
    expect(c.store.get(K)!.body.toString()).toBe('display');
    expect(frozen(c)).toEqual([`frozen/${BOOK}/${sha('one')}.jpg`]);
  });

  it('non-master keys and non-R2 endpoints pass straight through', async () => {
    await put(c, `pages/${BOOK}/0007.jpg`, 'a');
    await put(c, `pages/${BOOK}/0007.jpg`, 'b');
    expect(frozen(c)).toEqual([]);
    const other = new FakeR2('s3.fr-par.scw.cloud');
    await put(other, K, 'one');
    await put(other, K, 'two');
    expect(frozen(other)).toEqual([]);
    expect(other.calls).toEqual([`PUT ${K}`, `PUT ${K}`]);
  });
});
