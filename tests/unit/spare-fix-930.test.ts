// PRIOR ART: tests/unit/wrong-leaf-repair-627.test.ts (the queue source's decisions) and spare-lane-drain.test.ts (what
// the drain starts). Neither covers the flag source (v3#930): which flagged pages a wave takes, the wave audit's line,
// (The window's order of work moved to spare-route-test-1409.test.ts with v3#1409.)
//
// Fixtures are copied, not invented: the book_checks row is pf-daily-20261124-risk on 6a2032a018654bf8e19032e5 (an Arabic
// manuscript, read 2026-11-24; problem texts cut to 60 characters), and the judge verdicts are the agy gemini-3.8-flash-low
// replies of this lane's 2026-11-24 dry wave spare-fix-202611242223 on p.18 of that book (…32f7) and p.355 of the 1492
// Canon medicinae (69dbc8601040d1d5e2098d1a).
import { describe, expect, it } from 'vitest';
import { englishFlag, flaggedBooks, bySeverity, liftWithoutEnglish, poolOpenForRepair, LANE, planFor, translationBatch, attemptedSince, auditRel, waveStands, bookTake, decide, reportMarkdown, containRunId, METHOD_ID } from '../../scripts/batch/wrong-leaf-repair.mjs';
import row from '../fixtures/spare-fix-930-row.json';

const p18 = { stored: { accept: false, fidelity: 1 }, corr: { accept: false, fidelity: 3 }, corr2: { accept: false, fidelity: 3 } };
const p355 = { stored: { accept: false, fidelity: 3 }, corr: { accept: false, fidelity: 2 }, corr2: { accept: false, fidelity: 2 } };

describe('which flagged pages a wave takes', () => {
  it('takes the English-flagged pages worth repairing, with their page ids', () => {
    const [b] = flaggedBooks([row]);
    expect(b.book_id).toBe('6a2032a018654bf8e19032e5');
    // p.7: serious, but no English finding; p.12: English flagged, fidelity 3 and no wrong_text (not worth a repair)
    expect(b.pages.map((p: { page_number: number }) => p.page_number)).toEqual([11, 18]);
    expect(b.pages[1]).toMatchObject({ page_id: '6a2032a018654bf8e19032f7', why: 'fidelity', layer: 'ocr' });
  });
  it('takes the worst book first: wrong leaf, then fidelity, then wrong_text; then more such pages; then newer', () => {
    const b = (id: string, at: string, ...whys: string[]) => ({ book_id: id, checked_at: at, pages: whys.map((why) => ({ why })) });
    const order = bySeverity([
      b('new-text', '2026-11-27T00:00:00Z', 'wrong_text', 'wrong_text', 'wrong_text'),
      b('old-leaf', '2026-11-20T00:00:00Z', 'wrong_leaf'),
      b('fid-1', '2026-11-26T00:00:00Z', 'fidelity', 'wrong_text'),
      b('fid-2', '2026-11-21T00:00:00Z', 'fidelity', 'fidelity'),
      b('text-old', '2026-11-22T00:00:00Z', 'wrong_text', 'wrong_text', 'wrong_text'),
    ]).map((x) => x.book_id);
    expect(order).toEqual(['old-leaf', 'fid-2', 'fid-1', 'new-text', 'text-old']);
  });
  it('reads a book from its newest row only', () => {
    const newer = { ...row, checked_at: '2026-11-25T00:00:00Z', run_id: 'spare-pf-20261125-main-1-uniform', page_findings: [], page_notes: [] };
    expect(flaggedBooks([newer, row])).toEqual([]);
  });
  it('an English finding is a translation-stage error, or a wrong_text defect in the English layer', () => {
    expect(englishFlag(row.page_notes.find((n) => n.page_number === 7), row.page_findings.find((f) => f.page_number === 7))).toBe(false);
    expect(englishFlag(row.page_notes.find((n) => n.page_number === 12), row.page_findings.find((f) => f.page_number === 12))).toBe(true);
    expect(englishFlag({ defects: [{ layer: 'english', severity: 'wrong_text' }] }, { errors: [] })).toBe(true);
    expect(englishFlag({ defects: [{ layer: 'english', severity: 'misleads' }] }, { errors: [{ stage: 'ocr' }] })).toBe(false);
  });
  it('skips a page this lane judged after the flag, not before', () => {
    const rows = [{ method_id: METHOD_ID, checked_at: '2026-11-24T22:00:00Z', pages_read: [18] }];
    expect(attemptedSince(rows, 18, row.checked_at)).toBe(true);
    expect(attemptedSince(rows, 11, row.checked_at)).toBe(false);
    expect(attemptedSince(rows, 18, '2026-11-25T00:00:00Z')).toBe(false);
  });
  it('takes whole books, one chunk at a time', () => {
    expect(bookTake(0, 90, 60)).toBe(60);   // a first book bigger than the wave is cut to it
    expect(bookTake(50, 8, 60)).toBe(8);
    expect(bookTake(55, 8, 60)).toBe(0);    // waits for the next wave whole
    expect(bookTake(60, 1, 60)).toBe(0);
  });
});

describe('what a flagged page gets', () => {
  const flagged = { why: 'fidelity', layer: 'ocr', en_flag: true };
  it('writes a correction better in both blind reads, without the by-eye row, though neither accepts it', () => {
    expect(decide(flagged, { outcome: 'corrected', ...p18 })).toMatchObject({ step: 'write', by_eye: false });
  });
  it('leaves a correction both reads rate worse', () => {
    expect(decide(flagged, { outcome: 'corrected', ...p355 }).step).toBe('left');
  });
  it('the queue source still needs the correction accepted twice', () => {
    expect(decide({ why: 'fidelity', layer: 'ocr' }, { outcome: 'corrected', ...p18 }).step).toBe('left');
  });
  it('re-translates a flagged page whose transcription Opus calls right', () => {
    expect(decide(flagged, { outcome: 'unchanged' }).step).toBe('translate');
    expect(decide({ why: 'fidelity', layer: 'ocr' }, { outcome: 'unchanged' }).step).toBe('done');
  });
});

describe('CONTAIN rows', () => {
  it('go under their own run id, so the book\'s repair row for the same run does not swallow them', () => {
    // book_checks keeps one row per (run, book); spare-fix-202611250047 lost 4 CONTAIN verdicts this way
    expect(containRunId('spare-fix-202611250047')).toBe('spare-fix-202611250047-contain');
    expect(containRunId('spare-fix-202611250047')).not.toBe('spare-fix-202611250047');
  });
});

describe('the wave audit and its line', () => {
  it('needs a second pair of calls to call a page worse', () => {
    expect(auditRel({ before: p355.stored, after: p355.corr })).toBeNull();
    expect(auditRel({ before: p355.stored, after: p355.corr, before2: p355.stored, after2: p355.corr2 })).toBe('worse');
    expect(auditRel({ before: p355.stored, after: p355.corr, before2: p355.corr2, after2: p355.stored })).toBe('same');
    expect(auditRel({ before: p18.stored, after: p18.corr })).toBe('better');
  });
  it('more than 2 of 10 worse stops the wave, scaled for a smaller sample', () => {
    expect(waveStands({ worse: 2, n: 10 })).toBe(true);
    expect(waveStands({ worse: 3, n: 10 })).toBe(false);
    expect(waveStands({ worse: 2, n: 5 })).toBe(false);
    expect(waveStands({ worse: 1, n: 5 })).toBe(true);
    expect(waveStands({ worse: 0, n: 0 })).toBe(true);
  });
  it('the report sums the waves and gives each undo', () => {
    const s = { pages: 60, books: 9, by_result: { 'corrected+translated': 20, translated: 10, left: 30 }, contain_rows: 2, audit: { better: 6, same: 3, worse: 1, judged: 10, stands: true }, usage: { opus: { calls: 50 }, agy: { judge_calls: 150, audit_calls: 22 } }, limits: { start: { weekly_pct: 93 }, end: { weekly_pct: 95 } }, undo: ['revert-run.mjs --run-id spare-fix-1-ocr', 'revert-run.mjs --run-id spare-fix-1'] };
    const md = reportMarkdown([s, s], { label: 'gex45, account week to 2026-11-26 22:00Z' });
    expect(md).toContain('2 wave(s), 120 flagged pages in 18 books');
    expect(md).toMatch(/and English re-translated \| 40 \|/);
    expect(md).toContain('12 better / 6 same / 2 worse of 20 judged; 0 wave(s) failed');
    expect(md).toContain('scripts/maintenance/revert-run.mjs --run-id spare-fix-1-ocr --apply');
  });
});

// The window's order of work (re-check, the week's paired-fifths round, route test, repair wave) is tested in
// tests/unit/spare-route-test-1409.test.ts since v3#1409 replaced the thin-pool fallback.

describe('an English finding over an unchecked flash-lite transcription (ocr-first-gate, #6865)', () => {
  it('is corrected against the image first, not re-translated on the draft', () => {
    expect(planFor({ layer: 'english', why: 'wrong_text' })).toBe('translate');
    expect(planFor({ layer: 'english', why: 'wrong_text', ocr_lite: true })).toBe('correct');
  });
  it('one unchecked lite page is left out of the batch instead of blocking it; an Opus-confirmed one is named as checked', () => {
    const items = [
      { page_id: 'a', ocr_written: true, ocr_lite: true },  // corrected this run
      { page_id: 'b', ocr_lite: false },                    // a non-lite transcription
      { page_id: 'c', ocr_lite: true, outcome: 'unchanged' }, // Opus read it against the image: right as it is
      { page_id: 'd', ocr_lite: true, outcome: 'no-answer' }, // nobody checked it
    ];
    const { list, dropped, checked } = translationBatch(items);
    expect(list.map((i) => i.page_id)).toEqual(['a', 'b', 'c']);
    expect(checked.map((i) => i.page_id)).toEqual(['c']);
    expect(dropped.map((i) => i.page_id)).toEqual(['d']);
  });
});

describe('a contained page corrected to a page that takes no English', () => {
  const withheld = { reason: 'wrong_leaf_by_check', withheld_at: '2026-11-20T00:00:00Z' };
  const page = (page_type: string) => ({ page_number: 260, page_type, ocr: { data: `<page-type>${page_type}</page-type>` }, translation_withheld: withheld });
  it('has its marker lifted when this run wrote the blank transcription', async () => {
    const { isTranslatablePage } = await import('../../scripts/lib/translate-core.mjs');
    expect(liftWithoutEnglish(page('blank'), { ocr_written: true }, isTranslatablePage)).toBe(true);
  });
  it('keeps it when the run wrote nothing, or the page is text', async () => {
    const { isTranslatablePage } = await import('../../scripts/lib/translate-core.mjs');
    expect(liftWithoutEnglish(page('blank'), { ocr_written: false }, isTranslatablePage)).toBe(false);
    expect(liftWithoutEnglish({ ...page('text'), ocr: { data: 'Lorem ipsum dolor sit amet '.repeat(20) } }, { ocr_written: true }, isTranslatablePage)).toBe(false);
  });
});

describe('the repair has its own Gemini share (Derek 2026-11-27, v3#930)', () => {
  it("opens a pool down to the other lanes' reserves, which every other lane stops above", async () => {
    const { weeklyReserve, LANE_RESERVES } = await import('../../scripts/lib/agy-pools.mjs');
    const now = Date.parse('2026-11-27T12:00:00Z');
    const reset = '2026-12-03T12:00:00Z';
    expect(LANE_RESERVES[LANE]).toBeGreaterThan(0);
    const others = weeklyReserve({ resetTime: reset, now, lane: LANE });
    const pool = (weekly: number, fiveHour = 0.9) => ({ weekly, fiveHour, weeklyReset: reset });
    expect(poolOpenForRepair(pool(others + 0.01), { weeklyReserve, now })).toBe(true);
    expect(poolOpenForRepair(pool(others - 0.01), { weeklyReserve, now })).toBe(false);
    expect(poolOpenForRepair(pool(others + 0.01, 0.2), { weeklyReserve, now })).toBe(false);
    // the band between the others' line and the full reserve is the repair's: another lane stops above it
    expect(weeklyReserve({ resetTime: reset, now, lane: 'enrich' })).toBeGreaterThan(others + 0.01);
  });
});
