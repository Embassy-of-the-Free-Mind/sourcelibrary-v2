// #2182 step 1: what the pipeline wrote yesterday, by engine and prompt, and how often each quality stage fired.
import { describe, expect, it } from 'vitest';
import { armOfPrompt, promptLabel, rollUpWrites, byEngine, stageFirings, declaredCounts, formatWhatRan } from '../../scripts/lib/what-ran.mjs';
import { STAGES } from '../../scripts/lib/route-stages.mjs';

describe('armOfPrompt', () => {
  it('reads the prompt stamps the writers leave', () => {
    expect(armOfPrompt('Plain Translation', '22')).toBe('plain');
    expect(armOfPrompt('Standard Translation', '21')).toBe('inline');
    expect(armOfPrompt('Latin Translation (Neo-Latin)', '2')).toBe('inline');
    expect(armOfPrompt('English Modernization', 'v1')).toBe('inline');
    expect(armOfPrompt(null, 'v10')).toBe('inline'); // a legacy Batch stamp: a version, no name
    expect(armOfPrompt(null, null)).toBe('unstamped');
    expect(armOfPrompt('Correction written by eye against the page image in a Claude Code session', '1')).toBe('other');
    expect(armOfPrompt('opus-cited-read-2108 corrector v1 (+ verifier v1 findings applied)', '1')).toBe('other');
    expect(armOfPrompt('seam pass #8399: opus-reference single-join label + minimal edge repair', '21')).toBe('other');
  });
  it('labels', () => {
    expect(promptLabel('Plain Translation', '22')).toBe('Plain Translation 22');
    expect(promptLabel(null, 'v10')).toBe('(no prompt name) v10');
    expect(promptLabel(null, null)).toBe('(no prompt stamp)');
  });
});

describe('rollUpWrites', () => {
  const groups = [
    { model: 'gemini-4-hydrogen-low', prompt: 'Standard Translation', version: '21', lane: 'agy-flash-translate', edit_site: null, book_id: 'a', n: 10 },
    { model: 'gemini-4-hydrogen-low', prompt: 'Standard Translation', version: '21', lane: 'agy-flash-translate', edit_site: null, book_id: 'b', n: 5 },
    { model: 'gemini-3.8-flash-low', prompt: 'Standard Translation', version: '21', lane: null, edit_site: 'seam-repair-6742', book_id: 'c', n: 3 },
  ];
  const langOf = new Map([['a', 'Latin'], ['b', 'Latin; Greek'], ['c', 'German']]);
  it('splits reads from edits and keeps the book language of a read', () => {
    const rows = rollUpWrites(groups, langOf);
    expect(rows).toEqual([
      { model: 'gemini-4-hydrogen-low', prompt: 'Standard Translation 21', arm: 'inline', kind: 'read', site: null, lane: 'agy-flash-translate', language: 'latin', pages: 15, books: 2 },
      { model: 'gemini-3.8-flash-low', prompt: 'Standard Translation 21', arm: 'inline', kind: 'edit', site: 'seam-repair-6742', lane: null, language: 'german', pages: 3, books: 1 },
    ]);
    expect(byEngine(rows).map((r) => [r.model, r.kind, r.pages])).toEqual([['gemini-4-hydrogen-low', 'read', 15], ['gemini-3.8-flash-low', 'edit', 3]]);
  });
});

describe('stageFirings', () => {
  const translationRows = [{ model: 'm', prompt: 'p', arm: 'other', kind: 'edit', site: 'seam-repair-6742', pages: 40, books: 7 }];
  const out = stageFirings({
    seamRows: [{ run: 'seam-pass-8399-20261201T0100', pages: 3 }, { run: 'seam-repair-6742-20261201', pages: 9 }],
    notesDocs: [{ source: 'notes-step/v3' }, { source: 'notes-step/v3' }],
    translationRows,
    verdicts: [{ lane_judge: true }, { pairs: true }, { pairs: true }],
    checks: [{ run_id: 'pf-daily-20261127-1' }, { run_id: 'spare-pf-20261127' }],
  }, STAGES);
  const by = Object.fromEntries(out.map((s: { stage: string }) => [s.stage, s]));
  it('has one row per route-stages stage, in its order', () => {
    expect(out.map((s: { stage: string }) => s.stage)).toEqual(STAGES.map((s: { id: string }) => s.id));
  });
  it('counts each stage from its own product', () => {
    expect(by.seam_pass.count).toBe(3); // the seam-pass run only, not the repair's book_events row
    expect(by.notes_step.count).toBe(2);
    expect(by.seam_repair.count).toBe(40);
    expect(by.lane_judge.count).toBe(1);
    expect(by.production_pairs.count).toBe(2);
    expect(by.paired_fifths.count).toBe(1); // pf-daily only; spare-pf is another lane
  });
  it('a stage with no stored product is null with a reason, never 0', () => {
    for (const id of ['script_guard', 'boundary_detector', 'quality_score']) {
      expect(by[id].count).toBeNull();
      expect(String(by[id].why).length).toBeGreaterThan(20);
    }
  });
  it('a failed read is null, not 0', () => {
    const f = Object.fromEntries(stageFirings({ notesDocs: null, verdicts: null, checks: null }, STAGES).map((s: { stage: string }) => [s.stage, s]));
    expect(f.notes_step.count).toBeNull();
    expect(f.lane_judge.count).toBeNull();
    expect(f.paired_fifths.count).toBeNull();
  });
  it('a stage it has no rule for is null', () => {
    const [x] = stageFirings({}, [{ id: 'new_stage', label: 'new' }]);
    expect(x.count).toBeNull();
  });
});

describe('declaredCounts and formatWhatRan', () => {
  const table = {
    stages: [{ id: 'seam_pass', label: 'seam pass' }],
    routes: [
      { id: 'a', stages: { seam_pass: { runs: 'yes' } } },
      { id: 'b', stages: { seam_pass: { runs: 'partial' } } },
      { id: 'c', stages: { seam_pass: { runs: 'n/a' } } },
    ],
  };
  it('counts routes by what they declare, n/a left out', () => {
    expect(declaredCounts(table)).toEqual({ seam_pass: { yes: 1, partial: 1, no: 0, yes_routes: ['a'] } });
  });
  it('prints the two blocks', () => {
    const text = formatWhatRan({
      day: '2026-12-10',
      translation: [{ model: 'claude-opus-5-5', prompt: 'Standard Translation 21', arm: 'inline', kind: 'read', site: null, pages: 1635, books: 10 }],
      ocr: [],
      stages: [{ stage: 'seam_pass', label: 'seam pass', count: 0, unit: 'pages' }, { stage: 'quality_score', label: 'quality score', count: null, why: 'no date' }],
      declared: declaredCounts(table),
    }).join('\n');
    expect(text).toContain('Page work on 2026-12-10');
    expect(text).toContain('1,635 pages');
    expect(text).toContain('inline-notes prompt');
    expect(text).toContain('Quality stages on 2026-12-10');
    expect(text).toMatch(/seam pass\s+1 yes \/ 1 part\s+0 pages/);
    expect(text).toContain('not counted: no date');
  });
  it('says so when the snapshot has no count', () => {
    expect(formatWhatRan(null)[0]).toMatch(/not in the latest stage snapshot/);
  });
});

describe('the daily mail (#460) carries the same blocks', async () => {
  const { whatRanLines, formatText } = await import('../../scripts/lib/facet-day.mjs');
  const w = { day: '2026-12-10', translation: [], ocr: [], stages: [], declared: {} };
  it('only for the mail\'s own day', () => {
    expect(whatRanLines(w, '2026-12-10')[0]).toMatch(/^Page work on 2026-12-10/);
    expect(whatRanLines(w, '2026-12-11')[0]).toMatch(/not in the snapshot for 2026-12-11/);
    expect(whatRanLines(null, '2026-12-11')[0]).toMatch(/not in the snapshot/);
  });
  it('in the text mail', () => {
    const text = formatText({ day: '2026-12-10', facets: [], whatRan: w, queue: null, stale: null, staleLabel: {} });
    expect(text).toContain('Quality stages on 2026-12-10');
  });
});
