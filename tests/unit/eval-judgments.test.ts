/**
 * #2151: the evaluation store's row mappers. A lane_judge row keeps its arm's route, writer and level; a book_checks
 * paired-fifths-check page that lane_judge mirrors carries dup_of, so a page count that filters dup_of: null counts it once.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error untyped .mjs
import { modelOfRoute, effortOfRoute, drawOf, periodOf, fromLaneJudge, fromBookCheck } from '../../scripts/eval/store/build-judgments.mjs';

describe('eval_judgments mappers (#2151)', () => {
  it('names the writer of a route by its last stage, and its level', () => {
    expect(modelOfRoute('lite>opus-correct')).toBe('claude-opus-5-5');
    expect(modelOfRoute('agy-h4-low@4-read')).toBe('gemini-4-hydrogen');
    expect(modelOfRoute('lite')).toBe('gemini-3.1-flash-lite');
    expect(modelOfRoute('model:gemini-2.5-flash')).toBe('gemini-2.5-flash');
    expect(modelOfRoute('paired-fifths-check')).toBe(null);
    expect(effortOfRoute('agy-h4-low@4-read')).toBe('low');
    expect(effortOfRoute('lite>agy-flash-low')).toBe('low');
    expect(effortOfRoute('lite')).toBe(null);
  });
  it('maps draws and periods', () => {
    expect(drawOf('random')).toBe('random');
    expect(drawOf('risk-top-decile')).toBe('risk');
    expect(drawOf('lane-b-written')).toBe('picked');
    expect(drawOf(null)).toBe('unknown');
    expect(periodOf(1612)).toBe('1600s');
    expect(periodOf(null)).toBe(null);
  });
  it('takes accept / wrong text from the instrument, and the writer of a mirrored row from its check', () => {
    const v = { _id: 'x1', origin: 'test', book_id: 'b', page_id: 'p', page_number: 3, route: 'paired-fifths-check', task: 'translation', lang: 'Latin',
      test: { id: 't', verdict_id: 'c0ffee0000000000000000aa:3:translation', rep: 0 }, judge: { model_reported: 'claude-opus-5-5' },
      verdict: { accept: false, fidelity: 4, defects: [{ severity: 'wrong_text' }] }, outcome: { accept: false, wrong_text: true }, selection: 'random' };
    const prov = new Map([['c0ffee0000000000000000aa:3', { ocr_model: 'gemini-3.1-flash-lite', translation_model: 'gemini-3-flash-preview' }]]);
    const r = fromLaneJudge(v, { prov });
    expect(r._id).toBe('lj:x1');
    expect(r.model).toBe('gemini-3-flash-preview');
    expect(r.model_from).toBe('book_checks.text_provenance');
    expect(r.verdict).toMatchObject({ accept: false, wrong_text: true, serious: true });
    expect(r.language).toBe('latin');
    expect(r.draw).toBe('random');
  });
  it('marks a book_checks page lane_judge mirrors', () => {
    const c = { _id: 'c0ffee0000000000000000aa', book_id: 'b', method_id: 'paired-fifths-check', pages_read: [3, 4], page_findings: [{ page_number: 3, errors: [{ stage: 'ocr' }] }],
      text_provenance: [{ page_number: 3, page_id: 'p3', ocr_model: 'm' }, { page_number: 4, page_id: 'p4' }], reader: { model: 'claude-opus-5-5' } };
    const rows = fromBookCheck(c, { mirrored: new Set(['c0ffee0000000000000000aa:3']) });
    expect(rows).toHaveLength(2);
    expect(rows[0].dup_of).toBe('lane_judge:c0ffee0000000000000000aa:3');
    expect(rows[0].verdict).toMatchObject({ serious: true, serious_ocr: true, serious_translation: false });
    expect(rows[1].dup_of).toBe(null);
    expect(rows[1].verdict.serious).toBe(false);
  });
});
