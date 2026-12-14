import { describe, it, expect } from 'vitest';
import {
  titleCarries, titleOpensWith, denseTitleRole, namesAuthor, sameWord, readsAsCommentary, namesMoreThanWork,
  locatorBookNumber, headingNamesBook, quoteContainment, textState, rankEditions, workInChapters, sectionInWholeBook,
  type TextState, type MatchBasis,
} from '@/lib/known-item';

// #2382: writers asked for a work, got a book that mentions it, and quoted an outside
// site. Each case below is a wrong answer the lookup gave against the live catalogue
// while it was being built; the titles and authors are the catalogue's own.

describe('is this title the work?', () => {
  it('carries the work when every content word is there', () => {
    expect(titleCarries('De ira', 'Seneca: Moral Essays, Vol. I (De Providentia; De Ira; De Consolatione)')).toBeGreaterThanOrEqual(0.9);
    expect(titleCarries('Nicomachean Ethics', 'The Rhetoric, Poetic, and Nicomachean Ethics of Aristotle')).toBeGreaterThanOrEqual(0.9);
  });
  it('does not take a longer word for the work: De pueris is not De civilitate morum puerilium', () => {
    expect(sameWord('pueris', 'puerilium')).toBe(false);
    expect(titleCarries('De pueris', 'De civilitate morum puerilium')).toBeLessThan(0.9);
  });
  it('still joins inflected forms of one word', () => {
    expect(sameWord('politica', 'politics')).toBe(true);
    expect(sameWord('decretales', 'decretals')).toBe(true);
    expect(sameWord('ira', 'iran')).toBe(false);
    expect(sameWord('anger', 'angel')).toBe(false);
  });
  it('an anonymous work must OPEN the title: 禮記 is not The Iroquois Book of Rites', () => {
    expect(titleOpensWith('Book of Rites', 'The Iroquois Book of Rites')).toBe(false);
    expect(titleOpensWith('Book of Rites', 'Book of Rites, juan 1')).toBe(true);
    expect(titleOpensWith('Mishnah', 'Mishnah: Kaufmann Manuscript')).toBe(true);
    expect(titleOpensWith('Quran', 'Tafsir of the Quran')).toBe(false);
  });
  it('a Chinese title with a commentary suffix is the text with commentary; with other characters it is another book', () => {
    expect(denseTitleRole('禮記', '禮記')).toBe('work');
    expect(denseTitleRole('孝經', '孝經注疏')).toBe('with_commentary');
    expect(denseTitleRole('禮記', '禮記集說')).toBe('with_commentary');
    expect(denseTitleRole('左傳', '左傳杜解補正')).toBe(null);
    expect(denseTitleRole('左傳', '春秋左傳事類始末')).toBe(null);
  });
  it('knows a commentary or a study by its title', () => {
    expect(readsAsCommentary('Commentary on Aristotle\'s Politics')).toBe(true);
    expect(readsAsCommentary('The Politics of Aristotle')).toBe(false);
  });
  it('tells a collected volume from the work itself', () => {
    expect(namesMoreThanWork('De ira', 'Seneca: Moral Essays, Vol. I (De Providentia; De Ira; De Consolatione)', 'Seneca')).toBe(true);
    expect(namesMoreThanWork('Politics', 'The Politics of Aristotle', 'Aristotle')).toBe(false);
    expect(namesMoreThanWork('Vindication of the Rights of Woman', 'A Vindication of the Rights of Woman', 'Wollstonecraft')).toBe(false);
  });
});

describe('is this the author?', () => {
  it('matches a surname, an inverted name, and a name with dates', () => {
    expect(namesAuthor('Montaigne', 'Michel de Montaigne')).toBe(true);
    expect(namesAuthor('Erasmus', 'Erasmus, Desiderius')).toBe(true);
    expect(namesAuthor('Thomas Aquinas', 'Thomas Aquinas, Saint, 1225?-1274')).toBe(true);
  });
  it('does not join two people on one shared name: Musonius Rufus is not Curtius Rufus', () => {
    expect(namesAuthor('Musonius Rufus', 'Quintus Curtius Rufus')).toBe(false);
    expect(namesAuthor('John Stuart Mill', 'James Mill')).toBe(false);
  });
  it('matches a Chinese name exactly', () => {
    expect(namesAuthor('顏之推', '顏之推')).toBe(true);
    expect(namesAuthor('李清照', '趙明誠')).toBe(false);
  });
});

describe('where the cited part starts', () => {
  const laws = [
    { title: 'The Republic', pageNumber: 20, level: 1 },
    { title: 'Book VI', pageNumber: 180, level: 2 },
    { title: 'Laws', pageNumber: 300, level: 1, endPage: 622 },
    { title: 'Book V', pageNumber: 320, level: 2 },
    { title: 'Book VI', pageNumber: 331, level: 2 },
  ];
  it('reads a book number off a locator', () => {
    expect(locatorBookNumber('Laws VI 773b')).toBe(6);
    expect(locatorBookNumber('Essais II.8')).toBe(2);
    expect(locatorBookNumber('reading p. 1')).toBe(null);
    expect(headingNamesBook('Liber Tertius', 3)).toBe(true);
    expect(headingNamesBook('Book VI', 4)).toBe(false);
  });
  it('finds the work inside a collected volume, and its Book VI, not the Republic\'s', () => {
    const hit = workInChapters(laws, ['Laws'], 6);
    expect(hit?.work.pageNumber).toBe(300);
    expect(hit?.section?.pageNumber).toBe(331);
  });
  it('does not offer a Book VI whose parent heading is another work', () => {
    const onlyRepublic = laws.slice(0, 2);
    expect(workInChapters(onlyRepublic, ['Laws'], 6)).toBe(null);
    // A heading that only uses the word is not the work.
    expect(workInChapters([{ title: 'Of the Roman Laws on Marriage', pageNumber: 9, level: 1 }], ['Laws'], null)).toBe(null);
    // Without an end page the work's span is unknown, so a later "Book VI" is not claimed for it.
    const open = laws.map((c) => ({ ...c, endPage: undefined }));
    expect(workInChapters(open, ['Laws'], 6)?.section).toBe(null);
    expect(sectionInWholeBook(onlyRepublic, ['Laws'], 6)).toBe(null);
  });
  it('in a book that is the work, a top-level Book IV is the section', () => {
    const drn = [{ title: 'Book I', pageNumber: 5, level: 1 }, { title: 'Book IV', pageNumber: 73, level: 1 }];
    expect(sectionInWholeBook(drn, ['De rerum natura'], 4)?.pageNumber).toBe(73);
  });
});

describe('which edition to read first', () => {
  const row = (title: string, text: TextState, over: Partial<{ match: MatchBasis; part_of_volume: boolean; year: number | null; pages_with_text: number; with_commentary: boolean }> = {}) =>
    ({ title, text, match: 'title' as MatchBasis, part_of_volume: false, year: null, pages_with_text: 100, ...over });

  it('reads the state of the text off the page counts', () => {
    expect(textState({ pages_count: 100, pages_ocr: 100, pages_translated: 0, language: 'English' })).toBe('english');
    expect(textState({ pages_count: 100, pages_ocr: 100, pages_translated: 98, language: 'Latin' })).toBe('original_with_english');
    expect(textState({ pages_count: 100, pages_ocr: 100, pages_translated: 0, language: 'Latin' })).toBe('original');
    expect(textState({ pages_count: 193, pages_ocr: 25, pages_translated: 0, language: 'Latin' })).toBe('partial');
    expect(textState({ pages_count: 329, pages_ocr: 0, pages_translated: 0, language: 'English' })).toBe('images_only');
  });
  it('English with text, then the original with text, then images only', () => {
    const out = rankEditions([row('scan', 'images_only'), row('latin', 'original'), row('loeb', 'english'), row('part', 'partial')], 'english');
    expect(out.map((r) => r.title)).toEqual(['loeb', 'latin', 'part', 'scan']);
  });
  it('prefer=original puts the source language first, still ahead of images only', () => {
    const out = rankEditions([row('scan', 'images_only'), row('loeb', 'english'), row('latin', 'original')], 'original');
    expect(out.map((r) => r.title)).toEqual(['latin', 'loeb', 'scan']);
  });
  it('a book titled as the work outranks one that only lists it in its contents (Plutarch\'s Lives, not the Lives of the Ten Orators)', () => {
    const out = rankEditions([row('Moralia', 'english', { match: 'contents', part_of_volume: true }), row('Lives', 'original_with_english')], 'english');
    expect(out[0].title).toBe('Lives');
  });
  it('the plain text outranks the same text printed with a commentary', () => {
    const out = rankEditions([row('注疏', 'original', { with_commentary: true }), row('本文', 'original')], 'english');
    expect(out[0].title).toBe('本文');
  });
});

describe('the quoted line', () => {
  it('scores a line by how much of it the page prints, across spelling', () => {
    const page = 'Has primum audiet puer, harum uerba effingere imitando conabitur, et natura tenacissimi sumus eorum quae rudibus animis percepimus.';
    expect(quoteContainment('Has primum audiet puer, harum verba effingere imitando conabitur', page)).toBeGreaterThanOrEqual(0.75);
    expect(quoteContainment('Ante omnia ne sit vitiosus sermo nutricibus', page)).toBeLessThan(0.5);
  });
});

// The route is public. A copy we have not published is counted, never described: no id, title,
// author or link of it may appear anywhere in the answer (the rule of /api/books/check-duplicate).
describe('unpublished copies are counted, not described', () => {
  const book = (over: Record<string, unknown>) => ({
    pages_count: 100, pages_ocr: 100, pages_translated: 100, language: 'Latin', year: 1600, visible: true,
    author: 'Lucius Annaeus Seneca', author_id: 'seneca', ...over,
  });
  const BOOKS = [
    book({ id: 'pub-de-ira', title: 'De ira libri tres' }),
    book({ id: 'HIDDEN-de-ira', title: 'De ira SECRETCOPY', visible: false }),
    book({ id: 'HIDDEN-flag', title: 'De ira WITHHELD', hidden: true }),
    book({ id: 'HIDDEN-commentary', title: 'SECRETNOTES: a commentary on Seneca De ira', author: 'Justus Lipsius', author_id: 'lipsius', visible: false }),
    book({ id: 'HIDDEN-other', title: 'Epistulae SECRETLETTERS', visible: false }),
    book({ id: 'pub-other', title: 'Epistulae morales' }),
  ];
  const cursor = (rows: unknown[]) => ({ limit: () => cursor(rows), sort: () => cursor(rows), toArray: async () => rows });
  const fakeDb = (pageHits: unknown[] = []) => ({
    collection: (name: string) => ({
      aggregate: () => cursor(name === 'pages' ? pageHits : BOOKS),
      find: (q: Record<string, unknown>) => cursor(name !== 'books' ? [] : q.author_id ? BOOKS.filter((b) => b.author_id === 'seneca') : []),
      findOne: async () => null,
    }),
  });

  async function ask(input: Record<string, unknown>, pageHits: unknown[] = [], opts = {}) {
    const { findKnownItem } = await import('@/lib/known-item');
    return findKnownItem(fakeDb(pageHits) as never, { author: 'Seneca', work: 'De ira', ...input } as never, opts);
  }

  it('returns the public copy, counts the two unpublished ones, and names neither', async () => {
    const res = await ask({});
    expect(res.verdict).toBe('held_with_text');
    expect(res.editions.map((e) => e.book_id)).toEqual(['pub-de-ira']);
    expect(res.held_not_public).toEqual({ count: 2, with_text: 2 });
    expect(JSON.stringify(res)).not.toMatch(/HIDDEN|SECRET|WITHHELD/);
  });

  it('with only unpublished copies it says so and still names none, in related and by_same_author too', async () => {
    const { findKnownItem } = await import('@/lib/known-item');
    const only = BOOKS.filter((b) => b.id !== 'pub-de-ira');
    const db = { collection: (name: string) => ({
      aggregate: () => cursor(name === 'pages' ? [] : only),
      find: (q: Record<string, unknown>) => cursor(name === 'books' && q.author_id ? only.filter((b) => b.author_id === 'seneca') : []),
      findOne: async () => null,
    }) };
    const res = await findKnownItem(db as never, { author: 'Seneca', work: 'De ira' });
    expect(res.verdict).toBe('held_not_public');
    expect(res.editions).toEqual([]);
    expect(res.by_same_author.map((b) => b.book_id)).toEqual(['pub-other']);
    expect(JSON.stringify(res)).not.toMatch(/HIDDEN|SECRET|WITHHELD/);
  });

  it('positive control: the option the public route never sets does list them', async () => {
    const res = await ask({}, [], { describeNotPublic: true });
    expect(JSON.stringify(res.not_public)).toMatch(/HIDDEN-de-ira/);
  });

  it('a quoted line is looked for in public books only, and its page text is not returned', async () => {
    const hits = [
      { book_id: 'HIDDEN-de-ira', page_number: 7, ocr: { data: 'nihil magis prodest quam primum intueri foeditatem rei SECRETPAGE' } },
      { book_id: 'pub-de-ira', page_number: 12, ocr: { data: 'nihil magis prodest quam primum intueri foeditatem rei deinde periculum' } },
    ];
    const res = await ask({ quote: 'nihil magis prodest quam primum intueri foeditatem rei' }, hits);
    expect(res.passage?.book_id).toBe('pub-de-ira');
    expect(res.passage?.page).toBe(12);
    const flat = JSON.stringify(res);
    expect(flat).not.toMatch(/HIDDEN|SECRET/);
    expect(flat).not.toContain('deinde periculum');
  });

  it('a catalogue search that fails is an error, never "not held"', async () => {
    const { findKnownItem, KnownItemIncomplete } = await import('@/lib/known-item');
    const down = { collection: (name: string) => ({
      aggregate: () => ({ toArray: async () => { if (name === 'books') throw new Error('search index timeout'); return []; } }),
      find: () => cursor([]),
      findOne: async () => null,
    }) };
    await expect(findKnownItem(down as never, { author: 'Seneca', work: 'De ira' })).rejects.toBeInstanceOf(KnownItemIncomplete);
    // Control: the same empty catalogue, answering, IS "not held".
    const empty = { collection: () => ({ aggregate: () => cursor([]), find: () => cursor([]), findOne: async () => null }) };
    expect((await findKnownItem(empty as never, { author: 'Seneca', work: 'De ira' })).verdict).toBe('not_held');
  });

  it('no author given: says the match rests on the title alone', async () => {
    const { findKnownItem } = await import('@/lib/known-item');
    const res = await findKnownItem(fakeDb() as never, { work: 'De ira' });
    expect(res.limits.join(' ')).toMatch(/No author was given/);
  });
});
