// PRIOR ART: tests/unit/repair-queue-routing-627.test.ts (the queue's routing and status; it does not cover which rows the
// weekly Gemini second read takes). Rows are fixtures shaped like repair-queue.json rows, not a live queue.
import { describe, expect, it } from 'vitest';
import { secondReadPick } from '../../scripts/eval/error-zoo/repair-queue.mjs';

const row = (id: string, over: Record<string, unknown> = {}) => ({
  page_id: id, status: 'needs-second-read', families: ['claude'], classes: ['O6'], book_reads: 0, ...over,
});

describe('secondReadPick (v2#8632: second-read order)', () => {
  it('takes pages with two or more serious classes before one-class pages, whatever their readership', () => {
    // The queue arrives sorted by book readership; the one-class page is the most read.
    const rows = [row('one-class-most-read', { book_reads: 900 }), row('two-class', { classes: ['O6', 'O5'], book_reads: 40 }), row('three-class', { classes: ['O1', 'O6', 'O7'], book_reads: 10 })];
    expect(secondReadPick(rows, 2).map((r) => r.page_id)).toEqual(['two-class', 'three-class']);
  });

  it('keeps the queue order (most-read first) inside each group', () => {
    const rows = [row('a1', { book_reads: 50 }), row('m1', { classes: ['O6', 'O5'], book_reads: 30 }), row('a2', { book_reads: 20 }), row('m2', { classes: ['O1', 'O5'], book_reads: 5 })];
    expect(secondReadPick(rows, 10).map((r) => r.page_id)).toEqual(['m1', 'm2', 'a1', 'a2']);
  });

  it('still reaches one-class pages once the multi-class ones run out', () => {
    const rows = [row('a1'), row('m1', { classes: ['O6', 'O5'] }), row('a2')];
    expect(secondReadPick(rows, 3).map((r) => r.page_id)).toEqual(['m1', 'a1', 'a2']);
  });

  it('takes only needs-second-read rows that Claude alone flagged', () => {
    const rows = [
      row('queued', { status: 'queued', classes: ['O6', 'O5'] }),
      row('gemini-flagged', { families: ['gemini'], classes: ['O6', 'O5'] }),
      row('both', { families: ['claude', 'gemini'], classes: ['O6', 'O5'] }),
      row('ok'),
    ];
    expect(secondReadPick(rows, 80).map((r) => r.page_id)).toEqual(['ok']);
  });

  it('treats a row with no classes field as one-class', () => {
    const { classes: _omit, ...bare } = row('bare');
    expect(secondReadPick([bare, row('m', { classes: ['O1', 'O2'] })], 1).map((r) => r.page_id)).toEqual(['m']);
  });
});
