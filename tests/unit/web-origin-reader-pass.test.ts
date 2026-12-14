import { describe, expect, it, vi } from 'vitest';
import {
  READER_PASS_ASN_HEADER,
  handle,
  readerPassOf,
  readerPassVerdict,
  withReaderNetwork,
  withReaderStart,
  recordPassSighting,
  bookOf,
} from '../../workers/web-origin/src/index';
import { readerStartKey, startTokenReady } from '@/lib/reader-pass';

const KEY = 'k'.repeat(64);

/** A Request carrying Cloudflare's `cf` object, as the Worker sees it. */
function cfRequest(url: string, init: RequestInit = {}, cf: Record<string, unknown> = {}): Request {
  const req = new Request(url, init);
  Object.defineProperty(req, 'cf', { value: cf });
  return req;
}

const PASS = `1136x0123456789abcdef.1796000000-${'A'.repeat(43)}`;

describe('web-origin: reader pass', () => {
  it('sets the ASN header from Cloudflare, overwriting a forged one', () => {
    const req = cfRequest('https://sourcelibrary.org/api/reader-pass', {
      method: 'POST',
      headers: { [READER_PASS_ASN_HEADER]: '99999' },
    }, { asn: 1136 });
    expect(withReaderNetwork(req).headers.get(READER_PASS_ASN_HEADER)).toBe('1136');
  });

  it('drops a forged header when Cloudflare gave no ASN', () => {
    const req = cfRequest('https://sourcelibrary.org/api/reader-pass', {
      method: 'POST',
      headers: { [READER_PASS_ASN_HEADER]: '99999' },
    });
    expect(withReaderNetwork(req).headers.get(READER_PASS_ASN_HEADER)).toBeNull();
  });

  it('passes /api/reader-pass to Vercel with the header and returns its answer untouched', async () => {
    const answer = new Response('{"has":true}', { headers: { 'set-cookie': 'sl_reader=x; Path=/' } });
    const fetchImpl = vi.fn(async (_r: Request) => answer);
    const req = cfRequest('https://sourcelibrary.org/api/reader-pass', { method: 'POST', body: '{}' }, { asn: 3320 });
    const res = await handle(req, {}, fetchImpl as never, null, null);
    expect(res).toBe(answer);
    expect(fetchImpl.mock.calls[0][0].headers.get(READER_PASS_ASN_HEADER)).toBe('3320');
  });

  it('reads the network and id of a well-formed cookie, nothing else', () => {
    expect(readerPassOf(`a=1; sl_reader=${PASS}; b=2`)).toMatchObject({ asn: '1136', id: '0123456789abcdef' });
    expect(readerPassOf(`sl_reader=${PASS}`)).toEqual({ asn: '1136', id: '0123456789abcdef', issued: PASS.split('.')[1].slice(0, 10) });
    expect(readerPassOf('sl_reader=present')).toBeNull();
    expect(readerPassOf(`xsl_reader=${PASS}`)).toBeNull();
    expect(readerPassOf(null)).toBeNull();
  });

  it('refuses a pass from another network on a page: clears it and sends the browser back', async () => {
    const fetchImpl = vi.fn(async () => new Response('page'));
    const url = 'https://sourcelibrary.org/book/abc/page/3';
    const req = cfRequest(url, { headers: { cookie: `sl_reader=${PASS}` } }, { asn: 16509 });
    expect(readerPassVerdict(req)).toBe('copied');
    const res = await handle(req, {}, fetchImpl as never, null, null);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(url);
    expect(res.headers.get('set-cookie')).toMatch(/^sl_reader=; Path=\/; Max-Age=0/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses a malformed sl_reader (any validly signed value passes the edge, so only the exact shape may)', async () => {
    const req = cfRequest('https://sourcelibrary.org/book/abc', { headers: { cookie: `sl_reader=start.1796000000-${'A'.repeat(43)}` } }, { asn: 1136 });
    expect(readerPassVerdict(req)).toBe('malformed');
    const res = await handle(req, {}, vi.fn() as never, null, null);
    expect(res.status).toBe(302);
    expect(res.headers.get('set-cookie')).toMatch(/sl_reader=; Path=\/; Max-Age=0/);
    expect(res.headers.get('set-cookie')).toMatch(/sl_reader_reset=1/);
  });

  it('records each sighting with its book and issue time, and a malformed cookie as id "-"', () => {
    const points: { blobs: string[] }[] = [];
    const env = { PASS_METRICS: { writeDataPoint: (p: { blobs: string[] }) => points.push(p) } } as never;
    recordPassSighting(cfRequest('https://sourcelibrary.org/es/book/de-mysteriis/page/4?x=1', { headers: { cookie: `sl_reader=${PASS}` } }, { asn: 1136, country: 'NL' }), env, 'ok');
    recordPassSighting(cfRequest('https://sourcelibrary.org/book/abc', { headers: { cookie: 'sl_reader=junk' } }, { asn: 16509 }), env, 'malformed');
    recordPassSighting(cfRequest('https://sourcelibrary.org/book/abc', {}, { asn: 1136 }), env, '');
    expect(points.map((p) => [p.blobs[0], p.blobs[1], p.blobs[4], p.blobs[5], p.blobs[6]])).toEqual([
      ['0123456789abcdef', '1136', 'ok', 'de-mysteriis', PASS.split('.')[1].slice(0, 10)],
      ['-', '16509', 'malformed', 'abc', ''],
    ]);
    expect(bookOf('https://sourcelibrary.org/search?q=book/x')).toBe('');
  });

  it('sees a pass sent under an encoded name, as the edge does, and refuses it (independent read, 2026-12-09)', async () => {
    const req = cfRequest('https://sourcelibrary.org/book/abc', { headers: { cookie: `a=1; sl%5Freader=${PASS}` } }, { asn: 1136 });
    expect(readerPassVerdict(req)).toBe('malformed');
    const res = await handle(req, {}, vi.fn() as never, null, null);
    expect(res.status).toBe(302);
    expect(res.headers.get('set-cookie')).toMatch(/sl%5Freader=; Path=\/; Max-Age=0/);
    const twice = cfRequest('https://sourcelibrary.org/book/abc', { headers: { cookie: `sl_reader=${PASS}; sl_reader=${PASS}` } }, { asn: 1136 });
    expect(readerPassVerdict(twice)).toBe('malformed');
  });

  it('answers 403, not another redirect, when a refused cookie is still there after the reset', async () => {
    const req = cfRequest('https://sourcelibrary.org/book/abc', { headers: { cookie: `sl_reader=junk; sl_reader_reset=1` } }, { asn: 1136 });
    const res = await handle(req, {}, vi.fn() as never, null, null);
    expect(res.status).toBe(403);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('set-cookie')).toMatch(/Domain=sourcelibrary\.org/);
  });

  it('starts the clock only on a desktop book page that came back as HTML, with a token the app accepts', async () => {
    const env = { READER_START_KEY: readerStartKey(KEY) };
    const desktop = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    const page = () => new Response('<html></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
    const req = (headers: Record<string, string>, path = '/book/abc/page/3', cf: Record<string, unknown> = { asn: 1136 }) =>
      cfRequest(`https://sourcelibrary.org${path}`, { headers: { 'user-agent': desktop, ...headers } }, cf);

    const out = await withReaderStart(req({}), page(), env, 1_796_000_000);
    const set = out.headers.get('set-cookie') ?? '';
    const token = /sl_reader_start=([^;]+)/.exec(set)?.[1];
    expect(token).toBeTruthy();
    expect(set).toMatch(/HttpOnly/);
    expect(startTokenReady(env.READER_START_KEY, token, 1_796_000_000 + 120, '1136')).toBe(true);

    const none = async (r: Request, res = page()) => (await withReaderStart(r, res, env)).headers.get('set-cookie');
    expect(await none(req({ 'user-agent': 'Mozilla/5.0 (iPhone) Mobile Safari' }))).toBeNull();
    expect(await none(req({ cookie: `sl_reader=${PASS}` }))).toBeNull();
    expect(await none(req({ cookie: 'sl_reader_start=x' }))).toBeNull();
    expect(await none(req({ cookie: 'authjs.session-token=anything' }))).toBeNull();
    // the door check matches this name as a substring anywhere in the header; so must the clock
    expect(await none(req({ cookie: 'x=authjs.session-token' }))).toBeNull();
    expect(await none(req({ cookie: `sl%5Freader=${PASS}` }))).toBeNull();
    expect(await none(req({ rsc: '1' }))).toBeNull();
    expect(await none(req({}, '/search'))).toBeNull();
    expect(await none(req({}, '/book/abc', {}))).toBeNull();
    expect(await none(req({}), new Response('{}', { headers: { 'content-type': 'application/json' } }))).toBeNull();
    expect((await withReaderStart(req({}), page(), {})).headers.get('set-cookie')).toBeNull();
    expect(await none(req({}, '/es/book/abc'))).toMatch(/sl_reader_start=/);
  });

  it('lets a pass through on its own network, and when Cloudflare gives no ASN', () => {
    const home = cfRequest('https://sourcelibrary.org/book/abc', { headers: { cookie: `sl_reader=${PASS}` } }, { asn: 1136 });
    expect(readerPassVerdict(home)).toBe('ok');
    const unknown = cfRequest('https://sourcelibrary.org/book/abc', { headers: { cookie: `sl_reader=${PASS}` } });
    expect(readerPassVerdict(unknown)).toBe('ok');
    const none = cfRequest('https://sourcelibrary.org/book/abc', {}, { asn: 1136 });
    expect(readerPassVerdict(none)).toBe('');
  });
});
