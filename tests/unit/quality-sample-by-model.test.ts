/**
 * The quality sample by model and by processing date (v3 #581).
 *
 * What these pin:
 *   - attribution: a transcription error is the OCR model's; an English error on a served page whose transcription was
 *     sound is the translation model's; an English error on a misread page, or on English no reader sees, is nobody's;
 *   - a model is credited only where the page itself records what wrote the text (#201 grade), and a page rewritten
 *     since the check is unknown, never credited to the model now on it;
 *   - comparisons are made inside one language × form cell: two models whose marginal rates differ only because they read
 *     different languages show no within-cell gap, and other/<form> (pooled small languages) is never compared;
 *   - the floor: fewer than 20 books on either side is indicative, and only a non-indicative gap is flagged.
 */
import { describe, it, expect } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { attributeUnits, pageFactor, modelGapFlags, periodOf, importAgeBand, INDICATIVE_BELOW } from '../../scripts/lib/quality-sample.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { fieldAttribution, correctionPasses, dominantScript, pageProvenanceEntry, loadProvenanceDeps } from '../../scripts/lib/book-checks.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { backfillEntry } from '../../scripts/maintenance/backfill-page-provenance-581.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { sampleRow } from '../../scripts/audit/quality-sample-snapshot.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { contentHash } from '../../scripts/lib/write-provenance.mjs';

const known = (model: string) => ({ model, source: 'ai', written_at: '2026-10-20T00:00:00Z', grade: 'recorded', known: true });
const prov = (ocr: string | null, tr: string | null, extra = {}) => ({
  ocr: ocr ? known(ocr) : { model: null, known: false, unknown_reason: 'x' },
  translation: tr ? known(tr) : { model: null, known: false, unknown_reason: 'y' },
  correction: { touched: false, passes: [] }, image_provider: 'mdz', script: 'Latin', ...extra,
});

describe('attributeUnits: who an error belongs to', () => {
  const row = { book_id: 'b', cell: 'Latin/print', checked_at: '2026-11-15T00:00:00Z' };
  it('gives a transcription error to the OCR model and keeps the misread page out of the translation lane', () => {
    const a = attributeUnits(row, [{ page: 1, served: true, ocr_err: true, en_err: true, prov: prov('gemini-3-flash-preview', 'gemini-3.8-flash-low') }]);
    expect(a.ocr).toHaveLength(1);
    expect(a.ocr[0]).toMatchObject({ y: 1, model: 'gemini-3-flash-preview' });
    expect(a.translation).toHaveLength(0);
  });
  it('gives an English-only error on a served page to the translation model', () => {
    const a = attributeUnits(row, [{ page: 1, served: true, ocr_err: false, en_err: true, prov: prov('gemini-3-flash-preview', 'gemini-3.8-flash-low') }]);
    expect(a.ocr[0].y).toBe(0);
    expect(a.translation[0]).toMatchObject({ y: 1, model: 'gemini-3.8-flash-low' });
  });
  it('leaves English no reader sees out of the translation lane', () => {
    const a = attributeUnits(row, [{ page: 1, served: false, ocr_err: false, en_err: true, prov: prov('m', 't') }]);
    expect(a.translation).toHaveLength(0);
  });
  it('counts a page with unknown provenance as unknown, not as any model', () => {
    const a = attributeUnits(row, [{ page: 1, served: true, ocr_err: true, en_err: false, prov: prov(null, null) }, { page: 2, served: true, ocr_err: false, en_err: false, prov: null }]);
    expect(a.ocr).toHaveLength(0);
    expect(a.unknown).toEqual({ ocr: 2, translation: 1 });
  });
});

describe('page provenance: credited only where the page records it', () => {
  it('marks an inferred or not-recorded grade unknown, and a recorded one known', async () => {
    const { gradeField } = await loadProvenanceDeps();
    const recorded = fieldAttribution('ocr', { data: 'x', model: 'gemini-3.8-flash-low', source: 'ai', updated_at: new Date('2026-11-01'), engine: { schema: 'gemini-engine/1', name: 'gemini', model: 'gemini-3.8-flash-low' } }, gradeField);
    expect(recorded).toMatchObject({ model: 'gemini-3.8-flash-low', grade: 'recorded', known: true });
    const thin = fieldAttribution('translation', { data: 'x', model: 'gemini-3.1-flash-lite-preview', source: 'ai', prompt_version: 'v10', updated_at: new Date('2026-04-02') }, gradeField);
    expect(thin.known).toBe(false);
    expect(thin.unknown_reason).toMatch(/before 28 Sep/);
    expect(fieldAttribution('translation', { model: 'x' }, gradeField)).toBeNull(); // no text, no entry
  });
  it('names correction passes from the field and the script from the text', async () => {
    expect(correctionPasses({ pipeline: 'agy-correct-lite-7558' })).toEqual(['agy-correct-lite-7558']);
    expect(correctionPasses({ source: 'volunteer-correction', correction: { id: 'c' } })).toEqual(['volunteer-correction']);
    expect(correctionPasses({ pipeline: 'agy-first-read-7701', source: 'ai' })).toEqual([]);
    const { scriptOf } = await loadProvenanceDeps();
    expect(dominantScript('<p>Ἐν ἀρχῇ ἦν ὁ λόγος</p> p. 3', scriptOf)).toBe('Greek');
    expect(dominantScript('In principio erat verbum', scriptOf)).toBe('Latin');
  });
  it('backfill: a page whose text changed since the check is unknown, never the model now on it', async () => {
    const deps = await loadProvenanceDeps();
    const page = { id: 'p1', page_number: 4, ocr: { data: 'new text', model: 'gemini-3.8-flash-low', source: 'ai', updated_at: new Date('2026-11-18'), engine: { schema: 'gemini-engine/1', name: 'gemini', model: 'gemini-3.8-flash-low' } }, translation: { data: 'en' } };
    const tp = { page_number: 4, page_id: 'p1', ocr_model: 'gemini-3-flash-preview', translation_model: null, hash_of: 'judged text', ocr_hash: contentHash('old text'), translation_hash: contentHash('en') };
    const e = backfillEntry(tp, page, 'mdz', deps);
    expect(e.ocr).toMatchObject({ model: null, known: false, unknown_reason: 'unknown — rewritten after check' });
    const same = backfillEntry({ ...tp, ocr_hash: contentHash('new text'), ocr_model: 'gemini-3.8-flash-low' }, page, 'mdz', deps);
    expect(same.ocr).toMatchObject({ model: 'gemini-3.8-flash-low', known: true });
    expect(same).toMatchObject({ as_of: 'backfill', image_provider: 'mdz', script: 'Latin' });
    // The text is the same but the record moved: not trusted.
    expect(backfillEntry({ ...tp, ocr_hash: contentHash('new text') }, page, 'mdz', deps).ocr.known).toBe(false);
    // A live check records the entry the same way (as_of check).
    expect(pageProvenanceEntry(page, { image_provider: 'mdz' }, deps).as_of).toBe('check');
  });
});

/** units for `books` books of one cell, each with `pages` pages from `model`, `errBooks` of them with every page wrong. */
function books(cell: string, model: string, n: number, errShare: number, prefix = model, pages = 5) {
  const out: object[] = [];
  for (let b = 0; b < n; b++) for (let p = 0; p < pages; p++) out.push({ book_id: `${cell}:${prefix}:${b}`, cell, model, y: (b + 0.5) / n < errShare ? 1 : 0 });
  return out;
}
const byModel = (u: { model: string }) => ({ level: u.model, group: 'all' });

describe('pageFactor: within-cell comparison', () => {
  it('finds no model gap where the marginal gap is only language', () => {
    // A reads Hebrew (60% bad) and Latin (10% bad) a little; B reads mostly Hebrew. Inside each cell they are equal.
    const units = [...books('Hebrew/print', 'A', 20, 0.6), ...books('Hebrew/print', 'B', 60, 0.6), ...books('Latin/print', 'A', 60, 0.1), ...books('Latin/print', 'B', 20, 0.1)];
    const pop = { 'Hebrew/print': 2000, 'Latin/print': 6000 };
    const f = pageFactor(units, pop, byModel, { draws: 200 });
    const marginal = (m: string) => { const u = units.filter((x: any) => x.model === m) as any[]; return u.reduce((a, x) => a + x.y, 0) / u.length; };
    expect(marginal('B') - marginal('A')).toBeGreaterThan(0.2); // what a raw marginal comparison would report
    expect(f.pooled).toHaveLength(1);
    expect(Math.abs(f.pooled[0].diff)).toBeLessThan(0.01);
    expect(f.pooled[0].beyond).toBe(false);
    for (const c of f.cells) expect(Math.abs(c.contrasts[0].diff)).toBeLessThan(0.01);
  });
  it('finds a real within-cell gap, weights the pooled contrast by cell, and flags it', () => {
    const units = [...books('Latin/print', 'A', 30, 0.1), ...books('Latin/print', 'B', 30, 0.5), ...books('German/print', 'A', 30, 0.1), ...books('German/print', 'B', 30, 0.1)];
    const pop = { 'Latin/print': 3000, 'German/print': 1000 };
    const f = pageFactor(units, pop, byModel, { draws: 300 });
    const latin = f.cells.find((c: any) => c.cell === 'Latin/print')!.contrasts[0];
    expect(latin).toMatchObject({ a: 'A', b: 'B', books_a: 30, books_b: 30, indicative: false, beyond: true });
    expect(latin.diff).toBeCloseTo(-0.4, 5);
    expect(f.pooled[0].diff).toBeCloseTo((3000 * -0.4 + 1000 * 0) / 4000, 5);
    const flags = modelGapFlags({ ocr: f });
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ lane: 'ocr', cell: 'Latin/print' });
    // The interval comes from resampling books: 30 books × 5 identical pages is not 150 independent pages.
    expect(latin.ci[1] - latin.ci[0]).toBeGreaterThan(0.25);
  });
  it('marks a comparison under the floor indicative and does not flag it', () => {
    const units = [...books('Latin/print', 'A', INDICATIVE_BELOW - 1, 0.0), ...books('Latin/print', 'B', 40, 0.9)];
    const f = pageFactor(units, { 'Latin/print': 3000 }, byModel, { draws: 200 });
    const c = f.cells[0].contrasts[0];
    expect(c.books_a).toBe(INDICATIVE_BELOW - 1);
    expect(c.indicative).toBe(true);
    expect(c.beyond).toBe(true);
    expect(modelGapFlags({ ocr: f })).toHaveLength(0);
    expect(f.cells[0].levels.find((l: any) => l.level === 'A').indicative).toBe(true);
    expect(f.cells[0].levels.find((l: any) => l.level === 'B').indicative).toBe(false);
  });
  it('never compares inside other/<form>', () => {
    const units = [...books('other/print', 'A', 30, 0.1), ...books('other/print', 'B', 30, 0.9)];
    const f = pageFactor(units, { 'other/print': 900 }, byModel, { draws: 50 });
    expect(f.cells).toHaveLength(0);
    expect(f.pooled).toHaveLength(0);
  });
  it('gives a one-book side an interval, not a point', () => {
    const units = [...books('Latin/print', 'A', 1, 0), ...books('Latin/print', 'B', 30, 0.2)];
    const f = pageFactor(units, { 'Latin/print': 3000 }, byModel, { draws: 100 });
    const a = f.cells[0].levels.find((l: any) => l.level === 'A');
    expect(a.ci[1]).toBeGreaterThan(0.2);
    expect(f.cells[0].contrasts[0].se).toBeGreaterThan(0.1);
  });
  it('compares processing periods only within a model, each against the one before', () => {
    const units = [
      ...books('Latin/print', 'A|2026-04', 25, 0.4, 'a4'), ...books('Latin/print', 'A|2026-10', 25, 0.1, 'a10'), ...books('Latin/print', 'A|2026-11', 25, 0.1, 'a11'),
      ...books('Latin/print', 'B|2026-10', 25, 0.1, 'b10'),
    ];
    const f = pageFactor(units, { 'Latin/print': 3000 }, (u: { model: string }) => ({ level: u.model, group: u.model.split('|')[0] }), { draws: 100, pairs: 'adjacent', order: (x: string) => x.split('|')[1] });
    const pairs = f.cells[0].contrasts.map((c: any) => `${c.a} vs ${c.b}`);
    expect(pairs).toEqual(['A|2026-10 vs A|2026-04', 'A|2026-11 vs A|2026-10']);
  });
});

describe('periods, ages and the sample row', () => {
  it('buckets processing dates and import ages', () => {
    expect(periodOf('2026-11-03T00:00:00Z')).toBe('2026-11');
    expect(periodOf('2026-11-03T00:00:00Z', 'quarter')).toBe('2026-Q4');
    expect(periodOf(null)).toBe('no date');
    expect(importAgeBand('2026-10-01', '2026-11-15')).toBe('1–3 months');
    expect(importAgeBand(null, '2026-11-15')).toBe('import date not recorded');
  });
  it('sampleRow carries each judged page: its outcome by stage, served or not, and its provenance', () => {
    const r = {
      book_id: 'b', run_id: 'r', method_version: '2', checked_at: '2026-11-15T00:00:00Z', verdict: 'caveat', pages_read: [3, 4, 5],
      frame: { cell: 'Latin/print', page_provenance: [{ page_number: 3, ocr: known('m') }] },
      exposure: [{ page_number: 3, exposure: 'served' }, { page_number: 4, exposure: 'served' }, { page_number: 5, exposure: 'no_english' }],
      page_findings: [{ page_number: 3, errors: [{ stage: 'ocr' }] }, { page_number: 4, errors: [{ stage: 'translation' }] }, { page_number: 5, wrong_page: true, errors: [] }],
    };
    const s = sampleRow(r, null);
    expect(s.judged_pages).toEqual([
      { page: 3, served: true, prov: r.frame.page_provenance[0], ocr_err: true, en_err: false, wrong_page: false },
      { page: 4, served: true, prov: null, ocr_err: false, en_err: true, wrong_page: false },
      { page: 5, served: false, prov: null, ocr_err: false, en_err: false, wrong_page: true },
    ]);
  });
  it("an 'other'-stage error is neither model's, and a row with no recorded exposure has served = null", () => {
    const r = {
      book_id: 'b', run_id: 'r', method_version: '2', checked_at: '2026-11-15T00:00:00Z', verdict: 'caveat', pages_read: [3],
      frame: { cell: 'Latin/print' }, exposure: [{ page_number: 3, exposure: 'unrecorded' }],
      page_findings: [{ page_number: 3, errors: [{ stage: 'other', problem: 'page break: x' }] }],
    };
    expect(sampleRow(r, null).judged_pages).toEqual([{ page: 3, served: null, prov: null, ocr_err: false, en_err: false, wrong_page: false }]);
  });
});

describe('Fable review fixes (#581)', () => {
  const row = { book_id: 'b', cell: 'Latin/print', checked_at: '2026-11-15T00:00:00Z' };
  it('a wrong leaf is counted for neither model', () => {
    const a = attributeUnits(row, [{ page: 1, ocr_err: false, en_err: true, served: true, wrong_page: true, prov: { ocr: known('m'), translation: known('t') } }]);
    expect(a.ocr).toHaveLength(0); expect(a.translation).toHaveLength(0); expect(a.excluded.wrong_page).toBe(1);
  });
  it('unrecorded exposure counts the English as unknown, not absent', () => {
    const a = attributeUnits(row, [{ page: 1, ocr_err: false, en_err: false, served: null, prov: { ocr: known('m'), translation: known('t') } }]);
    expect(a.translation).toHaveLength(0); expect(a.unknown.translation).toBe(1); expect(a.ocr).toHaveLength(1);
  });
  it('a human grade is never credited to a model, and a written_at after the check is dropped', () => {
    const a = attributeUnits(row, [{ page: 1, ocr_err: false, en_err: false, served: false,
      prov: { ocr: { ...known('m'), grade: 'human' }, translation: null } },
    { page: 2, ocr_err: false, en_err: false, served: false, prov: { ocr: { ...known('m'), written_at: '2026-11-18T00:00:00Z' }, translation: null } }]);
    expect(a.unknown.ocr).toBe(1); expect(a.ocr).toHaveLength(1); expect(a.ocr[0].written_at).toBeNull();
  });
  it('fieldAttribution: a person is unknown, an assistant-drafted correction is the assistant, generated_at wins over updated_at', () => {
    const grade = (g: string) => () => ({ grade: g });
    expect(fieldAttribution('ocr', { model: 'gemini-x', source: 'volunteer-correction' }, grade('human')).known).toBe(false);
    const asst = fieldAttribution('ocr', { model: 'gemini-x', correction: { assistant_model: 'claude-y' } }, grade('recorded_on_page'));
    expect(asst.model).toBe('claude-y');
    const w = fieldAttribution('ocr', { model: 'm', generated_at: '2026-10-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' }, grade('recorded'));
    expect(w.written_at.toISOString()).toBe('2026-10-01T00:00:00.000Z');
  });
  it("'no date' is never an adjacent period", () => {
    const units = [] as any[];
    for (let i = 0; i < 6; i++) for (const p of ['2026-10', 'no date']) units.push({ book_id: `b${i}${p}`, cell: 'Latin/print', y: i % 2, model: 'A', written_at: p === 'no date' ? null : `${p}-05T00:00:00Z` });
    const f = pageFactor(units, { 'Latin/print': 1000 }, (u: any) => ({ level: `A|${periodOf(u.written_at)}`, group: 'A' }), { draws: 50, pairs: 'adjacent', order: (x: string) => x.split('|')[1] });
    expect(f.cells[0].contrasts).toHaveLength(0);
  });
  it('a pooled contrast is indicative when most of its weight sits on a cell under the floor', () => {
    const units = [] as any[];
    const add = (cell: string, n: number) => { for (let i = 0; i < n; i++) for (const m of ['A', 'B']) units.push({ book_id: `${cell}${m}${i}`, cell, y: m === 'A' ? 1 : (i % 3 === 0 ? 1 : 0), model: m }); };
    add('Latin/print', 3); add('German/print', 25);
    const f = pageFactor(units, { 'Latin/print': 6000, 'German/print': 500 }, (u: any) => ({ level: u.model, group: 'all' }), { draws: 100 });
    const p = f.pooled[0];
    expect(p.books_a).toBeGreaterThanOrEqual(INDICATIVE_BELOW);
    expect(p.weight_at_floor).toBeLessThan(0.5);
    expect(p.indicative).toBe(true);
  });
});
