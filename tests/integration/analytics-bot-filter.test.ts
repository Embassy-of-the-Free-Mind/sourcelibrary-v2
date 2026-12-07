import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getTestDb, cleanDb } from '../setup';

/**
 * Write-time bot classification on the analytics event sink (#3405).
 *
 * These assertions exercise the route handler against a real (in-memory) Mongo
 * rather than asserting the shape of the source: each one fails if the
 * classification is removed, if a crawler's event is stored, or if a crawler is
 * allowed to bump the read counters. `read_count` in particular is not
 * cosmetic — it orders "popular" surfaces and selects which books get paid OCR
 * batches, so crawler inflation there spends money.
 */

vi.mock('@/lib/mongodb', async () => {
  const { getTestDb } = await import('../setup');
  return {
    getDb: vi.fn().mockImplementation(async () => getTestDb()),
    getReadDb: vi.fn().mockImplementation(async () => getTestDb()),
    connectToDatabase: vi.fn(),
    isConnectionError: vi.fn().mockReturnValue(false),
  };
});

import { POST as trackPost } from '@/app/api/analytics/track/route';

const HUMAN_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

function makePost(body: object, headers: Record<string, string>): Request {
  return new Request('http://localhost:3000/api/analytics/track', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }) as never;
}

// The route races its DB work against a 3 s timeout and answers early when it loses, but the work it abandoned
// keeps running, and the read counters are fire-and-forget. On a loaded CI runner (gex45 at load ~40; PR #299
// 2026-11-13, PRs #706, #752, #849, #854 and #883 after it, #707) the in-memory mongod stalls for tens of seconds,
// so a test's writes land after its assertions and after the next test's cleanDb. Two things made that visible:
// every test shared one book, page, IP and host, and the assertions read "the first row in the collection".
// So each test now owns its keys (book, page, /24 and host from nextCase()) and reads only those, and a late
// write from a neighbour cannot be mistaken for this test's. Every assertion on a write polls with a deadline
// (vi.waitFor returns as soon as it holds, so a passing run is no slower); the deadline sits well inside the CI
// test timeout, where a stalled mongod is the only thing that can use it up.
const settle = { timeout: process.env.CI ? 90_000 : 15_000, interval: 50 };

let caseNo = 0;
function nextCase() {
  caseNo += 1;
  return {
    bookId: `book-${caseNo}`,
    pageId: `page-${caseNo}`,
    // Anonymization zeroes the last octet, so the /24 (third octet) is what makes the IP bucket unique.
    third: caseNo,
    ip: `198.51.${caseNo}.7`,
    host: `case-${caseNo}.test`,
  };
}

async function track(ua: string, ip: string, host: string, body: object) {
  const res = await trackPost(
    makePost(body, { 'user-agent': ua, 'x-forwarded-for': ip, 'x-forwarded-host': host }) as never
  );
  return res.json();
}

describe('analytics event sink — write-time bot classification', () => {
  let c: ReturnType<typeof nextCase>;
  beforeEach(async () => {
    await cleanDb();
    c = nextCase();
    const db = getTestDb();
    await db.collection('books').insertOne({ id: c.bookId, read_count: 0 });
    await db.collection('pages').insertOne({ id: c.pageId, read_count: 0 });
  });

  it('stores a human page_read with its traffic class and user-agent', async () => {
    const db = getTestDb();
    await track(HUMAN_UA, c.ip, c.host, { event: 'page_read', book_id: c.bookId, page_id: c.pageId });

    const page = await vi.waitFor(async () => {
      const p = await db.collection('pages').findOne({ id: c.pageId });
      expect(p?.read_count).toBe(1);
      return p;
    }, settle);
    expect(page?.read_count).toBe(1);

    const rows = await db.collection('analytics_events').find({ event: 'page_read', book_id: c.bookId }).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0].traffic_class).toBe('human');
    // Without a stored user-agent, contamination cannot be diagnosed after the
    // fact — that absence is what made #3405 unfixable retroactively.
    expect(rows[0].user_agent).toContain('Chrome');
  });

  it.each([
    ['GPTBot/1.2 (+https://openai.com/gptbot)', 'ai_trainer'],
    ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'search_crawler'],
    ['python-requests/2.31.0', 'other_bot'],
    ['Mozilla/5.0 HeadlessChrome/126.0.0.0 Safari/537.36', 'other_bot'],
  ])('drops page_read from %s and counts it as %s', async (ua, expectedClass) => {
    const db = getTestDb();
    await track(ua, c.ip, c.host, { event: 'page_read', book_id: c.bookId, page_id: c.pageId });

    const counter = await vi.waitFor(async () => {
      const row = await db.collection('analytics_events_class').findOne({ host: c.host });
      expect(row).toBeTruthy();
      return row;
    }, settle);
    expect(await db.collection('analytics_events').countDocuments({ book_id: c.bookId })).toBe(0);

    expect(counter?.class).toBe(expectedClass);
    expect(counter?.event).toBe('page_read');
    expect(counter?.count).toBe(1);
  });

  it('does not let a crawler inflate read_count', async () => {
    const db = getTestDb();
    for (let i = 0; i < 5; i++) {
      await track('CCBot/2.0 (https://commoncrawl.org/faq/)', `198.51.${c.third}.${i}`, c.host, {
        event: 'book_read',
        book_id: c.bookId,
      });
    }
    await vi.waitFor(async () => {
      expect((await db.collection('analytics_events_class').findOne({ host: c.host }))?.count).toBe(5);
    }, settle);

    const book = await db.collection('books').findOne({ id: c.bookId });
    expect(book?.read_count).toBe(0);
  });

  it('demotes a human-looking UA that blows past the per-IP event cap', async () => {
    const db = getTestDb();
    // Its own /24: the IP is anonymized to the last octet before bucketing, so
    // addresses that differ only in that octet share one cap — deliberate (it
    // bites a scraper walking a subnet), and it means a test reusing another
    // test's /24 would inherit its consumed budget.
    const ip = `192.0.${c.third}.200`;
    // The cap is 1,000 events/day per anonymized IP. Sending 1,001 identical
    // events from one address is not a reading pattern; the 1,001st must be
    // classified as a bot even though the UA is a real browser string.
    for (let i = 0; i < 1001; i++) {
      await track(HUMAN_UA, ip, c.host, { event: 'page_edit', book_id: c.bookId });
    }

    await vi.waitFor(async () => {
      const stored = await db.collection('analytics_events').countDocuments({ event: 'page_edit', book_id: c.bookId });
      expect(stored).toBe(1000);
      const counter = await db.collection('analytics_events_class').findOne({ host: c.host });
      expect(counter?.class).toBe('other_bot');
    }, settle);
  });
});
