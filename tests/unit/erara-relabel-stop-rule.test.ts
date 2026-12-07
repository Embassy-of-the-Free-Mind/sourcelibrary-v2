/* eslint-disable @typescript-eslint/no-explicit-any -- the plain-JS module under test is untyped */
/**
 * The relabel run's stop rule (scripts/maintenance/erara-relabel-484.mjs, v3#484). The first run stopped at book 304 of
 * 1,977 on one book that failed its check after the write (it was right; the check was wrong). Now a failed book is
 * undone and the run goes on, until failures pass a ceiling: K of the last N books tried, or P% once M are done.
 */
import { describe, it, expect } from 'vitest';
// @ts-ignore -- plain .mjs
import { parseFailCeiling, failCeilingReached, afterFailedCheck } from '../../scripts/lib/erara-relabel-plan.mjs';

const DEF = parseFailCeiling();
const run = (spec: string) => [...spec].map((c) => c === 'x');   // '.' a book relabelled, 'x' a book that failed

describe('parseFailCeiling', () => {
  it('defaults to 3 in 50 and 3% once 100 are done', () => expect(DEF).toEqual({ k: 3, n: 50, pct: 3, after: 100 }));
  it('reads the flags', () => expect(parseFailCeiling({ window: '5/200', rate: '2.5%@400' })).toEqual({ k: 5, n: 200, pct: 2.5, after: 400 }));
  it.each([['0/50', '3%@100'], ['60/50', '3%@100'], ['3-50', '3%@100'], ['3/50', '3'], ['3/50', '3%@0']])('refuses %s %s', (window, rate) => {
    expect(() => parseFailCeiling({ window, rate })).toThrow();
  });
});

describe('failCeilingReached', () => {
  it('goes on through two failures in a window', () => expect(failCeilingReached(run('x'.padEnd(20, '.') + 'x'), DEF)).toBeNull());
  it('stops at the third failure among the last 50', () => {
    expect(failCeilingReached(run('..x' + '.'.repeat(30) + 'x' + '.'.repeat(10) + 'x'), DEF)).toMatch(/3 of the last 45 books failed \(ceiling 3 in 50\)/);
  });
  it('does not count a failure that has left the window', () => {
    expect(failCeilingReached(run('xx' + '.'.repeat(48) + 'x'), DEF)).toBeNull();   // the first x is 51 books back
  });
  it('stops at 3% once 100 are done, even when no 50 in a row hold three', () => {
    const spread = run(('x' + '.'.repeat(32)).repeat(3) + '.'.repeat(1));   // 3 failures, 34 apart, 100 books
    expect(spread.length).toBe(100);
    expect(failCeilingReached(spread.slice(0, 99), DEF)).toBeNull();          // 99 books: the rate is not looked at yet
    expect(failCeilingReached(spread, DEF)).toMatch(/3 of 100 books failed, 3\.0%/);
  });
  it('goes on below the rate', () => expect(failCeilingReached(run(('x' + '.'.repeat(40)).repeat(4)), DEF)).toBeNull());   // 4 of 164, 2.4%
  it('never stops a run with no failure', () => expect(failCeilingReached(run('.'.repeat(500)), { k: 1, n: 50, pct: 0, after: 1 })).toBeNull());
});

describe('afterFailedCheck', () => {
  it('a book that is undone is reported and the run goes on', () => {
    expect(afterFailedCheck(['gate without the stamp says mixed {"aligned":3,"shift":2,"checked":5}'], { rows_restored: 132, new_row_deleted: true, rerender: 'ok' }))
      .toEqual({ outcome: 'NOT_VERIFIED_UNDONE', why: 'gate without the stamp says mixed {"aligned":3,"shift":2,"checked":5}', stop: false });
  });
  it('a book whose undo is refused stops the run, with both reasons', () => {
    const s = afterFailedCheck(['a', 'b'], { refused: "row 7's photo changed since the relabel" });
    expect(s).toEqual({ outcome: 'NOT_VERIFIED_UNDO_REFUSED', why: "a; b; undo refused: row 7's photo changed since the relabel", stop: true });
  });
});
