import { describe, it, expect } from 'vitest';
// @ts-expect-error — plain .mjs
import { censusBook, censusSummary, censusQueue, truncClass, pickCensusPages, biggestWrapper } from '../../scripts/lib/book-sweep.mjs';
// @ts-expect-error — plain .mjs
import { sweepItems, sweepWhy } from '../../scripts/batch/wrong-leaf-repair.mjs';

// One Latin sentence of ~60 letters; a page is N of them, and its English the same number of English sentences.
const LA = 'Hic liber de natura rerum tractat et de causis earum occultis. ';
const EN = 'This book treats of the nature of things and of their hidden causes. ';
const ocr = (n: number) => `<language>Latin</language>\n<page-type>text</page-type>\n${LA.repeat(n)}`;
const page = (i: number, en: string, extra: Record<string, unknown> = {}) =>
  ({ id: `p${i}`, page_number: i, page_type: 'text', ocr: { data: ocr(10) }, translation: { data: en }, ...extra });
const book = (odd: Record<number, string>, extra: Record<number, Record<string, unknown>> = {}) =>
  Array.from({ length: 14 }, (_, i) => page(i + 1, odd[i + 1] ?? EN.repeat(10), extra[i + 1]));

describe('censusBook (v2#5055)', () => {
  it('a page whose English stops after one sentence is a truncated hit', () => {
    const r = censusBook(book({ 5: EN }));
    expect(r.hits.map((h: { page_number: number }) => h.page_number)).toEqual([5]);
    expect(r.hits[0]).toMatchObject({ class: 'truncated' });
  });
  it('a page whose English sits in a <note> is hidden-text, not truncated: re-tag, never re-translate', () => {
    const r = censusBook(book({ 6: `${EN}<note>${EN.repeat(9)}</note>` }));
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0]).toMatchObject({ page_number: 6, class: 'hidden-text', wrapper: 'note' });
  });
  it('the English inside an unclosed wrapper is found too', () => {
    const r = censusBook(book({ 7: `<columns>\n${EN.repeat(10)}` }));
    for (const h of r.hits) expect(h).toMatchObject({ class: 'hidden-text' });
  });
  it('a human-edited hit is marked (the repair leaves it), not dropped from the census', () => {
    const r = censusBook(book({ 5: EN }, { 5: { translation: { data: EN, edited_by: 'someone' } } }));
    expect(r.hits[0]).toMatchObject({ page_number: 5, human_edited: true });
  });
  it('withheld English is not judged', () => {
    const r = censusBook(book({ 5: EN }, { 5: { translation_withheld: { reason: 'x' } } }));
    expect(r.hits).toHaveLength(0);
  });
  it('a book under ten judged pages has no median and no hits', () => {
    expect(censusBook(book({ 5: EN }).slice(0, 8)).hits).toHaveLength(0);
  });
});

describe('censusSummary / censusQueue', () => {
  const rows = [
    { book_id: 'a', lang: 'Latin', basis: { judged: 100, median: 1.1 }, hits: [{ class: 'truncated' }, { class: 'truncated' }, { class: 'hidden-text' }] },
    { book_id: 'b', lang: 'German', basis: { judged: 50, median: 0.9 }, hits: [{ class: 'truncated', human_edited: true }] },
    { book_id: 'c', lang: 'Latin', basis: { judged: 20, median: 1.0 }, hits: [] },
    { book_id: 'd', lang: 'Latin', held: 'x', basis: null, hits: [] },
  ];
  it('counts by language and class, and ranks books by repairable truncated hits', () => {
    const s = censusSummary(rows);
    expect(s).toMatchObject({ books_judged: 3, books_with_hits: 2, pages_judged: 170, by_class: { truncated: 3, 'hidden-text': 1 } });
    expect(s.by_lang.Latin).toMatchObject({ books: 2, truncated: 2, 'hidden-text': 1 });
    expect(s.worst).toEqual([{ book_id: 'a', lang: 'Latin', judged: 100, truncated: 2 }]);
  });
  it('the queue is most hits first and leaves swept books out', () => {
    const q = [{ book_id: 'x', truncated: 1 }, { book_id: 'y', truncated: 5 }, { book_id: 'z', truncated: 0 }, { book_id: 'w', truncated: 3 }];
    expect(censusQueue(q).map((b: { book_id: string }) => b.book_id)).toEqual(['y', 'w', 'x']);
    expect(censusQueue(q, new Set(['y'])).map((b: { book_id: string }) => b.book_id)).toEqual(['w', 'x']);
  });
});

describe('pickCensusPages', () => {
  const pages = book({ 3: EN, 4: EN.repeat(2), 9: `${EN}<note>${EN.repeat(9)}</note>` });
  const byId = new Map(pages.map((p) => [p.id, p]));
  const hits = censusBook(pages).hits.map((h: { page_id: string; page_number: number; ratio: number }) =>
    ({ page_id: h.page_id, page_number: h.page_number, book_id: 'b', layer: 'english', sweep: { type: 'en-truncated', measure: { ratio: h.ratio } } }));
  it('takes only truncated hits, worst first, up to the cap, and says how many are left', () => {
    const { take, rest } = pickCensusPages(hits, byId, 0.6, 1);
    expect(take.map((t: { page_number: number }) => t.page_number)).toEqual([3]);
    expect(take[0].sweep).toMatchObject({ source: 'census', class: 'truncated' });
    expect(rest).toBe(1);
    expect(pickCensusPages(hits, byId, 0.6, 5).take.map((t: { page_number: number }) => t.page_number)).toEqual([3, 4]);
  });
});

describe('a census round through wrong-leaf-repair', () => {
  const row = (b: string, source?: string) => ({ page_id: `${b}1`, book_id: b, page_number: 1, layer: 'english', sweep: { type: 'en-truncated', detector: 'book-sweep/en-truncated@1', evidence: 'the v2#5055 census', ...(source && { source }) } });
  it('may take many books when every row is a census row; a plain sweep still may not', () => {
    expect(sweepItems([row('a', 'census'), row('b', 'census')])).toHaveLength(2);
    expect(() => sweepItems([row('a', 'census'), row('b')])).toThrow();
  });
  it('writes a v2#5055 reason into page_revisions', () => {
    expect(sweepWhy(row('a', 'census').sweep)).toMatch(/^v2#5055 stored backlog \(en-truncated\)/);
    expect(sweepWhy(row('a').sweep)).toMatch(/^v3#930 book sweep/);
  });
});

describe('biggestWrapper / truncClass', () => {
  it('names the tag holding the most words', () => {
    expect(biggestWrapper('x <note>1</note> y <note>a long note here</note> <margin>ab</margin>')).toBe('note');
    expect(biggestWrapper('no tags at all')).toBeNull();
  });
  it('a short English with nothing wrapped is truncated', () => {
    expect(truncClass(page(1, EN), {}, 0.6)).toMatchObject({ class: 'truncated' });
  });
});
