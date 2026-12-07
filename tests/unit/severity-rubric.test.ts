// PRIOR ART: tests/paired-fifths.test.ts pins the v3 check's use of the rubric; this pins the repair queue's (#656).
import { describe, expect, it } from 'vitest';
import { ocrCriticalErrors, isSureCritical } from '../../scripts/lib/severity-rubric.mjs';

describe('ocrCriticalErrors: the repair queue selects on critical (#656)', () => {
  const row = (notes: object[] | null, errors: object[] = []) => ({ source: 'book_checks', notes, errors });

  it('a graded transcription critical is selected; a graded major is not, even when the old label was wrong_text', () => {
    const r = row([
      { layer: 'transcription', severity: 'misleads', severity_v2: 'critical', severity_v2_sure: true, class: 'O7', what: '342 read as 142', quote: '142' },
      { layer: 'transcription', severity: 'wrong_text', severity_v2: 'major', severity_v2_sure: true, class: 'O6', what: 'w' },
    ]);
    const out = ocrCriticalErrors(r);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ stage: 'ocr', class: 'O7', critical_by: 'severity_v2', sure: true, bad: '142' });
  });
  it('an ungraded defect falls back to its old wrong_text label', () => {
    const out = ocrCriticalErrors(row([{ layer: 'transcription', severity: 'wrong_text', what: 'w' }, { layer: 'transcription', severity: 'misleads', what: 'w' }]));
    expect(out.map((e) => e.critical_by)).toEqual(['wrong_text']);
  });
  it('English defects are not OCR repairs', () => {
    expect(ocrCriticalErrors(row([{ layer: 'english', severity: 'wrong_text', severity_v2: 'critical', severity_v2_sure: true, what: 'w' }]))).toEqual([]);
  });
  it('break and wrong-leaf findings are kept whatever the defects say', () => {
    const out = ocrCriticalErrors(row([], [
      { stage: 'ocr', kind: 'carry_over', raw_kind: 'carry_over', severity: 'serious', problem: 'page break: carry_over' },
      { stage: 'translation', kind: 'carry_over', raw_kind: 'carry_over', severity: 'serious' },
      { stage: 'other', kind: 'wrong_leaf', class: 'I1', severity: 'serious', problem: 'wrong page' },
      { stage: 'ocr', kind: 'confabulation', class: 'O1', severity: 'serious', problem: 'from a misleads defect' },
    ]));
    expect(out.map((e) => e.critical_by)).toEqual(['break', 'break']);
    expect(out[1]).toMatchObject({ kind: 'wrong_leaf' });
  });
  it('a row from another source, or without page_notes, keeps the old serious rule', () => {
    const errors = [{ stage: 'ocr', severity: 'serious' }, { stage: 'ocr', severity: 'moderate' }, { stage: 'translation', kind: 'wrong_leaf', severity: 'serious' }];
    expect(ocrCriticalErrors({ source: 'spare_audit', errors })).toHaveLength(2);
    expect(ocrCriticalErrors({ source: 'book_checks', notes: null, errors }).map((e) => e.critical_by)).toEqual(['serious', 'serious']);
  });
  it('isSureCritical needs both the grade and sure', () => {
    expect(isSureCritical({ severity_v2: 'critical', severity_v2_sure: true })).toBe(true);
    expect(isSureCritical({ severity_v2: 'critical', severity_v2_sure: false })).toBe(false);
    expect(isSureCritical({ severity: 'wrong_text' })).toBe(false);
  });
});

describe('attachSeverityV2: the back-score writes beside severity, never over it (#656)', () => {
  const fakeDb = () => { const calls: any[] = []; return { calls, collection: () => ({ bulkWrite: async (ops: any[]) => { calls.push(...ops); return { modifiedCount: ops.length }; } }) }; };
  const item = { row: '0123456789abcdef01234567', pi: 2, di: 1, quote: 'q', what: 'w', severity_v2: 'critical', severity_v2_sure: true, severity_v2_by: { model: 'm', method: 'text-regrade-656', at: new Date() } };
  it('filters on the defect still holding its quote and what, and on no grade yet', async () => {
    const { attachSeverityV2 } = await import('../../scripts/lib/book-checks.mjs');
    const db = fakeDb();
    expect(await attachSeverityV2(db, [item])).toEqual({ attached: 1, not_written: 0 });
    const { filter, update } = db.calls[0].updateOne;
    expect(filter['page_notes.2.defects.1.quote']).toBe('q');
    expect(filter['page_notes.2.defects.1.what']).toBe('w');
    expect(filter['page_notes.2.defects.1.severity_v2']).toEqual({ $exists: false });
    expect(filter['page_notes.2.defects.1.severity']).toEqual({ $exists: true });
    expect(Object.keys(update.$set)).not.toContain('page_notes.2.defects.1.severity');
  });
  it('refuses a grade off the rubric or without provenance', async () => {
    const { attachSeverityV2 } = await import('../../scripts/lib/book-checks.mjs');
    await expect(attachSeverityV2(fakeDb(), [{ ...item, severity_v2: 'serious' }])).rejects.toThrow(/severity_v2 refused/);
    await expect(attachSeverityV2(fakeDb(), [{ ...item, severity_v2_by: { model: 'm' } }])).rejects.toThrow(/severity_v2_by/);
  });
});
