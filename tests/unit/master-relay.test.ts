/**
 * master-relay (#1613 step 3): the Storage Box leg of the archived-fallback Worker. It answers only the relay key,
 * only master keys, never asks R2 again, says 404 only when every store answered "absent", and 503 otherwise.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { COLD_KEY_HEADER, createRelay, keyOfPath, parseRange, wasUnsure } from '../../scripts/workers/master-relay.mjs';
import { COLD_KEY_HEADER as WORKER_HEADER } from '../../workers/archived-fallback/src/index';

const KEY = 'k'.repeat(40);
const BYTES = Buffer.from('MASTERBYTES0123456789');
const MD5 = crypto.createHash('md5').update(BYTES).digest('hex');

class Unreadable extends Error {
  code = 'MASTER_UNREADABLE';
  constructor(public tried: { store: string; outcome: string }[], public moved: unknown = null) { super('unreadable'); }
}
const isMasterUnreadable = (e: { code?: string }) => e?.code === 'MASTER_UNREADABLE';

let server: http.Server | null = null;
afterEach(() => { server?.close(); server = null; });

async function start(readMaster: (key: string, opts: Record<string, unknown>) => Promise<unknown>, maxWaiting = 16) {
  const relay = createRelay({ key: KEY, readMaster, isMasterUnreadable, maxWaiting, controlStores: CONTROL });
  server = http.createServer((req, res) => void relay(req, res));
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  return (path: string, init: RequestInit = {}, key: string | null = KEY) =>
    fetch(`${base}${path}`, { ...init, headers: { ...(key ? { [COLD_KEY_HEADER]: key } : {}), ...(init.headers as object) } });
}

const CONTROL = { box: { name: 'sl-masters-1 (control)' } };
const hit = async () => ({ bytes: BYTES, store: 'sl-masters-2', contentType: 'image/jpeg' });

describe('master-relay', () => {
  it('uses the header name the Worker sends', () => {
    expect(COLD_KEY_HEADER).toBe(WORKER_HEADER);
  });

  it('serves a master with its md5 ETag and the box it came from, without asking R2 again', async () => {
    const asked: [string, Record<string, unknown>][] = [];
    const get = await start(async (k, o) => { asked.push([k, o]); return hit(); });
    const res = await get('/master/archived/abc/4.jpg');
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(BYTES)).toBe(true);
    expect(res.headers.get('etag')).toBe(`"${MD5}"`);
    expect(res.headers.get('x-sl-box')).toBe('sl-masters-2');
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(asked).toEqual([['archived/abc/4.jpg', { skipR2: 'absent (404 at the archived-fallback Worker)' }]]);
  });

  it('refuses a missing or wrong key, and a non-master key, before any read', async () => {
    let reads = 0;
    const get = await start(async () => { reads++; return hit(); });
    expect((await get('/master/archived/abc/4.jpg', {}, null)).status).toBe(403);
    expect((await get('/master/archived/abc/4.jpg', {}, `${KEY}x`)).status).toBe(403);
    expect((await get('/master/pages/abc/0004.jpg')).status).toBe(400); // a display image is not a master
    expect((await get('/master/archived/abc/../../etc/passwd')).status).toBe(400);
    expect((await get('/master/archived/abc/4.jpg', { method: 'POST' })).status).toBe(405);
    expect(reads).toBe(0);
  });

  it('404 only when every store answered absent; 503 when one could not answer', async () => {
    const absent = await start(async () => { throw new Unreadable([{ store: 'r2', outcome: 'absent (404)' }, { store: 'sl-masters-1', outcome: 'absent' }]); });
    expect((await absent('/master/archived/abc/4.jpg')).status).toBe(404);
    server!.close();
    const errored = await start(async () => { throw new Unreadable([{ store: 'sl-masters-1', outcome: 'error: ssh exit 255' }]); });
    expect((await errored('/master/archived/abc/4.jpg')).status).toBe(503);
    server!.close();
    const marker = await start(async () => { throw new Unreadable([], { error: 'bad json' }); });
    expect((await marker('/master/archived/abc/4.jpg')).status).toBe(503);
    server!.close();
    const thrown = await start(async () => { throw new Error('boom'); });
    expect((await thrown('/master/archived/abc/4.jpg')).status).toBe(503);
  });

  it('answers one range, 416 past the end, and 304 for its own ETag', async () => {
    const get = await start(hit);
    const r = await get('/master/archived/abc/4.jpg', { headers: { range: 'bytes=0-5' } });
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe(`bytes 0-5/${BYTES.length}`);
    expect(await r.text()).toBe('MASTER');
    expect((await get('/master/archived/abc/4.jpg', { headers: { range: 'bytes=999-' } })).status).toBe(416);
    expect((await get('/master/archived/abc/4.jpg', { headers: { 'if-none-match': `"${MD5}"` } })).status).toBe(304);
  });

  it('reads control keys from the boxes\' control folder without a marker, and only those', async () => {
    const asked: Record<string, unknown>[] = [];
    const get = await start(async (_k, o) => { asked.push(o); return hit(); });
    await get('/master/archived/_e2-control/ctl-1637.jpg');
    await get('/master/archived/abc/4.jpg');
    expect(asked[0]).toMatchObject({ allStores: true, stores: CONTROL });
    expect(asked[1].stores).toBeUndefined();
    expect(asked[1].allStores).toBeUndefined();
  });

  it('turns callers away with 503 past MASTER_RELAY_MAX_WAITING', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const get = await start(async () => { await gate; return hit(); }, 1);
    const first = get('/master/archived/abc/4.jpg');
    await new Promise((r) => setTimeout(r, 30));
    expect((await get('/master/archived/abc/5.jpg')).status).toBe(503);
    release();
    expect((await first).status).toBe(200);
  });

  it('refuses to start without a long key', () => {
    expect(() => createRelay({ key: 'short', readMaster: hit, isMasterUnreadable })).toThrow(/MASTER_RELAY_KEY/);
  });

  it('parses paths and ranges', () => {
    expect(keyOfPath('/master/archived/a%20b/1.jpg')).toBe('archived/a b/1.jpg');
    expect(keyOfPath('/master/pages/b/0004-full.jpg')).toBe('pages/b/0004-full.jpg');
    expect(keyOfPath('/other/archived/a/1.jpg')).toBeNull();
    expect(parseRange('bytes=-4', 10)).toEqual({ start: 6, end: 9 });
    expect(parseRange('bytes=0-1,4-5', 10)).toBeNull();
    expect(parseRange('bytes=10-', 10)).toBe('bad');
    expect(wasUnsure({ tried: [{ store: 'x', outcome: 'absent' }] })).toBe(false);
  });
});
