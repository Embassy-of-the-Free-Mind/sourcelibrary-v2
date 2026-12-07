import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

// One bot verdict for every analytics writer (#850, #804 item 6).
//
// Before this, /api/track classified with its own copy, the gate and search-click writers
// did not classify at all, `search_queries` had no class, and pageview rows had no
// `traffic_class` field, so one filter could not be used across collections.

vi.mock('@/lib/mongodb', () => ({
  getDb: vi.fn(async () => { throw new Error('no database in this test'); }),
}));

import { classifyHeaders, verdictFields } from '@/lib/analytics-ingest';

const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const h = (ua: string, more: Record<string, string> = {}) =>
  new Headers({ 'user-agent': ua, 'x-forwarded-for': '203.0.113.44', ...more });
const quiet = { rateCapped: false };

describe('classifyHeaders signals', () => {
  it('an ordinary browser is human with no signals', () => {
    const v = classifyHeaders(h(PHONE), quiet);
    expect(v.cls).toBe('human');
    expect(v.signals).toEqual([]);
  });

  it('real desktop Chrome, which sends its client hints, is human', () => {
    const v = classifyHeaders(h(CHROME, { 'sec-ch-ua': '"Chromium";v="158"', 'sec-ch-ua-platform': '"Windows"' }), quiet);
    expect(v.cls).toBe('human');
    expect(v.signals).toEqual([]);
  });

  it('desktop Chrome with no client hints is a forged user agent', () => {
    const v = classifyHeaders(h(CHROME), quiet);
    expect(v.cls).toBe('other_bot');
    expect(v.signals).toEqual(['forged_chrome']);
  });

  it('our own tools are not readers', () => {
    for (const ua of ['sl-search-probe/1', 'node', 'undici']) {
      const v = classifyHeaders(h(ua), quiet);
      expect(v.cls, ua).toBe('other_bot');
      expect(v.signals, ua).toEqual(['own_tool']);
    }
  });

  it('a browser that reports webdriver is automation, whatever its user agent says', () => {
    const v = classifyHeaders(h(PHONE), { ...quiet, webdriver: true });
    expect(v.cls).toBe('other_bot');
    expect(v.signals).toEqual(['webdriver']);
  });

  it('a signal never renames a class the user agent already declared', () => {
    const v = classifyHeaders(h('Mozilla/5.0 (compatible; GPTBot/1.2)'), { ...quiet, webdriver: true });
    expect(v.cls).toBe('ai_trainer');
  });

  it("the caller's own cap verdict is used as given", () => {
    expect(classifyHeaders(h(PHONE), { rateCapped: true }).cls).toBe('other_bot');
  });
});

describe('verdictFields', () => {
  it('omits bot_signals when none fired and writes a null key when the salt cannot be read', async () => {
    const headers = h(PHONE);
    const fields = await verdictFields(headers, classifyHeaders(headers, quiet));
    expect(fields).toEqual({ traffic_class: 'human', visit_key: null });
  });

  it('carries the signals beside the class', async () => {
    const headers = h('sl-search-probe/1');
    const fields = await verdictFields(headers, classifyHeaders(headers, quiet));
    expect(fields.traffic_class).toBe('other_bot');
    expect(fields.bot_signals).toEqual(['own_tool']);
  });
});

// Absence is the failure mode here: a writer that stores an address but skips the shared
// verdict looks exactly like one whose traffic is all human. This is the one case where a
// source-shape assertion is the right guard (same rationale as search-event-instrumentation).
describe('every analytics writer uses the shared verdict', () => {
  const root = path.resolve(__dirname, '../..');
  const WRITERS = [
    'src/app/api/track/route.ts',
    'src/app/api/analytics/track/route.ts',
    'src/app/api/[tenant]/analytics/track/route.ts',
    'src/app/api/analytics/event/route.ts',
    'src/app/api/search/click/route.ts',
    'src/app/api/errors/route.ts',
    'src/lib/search-event-log.ts',
    'src/lib/search-log.ts',
    'src/lib/shortlink-visit-log.ts',
    'src/lib/anon-gate.ts',
    'src/lib/metered-gate.ts',
  ];

  it.each(WRITERS)('%s calls verdictFields', (file) => {
    expect(readFileSync(path.join(root, file), 'utf8')).toMatch(/verdictFields\(/);
  });

  it('no writer stores a raw x-forwarded-for address in analytics_events or analytics_pageviews', () => {
    for (const file of WRITERS) {
      const src = readFileSync(path.join(root, file), 'utf8');
      expect(src, file).not.toMatch(/ip:\s*request\.headers\.get\('x-forwarded-for'\)/);
    }
  });

  it('the visit key is made in one place', () => {
    for (const file of WRITERS) {
      expect(readFileSync(path.join(root, file), 'utf8'), file).not.toMatch(/createHmac|computeVisitKey/);
    }
  });
});
