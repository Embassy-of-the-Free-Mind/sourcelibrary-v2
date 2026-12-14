import { describe, it, expect } from 'vitest';
import { buildMethodology, frontMatterFacts, readSuppliedFrontMatter, thisEditionSection } from '@/lib/edition-front-matter';
import type { BookCheck } from '@/lib/book-checks';
import type { Book } from '@/lib/types';

/**
 * The methodology of a deposited edition says only what the book's records say (v3#2181).
 * Fixtures are shaped on live records: Weber 1922 (69aea85d1cbf28a363a4f63c), the Huser
 * Paracelsus of 1589 (69bd9d546120d54bd0375241); the English book and the checks are made up.
 */
const AS_OF = new Date('2026-12-11T00:00:00Z');
const page = (ocr: string | null, tr: string | null, extra: Record<string, unknown> = {}) => ({
  ocr: { data: 'Text', model: ocr ?? undefined },
  ...(tr !== undefined ? { translation: tr === null ? undefined : { data: 'English', model: tr, ...extra } } : {}),
}) as never;

const weber = {
  id: '69aea85d1cbf28a363a4f63c', title: 'Wirtschaft und Gesellschaft', author: 'Max Weber', language: 'German', published: '1922',
  ia_identifier: 'wirtschaftundges00webeuoft',
  image_source: { provider_name: 'Internet Archive', identifier: 'wirtschaftundges00webeuoft', source_url: 'https://archive.org/details/wirtschaftundges00webeuoft', contributing_library: 'Robarts - University of Toronto' },
  chapters: [{ title: 'Erster Teil' }],
} as unknown as Book;
const weberPages = [
  ...Array(3).fill(page('gemini-3-flash-preview', 'gemini-3.1-flash-lite-preview')),
  ...Array(2).fill(page('claude-opus-5-5', 'claude-opus-5-5', { engine: { input: { context: { previous_translation: true } } } })),
  page('gemini-3-flash-preview', null),
  page(null, 'gemini-3.1-flash-lite'),
  { ocr: { data: 'x', model: 'gemini-3-flash-preview' }, translation: { data: 'y' } } as never,
];
const check: BookCheck = {
  book_id: weber.id, checked_at: new Date('2026-12-11T01:15:26Z'), method_id: 'shelf-overview', method_version: '1', run_id: 'r',
  pages_read: [10, 200, 400, 600], reader: { kind: 'model', model: 'claude-opus-5-5', image_opened: true }, verdict: 'show',
  page_findings: [], evidence_path: '', text_provenance: [],
};

const huser = {
  id: '69bd9d546120d54bd0375241', title: 'Erster [- zehender] Theil der Bücher', author: 'Paracelsus', language: 'German', published: '1589',
  image_source: { provider_name: 'e-rara', source_url: 'https://www.e-rara.ch/x', contributing_library: 'ETH-Bibliothek Zürich', shelfmark: 'Rar 1234' },
} as unknown as Book;

const english = {
  id: 'eng', title: 'The Mirrour of Alchimy', author: 'Roger Bacon', language: 'English', published: '1597',
  image_source: { provider_name: 'Internet Archive', identifier: 'mirrourofalchimy00baco' },
} as unknown as Book;

describe('methodology from the records', () => {
  it('Weber 1922: no "early modern", counts per model, unrecorded pages named, context only where recorded', () => {
    const facts = frontMatterFacts(weber, weberPages, [check], { hasIndex: true, asOf: AS_OF });
    const m = buildMethodology(facts);
    expect(m).not.toMatch(/early modern|Frühneuhochdeutsch|Early New High German/i);
    expect(m).not.toMatch(/PDF/);
    expect(m).not.toMatch(/machine translation/i);
    expect(m).toContain('gemini-3.1-flash-lite-preview (3 pages)');
    expect(m).toContain('claude-opus-5-5 (2 pages)');
    expect(m).toContain('1 page carries no record of the engine that translated it.');
    expect(m).toContain('1 page carries no record of how it was transcribed.');
    expect(m).toContain("For 2 pages the record shows that the model was given the previous page's translation");
    expect(m).toContain('the copy held by Robarts - University of Toronto, as served by Internet Archive (wirtschaftundges00webeuoft)');
    expect(m).toContain('11 December 2026: an AI reviewer (claude-opus-5-5) read 4 pages against their images (method `shelf-overview`)');
    expect(m).toContain('serious errors on 0 of 4 pages read');
    expect(m).toContain('No person has read the whole of the translation against the original.');
    expect(m).toContain('a subject index and a list of chapters');
    expect(m).not.toContain('summary');
  });

  it('a German book of 1589 says Early New High German', () => {
    const m = buildMethodology(frontMatterFacts(huser, [page('gemini-3-flash-preview', 'gemini-3-flash-preview')], [], { hasIndex: false, asOf: AS_OF }));
    expect(m).toMatch(/Early New High German \(Frühneuhochdeutsch\) of 1589/);
    expect(m).toContain('the copy held by ETH-Bibliothek Zürich (shelfmark Rar 1234), as served by e-rara');
    expect(m).not.toContain("previous page's translation");
  });

  it('a book printed in English is a transcription, never "translated"', () => {
    const facts = frontMatterFacts(english, [page('gemini-3-flash-preview', undefined as never), page('gemini-3-flash-preview', undefined as never)], [], { hasIndex: false, asOf: AS_OF });
    const m = buildMethodology(facts);
    const e = thisEditionSection(facts);
    expect(m).toContain('This book was printed in English. The text of this edition is a transcription of it, not a translation.');
    for (const text of [m, e]) expect(text).not.toMatch(/\btranslated\b|\btranslation that\b/i);
    expect(m).toContain('No person has read the whole of the transcription');
    expect(m).toContain('We hold no record of which library\'s copy they show.');
  });

  it('a book with no checks says so, with the date', () => {
    const facts = frontMatterFacts(huser, [page('m', 't')], [], { hasIndex: false, asOf: AS_OF });
    expect(buildMethodology(facts)).toContain('No check of this text is on record (as of 11 December 2026).');
    expect(thisEditionSection(facts)).toContain('No check of the text is on record');
  });

  it('never prints an empty list of models', () => {
    const facts = frontMatterFacts(weber, [{ ocr: { data: 'x' }, translation: { data: 'y' } } as never], [], { hasIndex: false, asOf: AS_OF });
    const m = buildMethodology(facts);
    expect(m).not.toMatch(/by a model: *\.|, by \.|by \(\)/);
    expect(m).toContain('1 page was translated from German into English, one page at a time.');
    expect(m).toContain('1 page carries no record of the engine that translated it.');
  });

  it('names no Hermetic mission and no Embassy in the edition section', () => {
    const e = thisEditionSection(frontMatterFacts(weber, weberPages, [check], { hasIndex: true, asOf: AS_OF }));
    expect(e).not.toMatch(/Embassy|Hermetic|alchemical/);
    expect(e).toContain('of the German text of the edition of 1922');
  });
});

describe('saving front matter written elsewhere', () => {
  const facts = async () => frontMatterFacts(weber, weberPages, [], { hasIndex: false, asOf: AS_OF });
  it('keeps the writer and date as given, and builds a methodology none was supplied', async () => {
    const r = await readSuppliedFrontMatter({ introduction: '## The Author\n\nText.', generated_by: 'claude-opus-5-5 (subscription)', generated_at: '2026-12-11T08:00:00Z' }, facts);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.front_matter.generated_by).toBe('claude-opus-5-5 (subscription)');
    expect(r.front_matter.generated_at.toISOString()).toBe('2026-12-11T08:00:00.000Z');
    expect(r.front_matter.methodology_source).toBe('template');
    expect(r.front_matter.methodology).toContain('## How This Text Was Produced');
  });
  it('refuses a body without a writer or a date', async () => {
    expect((await readSuppliedFrontMatter({ introduction: 'x', generated_at: '2026-12-11' }, facts)).ok).toBe(false);
    expect((await readSuppliedFrontMatter({ introduction: 'x', generated_by: 'me', generated_at: 'yesterday' }, facts)).ok).toBe(false);
    expect((await readSuppliedFrontMatter({ generated_by: 'me', generated_at: '2026-12-11' }, facts)).ok).toBe(false);
  });
});

describe('the generate path', () => {
  it('calls only flash-lite, through getGeminiClient', async () => {
    const { readFileSync } = await import('node:fs');
    const { FRONT_MATTER_MODEL } = await import('@/lib/edition-front-matter');
    expect(FRONT_MATTER_MODEL).toBe('gemini-3.1-flash-lite');
    const files = ['src/lib/edition-front-matter-route.ts', 'src/app/api/books/[id]/editions/front-matter/route.ts', 'src/app/api/[tenant]/books/[id]/editions/front-matter/route.ts'];
    for (const f of files) expect(readFileSync(f, 'utf8')).not.toMatch(/gemini-(?!3\.1-flash-lite)[\d.]+-[a-z-]+/);
    expect(readFileSync(files[0], 'utf8')).toMatch(/getGeminiClient\(\{[^}]*\}\)\.getGenerativeModel\(\{ model: FRONT_MATTER_MODEL \}\)/);
  });
});
