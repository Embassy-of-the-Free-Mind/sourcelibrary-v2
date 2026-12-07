// PRIOR ART: tests/unit/wrong-leaf-repair-627.test.ts (what the repair lane takes and writes). Nothing tests whether a
// repair is measured after it is written, which pages of a cell are re-checked, or when a cell stops; this does.
//
// Verdict fixtures are the agy replies of the 2026-11-20 repair dry run (p.11 of 69f6accf78ec39b89ca67024, stored text
// and correction), the same shape the Opus route judge returns (judgePrompt / parseVerdict).
import { describe, expect, it } from 'vitest';
import {
  cellStates, statusOf, wanted, drawPages, beforeText, afterVerdict, pairRel, reportMarkdown,
  routeCell, enReader, METHOD_ID, METHOD_VERSION, SETTLE_N, AUDIT_PER_WEEK, REPAIR_RUN_RE,
} from '../../scripts/audit/repair-recheck.mjs';
import { cellsFor } from '../../scripts/batch/wrong-leaf-repair.mjs';
import { buildBookCheck, readMethod } from '../../scripts/lib/book-checks.mjs';

const p11Stored = { accept: false, fidelity: 2, defects: [{ class: 'O5', severity: 'wrong_text', what: 'Truncated after the first title of the catalogue listing, omitting all prices.' }] };
const p11Corr = { accept: true, fidelity: 5, defects: [] };
const NOW = new Date('2026-11-20T18:00:00Z');
const pairsOf = (cell: string, better: number, same: number, worse: number, at = '2026-11-01T00:00:00Z') =>
  [...Array(better).fill('better'), ...Array(same).fill('same'), ...Array(worse).fill('worse')].map((rel, i) => ({ page_id: `${cell}-${i}`, cell, rel, at }));

describe('route cells', () => {
  it('names language, what was rewritten, and the English reader', () => {
    expect(routeCell({ lang: 'Latin', ocrRewritten: true, en: 'agy' })).toBe('latin/ocr+en/agy');
    expect(routeCell({ lang: undefined, ocrRewritten: false, en: 'opus' })).toBe('unknown/en/opus');
    expect(enReader({ model: 'gemini-3.8-flash-low', engine: { name: 'agy-cli' } })).toBe('agy');
    expect(enReader({ model: 'claude-opus-5-5' })).toBe('opus');
  });
  it('blocks a transcription repair by either cell it may end in, an English repair by its own', () => {
    const lane = { engine: 'gemini-3.8-flash+agy-cli' };
    expect(cellsFor({ lang: 'Latin', layer: 'ocr', why: 'wrong_leaf' }, lane)).toEqual(['latin/ocr+en/agy', 'latin/en/agy']);
    expect(cellsFor({ lang: 'Latin', layer: 'english', why: 'wrong_text' }, lane)).toEqual(['latin/en/agy']);
    expect(cellsFor({ lang: 'Pali', layer: 'english', why: 'wrong_text' }, { engine: 'claude-opus-5-5' })).toEqual(['pali/en/opus']);
  });
  it('the draw only takes run ids the repair lane makes', () => {
    expect(REPAIR_RUN_RE.test('wrong-leaf-repair-202611201535')).toBe(true);
    expect(REPAIR_RUN_RE.test('wrong-leaf-repair-202611201535-ocr')).toBe(false);
    expect(REPAIR_RUN_RE.test('wrong-leaf-fix-5021-20261101')).toBe(false);
  });
});

describe('cell status: 20 pages to settle, then 5 a week', () => {
  it('samples until 20', () => {
    const s = cellStates(pairsOf('latin/en/agy', 10, 5, 4), NOW).get('latin/en/agy')!;
    expect(s).toMatchObject({ n: 19, better: 10, same: 5, worse: 4, status: 'sampling' });
    expect(wanted(s)).toBe(1);
  });
  it('settles at 20 with worse <= 2, then audits 5 a week', () => {
    const old = pairsOf('latin/en/agy', 15, 3, 2);
    const s = cellStates(old, NOW).get('latin/en/agy')!;
    expect(s.status).toBe('settled');
    expect(wanted(s)).toBe(AUDIT_PER_WEEK);
    const thisWeek = [...old, ...pairsOf('latin/en/agy-x', 0, 3, 0, '2026-11-19T00:00:00Z').map((p) => ({ ...p, cell: 'latin/en/agy' }))];
    expect(wanted(cellStates(thisWeek, NOW).get('latin/en/agy')!)).toBe(2);
  });
  it('stops a cell with worse >= better over 20', () => {
    expect(statusOf({ n: 20, better: 6, same: 8, worse: 6 })).toBe('stopped');
    expect(wanted(cellStates(pairsOf('greek/ocr+en/agy', 6, 8, 6), NOW).get('greek/ocr+en/agy')!)).toBe(0);
  });
  it('a cell with 3+ worse but more better is watched, not settled and not stopped', () => {
    expect(statusOf({ n: 20, better: 12, same: 4, worse: 4 })).toBe('watch');
    expect(wanted({ n: 20, better: 12, same: 4, worse: 4, week: 0, status: 'watch' })).toBe(AUDIT_PER_WEEK);
  });
  it('an unseen cell wants the full 20', () => expect(wanted(undefined)).toBe(SETTLE_N));
});

describe('drawPages', () => {
  const rng = () => 0.5;
  const cand = (cell: string, n: number, books = n) => Array.from({ length: n }, (_, i) => ({ page_id: `${cell}:${i}`, book_id: `${cell}:b${i % books}`, cell }));
  it('takes no page from a stopped cell, and only the audit count from a settled one', () => {
    const states = cellStates([...pairsOf('a/en/agy', 6, 8, 6), ...pairsOf('b/en/agy', 18, 2, 0)], NOW);
    const got = drawPages([...cand('a/en/agy', 10), ...cand('b/en/agy', 10)], states, 100, rng);
    expect(got.filter((g) => g.cell === 'a/en/agy')).toHaveLength(0);
    expect(got.filter((g) => g.cell === 'b/en/agy')).toHaveLength(AUDIT_PER_WEEK);
  });
  it('shares a small cap across cells, and one page a book before a second', () => {
    const got = drawPages([...cand('a/en/agy', 6, 2), ...cand('b/en/agy', 6, 6)], new Map(), 6, rng);
    expect(got.filter((g) => g.cell === 'a/en/agy')).toHaveLength(3);
    const aBooks = got.filter((g) => g.cell === 'a/en/agy').slice(0, 2).map((g) => g.book_id);
    expect(new Set(aBooks).size).toBe(2);
  });
  it('never more than the cap, nor more than a cell wants', () => {
    expect(drawPages(cand('a/en/agy', 50), new Map(), 30, rng)).toHaveLength(SETTLE_N);
    expect(drawPages(cand('a/en/agy', 50), new Map(), 7, rng)).toHaveLength(7);
  });
});

describe('beforeText: the text the repair replaced', () => {
  const run = 'wrong-leaf-repair-202611201535';
  it("is the repair's own snapshot when it held text", () => {
    const revs = [{ run_id: run, data: 'old English', created_at: '2026-11-20T15:40:00Z' }, { run_id: 'x', data: 'older', created_at: '2026-11-01T00:00:00Z' }];
    expect(beforeText(revs, run)).toBe('old English');
  });
  it("is the withhold's snapshot when the repair found the English withheld (empty)", () => {
    const revs = [{ run_id: run, data: null, created_at: '2026-11-20T15:40:00Z' }, { run_id: 'withhold-x', data: 'withheld wrong-leaf English', created_at: '2026-11-19T00:00:00Z' }, { run_id: 'y', data: 'oldest', created_at: '2026-10-01T00:00:00Z' }];
    expect(beforeText(revs, run)).toBe('withheld wrong-leaf English');
  });
  it('is null when the repair did not write the field (negative control)', () => {
    expect(beforeText([{ run_id: 'other', data: 'x', created_at: '2026-11-20T00:00:00Z' }], run)).toBeNull();
  });
});

describe('verdicts', () => {
  it('a correction judged 5 over a stored 2 is better; the reverse is worse and is put back', () => {
    expect(pairRel(p11Stored, p11Corr)).toBe('better');
    expect(pairRel(p11Corr, p11Stored)).toBe('worse');
    expect(pairRel(p11Corr, { ...p11Corr })).toBe('same');
  });
  it('the after verdict: wrong_text is serious even when accepted', () => {
    expect(afterVerdict(p11Stored)).toMatchObject({ outcome: 'serious', page_verdict: 'fix' });
    expect(afterVerdict({ accept: true, fidelity: 5, defects: [{ severity: 'wrong_text', what: 'a dropped line' }] }).outcome).toBe('serious');
    expect(afterVerdict({ accept: true, fidelity: 4, defects: [{ severity: 'misleads' }] })).toEqual({ outcome: 'minor', page_verdict: 'caveat' });
    expect(afterVerdict(p11Corr)).toEqual({ outcome: 'clean', page_verdict: 'show' });
  });
  it('a row of the method builds against its method doc', () => {
    expect(readMethod(METHOD_ID).version).toBe(METHOD_VERSION);
    const row = buildBookCheck({
      book_id: 'b1', method_id: METHOD_ID, method_version: METHOD_VERSION, run_id: 'repair-recheck-x', checked_at: NOW, stages: ['translation'],
      reader: { kind: 'model', model: 'claude-opus-5-5', image_opened: true, via: 'claude-p' }, pages_read: [11], verdict: 'show', verdict_source: 'rule',
      evidence_path: '/tmp/recheck-verdicts.jsonl', text_provenance: [{ page_number: 11, ocr_model: 'claude-opus-5-5', translation_model: 'gemini-3.8-flash-low' }],
      exposure: [{ page_number: 11, exposure: 'served' }], page_notes: [{ page_number: 11, outcome: 'clean', defects: [] }], reader_warning: false,
      frame: { selection: 'picked', stratum: 'repaired-627', pairs: [{ page_id: 'p', page_number: 11, cell: 'french/ocr+en/agy', before_fidelity: 2, after_fidelity: 5, rel: 'better', reverted: false }] },
    });
    expect(row).toMatchObject({ method_id: METHOD_ID, reader_warning: false });
  });
});

describe('the weekly report', () => {
  it('lists every cell with better / same / worse and status', () => {
    const md = reportMarkdown(cellStates([...pairsOf('latin/ocr+en/agy', 15, 3, 2), ...pairsOf('greek/en/agy', 2, 1, 3)], NOW), { now: NOW });
    expect(md).toContain('| latin/ocr+en/agy | 20 | 15 | 3 | 2 | 0 | settled |');
    expect(md).toContain('| greek/en/agy | 6 | 2 | 1 | 3 | 0 | sampling |');
  });
});
