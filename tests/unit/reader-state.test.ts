import { describe, it, expect } from 'vitest';
// @ts-expect-error untyped .mjs
import { readerState, READER_STATES } from '../../scripts/lib/reader-state.mjs';

const book = (rung: string | null, extra: Record<string, unknown> = {}) => ({
  id: 'b', translation_state: rung ? { rung, ...(extra.ts as object) } : undefined,
  summary: 'A summary.', chapters: [{ title: 'I' }], ...extra,
});

describe('readerState (v3#461)', () => {
  it('orders the states from nothing to complete', () => {
    expect(READER_STATES).toEqual(['no_pages', 'scans', 'original', 'readable', 'complete']);
  });
  it('maps the page ladder below readable', () => {
    expect(readerState(book(null)).state).toBe('no_pages');
    expect(readerState(book('no_pages')).state).toBe('no_pages');
    expect(readerState(book('no_text')).state).toBe('scans');
    for (const r of ['transcribing', 'transcribed', 'translating']) expect(readerState(book(r)).state).toBe('original');
  });
  it('complete needs every page, a summary, chapters and no fix verdict', () => {
    expect(readerState(book('complete'))).toEqual({ state: 'complete', held: false, missing: [] });
    expect(readerState(book('readable')).missing).toEqual(['pages']);
    expect(readerState(book('complete', { summary: '' })).missing).toEqual(['summary']);
    expect(readerState(book('complete', { chapters: [] })).missing).toEqual(['chapters']);
    expect(readerState(book('complete'), { verdict: 'fix' }).missing).toEqual(['check']);
    expect(readerState(book('complete'), { verdict: 'caveat' }).state).toBe('complete');
  });
  it('an English original is readable once transcribed, complete with summary and chapters', () => {
    expect(readerState(book('transcribed', { ts: { english_original: true } })).state).toBe('complete');
    expect(readerState(book('transcribing', { ts: { english_original: true } })).state).toBe('original');
  });
  it('a hold does not change the state', () => {
    const r = readerState(book('complete', { pipeline_auto: { status: 'held' } }));
    expect(r).toEqual({ state: 'complete', held: true, missing: [] });
  });
});

// @ts-expect-error untyped .mjs
import { completeChange, completeSeries, changeText, readerStateLines, readerStatesToday } from '../../scripts/lib/reader-state.mjs';

describe('the daily count (v3#461)', () => {
  it('complete today counts the books that entered and left, not a status some lanes never set', () => {
    expect(completeChange(['a', 'b', 'c'], ['b', 'c', 'd', 'e'])).toEqual({ entered: 2, left: 1, net: 1 });
  });
  it('puts a change on the day before the count, and leaves out a change over a gap', () => {
    const docs = [
      { day: '2026-11-19', change: { from_day: '2026-11-18', entered: 5, left: 1, net: 4 } },
      { day: '2026-11-18', change: { from_day: '2026-11-15', entered: 9, left: 0, net: 9 } },
      { day: '2026-11-15', change: null },
    ];
    expect(completeSeries(docs)).toEqual({ '2026-11-18': { books: 4, entered: 5, left: 1 } });
  });
  it('says when there is nothing to compare, rather than zero', () => {
    expect(changeText({ change: null })).toMatch(/^not known yet/);
    expect(readerStateLines(null)).toEqual(['Reader states: not counted']);
    const lines = readerStateLines({ day: '2026-11-18', total: 10, states: { complete: { books: 3, held: 1 }, readable: { books: 2, held: 0 } }, change: null }, { change: false });
    expect(lines.some((l: string) => l.includes('Complete today'))).toBe(false);
    expect(lines.at(-1)).toContain('Readable in English or complete: 5');
  });
  it('a second job on the same day reads the first one\'s count and stores nothing', async () => {
    const stored = { _id: 'reader-states:2026-11-18', day: '2026-11-18', total: 1 };
    const writes: string[] = [];
    const db = { collection: () => ({
      findOne: async (q: { _id: string }) => (q._id === stored._id ? stored : null),
      insertOne: async () => { writes.push('insert'); }, replaceOne: async () => { writes.push('replace'); },
    }) };
    expect(await readerStatesToday(db, { now: new Date('2026-11-18T08:00:00Z') })).toBe(stored);
    expect(writes).toEqual([]);
  });
});
