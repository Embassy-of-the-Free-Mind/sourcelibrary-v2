/**
 * v3#600: every enrichment step tracked three ways (have / written yesterday / out of date), the enrichment counter
 * read from the summary's own stamp, and the out-of-date books taken by the agy lane after the gap.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error — plain .mjs, no types
import { classifyBook, isSeamWrite, isMaterial, stalenessCounts, compactRow, rowAsClassified, stampsMoved, materialIds, MATERIAL_MIN_PAGES, SAME_RUN_MARGIN_MS } from '../../scripts/lib/enrichment-staleness.mjs';
// @ts-expect-error — plain .mjs, no types
import { enrichStepStages, STALENESS_MAX_AGE_H } from '../../scripts/lib/stage-coverage.mjs';
// @ts-expect-error — plain .mjs, no types
import { staleNeeds, staleFilter, claimBook } from '../../scripts/workers/lib/enrich-agy-lane.mjs';
// @ts-expect-error — plain .mjs, no types
import { gapFilter } from '../../scripts/workers/lib/enrich-batch-lane.mjs';
// @ts-expect-error — plain .mjs, no types
import { enrichStepsOf, enrichStepLines } from '../../scripts/lib/facet-day.mjs';
// @ts-expect-error — plain .mjs, no types
import { handoffCounts } from '../../scripts/maintenance/pipeline-now-push.mjs';
import { buildLine, type CoverageSnapshot, type LineInputs } from '@/lib/pipeline-line';

const T = new Date('2026-11-01T00:00:00Z');
const after = (h: number) => new Date(T.getTime() + h * 3600_000);
const cli = (at: Date) => ({ translation: { updated_at: at, engine: { call_site: 'scripts/batch/cli-translate.mjs', run: { job_id: 'cli-translate-20261110120000' } } } });
const seam = (at: Date) => ({ translation: { updated_at: at, engine: { call_site: 'scripts/lib/seam-pass.mjs', prompt: { id: 'seam-repair-6742' }, run: { job_id: 'seam-pass-8399-20261110' } } } });
const old = () => ({ translation: { updated_at: new Date('2026-10-01T00:00:00Z') } });
const book = { id: 'b1', summary: { generated_at: T }, index: { generatedAt: T }, chapters_extracted_at: after(-100) };
const pages = (n: number, f: () => object) => Array.from({ length: n }, f);

describe('the rule: a material change to the English, not a seam edit', () => {
  it('tells a seam edit from a translation by the engine block', () => {
    expect(isSeamWrite(seam(T).translation)).toBe(true);
    expect(isSeamWrite(cli(T).translation)).toBe(false);
    expect(isSeamWrite({ updated_at: T })).toBe(false);
  });

  it('seam edits after the summary never make it out of date', () => {
    const c = classifyBook(book, [...pages(80, old), ...pages(20, () => seam(after(24)))]);
    expect(c.steps.summary).toMatchObject({ seam: 20, rewritten: 0, material: false, translated: 100 });
  });

  it('a re-translation of 10% and at least 5 pages is material; fewer is not', () => {
    expect(classifyBook(book, [...pages(90, old), ...pages(10, () => cli(after(24)))]).steps.summary.material).toBe(true);
    expect(classifyBook(book, [...pages(91, old), ...pages(9, () => cli(after(24)))]).steps.summary.material).toBe(false);
    // a small book: 4 of 8 pages is half the book, but under the page floor
    expect(classifyBook(book, [...pages(4, old), ...pages(MATERIAL_MIN_PAGES - 1, () => cli(after(24)))]).steps.summary.material).toBe(false);
    expect(isMaterial(5, 50)).toBe(true);
  });

  it('pages written in the same run as the summary are not after it', () => {
    const same = new Date(T.getTime() + SAME_RUN_MARGIN_MS - 1000);
    expect(classifyBook(book, pages(50, () => cli(same))).steps.summary.rewritten).toBe(0);
  });

  it('each step against its own stamp, and the run that wrote the change', () => {
    const c = classifyBook(book, [...pages(50, old), ...pages(50, () => cli(after(-50)))]);
    expect(c.steps.summary.rewritten).toBe(0);
    expect(c.steps.chapters).toMatchObject({ rewritten: 50, material: true, by: [{ job: 'cli-translate', n: 50 }] });
  });

  it('a book with no stamp for a step has no row for it', () => {
    expect(classifyBook({ id: 'b2', summary: 'legacy text' }, pages(5, old)).steps).toEqual({});
  });
});

describe('the report rows', () => {
  const material = classifyBook(book, [...pages(50, old), ...pages(50, () => cli(after(24)))]);
  const fresh = classifyBook(book, pages(50, old));
  const seamOnly = classifyBook(book, [...pages(50, old), ...pages(3, () => seam(after(24)))]);

  it('keeps only the books with English written after a stamp', () => {
    expect(compactRow(fresh)).toBeNull();
    expect(compactRow(material)).toMatchObject({ id: 'b1', translated: 100, summary: { material: true, rewritten: 50 } });
  });

  it('counts material, seam-only and any-after per step', () => {
    const rows = [compactRow(material), compactRow({ ...seamOnly, id: 'b3' })].map(rowAsClassified);
    expect(stalenessCounts(rows).summary).toEqual({ checked: 2, any_after: 2, seam_only: 1, material: 1 });
    expect(materialIds({ books: [compactRow(material), compactRow({ ...seamOnly, id: 'b3' })] })).toEqual(['b1']);
  });

  it('reads a book again once it is re-enriched', () => {
    const row = compactRow(material);
    expect(stampsMoved(row, book)).toBe(false);
    expect(stampsMoved(row, { ...book, summary: { generated_at: after(48) } })).toBe(true);
  });
});

describe('the snapshot: have, written yesterday, out of date', () => {
  const day = { day: '2026-11-19', start: new Date('2026-11-19T00:00:00Z'), end: new Date('2026-11-20T00:00:00Z') };
  const y = new Date('2026-11-19T10:00:00Z');
  const rows = [
    { summary: true, summary_at: y, summary_by: 'agy', chapters: true, chapters_at: y, index: true, index_at: y, taxonomy: true, related: false },
    { summary: true, summary_at: y, summary_by: 'agy', artwork: true, chapters: false, index: true, index_at: y, taxonomy: false, related: true, related_at: T },
    { summary: true, summary_at: T, summary_by: 'gemini-3.1-flash-lite', chapters: true, chapters_at: T, index: true, index_at: T, taxonomy: false, related: false },
    { summary: false, chapters: false, index: false, taxonomy: false, related: false },
  ];
  const report = { generated_at: '2026-11-20T04:00:00Z', rule: { min_pages: 5 }, counts: { summary: { material: 1, any_after: 2, seam_only: 1 }, index: { material: 0, any_after: 0, seam_only: 0 }, chapters: { material: 1, any_after: 1, seam_only: 0 } } };
  const controls = { summaries: true, chapters: true, index: true, taxonomy: true, related: true };
  const now = new Date('2026-11-20T05:00:00Z');
  const by = Object.fromEntries(enrichStepStages(rows, day, report, controls, { now }).map((s: { stage: string }) => [s.stage, s]));

  it('counts what exists over live books', () => {
    expect(by.summaries).toMatchObject({ status: 'ok', covered: 3, total: 4, queue_depth: 1 });
    expect(by.index).toMatchObject({ covered: 3, queue_depth: null, stall_watch: false });
    expect(by.taxonomy.covered).toBe(1);
  });

  it('counts what was written on the day from the stamp, artwork left out', () => {
    expect(by.summaries.per_day).toEqual({ day: '2026-11-19', n: 1, parts: [{ label: 'agy lane', n: 1 }] });
    expect(by.index.per_day.n).toBe(1);
    expect(by.related.per_day.n).toBe(0);
    expect(by.taxonomy.per_day).toBeUndefined();
  });

  it('reads out of date from the staleness report, and says why it cannot', () => {
    expect(by.summaries.stale).toMatchObject({ n: 1, of: 3, also: [{ label: 'with any English written after it', n: 2 }, { label: 'seam edits only', n: 1 }] });
    expect(by.taxonomy.stale.n).toBeNull();
    const late = new Date(Date.parse(report.generated_at) + (STALENESS_MAX_AGE_H + 1) * 3600_000);
    const s = enrichStepStages(rows, day, report, controls, { now: late })[0];
    expect(s.stale.n).toBeNull();
    expect(s.stale.why).toMatch(/older than/);
    expect(enrichStepStages(rows, day, null, controls, { now })[0].stale.why).toMatch(/no staleness report/);
  });

  it('a broken control is a broken probe, never zero', () => {
    expect(enrichStepStages(rows, day, report, { ...controls, index: false }, { now })[2]).toMatchObject({ stage: 'index', status: 'probe_broken', covered: null });
  });

  it('the daily mail says all three per step', () => {
    const snaps = [{ timestamp: '2026-11-20T04:20:00Z', stages: Object.values(by) }];
    const lines = enrichStepLines(enrichStepsOf(snaps));
    expect(lines[1]).toBe('  Summary: 3 of 4 · 1 written 2026-11-19 · 1 out of date');
    expect(lines.find((l: string) => l.includes('Subject cluster'))).toMatch(/written: no stamp · out of date: not known/);
    expect(enrichStepLines(enrichStepsOf([{ timestamp: 'x', stages: [] }]))[0]).toMatch(/not measured/);
  });

  it('the whole line shows the figure under the stock, and chapters wait on the summary row', () => {
    const stages = Object.values(by) as CoverageSnapshot['stages'];
    const l = buildLine({ coverage: [{ timestamp: '2026-11-20T04:20:00Z', stages }], next: null, now: null, fine: null, runs: [] } as LineInputs);
    const r = (k: string) => l.rows.find(x => x.key === k)!;
    expect(r('enrich').stale).toMatchObject({ n: 1, of: 3 });
    expect(r('enrich').stale?.means).toMatch(/not seam edits/);
    expect(r('enrich').yesterday).toMatchObject({ n: 1, when: '2026-11-19' });
    expect(r('chapters').waiting).toBeNull();
    expect(r('chapters').flags.map(f => f.flag)).not.toContain('NOTHING SCHEDULED');
    expect(r('index').done?.covered).toBe(3);
    expect(r('related').stale?.n).toBeNull();
  });
});

describe('the enrichment counter (v3#518): summaries written, not books reaching complete', () => {
  it('files summary rows under enrich and status rows under translate', () => {
    const now = new Date('2026-11-20T06:00:00Z');
    const { per_day } = handoffCounts({ ocrRows: [], ocrWin: null, ft: [], translatedRows: [], now, bookRows: [
      { status: 'translate_complete', day: '2026-11-19', window: 'last24h', books: 7 },
      { status: 'complete', day: '2026-11-19', window: 'last24h', books: 23 },
    ] });
    expect(per_day.find((d: { day: string }) => d.day === '2026-11-19')).toMatchObject({ translate_books: 7, enrich_books: 23 });
  });
});

describe('the agy lane takes out-of-date books after the gap', () => {
  const row = { id: 'b1', summary: { material: true }, chapters: { material: true } };
  it('rewrites only machine output', () => {
    expect(staleNeeds(row, { summary: 1, summary_source: 'ai', pages_count: 40 })).toEqual({ index: true, chapters: true });
    expect(staleNeeds(row, { summary: 1, summary_source: 'manual', pages_count: 40 }).index).toBe(false);
    // Machine output under other labels is redone; anything a person wrote or approved is not.
    expect(staleNeeds(row, { summary: 1, summary_source: 'ai-resynth-promoted', pages_count: 40 }).index).toBe(true);
    expect(staleNeeds(row, { summary: 1, pages_count: 40 }).index).toBe(true);
    for (const s of ['ai-resynth-approved', 'manual-correction', 'hand-identified-7537', 'job:whish147-best-attempt']) {
      expect(staleNeeds(row, { summary: 1, summary_source: s, pages_count: 40 }).index).toBe(false);
    }
    // chapters from a catalogue outline (Tengyur, #6145) carry provenance with no model
    expect(staleNeeds(row, { summary: 1, summary_source: 'ai', pages_count: 40, chapters_prov: { model: null, confidence: 'catalogue' } }).chapters).toBe(false);
    expect(staleNeeds(row, { summary: 1, summary_source: 'ai', pages_count: 4 }).chapters).toBe(false);
    expect(staleNeeds(undefined, { summary: 1 })).toEqual({ index: false, chapters: false });
  });

  it('keeps every exclusion of the gap but its "missing an output" clause', () => {
    const gap = gapFilter({}, { allowHeld: true });
    const f = staleFilter(gap, ['b1', 'b2']);
    expect(f.$or).toBeUndefined();
    expect(f.id).toEqual({ $in: ['b1', 'b2'] });
    expect(f.translation_stale_reason).toEqual(gap.translation_stale_reason);
    expect(f.$and).toEqual(gap.$and);
  });

  it('reopens a done row only for a redo', async () => {
    const m = new Map<string, Record<string, unknown>>([['b1', { _id: 'b1', stage: 'done', lane: 'agy', attempts: 1 }]]);
    const states = {
      async insertOne(d: { _id: string }) { if (m.has(d._id)) throw Object.assign(new Error('dup'), { code: 11000 }); m.set(d._id, d); },
      async updateOne(f: { _id: string; stage: string }, u: { $set: Record<string, unknown> }) {
        const r = m.get(f._id); if (!r || r.stage !== f.stage) return { modifiedCount: 0 };
        Object.assign(r, u.$set); return { modifiedCount: 1 };
      },
    };
    const me = { run: 'r1', runTag: 't' };
    expect(await claimBook(states, 'b1', me)).toBeNull();
    expect(await claimBook(states, 'b1', me, { redo: true })).toBe('from_done');
    expect(m.get('b1')).toMatchObject({ stage: 'agy_claimed', redo: true, attempts: 0 });
  });
});
