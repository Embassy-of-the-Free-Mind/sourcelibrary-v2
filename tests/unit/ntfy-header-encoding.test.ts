/**
 * An alarm title must survive the trip as an HTTP header (v3 #1048).
 *
 * PRIOR ART: tests/unit/ntfy-topic-locked.test.ts and ntfy-morning-digest.test.ts — they test
 * what a page says and when; neither builds the request, so neither saw that it could not be sent.
 *
 * On 2026-11-25 the stop detector for the move off Vercel logged "ntfy failed: Cannot convert
 * argument to a ByteString because the character at index 24 has a value of 8212": its title,
 * "web-origin: went silent — no reader reached a box", holds a long dash, and fetch() refuses a
 * header character above 255. All five of that detector's titles hold one, so its real alarm
 * ("boxes failing readers") could not have reached the phone either.
 *
 * The check is the real one: `new Headers()` is what fetch() runs, and it throws on such a title.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error — plain .mjs lib, no types
import { headerSafe, ntfyFetch, ntfyPost, safeHeaders } from '../../scripts/lib/ntfy-send.mjs';
import { headerSafe as headerSafeWeb, ntfyFetch as ntfyFetchWeb } from '../../src/lib/ntfy';

const SILENT = 'web-origin: went silent — no reader reached a box';
/** What ntfy does with a header: decode an RFC 2047 word, else take it as it is. */
const asNtfyReadsIt = (value: string) => {
  const m = value.match(/^=\?UTF-8\?B\?(.+)\?=$/);
  return m ? Buffer.from(m[1], 'base64').toString('utf8') : value;
};

afterEach(() => vi.unstubAllGlobals());

describe('the failure itself', () => {
  it('fetch refuses the title as written', () => {
    expect(() => new Headers({ Title: SILENT })).toThrow(/ByteString/);
  });
});

describe('headerSafe', () => {
  it('makes that title a header fetch accepts, and ntfy reads the same words back', () => {
    const sent = headerSafe(SILENT);
    expect(() => new Headers({ Title: sent })).not.toThrow();
    expect(asNtfyReadsIt(sent)).toBe(SILENT);
  });

  it('leaves a plain title exactly as it was', () => {
    expect(headerSafe('Crawler reading the library: 3 new')).toBe('Crawler reading the library: 3 new');
    expect(headerSafe('')).toBe('');
  });

  it('also encodes 128 to 255, which fetch would send as one broken byte', () => {
    const sent = headerSafe('Agrippa, De occulta philosophia: é');
    expect(sent).toMatch(/^=\?UTF-8\?B\?/);
    expect(asNtfyReadsIt(sent)).toBe('Agrippa, De occulta philosophia: é');
  });

  it('carries a title in another script', () => {
    const title = 'OCR stalled: Περὶ ψυχῆς · كتاب الشفاء · 抱朴子';
    const sent = headerSafe(title);
    expect(() => new Headers({ Title: sent })).not.toThrow();
    expect(asNtfyReadsIt(sent)).toBe(title);
  });

  it('safeHeaders does every value and keeps the names', () => {
    expect(safeHeaders({ Title: SILENT, Priority: 'high', Tags: 'spider' })).toEqual({ Title: headerSafe(SILENT), Priority: 'high', Tags: 'spider' });
    expect(safeHeaders()).toEqual({});
  });

  it('the web twin encodes the same way', () => {
    for (const t of [SILENT, 'plain', 'é', '抱朴子']) expect(headerSafeWeb(t)).toBe(headerSafe(t));
  });
});

describe('the senders', () => {
  const capture = () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response('{}'); };
    return { calls, fetchImpl };
  };

  it('ntfyPost sends a title with a long dash instead of throwing', async () => {
    const { calls, fetchImpl } = capture();
    await ntfyPost('https://ntfy.example/t', { headers: { Title: SILENT, Priority: 'urgent' }, body: 'x' }, { fetchImpl, logPath: '/dev/null' });
    const headers = new Headers(calls[0].init.headers);
    expect(asNtfyReadsIt(headers.get('Title')!)).toBe(SILENT);
    expect(headers.get('Priority')).toBe('urgent');
  });

  it('ntfyFetch does the same for callers that skip the tagging', async () => {
    const { calls, fetchImpl } = capture();
    await ntfyFetch('https://ntfy.example/t', { method: 'POST', headers: { Title: SILENT } }, { fetchImpl });
    expect(asNtfyReadsIt(new Headers(calls[0].init.headers).get('Title')!)).toBe(SILENT);
  });

  it('the web sender does the same', async () => {
    const calls: RequestInit[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => { calls.push(init); return new Response('{}'); });
    vi.stubEnv('NTFY_URL', 'http://127.0.0.1:9/fake-topic'); // no built-in topic since #1793
    await ntfyFetchWeb({ headers: { Title: SILENT }, body: 'x' });
    vi.unstubAllEnvs();
    expect(asNtfyReadsIt(new Headers(calls[0].headers).get('Title')!)).toBe(SILENT);
  });

  it('the web sender without NTFY_URL rejects and logs, and fetches nothing (#1793)', async () => {
    const calls: RequestInit[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => { calls.push(init); return new Response('{}'); });
    vi.stubEnv('NTFY_URL', '');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(ntfyFetchWeb({ headers: { Title: 'T' }, body: 'x' })).rejects.toThrow(/NTFY_URL is not set/);
    expect(err).toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    err.mockRestore();
    vi.unstubAllEnvs();
  });
});

describe('the stop detector for the move off Vercel', () => {
  it('every page title it can send is one fetch accepts once it has been through the sender', () => {
    const src = readFileSync(new URL('../../scripts/audit/web-origin-fallbacks.mjs', import.meta.url), 'utf8');
    const titles = [...src.matchAll(/^\s+title: '([^']+)',$/gm)].map((m) => m[1]);
    // Five when this was written. Fewer than three means the regex no longer finds them.
    expect(titles.length).toBeGreaterThanOrEqual(3);
    for (const t of titles) {
      const sent = headerSafe(t);
      expect(() => new Headers({ Title: sent })).not.toThrow();
      expect(asNtfyReadsIt(sent)).toBe(t);
    }
  });
});
