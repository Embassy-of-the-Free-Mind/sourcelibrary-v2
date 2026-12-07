/**
 * scripts/audit/production-pairs-audit.mjs (v3 #1381): when a cell with an admitted challenger and new books counts as
 * having got no pairs, and when no pairs is only the weight's bad luck.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error — .mjs without types
import { cellVerdict, alarmText, flowVerdict, TR_REASON, OCR_REASON } from '../../scripts/audit/production-pairs-audit.mjs';

const base = { fn: 'ocr', cell: 'latin-blank/print', weight: 1, new_books: 10, assigned: 10, drawn: 10, paired_pages: 30, stamped: 30, judged: 0 };

describe('cellVerdict', () => {
  it('passes a cell with live-stamped pairs', () => {
    expect(cellVerdict(base).status).toBe('ok');
  });
  it('fails a cell with new books and no assignment (the hook did not run)', () => {
    expect(cellVerdict({ ...base, assigned: 0, drawn: 0, paired_pages: 0, stamped: 0 }).status).toBe('fail');
  });
  it('fails drawn books whose read paired pages carry no live stamp', () => {
    const v = cellVerdict({ ...base, stamped: 0, read_paired: 4 });
    expect(v.status).toBe('fail');
    expect(v.why).toMatch(/stamp/);
  });
  it('waits on drawn books whose paired pages are not read yet (a first read goes in chunks)', () => {
    expect(cellVerdict({ ...base, stamped: 0, read_paired: 0 }).status).toBe('pending');
  });
  it('fails no draw when no draw was unlikely, and excuses it when it was likely', () => {
    expect(cellVerdict({ ...base, weight: 0.1, assigned: 100, drawn: 0, paired_pages: 0, stamped: 0 }).status).toBe('fail');
    expect(cellVerdict({ ...base, weight: 0.1, new_books: 3, assigned: 3, drawn: 0, paired_pages: 0, stamped: 0 }).status).toBe('expected-none');
  });
  it('does not fail a cell with no new books', () => {
    expect(cellVerdict({ ...base, new_books: 0 }).status).toBe('no-new-books');
  });
});

describe('lane stamps', () => {
  it('reads the routing row from the first-read translation reason', () => {
    expect(TR_REASON.exec('#380 first-read translation: row german-cli-agy4, gemini-3.8-flash+agy-cli (adopted on x)')?.[1]).toBe('german-cli-agy4');
    expect(OCR_REASON.test('#7701 first-read lane: visible book held x')).toBe(true);
    expect(OCR_REASON.test('#7701 first-read arm-c lane: x')).toBe(false);
  });
  it('names every failing cell in the alarm', () => {
    const { title, body } = alarmText([{ fn: 'ocr', cell: 'latin-blank/print', verdict: { why: 'x' } }], { experiment: 'pp-1', since: new Date('2026-12-01'), days: 14 });
    expect(title).toMatch(/1 cell/);
    expect(body).toMatch(/ocr latin-blank\/print: x/);
  });
});

// v3 #1549: the pairs drew and read for two days, none was judged, and nobody was told.
describe('flowVerdict', () => {
  const ok = { fn: 'translation', read_24h: 79, stamped_24h: 79, challenger_checked: 5, challenger_kept: 5, stamped_48h: 79, unjudged_48h: 0, verdicts_48h: 12 };
  const by = (f: object, check: string) => flowVerdict(f).find((x: { check: string }) => x.check === check);
  it('passes pairs that are stamped and judged', () => {
    expect(flowVerdict(ok).every((x: { status: string }) => x.status === 'ok')).toBe(true);
  });
  it('fails read paired pages that carry no live stamp a day after the draw', () => {
    expect(by({ ...ok, stamped_24h: 0 }, 'unstamped').status).toBe('fail');
  });
  it('fails live-stamped pages with no kept challenger read, and does not when R2 was not read', () => {
    expect(by({ ...ok, challenger_kept: 0 }, 'unstamped').status).toBe('fail');
    expect(by({ ...ok, challenger_checked: null, challenger_kept: 0 }, 'unstamped').status).toBe('ok');
  });
  it('is idle before any drawn page is a day old and read', () => {
    expect(by({ ...ok, read_24h: 0, stamped_24h: 0 }, 'unstamped').status).toBe('idle');
  });
  it('fails stamped pairs waiting over 48 h when the judge wrote nothing in 48 h', () => {
    expect(by({ ...ok, unjudged_48h: 65, verdicts_48h: 0 }, 'unjudged').status).toBe('fail');
    expect(by({ ...ok, unjudged_48h: 65, verdicts_48h: 3 }, 'unjudged').status).toBe('ok');
  });
});
