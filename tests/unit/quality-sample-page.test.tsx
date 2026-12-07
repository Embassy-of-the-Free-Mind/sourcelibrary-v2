// /admin/quality/sample (v3#550) renders every panel from the snapshot document, and says so when there is none.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
// @ts-expect-error — scripts-side module, no types
import { sampleRow, seriesReport } from '../../scripts/audit/quality-sample-snapshot.mjs';

let doc: unknown = null;
vi.mock('@/lib/quality-sample-report', () => ({ getQualitySampleReport: async () => doc }));
let streams: unknown = null;
vi.mock('@/lib/qa-streams-report', () => ({ getQaStreamsReport: async () => streams }));

const check = (i: number, cell: string, bad: boolean, round: string, at: string) => ({
  book_id: `${cell}-${i}`, run_id: `${round}-uniform`, method_version: '2', checked_at: new Date(at), verdict: bad ? 'fix' : 'show',
  pages_read: [1, 2], exposure: [1, 2].map((page_number) => ({ page_number, exposure: 'served' })),
  page_findings: bad ? [{ page_number: 1, errors: [{ stage: i % 2 ? 'ocr' : 'translation' }] }] : [],
  frame: { stratum: 'uniform', cell, round, ...(round.startsWith('qs') ? { era: '1501–1700', cell_population: 4000 } : {}) },
});
function fixture() {
  const rows = [];
  const big = new Set(['Latin/print', 'Hebrew/ms']);
  const ok = { pages_ocr: 40, pages_count: 40 };
  const recs = [{ _id: 'qs-weekly-20261118', box: 'earthai-l7a', allocation: 'hybrid', frame_def: 'eligible', excluded_recent: 2, not_drawable: 1, cells: { 'Hebrew/ms': { eligible: 900 } }, controls: { tally: { carry_over: { planted: 5, caught: 5 }, wrong_leaf: { planted: 5, caught: 4 } } } }];
  const rm = new Map(recs.map((d) => [d._id, d]));
  for (let i = 0; i < 24; i++) rows.push(sampleRow(check(i, 'Latin/print', i < 6, 'spare-pf-1', '2026-11-14T10:00:00Z'), { id: `Latin/print-${i}`, title: `Latin book ${i}`, language: 'Latin', published: String(1500 + i * 10), ...ok }, big, rm));
  for (let i = 0; i < 8; i++) rows.push(sampleRow(check(i, 'Hebrew/ms', i < 7, 'qs-weekly-20261118', '2026-11-18T10:00:00Z'), { id: `Hebrew/ms-${i}`, title: `Hebrew book ${i}`, language: 'Hebrew', published: '1400', image_source: { provider: 'nli' }, ...ok }, big, rm));
  const frameByCell = { 'Latin/print': [{ era: '1501–1700', provider: 'ia', pages: 300 }], 'Hebrew/ms': [{ era: 'no date', provider: 'nli', pages: 300 }] };
  const series = seriesReport('2', rows, { 'Latin/print': 4100, 'Hebrew/ms': 900 }, recs, new Date('2026-11-19T00:00:00Z'), frameByCell);
  return {
    _id: 'quality-sample', generated_at: '2026-11-19T06:35:00Z', generated_by: 'test', method_id: 'paired-fifths-check', indicative_below: 20, eras: [],
    frame_def: 'served, pages_ocr >= 10', population: { as_of: '2026-11-19', served_books: 9000, eligible_books: 5000, cells: { 'Latin/print': 4100, 'Hebrew/ms': 900 } },
    method_changes: [{ method_version: '2', first: series.first }], form_audit: null, series: [series],
  };
}

describe('/admin/quality/sample', () => {
  beforeEach(() => { doc = null; });
  it('says there is no snapshot when none was written', async () => {
    const { default: Page } = await import('@/app/admin/quality/sample/page');
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain('No measurement:');
    expect(html).toContain('quality-sample-snapshot.mjs --apply');
  });
  it('shows the week\'s Opus checks by stream from their own document, and says so when there is none (v3#604)', async () => {
    doc = fixture();
    const { default: Page } = await import('@/app/admin/quality/sample/page');
    streams = null;
    expect(renderToStaticMarkup(await Page())).toContain('Opus checks by stream, last 7 days');
    const base = { draw: 'a draw', issue: 1, cron: [], books: 0, pages: 0, flagged_ocr: 0, flagged_english: 0 };
    streams = {
      _id: 'qa-streams', generated_at: '2026-11-20T06:35:00Z', days: 7, since: '2026-11-13T06:35:00Z', until: '2026-11-20T06:35:00Z', notes: {},
      streams: [
        { ...base, id: 'spare-pf', name: 'Spare-quota rounds', shape: 'pair', feeds: ['reader warnings'], reads_nothing: 'an English finding has no repair lane', retired_pattern: null,
          calls: 7631, calls_recorded: 0, calls_estimated: 7631, books: 1557, verdicts: { show: 24, caveat: 996, fix: 537 }, flagged_pages: 10836, flagged_ocr: 5545, flagged_english: 10739, changed_after: 100 },
        { ...base, id: 'lane-judge', name: 'Nightly lane judge', shape: 'single page', feeds: ['the router table'], reads_nothing: null, retired_pattern: { id: 'single-page-qa', why: 'never sees a page break' },
          calls: 403, calls_recorded: 403, calls_estimated: 0, flagged_pages: 175, changed_after: 6, by_kind: { evidence: 30, flagged: 349, control: 24 } },
      ],
      unregistered: [{ key: 'lane-spot-check', store: 'book_checks', rows: 47, pages: 80 }],
    };
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain('8,034 judge calls');
    expect(html).toContain('7,631 estimated from pairs judged');
    expect(html).toContain('11,011 pages were flagged and 106 of them have been written again since');
    expect(html).toContain('30 router evidence · 349 check-flagged, not evidence · 24 controls and drafts');
    expect(html).toContain('Retired shape (single-page-qa): never sees a page break');
    expect(html).toContain('an English finding has no repair lane');
    expect(html).toContain('lane-spot-check 47 rows');
    streams = null;
  });
  it('renders the headline, every panel and the round controls from the document', async () => {
    doc = fixture();
    const { default: Page } = await import('@/app/admin/quality/sample/page');
    const html = renderToStaticMarkup(await Page());
    for (const h of ['By language', 'By hand', 'By date', 'Over time', 'Does the sample look like the library?', 'Cells', 'Rounds']) expect(html).toContain(h);
    for (const w of ['Last 8 weeks', 'This month', 'All time']) expect(html).toContain(w);
    // Latin 6 of 24 books (25%); Hebrew 7 of 8, read on fewer than 20 books, greyed.
    expect(html).toMatch(/Latin<\/span>.*?25%<\/span><span class="text-right q-muted tabular-nums">24</);
    // Hebrew (8 books) is listed behind the indicative toggle, not among the full rows.
    expect(html).toContain('Show the 1 language with an effective n under 20 books');
    expect(html).not.toMatch(/<button[^>]*title="Hebrew: /);
    expect(html).toContain('any serious error, by kind: transcription');
    expect(html).toContain('hybrid');
    expect(html).toContain('carry-over 5 of 5 · wrong-leaf 4 of 5');
    expect(html).toContain('none run');
    expect(html).toContain('No serious error found');
    expect(html).toContain('<polygon');
    // 24 books read before the draw recorded an era: the page says the catalogue supplied it.
    expect(html).toContain('Era: 8 books carry the era recorded at the draw; for 24 read before');
    expect(html).toContain('Weights: 8 books carry');
  });
  it('shows the page-level rate, the text coverage and the repeat reads (v3#811)', async () => {
    doc = {
      ...fixture(),
      text_coverage: { served_text_pages: 1000, frame_text_pages: 906, share: 0.906, partial_books: 15769, partial_pages: 849139, no_text_books: 3, left_frame: { cells: ['Sumerian/print'], books: 167, pages: 5000 } },
      repeat_reads: { 3: { pairs: 95, books: 60, deliberate: 2, agree: 93, agreement: 0.9789, kappa: 0.94, both_fix: 10, fix_to_not: 0, not_to_fix: 2, neither: 83 } },
      version_pairs: [{ from: '2', to: '3', books: 4, pairs: 4, both_fix: 1, fix_only_from: 0, fix_only_to: 0, neither: 3, agreement: 1, kappa: 1, shift: 0, se: 0, ci: [0, 0], uniform: null }],
    };
    const { default: Page } = await import('@/app/admin/quality/sample/page');
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain('By page:');
    expect(html).toContain('of pages carry a serious finding');
    expect(html).toContain('hold 91% of the 1,000 transcribed');
    expect(html).toContain('15,769 partly transcribed books (849,139 pages) are in no draw');
    expect(html).toContain('Not covered: Sumerian/print (167 books)');
    expect(html).toContain('Does the reader say the same thing twice?');
    expect(html).toContain('93 (97.9%)');
    expect(html).toContain('v2 to v3');
  });
});
