/**
 * The per-book cost ledger of new books (v3 #1585). Pinned here, because a reader of /admin/spend cannot check them:
 * a multi-page call is one call however many page metas repeat its usage; a book is in the cohort only when its first
 * call is at or after the start and no page was read before it; a finished book's total is frozen; and calls no lane
 * log ties to a book are reported as overhead with their share, never dropped.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error — plain .mjs script, no types
import { readRunDirs, makeBookAcc, bookRowsOf, metaCallKey } from '../../scripts/analytics/spend-vs-output.mjs';
// @ts-expect-error — plain .mjs script, no types
import { buildLedger, quantile, COHORT_START } from '../../scripts/maintenance/book-cost-ledger.mjs';

const records = { plans: { claude: { list_usd_per_account_week: { mid: 2000, lo: 1000, hi: 3000 } }, agy: {} }, models: {} };
const H = 'gemini-4-hydrogen-low';

function rawAcc() {
  const m = new Map<string, { requests: number; input: number }>();
  return { m, add: (day: string, stage: string, lane: string, model: string, source: string, o: { requests?: number; usage?: { input: number } | null }) => {
    const k = `${day}|${stage}|${model}`;
    const r = m.get(k) ?? { requests: 0, input: 0 };
    r.requests += o.requests || 0; r.input += o.usage?.input || 0; m.set(k, r);
  } };
}

describe('spend-vs-output: page metas of one call', () => {
  it('counts a 4-page call once, and ties it to its book', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bcl-'));
    const dir = path.join(root, 'cli-ocr-first', '2026-12-02', 'bookA');
    fs.mkdirSync(dir, { recursive: true });
    const ids = ['p1', 'p2', 'p3', 'p4'];
    for (const [i, id] of ids.entries()) {
      fs.writeFileSync(path.join(dir, `${id}.meta.json`), JSON.stringify({
        page_id: id, book_id: 'bookA', model: H, started_at: '2026-12-02T16:00:00.000Z', calls: 1,
        usage: [{ input: 1000, output: 100, cache_read: 500 }], call_id: 'c-1', call_pages: 4, call_position: i + 1, call_page_ids: ids,
      }));
    }
    // A translation pair: two pages, one call, no call_id.
    fs.writeFileSync(path.join(dir, 'p5.meta.json'), JSON.stringify({ page_id: 'p5', book_id: 'bookA', model: H, started_at: '2026-12-02T17:00:00.000Z', call_usage: { input: 50, output: 50 }, folio_block: { page_ids: ['p5', 'p6'] } }));
    fs.writeFileSync(path.join(dir, 'p6.meta.json'), JSON.stringify({ page_id: 'p6', book_id: 'bookA', model: H, started_at: '2026-12-02T17:00:00.000Z', call_usage: { input: 50, output: 50 }, folio_block: { page_ids: ['p5', 'p6'] } }));
    const acc = rawAcc();
    const books = makeBookAcc();
    const { repeats } = readRunDirs(acc, [root], '2026-12-02', '2026-12-02', books);
    expect(repeats).toBe(4);
    expect(acc.m.get(`2026-12-02|ocr:first|${H}`)).toMatchObject({ requests: 2, input: 1050 });
    const rows = bookRowsOf(books);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ book_id: 'bookA', calls: 2, pages: 6, input: 1050, tokens: 1050 + 150 + 500, first_at: '2026-12-02T16:00:00.000Z' });
  });

  it('keys a meta with no call field by its own page, so single-page calls are never merged', () => {
    const a = { book_id: 'b', started_at: 't', usage: [{ input: 1 }], page_id: 'x' };
    expect(metaCallKey(a)).not.toBe(metaCallKey({ ...a, page_id: 'y' }));
  });
});

const doc = (box: string, day: string, rows: object[], books: object[] | undefined) => ({ box, day, rows, books });
const row = (stage: string, tokens: number, model = H) => ({ stage, model, calls: 1, tokens, input: tokens, output: 0, cache_read: 0, cache_write: 0 });
const brow = (book_id: string, stage: string, tokens: number, first_at: string) => ({ ...row(stage, tokens), book_id, pages: 4, first_at, last_at: first_at });
const ts = (rung: string) => ({ rung, english_original: false });

function ledger(info: Map<string, object>, prev: object | null = null, extraBooks: object[] = []) {
  const books = [
    brow('new1', 'ocr:first', 10e6, '2026-12-02T16:00:00Z'), brow('new1', 'translate', 10e6, '2026-12-02T18:00:00Z'),
    brow('old1', 'ocr:first', 10e6, '2026-12-02T15:30:00Z'),
    brow('early', 'ocr:first', 10e6, '2026-12-02T09:00:00Z'),
    brow('evalonly', 'other', 10e6, '2026-12-02T16:00:00Z'),
    ...extraBooks,
  ];
  const tokenDocs = [doc('l7a', '2026-12-02', [row('ocr:first', 40e6 + 10e6), row('translate', 10e6), row('other', 10e6)], books)];
  return buildLedger({ tokenDocs, info, prev, until: '2026-12-02', records, boxes: ['l7a', 'main'], now: new Date('2026-12-03T06:00:00Z') });
}

describe('book-cost-ledger', () => {
  const pages = (o: object = {}) => ({ title: 'T', language: 'Latin', pages_count: 200, visible: true, ocr_model: H, translation_model: H, ...o });

  it('takes into the cohort only books first called after the start with no page read before it', () => {
    const info = new Map<string, object>([
      ['new1', pages({ translation_state: ts('translating'), earliest_write: '2026-12-02T16:05:00Z' })],
      ['old1', pages({ translation_state: ts('translating'), earliest_write: '2026-10-01T00:00:00Z' })],
      ['early', pages({ translation_state: ts('translating'), earliest_write: '2026-12-02T16:00:00Z' })],
      ['evalonly', pages({ translation_state: ts('no_text') })],
    ]);
    const l = ledger(info);
    expect(COHORT_START).toBe('2026-12-02T15:00:00.000Z');
    expect(l.books.map((b: { book_id: string }) => b.book_id)).toEqual(['new1']);
    expect(l.counts).toMatchObject({ cohort: 1, finished: 0, in_progress: 1 });
  });

  it('freezes a finished book, and keeps later calls apart', () => {
    const info = new Map<string, object>([['new1', pages({ translation_state: ts('readable'), earliest_write: '2026-12-02T16:05:00Z', last_write: '2026-12-04T16:00:00Z' })]]);
    const l = ledger(info);
    const b = l.books[0];
    // 20M agy tokens at 0.0744% of a $46.15 week per 1M.
    expect(b.frozen.usd).toBeCloseTo(20 * 0.000744 * 46.15, 4);
    expect(b.frozen.per_1k_pages_usd).toBeCloseTo((b.frozen.usd / 200) * 1000, 3);
    expect(b.frozen.days).toBe(2);
    expect(l.summary).toMatchObject({ n: 1, median_usd: b.frozen.usd });
    // The next run sees 10M more tokens for it: the frozen figure stays, the rest is after finish.
    const again = ledger(info, l, [brow('new1', 'repair', 10e6, '2026-12-05T00:00:00Z')]);
    expect(again.books[0].frozen.usd).toBe(b.frozen.usd);
    expect(again.books[0].usd_after_finish).toBeCloseTo(10 * 0.000744 * 46.15, 3);
  });

  it('reports calls tied to no book as overhead with their share, and leaves eval jobs off books', () => {
    const l = ledger(new Map([['new1', pages({ translation_state: ts('translating'), earliest_write: '2026-12-02T16:05:00Z' })]]));
    const per = 0.000744 * 46.15;
    // Counted pipeline calls: 60M (the 10M "other" is outside). Tied to a book: 40M (the eval's 10M is outside too).
    expect(l.overhead.counted_usd).toBeCloseTo(60 * per, 2);
    expect(l.overhead.attributed_usd).toBeCloseTo(40 * per, 2);
    expect(l.overhead.unattributed_share).toBeCloseTo(1 / 3, 3);
    expect(l.overhead.cohort_usd).toBeCloseTo(20 * per, 2);
    expect(l.complete).toBe(false); // main wrote no row
    expect(l.coverage.find((c: { box: string }) => c.box === 'main').days_missing).toEqual(['2026-12-02']);
  });

  it('takes the nearest-rank quantile', () => {
    expect(quantile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
    expect(quantile([1, 2, 3], 0.5)).toBe(2);
    expect(quantile([], 0.5)).toBe(null);
  });
});
