/**
 * v3 #553: the paired-fifths check's agy Opus backend (reader fields, accounts) and the calibration's pre-registered
 * scoring (kappa, the decision rule). The guard exception itself is pinned in agy-gemini-only.test.ts.
 */
import { describe, it, expect } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { readerOf, agyAccounts, accountName, JUDGES, METHOD } from '../../scripts/eval/paired-fifths-check.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { kappa, decide, PREREG } from '../../scripts/eval/agy-judge-calibration-553/run.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { buildBookCheck } from '../../scripts/lib/book-checks.mjs';

describe('paired-fifths-check judge backends', () => {
  it('records how the reader was reached', () => {
    expect(JUDGES).toEqual(['claude-p', 'agy-opus']);
    // Calls from before #553 carry no via: they were claude -p.
    expect(readerOf([{ model: 'claude-opus-5-5' }])).toEqual({ kind: 'model', model: 'claude-opus-5-5', image_opened: true, via: 'claude-p' });
    expect(readerOf([{ model: 'claude-opus-5-5-high', via: 'agy', pool: '.agy-milo' }, { via: 'agy', pool: '.agy-milo' }]))
      .toMatchObject({ via: 'agy', pool: '.agy-milo' });
    expect(readerOf([{ model: 'claude-opus-5-5-high', via: 'agy', pool: 'default' }, { via: 'agy', pool: '.agy-james' }]).pool).toBe('mixed');
    // v3#604: the row carries the book's judge calls, failed attempts included, never fewer than the verdicts kept.
    const five = Array.from({ length: 5 }, () => ({ model: 'claude-opus-5-5' }));
    expect(readerOf(five, { attempts: 7 }).calls).toBe(7);
    expect(readerOf(five, { attempts: 0 }).calls).toBe(5); // a book resumed from an evidence file written before the counter
    expect(readerOf(five).calls).toBeUndefined();
  });
  it('rotates over the default login and every POOL_HOMES login present', () => {
    const present = new Set(['/h/.agy-a/.gemini/antigravity-cli/antigravity-oauth-token']);
    expect(agyAccounts(['/h/.agy-a', '/h/.agy-b'], (f: string) => present.has(f))).toEqual(['', '/h/.agy-a']);
    expect(accountName('')).toBe('default');
    expect(accountName('/h/.agy-a')).toBe('.agy-a');
  });
  it('keeps reader.via and reader.pool on the row, and refuses an empty one', () => {
    const row = {
      book_id: 'b', checked_at: new Date('2026-11-19T00:00:00Z'), method_id: 'paired-fifths-check', method_version: METHOD.version, run_id: 'r',
      pages_read: [1], verdict: 'show', evidence_path: 'e', text_provenance: [{ page_number: 1, ocr_model: 'm', translation_model: 'm' }],
      exposure: [{ page_number: 1, exposure: 'served' }],
    };
    const r = buildBookCheck({ ...row, reader: { kind: 'model', model: 'claude-opus-5-5-high', image_opened: true, via: 'agy', pool: '.agy-james' } });
    expect(r.reader).toEqual({ kind: 'model', model: 'claude-opus-5-5-high', image_opened: true, via: 'agy', pool: '.agy-james' });
    expect(() => buildBookCheck({ ...row, reader: { kind: 'model', model: 'x', image_opened: true, via: '' } })).toThrow(/reader\.via/);
  });
});

describe('agy judge calibration scoring (pre-registered)', () => {
  it('computes Cohen\'s kappa', () => {
    expect(kappa([['fix', 'fix'], ['caveat', 'caveat']])).toBe(1);
    // 50% observed, 50% expected by chance: no agreement beyond chance.
    expect(kappa([['fix', 'fix'], ['fix', 'caveat'], ['caveat', 'fix'], ['caveat', 'caveat']])).toBeCloseTo(0);
  });
  it('decides by the bar written before any call', () => {
    const ok = { carry_over: { caught: 10, judged: 10 }, wrong_leaf: { caught: 9, judged: 10 }, page_defect: { caught: 5, judged: 10 } };
    expect(decide({ n: 30, agreement: 0.9, fixDiffPts: 6.7, controls: ok }).result).toBe('PASS');
    expect(decide({ n: 30, agreement: 0.8, fixDiffPts: 0, controls: ok }).result).toBe('FAIL');
    expect(decide({ n: 30, agreement: 0.9, fixDiffPts: -13.3, controls: ok }).result).toBe('FAIL');
    expect(decide({ n: 30, agreement: 0.9, fixDiffPts: 0, controls: { ...ok, wrong_leaf: { caught: 8, judged: 10 } } }).result).toBe('FAIL');
    expect(decide({ n: 24, agreement: 1, fixDiffPts: 0, controls: ok }).result).toBe('NO DECISION');
    expect(PREREG.bar).toMatchObject({ agreement: 0.85, control_catch: 9, fix_rate_diff_pts: 10 });
  });
});
