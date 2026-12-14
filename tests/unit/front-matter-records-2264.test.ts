import { describe, it, expect, vi } from 'vitest';

// The generate path must never reach a model in these tests: a call is a failure.
const generateContent = vi.fn(async () => { throw new Error('model called'); });
vi.mock('@/lib/gemini-client', () => ({ getGeminiClient: () => ({ getGenerativeModel: () => ({ generateContent }) }) }));


import {
  agentsPhrase, buildMethodology, depositPagesFilter, frontMatterFacts, howMadeSentence, loadFrontMatterFacts, thisEditionSection,
} from '@/lib/edition-front-matter';
import { frontMatterResponse, isDeposited } from '@/lib/edition-front-matter-route';
import type { BookCheck } from '@/lib/book-checks';
import type { Book, TranslationEdition } from '@/lib/types';

/**
 * v3#2264 section A: the five ways the front matter could print a sentence its records do
 * not support. Each block fails on main at ef158a8fd.
 */
const AS_OF = new Date('2026-12-11T00:00:00Z');
const leibniz = { id: '6955dc818407b7c9ae214448', title: 'Die philosophischen Schriften Vol. 7', author: 'Leibniz', language: 'German', published: '1890' } as unknown as Book;
const pg = (ocrModel: string | null, trModel: string | null, extra: Record<string, unknown> = {}) =>
  ({ ocr: { data: 'Text', model: ocrModel ?? undefined }, translation: { data: 'English', model: trModel ?? undefined }, ...extra }) as never;
const checkRow = (reader: BookCheck['reader']): BookCheck => ({
  book_id: leibniz.id, checked_at: new Date('2026-12-10T00:00:00Z'), method_id: 'm', method_version: '1', run_id: 'r',
  pages_read: [1, 2, 3], reader, verdict: 'show', page_findings: [], evidence_path: '', text_provenance: [],
});

describe('1. "against their images" only where the row says the images were opened', () => {
  const method = (reader: BookCheck['reader']) =>
    buildMethodology(frontMatterFacts(leibniz, [pg('m', 't')], [checkRow(reader)], { hasIndex: false, asOf: AS_OF }));

  it('image_opened: true', () => {
    expect(method({ kind: 'model', model: 'claude-opus-5-5', image_opened: true })).toContain('read 3 pages against their images');
  });
  it("image_opened: 'unrecorded' or false is not a yes", () => {
    for (const image_opened of ['unrecorded', false] as const) {
      const m = method({ kind: 'model', model: 'x', image_opened });
      expect(m).not.toContain('against their images');
      expect(m).toContain('read 3 pages (the record does not show that the page images were opened)');
    }
  });
  it('a detector checked text, it did not read images, whatever the row says', () => {
    const m = method({ kind: 'detector', image_opened: true });
    expect(m).not.toMatch(/against (its|their) image/);
    expect(m).toContain('an automatic detector checked the text of 3 pages');
  });
});

describe('2. pages are counted over the deposit, not every row', () => {
  const rows = [
    { id: 'a', page_number: 1, ...pg('m', 't') },
    { id: 'b', page_number: 2, ...pg('m', 't') },
    // an archived split parent: a row, not a page
    { id: 'parent', page_number: -2, split_into: ['b', 'c'], ...pg('m', 't') },
    { id: 'rep', page_number: 3, repeat_of: 'a', ...pg('m', 't') },
  ];
  const stubDb = (seen: Record<string, unknown>[]) => ({
    collection: (name: string) => ({
      find: (filter: Record<string, unknown>) => {
        if (name === 'pages') seen.push(filter);
        const ids = (filter.id as { $in?: string[] } | undefined)?.$in;
        return { toArray: async () => (name === 'pages' ? rows.filter(r => !ids || ids.includes(r.id)) : []) };
      },
      countDocuments: async () => 0,
    }),
  }) as never;

  it('without an edition: the pages a reader pages through', async () => {
    const seen: Record<string, unknown>[] = [];
    const f = await loadFrontMatterFacts(stubDb(seen), leibniz);
    expect(f.pages).toBe(2);
    expect(f.transcribed.pages).toBe(2);
    expect(seen[0]).toMatchObject({ book_id: leibniz.id, page_number: { $gte: 0 } });
  });
  it("with an edition: exactly its page_ids, as the mint builds the file", async () => {
    const seen: Record<string, unknown>[] = [];
    const f = await loadFrontMatterFacts(stubDb(seen), leibniz, { pageIds: ['a'] });
    expect(f.pages).toBe(1);
    expect(seen[0]).toEqual({ book_id: leibniz.id, id: { $in: ['a'] } });
    expect(depositPagesFilter('x', ['a'])).toEqual({ book_id: 'x', id: { $in: ['a'] } });
  });
});

const edition = (over: Partial<TranslationEdition> = {}) =>
  ({ id: 'e1', book_id: leibniz.id, version: '1.0.0', status: 'draft', page_ids: ['a'], ...over }) as TranslationEdition;
const scopeFor = (book: Book, saves: TranslationEdition[][]) => ({
  db: {
    collection: () => ({
      find: () => ({ toArray: async () => [{ id: 'a', page_number: 1, ...pg('m', 't') }], sort: () => ({ toArray: async () => [] }) }),
      countDocuments: async () => 0,
      findOne: async () => null,
    }),
  } as never,
  book,
  endpoint: '/test',
  user: 'editor@example.org',
  saveEditions: async (e: TranslationEdition[]) => { saves.push(e); },
});
const supplied = { introduction: '## The Author\n\nText.', generated_by: 'claude-opus-5-5', generated_at: '2026-12-11T08:00:00Z' };

describe('3. a DOI on the book counts, as citation.ts reads it', () => {
  it('a book DOI no edition carries: the edition may be the deposited one', () => {
    expect(isDeposited(edition(), { doi: '10.5281/zenodo.1' } as Book, [edition()])).toBe(true);
    expect(isDeposited(edition({ status: 'published' }), {} as Book, [])).toBe(true);
    expect(isDeposited(edition({ zenodo_id: 5 } as never), {} as Book, [])).toBe(true);
    // a draft beside a published edition that carries the book's DOI is a new version: writable
    const pub = edition({ id: 'e0', status: 'published', doi: '10.5281/zenodo.1' });
    expect(isDeposited(edition(), { doi: '10.5281/zenodo.1' } as Book, [pub, edition()])).toBe(false);
  });
  it('the save path refuses it', async () => {
    const saves: TranslationEdition[][] = [];
    const book = { ...leibniz, doi: '10.5281/zenodo.1', editions: [edition()] } as unknown as Book;
    const res = await frontMatterResponse({ edition_id: 'e1', front_matter: supplied }, scopeFor(book, saves));
    expect(res.status).toBe(409);
    expect(saves).toHaveLength(0);
  });
});

describe('4. no silent overwrite, the user recorded, nothing generated for a deposited edition', () => {
  it('stored front matter is replaced only with regenerate: true, and saved_by names the user', async () => {
    const saves: TranslationEdition[][] = [];
    const book = { ...leibniz, editions: [edition({ front_matter: { introduction: 'old', methodology: 'old' } })] } as unknown as Book;
    expect((await frontMatterResponse({ edition_id: 'e1', front_matter: supplied }, scopeFor(book, saves))).status).toBe(409);
    expect(saves).toHaveLength(0);
    const ok = await frontMatterResponse({ edition_id: 'e1', front_matter: supplied, regenerate: true }, scopeFor(book, saves));
    expect(ok.status).toBe(200);
    expect(saves[0][0].front_matter).toMatchObject({ introduction: supplied.introduction, saved_by: 'editor@example.org' });
  });
  it('a published edition with no front matter gets none written, and no model is called', async () => {
    const saves: TranslationEdition[][] = [];
    const book = { ...leibniz, editions: [edition({ status: 'published', doi: '10.5281/zenodo.2' })] } as unknown as Book;
    const res = await frontMatterResponse({ edition_id: 'e1' }, scopeFor(book, saves));
    expect(res.status).toBe(409);
    expect(saves).toHaveLength(0);
    expect(generateContent).not.toHaveBeenCalled();
  });
});

describe('5. "by models" only where the page records say so', () => {
  const mixed = [pg('gemini-3-flash-preview', 'gemini-3.1-flash-lite'), pg('human', 'gemini-3.1-flash-lite'), pg(null, 'gemini-3.1-flash-lite')];
  it('the edition section counts the person and the silent page', () => {
    const e = thisEditionSection(frontMatterFacts(leibniz, mixed, [], { hasIndex: false, asOf: AS_OF }));
    expect(e).not.toContain('transcribed from page images and translated into English by models');
    expect(e).toContain('transcribed from page images by a model (1 page by a person or from a published text; 1 page with no record of how)');
  });
  it('the EPUB title page line too', () => {
    const s = howMadeSentence(leibniz, mixed);
    expect(s).not.toContain('with the help of language models');
    expect(s).toContain('1 page by a person or from a published text');
    expect(howMadeSentence(leibniz, [pg('a', 'b')])).toContain('with the help of language models');
    expect(howMadeSentence({ language: 'English' }, [pg('human', null)])).toBe('This text was transcribed from the page scans by Source Library: by a person or from a published text.');
  });
  it('agentsPhrase never claims a model where none is recorded', () => {
    expect(agentsPhrase({ models: [], byPerson: 0, unrecorded: 4 })).toBe('with no record of how');
    expect(agentsPhrase({ models: [], byPerson: 0, unrecorded: 0 })).toBe('');
  });
});

describe('6. the language translated FROM is the one the pages declare, not only the catalogue (E)', () => {
  const tagged = (lang: string) => ({ ocr: { data: `<language>${lang}</language>\nText`, model: 'm' }, translation: { data: 'English', model: 't' } }) as never;
  const facts = (pages: never[]) => frontMatterFacts(leibniz, pages, [], { hasIndex: false, asOf: AS_OF });

  it('a book catalogued German whose pages are mostly Latin and French is not "translated from German"', () => {
    const f = facts([tagged('Latin'), tagged('Latin'), tagged('French'), tagged('German, French'), tagged('English')]);
    const m = buildMethodology(f);
    expect(m).not.toContain('translated from German');
    expect(m).toContain("The catalogue gives the book's language as German; the transcriptions of the translated pages declare Latin on 2 pages, French on 1 page, German on 1 page and English on 1 page.");
    const e = thisEditionSection(f);
    expect(e).not.toContain('the German text');
    expect(e).toContain('the text of the edition of 1890 (its pages are in Latin, French, German and English)');
  });
  it('pages that agree with the catalogue, or declare nothing, keep the one-language sentence', () => {
    const m = buildMethodology(facts([tagged('de'), tagged('German'), pg('m', 't')]));
    expect(m).toContain('3 pages were translated from German into English');
    expect(m).not.toContain('The catalogue gives');
  });
});

describe('7. the summary, index and chapters: that they exist, not who made them (v3#2273 B2)', () => {
  // book_indexes keeps generatedAt and pagesCovered; the chapter rows keep no provenance at all.
  const withAll = { ...leibniz, chapters: [{ title: 'Scientia Generalis' }], index: { bookSummary: { brief: 'A summary' } } } as unknown as Book;
  it('does not say a model wrote them from the translation', () => {
    const m = buildMethodology(frontMatterFacts(withAll, [pg('m', 't')], [], { hasIndex: true, asOf: AS_OF }));
    expect(m).not.toContain('A model also wrote');
    expect(m).toContain('Source Library also holds a summary of the book, a subject index and a list of chapters for this book. Our records do not say what made them, or from what text.');
  });
  it('one of them is "it", and none prints nothing', () => {
    const one = buildMethodology(frontMatterFacts(leibniz, [pg('m', 't')], [], { hasIndex: true, asOf: AS_OF }));
    expect(one).toContain('Source Library also holds a subject index for this book. Our records do not say what made it, or from what text.');
    const none = buildMethodology(frontMatterFacts(leibniz, [pg('m', 't')], [], { hasIndex: false, asOf: AS_OF }));
    expect(none).not.toContain('also holds');
  });
});
