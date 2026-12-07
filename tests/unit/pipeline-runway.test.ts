/**
 * scripts/maintenance/pipeline-runway.mjs (v3 #1577): the weekly cost-per-book row. Pinned here: a stage with no
 * priced call is "not counted" (null, never 0), subscription work is priced as fee x share of an account-week, a
 * missing box makes the row partial, and the backlog is priced at the per-1,000 rates the same row shows.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error — plain .mjs script, no types
import { buildReport, planOf, priceRow, AGY_RATE } from '../../scripts/maintenance/pipeline-runway.mjs';

const records = {
  plans: { claude: { list_usd_per_account_week: { mid: 2000, lo: 1000, hi: 3000 } }, agy: {} },
  models: { 'claude-opus-5-5': { plan: 'claude', list_price: { input: 4, output: 20 } } },
};
const days = ['2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01'];
const tok = (box: string, rows: object[]) => days.map((day) => ({ box, day, generated_at: '2026-12-02T00:00:00Z', rows: day === days[0] ? rows : [] }));
const agyRow = (stage: string, calls: number, tokens: number) => ({ stage, model: 'gemini-4-hydrogen-low', calls, tokens, tokens_basis: 'measured', measured_requests: calls });
const next = {
  _id: 'pipeline-next-2026-12-02', day: '2026-12-02',
  steps: [
    { step: 'ocr', live: { books: 10, pages: 2000, ocr_pages: 1000, translate_pages: 1000 }, all: { books: 20, pages: 4000, ocr_pages: 2000, translate_pages: 2000 } },
    { step: 'blocked', live: { books: 5, pages: 500, ocr_pages: 500, translate_pages: 0 }, all: { books: 50, pages: 5000, ocr_pages: 5000, translate_pages: 5000 } },
  ],
};

function report(boxes = ['main']) {
  const tokenDocs = tok('main', [agyRow('ocr:first', 100, 1e9), agyRow('translate', 50, 0.5e9)]);
  const units = [
    { day: days[0], stage: 'ocr:first', unit: 'pages transcribed', model: 'gemini-4-hydrogen-low', n: 200 },
    { day: days[0], stage: 'ocr:first', unit: 'pages transcribed', model: 'paddleocr-vl', n: 800 },
    { day: days[0], stage: 'translate', unit: 'pages translated', model: 'gemini-4-hydrogen-low', n: 500 },
  ];
  return buildReport({ since: days[0], until: days[6], tokenDocs, units, next, pools: ['a', 'b'], records, fee: 46.15, boxes });
}

describe('pipeline-runway', () => {
  it('names the plan that pays for a model', () => {
    expect(planOf('gemini-4-hydrogen-low')).toBe('agy');
    expect(planOf('gemini-3.8-flash-low')).toBe('agy');
    expect(planOf('claude-opus-5-5')).toBe('claude');
    expect(planOf('gemini-3.1-flash-lite-preview')).toBe('api');
    expect(planOf('ia-ocr/0.0.21')).toBe('ia');
  });

  it('prices agy as fee x the flat share per token, and Claude as list $ over list $ per account-week', () => {
    const a = priceRow({ model: 'gemini-4-hydrogen-low', tokens: 1e6 }, { records, fee: 46.15 });
    expect(a.aw).toBeCloseTo(AGY_RATE.share_per_mtok, 10);
    expect(a.usd).toBeCloseTo(AGY_RATE.share_per_mtok * 46.15, 10);
    const c = priceRow({ model: 'claude-opus-5-5', input: 1e6, output: 0, cache_read: 0, cache_write: 0 }, { records, fee: 46.15 });
    expect(c.usd).toBeCloseTo((4 / 2000) * 46.15, 10);
    expect(priceRow({ model: 'gemini-3.1-flash-lite', tokens: 1e6 }, { records }).usd).toBeNull();
  });

  it('shows a stage with no priced call as not counted (null), never $0', () => {
    const r = report();
    const pics = r.lines.find((l: { key: string }) => l.key === 'pictures');
    expect(pics.counted).toBe(false);
    expect(pics.usd_week).toBeNull();
    expect(pics.per_1k_base_usd).toBeNull();
    expect(pics.not_counted_why).toBeTruthy();
  });

  it('divides OCR by every page first read and translation by pages translated', () => {
    const r = report();
    const perTok = AGY_RATE.share_per_mtok * 46.15 / 1e6;
    expect(r.base.first_read_pages).toBe(1000); // GPU pages are in the base
    expect(r.headline.ocr_per_1k_usd).toBeCloseTo((1e9 * perTok / 1000) * 1000, 3);
    expect(r.headline.translation_per_1k_usd).toBeCloseTo((0.5e9 * perTok / 500) * 1000, 3);
    const first = r.lines.find((l: { key: string }) => l.key === 'ocr:first');
    expect(first.by_plan.agy.pages_per_call).toBe(2); // 200 agy pages over 100 agy calls
  });

  it('prices the backlog at the same rates and turns it into account-weeks and weeks at the pools', () => {
    const r = report();
    const h = r.headline;
    const liveUsd = (1500 * (h.ocr_per_1k_usd + h.book_overhead_per_1k_usd) + 1000 * h.translation_per_1k_usd) / 1000;
    expect(r.backlog.live.usd).toBeCloseTo(liveUsd, 1);
    expect(r.backlog.live.weeks_at_pools).toBeCloseTo(liveUsd / 46.15 / 2, 1);
    expect(r.backlog.rows.find((x: { scope: string; part: string }) => x.scope === 'all' && x.part === 'held').ocr_pages).toBe(5000);
  });

  it('is partial when a box has no rows for a day of the window', () => {
    expect(report(['main']).complete).toBe(true);
    const r = report(['main', 'gex45']);
    expect(r.complete).toBe(false);
    expect(r.missing_boxes).toEqual(['gex45']);
  });
});
