import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain .mjs script, no types
import { REQUESTS, edgeRefusal, originOf, summarize } from '../../scripts/audit/speed-probe.mjs';

const byName = (n: string) => REQUESTS.find((r: { name: string }) => r.name === n);
const resp = (status: number, headers: Record<string, string> = {}) => new Response('', { status, headers });

describe('speed probe (#896): a challenge page is never timed as a page', () => {
  const challenge = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>…</body></html>';

  it('Cloudflare challenge (header or body) is a refusal', () => {
    expect(edgeRefusal(resp(403, { 'cf-mitigated': 'challenge' }), challenge)).toBe('challenge');
    expect(edgeRefusal(resp(200), challenge)).toBe('challenge');
  });

  it('a 200 with some other title fails the page check', () => {
    expect(byName('book').check({ text: challenge })).toBe('wrong page');
    expect(byName('reader').check({ text: '<title>Anatomiae Amphitheatrum | Robert Fludd (1623)</title>' })).toBe('wrong page');
  });

  it('the real pages pass (positive control)', () => {
    expect(byName('book').check({ text: '<title>Anatomiae Amphitheatrum | Robert Fludd (1623)</title>' })).toBeNull();
    expect(byName('reader').check({ text: '<title>Amphitheatre of Anatomy (1623) - Page 200 - Source Library</title>' })).toBeNull();
    expect(edgeRefusal(resp(200), '<title>Anatomiae Amphitheatrum</title>')).toBeNull();
  });

  it('empty search and MCP errors fail', () => {
    expect(byName('search').check({ text: '{"results":[]}' })).toBe('empty');
    expect(byName('search').check({ text: '{"results":[{}]}' })).toBeNull();
    const mcp = (body: unknown) => `event: message\ndata: ${JSON.stringify(body)}\n`;
    expect(byName('mcp').check({ text: mcp({ result: { isError: true, content: [] } }) })).toBe('mcp error');
    expect(byName('mcp').check({ text: mcp({ result: { content: [{ text: '{"author":"Robert Fludd"}' }] } }) })).toBeNull();
  });
});

describe('speed probe origin and summary', () => {
  it('names the origin: box header first, then Vercel regions', () => {
    expect(originOf(new Headers({ 'x-sl-origin': 'box', 'x-vercel-id': 'a::b::c' }))).toBe('box');
    expect(originOf(new Headers({ 'x-vercel-id': 'cdg1::fra1::26z8c-1795' }))).toBe('vercel:cdg1>fra1');
    expect(originOf(new Headers({ server: 'cloudflare' }))).toBe('cloudflare');
  });

  it('failed rows are counted, not timed', () => {
    const row = (ms: number, ok = true) => ({ req: 'book', mode: 'cached', ms, ok, cf: 'HIT' });
    const runs = [100, 200, 300, 400].map((ms) => ({ rows: [row(ms)] })).concat([{ rows: [row(5, false)] }]);
    const s = summarize(runs).find((x: { req: string; mode: string }) => x.req === 'book' && x.mode === 'cached');
    expect(s).toMatchObject({ n: 5, failed: 1, p50: 300, p90: 400 });
  });
});
