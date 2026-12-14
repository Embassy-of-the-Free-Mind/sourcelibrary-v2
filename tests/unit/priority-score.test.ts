/**
 * Pins the v2 score's shared module (scripts/lib/priority-score.mjs, #1600): the report (priority-v2.mjs, stored page
 * counters) and the queue (priority-queue.mjs, translation_state counters) measure work left the same way, so one
 * book scores the same through either door; and the weights Derek set on 2026-10-27 (v2#7502).
 */
import { describe, it, expect } from 'vitest';
import { scoreBook, workLeft, workFromCounts, isReadable, emptyContext, addToContext, shelvesOf } from '../../scripts/lib/priority-score.mjs';
import { bookCounts } from '../../scripts/lib/priority-queue.mjs';

describe('priority-score', () => {
  const stored = { id: 'b', language: 'Latin', pages_count: 110, pages_blank: 10, pages_ocr: 60, pages_translated: 20, human_read_count: 3, categories: ['alchemy'] };
  const state = { ...stored, translation_state: { whole: 100, ocr: 60, translatable: 100, translated: 20, rung: 'translating' } };

  it('scores one book the same from the stored counters and from translation_state', () => {
    const a = scoreBook(stored, workLeft(stored));
    const b = scoreBook(state, workFromCounts(bookCounts(state)));
    expect(a.raw).toBeCloseTo(b.raw, 10);
    expect(a.parts.left).toBe(40 + 80);
  });
  it('weighs demand and importance the same', () => {
    const w = workLeft(stored);
    const base = scoreBook({ ...stored, human_read_count: 0, categories: [] }, w);
    const read = scoreBook({ ...stored, human_read_count: 30, categories: [] }, w);
    expect(read.parts.demand).toBe(1);
    expect((read.raw - base.raw) * Math.sqrt(base.parts.left / 50)).toBeCloseTo(0.5, 9);
  });
  it('spills an author\'s visits to the author\'s other books at half weight', () => {
    const ctx = emptyContext();
    addToContext(ctx, { id: 'o', author_id: 'a1', human_read_count: 60 }, { whole: 10, translatable: 10, ocrLeft: 10, trLeft: 10, english: false });
    expect(scoreBook({ ...stored, human_read_count: 0, author_id: 'a1' }, workLeft(stored), ctx).parts.demand).toBe(1);
  });
  it('knows a readable edition at the 90% bar', () => {
    expect(isReadable({ whole: 100, translatable: 100, ocrLeft: 10, trLeft: 10, english: false })).toBe(true);
    expect(isReadable({ whole: 100, translatable: 100, ocrLeft: 0, trLeft: 11, english: false })).toBe(false);
    expect(isReadable({ whole: 100, translatable: 100, ocrLeft: 5, trLeft: 100, english: true })).toBe(true);
  });
  it('reads the named shelves from priority-shelves.json', () => {
    expect(shelvesOf({ author: 'Steiner, Rudolf' })).toEqual(['steiner']);
    expect(shelvesOf({ categories: ['Music-Theory'] })).toEqual(['harmony']);
    expect(shelvesOf({ author: 'Fludd' })).toEqual([]);
    expect(shelvesOf({ author: 'Ficinus, Marsilius' })).toEqual(['florentine-neoplatonism']);
    expect(shelvesOf({ categories: ['Hermetica'] })).toEqual(['hermeticism']);
    // book_ids: a named scan with no reader-facing tag (#2049); matches on id or _id, and only that scan
    expect(shelvesOf({ id: '6adea559850d435075860207' })).toEqual(['invention-map']);
    expect(shelvesOf({ _id: '6adea559850d435075860207' })).toEqual(['invention-map']);
    expect(shelvesOf({ id: '6adea559850d435075860208' })).toEqual([]);
  });
  it('a shelf boosts one scan per work, and none once the work is readable (Derek 2026-12-04, "avoid dupes")', () => {
    const unread = { whole: 300, translatable: 300, unread: 300, owed: 300, english: false };
    const small = { ...unread, whole: 100, translatable: 100, unread: 100, owed: 100 };
    const a = { id: 'a', author: 'Ficinus, Marsilius', work_id: 'w1' };
    const b = { id: 'b', author: 'Ficinus, Marsilius', work_id: 'w1' };
    const ctx = emptyContext();
    addToContext(ctx, a, workFromCounts(unread));
    addToContext(ctx, b, workFromCounts(small));
    expect(scoreBook(b, workFromCounts(small), ctx).parts.shelves).toEqual(['florentine-neoplatonism']);
    const other = scoreBook(a, workFromCounts(unread), ctx).parts;
    expect(other.shelves).toEqual([]);
    expect(other.shelfDup).toBe(true);
    // A readable edition of the work takes the shelf from every unread scan of it.
    const done = { whole: 100, translatable: 100, unread: 0, owed: 0, english: false };
    addToContext(ctx, { id: 'c', work_id: 'w1' }, workFromCounts(done));
    expect(scoreBook(b, workFromCounts(small), ctx).parts.shelves).toEqual([]);
  });
});
