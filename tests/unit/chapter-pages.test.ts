import { describe, it, expect } from 'vitest';
import type { Chapter, Page } from '@/lib/types';
import {
  bookHasChapterPages, buildChapterDescription, buildChapterJsonLd, buildChapterSeoTitle, chapterTitleSlug,
  excerptMaxChars, CHAPTER_EXCERPT_SHORT_GATED_CHARS, isTopicalChapterTitle, matchSectionSummary, parseChapterParam, pickChapterExcerpt,
  resolveChapterParam, selectChapterPages, CHAPTER_EXCERPT_MAX_CHARS, MAX_CHAPTER_PAGES_PER_BOOK,
  type ChapterBook,
} from '@/lib/chapter-pages';

const ch = (title: string, titleEn: string, pageNumber: number, level = 2, extra: Partial<Chapter> = {}): Chapter =>
  ({ title, titleEn, pageId: `p${pageNumber}`, pageNumber, level, ...extra });

const book = (over: Partial<ChapterBook> = {}): ChapterBook => ({
  id: 'b1', slug: 'ripley-compound', visible: true, language: 'Latin', pages_count: 100, pages_translated: 100,
  chapters: [
    ch('Liber I', 'Book I: On the Stone', 10, 1),
    ch('Caput I', 'Chapter I', 10),
    ch('Caput II', 'On Calcination of Metals', 14),
    ch('Caput III', 'On the Philosophers’ Stone', 20),
    ch('Caput IV', 'Of Fixation', 30),
  ],
  ...over,
});

describe('bookHasChapterPages', () => {
  it('accepts a live, translated, untenanted, unheld book', () => {
    expect(bookHasChapterPages(book())).toBe(true);
  });
  it.each([
    ['hidden', { visible: false }],
    ['tenant book', { tenantId: 't1' }],
    ['held', { pipeline_auto: { hold: { reason: 'contained' } } }],
    ['unsplit', { needs_splitting: true }],
    ['under 90% translated', { pages_translated: 80 }],
    ['English edition', { language: 'English' }],
    ['no chapters', { chapters: [] }],
    ['no slug', { slug: null }],
  ] as const)('refuses a %s book', (_label, over) => {
    expect(bookHasChapterPages(book(over as Partial<ChapterBook>))).toBe(false);
  });
});

describe('isTopicalChapterTitle', () => {
  it.each(['Chapter III', 'Book the Second', 'Preface', 'Preface to the 2nd Edition', 'CHAPTER XII.', 'Part 2, Section 4', 'The First Book', ''])(
    'is generic: %s', (t) => expect(isTopicalChapterTitle(t)).toBe(false));
  it.each(['Chapter III: On the Philosophers’ Stone', 'Of Fixation', 'Mercury', 'Book I: On the Stone'])(
    'names a topic: %s', (t) => expect(isTopicalChapterTitle(t)).toBe(true));
});

describe('chapterTitleSlug / parseChapterParam', () => {
  it('slugs to ASCII and drops apostrophes', () => {
    expect(chapterTitleSlug('On the Philosophers’ Stone')).toBe('on-the-philosophers-stone');
    expect(chapterTitleSlug('De la Pierre Philosophale — Œuvre')).toBe('de-la-pierre-philosophale-uvre');
  });
  it('caps a long slug at a word', () => {
    const s = chapterTitleSlug('word '.repeat(40));
    expect(s.length).toBeLessThanOrEqual(80);
    expect(s.endsWith('-')).toBe(false);
  });
  it('parses number and slug', () => {
    expect(parseChapterParam('12-on-the-stone')).toEqual({ n: 12, slug: 'on-the-stone' });
    expect(parseChapterParam('3')).toEqual({ n: 3, slug: '' });
    expect(parseChapterParam('on-the-stone')).toBeNull();
    expect(parseChapterParam('0-x')).toBeNull();
  });
});

describe('selectChapterPages', () => {
  it('keeps topical level 1-2 chapters of two or more pages, numbered by list position', () => {
    const entries = selectChapterPages(book());
    expect(entries.map((e) => [e.n, e.titleEn, e.startPage, e.endPage])).toEqual([
      [1, 'Book I: On the Stone', 10, 100],
      [3, 'On Calcination of Metals', 14, 19],
      [4, 'On the Philosophers’ Stone', 20, 29],
      [5, 'Of Fixation', 30, 100],
    ]);
    expect(entries[2].path).toBe('/book/ripley-compound/chapter/4-on-the-philosophers-stone');
  });
  it('drops level-3, one-page, and duplicate-title chapters', () => {
    const entries = selectChapterPages(book({
      chapters: [
        ch('a', 'On Salt', 10), ch('b', 'On Sulphur', 11), ch('c', 'On Salt', 20), ch('d', 'On Fire', 30, 3), ch('e', 'On Water', 40),
      ],
    }));
    // The first 'On Salt' runs one page (10-10) and is dropped; the second takes the title.
    expect(entries.map((e) => [e.titleEn, e.startPage])).toEqual([['On Sulphur', 11], ['On Salt', 20], ['On Water', 40]]);
  });
  it('drops chapters a numbering gap flags', () => {
    const entries = selectChapterPages(book({
      chapters: [ch('Caput I', 'Chapter I: Of Salt', 10), ch('Caput II', 'Chapter II: Of Sulphur', 20), ch('Caput V', 'Chapter V: Of Mercury', 30), ch('Caput VI', 'Chapter VI: Of Fire', 40)],
    }));
    expect(entries.map((e) => e.titleEn)).not.toContain('Chapter V: Of Mercury');
    expect(entries.map((e) => e.titleEn)).toContain('Chapter I: Of Salt');
  });
  it('caps chapter pages per book', () => {
    const many = Array.from({ length: 400 }, (_, i) => ch(`c${i}`, `On Topic Number ${i} Of Many`, 1 + i * 2));
    expect(selectChapterPages(book({ pages_count: 1000, pages_translated: 1000, chapters: many }))).toHaveLength(MAX_CHAPTER_PAGES_PER_BOOK);
  });
  it('is empty for an ineligible book', () => {
    expect(selectChapterPages(book({ tenantId: 'x' }))).toEqual([]);
  });
});

describe('resolveChapterParam', () => {
  const entries = selectChapterPages(book());
  it('matches the canonical segment without a redirect', () => {
    expect(resolveChapterParam(entries, '4-on-the-philosophers-stone')).toMatchObject({ redirect: false, entry: { n: 4 } });
  });
  it('follows the title when the number moved', () => {
    expect(resolveChapterParam(entries, '9-on-the-philosophers-stone')).toMatchObject({ redirect: true, entry: { n: 4 } });
  });
  it('redirects a bare number', () => {
    expect(resolveChapterParam(entries, '4')).toMatchObject({ redirect: true, entry: { n: 4 } });
  });
  it('404s a chapter with no page', () => {
    expect(resolveChapterParam(entries, '2-chapter-i')).toBeNull();
    expect(resolveChapterParam(entries, 'nonsense')).toBeNull();
  });
});

describe('buildChapterSeoTitle', () => {
  it('reads chapter — author, book (year)', () => {
    expect(buildChapterSeoTitle({ chapterTitle: 'On the Philosophers’ Stone', author: 'George Ripley (1415-1490)', bookTitle: 'The Compound of Alchemy', year: '1591' }))
      .toBe('On the Philosophers’ Stone — George Ripley, The Compound of Alchemy (1591)');
  });
  it('shortens the book title before the chapter title', () => {
    const t = buildChapterSeoTitle({ chapterTitle: 'On the Stone', author: 'Ripley', bookTitle: 'The Compound of Alchymy: or, the ancient hidden art of alchemie, containing the right and perfectest meanes', year: '1591' });
    expect(t.startsWith('On the Stone — Ripley, The Compound of Alchymy')).toBe(true);
    expect(t.length).toBeLessThanOrEqual(90);
  });
});

describe('buildChapterDescription', () => {
  it('uses the excerpt, clamped', () => {
    const d = buildChapterDescription({ excerpt: 'word '.repeat(60), chapterTitle: 'x', bookTitle: 'y', startPage: 1, endPage: 2 });
    expect(d.length).toBeLessThanOrEqual(155);
    expect(d.endsWith('…')).toBe(true);
  });
  it('falls back to a plain description', () => {
    expect(buildChapterDescription({ chapterTitle: 'Of Fixation', author: 'Ripley', bookTitle: 'Compound', startPage: 30, endPage: 40 }))
      .toBe('Of Fixation, pages 30–40 of Compound by Ripley, in English translation.');
  });
});

describe('excerptMaxChars (the meter)', () => {
  it('allows the free sample', () => {
    expect(excerptMaxChars({ page_number: 10 }, 100, 2)).toBe(CHAPTER_EXCERPT_MAX_CHARS);
  });
  it('holds a gated page of a short chapter to the short cap', () => {
    expect(excerptMaxChars({ page_number: 50 }, 100, 3)).toBe(CHAPTER_EXCERPT_SHORT_GATED_CHARS);
    expect(excerptMaxChars({ page_number: 50 }, 100, 4)).toBe(CHAPTER_EXCERPT_MAX_CHARS);
  });
});

const para = 'The philosophers have hidden this stone under many names, and they say that it is found in every place and by every man, yet few know it. Therefore I will declare to you plainly what they meant, so that you may not wander.';
const page = (n: number, translation: string, extra: Partial<Page> = {}): Page =>
  ({ id: `pg${n}`, book_id: 'b1', page_number: n, translation: { data: translation, model: 'x' }, ocr: { data: 'Philosophi hunc lapidem multis nominibus occultaverunt.' }, ...extra } as unknown as Page);

describe('pickChapterExcerpt', () => {
  const b = book();
  it('takes the first prose paragraph from the chapter’s opening pages', () => {
    const e = pickChapterExcerpt([page(20, `# Chapter III\n\n${para}`)], b, { startPage: 20, endPage: 29 });
    expect(e?.text).toBe(para);
    expect(e?.pageNumber).toBe(20);
  });
  it('caps the passage and cuts at a sentence end', () => {
    const long = [
      'The stone is one thing and it is found in all things, as the philosophers say.',
      'Some have sought it in vitriol, others in common salt, and others again in the blood of animals.',
      'Yet the wise men of old declared that its matter is cheap and lies before every eye.',
      'Hermes wrote that the sun is its father and the moon its mother, and the wind carried it in its belly.',
      'Morienus told the king that whoever has it needs nothing else for the work.',
      'Geber, in his summary of perfection, divided the labour into calcination, solution and fixation.',
      'Arnold of Villanova added that patience is the chief instrument of the artist.',
      'Raymond Lull compared the fire to the warmth of a hen sitting upon her eggs.',
      'Therefore do not hurry, for haste comes from the devil, as an old proverb says.',
      'Let the vessel be sealed well, lest the spirit escape before its time.',
      'When the black colour appears, rejoice, for that is the beginning of the work.',
      'After the black comes the white, and after the white the red, which is the end.',
    ].join(' ');
    const e = pickChapterExcerpt([page(20, long)], b, { startPage: 20, endPage: 29 });
    expect(e!.text.length).toBeLessThanOrEqual(CHAPTER_EXCERPT_MAX_CHARS);
    expect(e!.truncated).toBe(true);
    expect(/[.!?]$/.test(e!.text)).toBe(true);
  });
  it('holds a gated page of a short chapter to the short cap, and refuses pages past the opening', () => {
    // The length cap itself is pinned by excerptMaxChars above; here: a gated page of a short chapter now quotes.
    const ex = pickChapterExcerpt([page(50, para)], b, { startPage: 50, endPage: 52 });
    expect(ex).not.toBeNull();
    expect(ex!.text.length).toBeLessThanOrEqual(CHAPTER_EXCERPT_SHORT_GATED_CHARS);
    expect(pickChapterExcerpt([page(24, para)], b, { startPage: 20, endPage: 29 })).toBeNull();
  });
  it('skips a warned page and a held book', () => {
    expect(pickChapterExcerpt([page(20, para)], b, { startPage: 20, endPage: 29 }, { warnedPages: { 20: {} } })).toBeNull();
    expect(pickChapterExcerpt([page(20, para)], book({ pipeline_auto: { hold: 'x' } }), { startPage: 20, endPage: 29 })).toBeNull();
  });
});

describe('matchSectionSummary', () => {
  const s = 'Ripley explains why the stone is hidden under many names and how the reader should take them.';
  it('matches the same span only', () => {
    expect(matchSectionSummary([{ startPage: 20, endPage: 29, summary: s }], { startPage: 20, endPage: 29 })).toBe(s);
    expect(matchSectionSummary([{ startPage: 21, endPage: 29, summary: s }], { startPage: 20, endPage: 29 })).toBeNull();
  });
});

describe('buildChapterJsonLd', () => {
  it('is a Chapter that isPartOf a Book', () => {
    const ld = buildChapterJsonLd({
      baseUrl: 'https://sourcelibrary.org', bookId: 'b1', bookUrl: 'https://sourcelibrary.org/book/x',
      chapterUrl: 'https://sourcelibrary.org/book/x/chapter/4-y', chapterTitle: 'Y', originalChapterTitle: 'Caput III',
      bookTitle: 'X', author: 'Ripley', year: '1591', bookLanguage: 'la', startPage: 20, endPage: 29, position: 4,
    }) as { '@graph': Array<Record<string, unknown>> };
    const chapter = ld['@graph'][0];
    expect(chapter['@type']).toBe('Chapter');
    expect(chapter.pageStart).toBe('20');
    expect((chapter.isPartOf as Record<string, unknown>)['@type']).toBe('Book');
    expect(chapter.alternateName).toBe('Caput III');
  });
});
