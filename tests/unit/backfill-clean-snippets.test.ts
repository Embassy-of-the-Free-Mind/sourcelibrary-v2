import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { planRow, UPDATE_SQL, BOOK_PROJECTION } from '../../scripts/maintenance/backfill-clean-snippets.mjs';
import {
  cleanSnippetText, storedSnippetForPage, pageEmbeddingInput, buildPageEmbeddingRow, EMBED_DIMS,
} from '../../scripts/lib/page-embedding-text.mjs';
import { pageWordsForSnippet as pageWordsMjs } from '../../scripts/lib/strip-editorial-wrappers.mjs';
import { pageWordsForSnippet } from '@/lib/strip-editorial-wrappers';
import { GEMINI_TEXT_MODEL } from '../../scripts/lib/vector-truth.mjs';

/**
 * The stored-snippet backfill (#594). It rewrites `page_translations.translation` for rows written
 * before PR #638, which kept the translator model's `<note>` words fused into the author's sentence.
 * The earlier version of the script keyed rows by Mongo `_id`, fell back to OCR, ignored the
 * English-original rule (#7100) and used `cleanPageText`; each case below pins one of those.
 */

const KEPLER_TR = 'even the aphelion <note>the point in an orbit furthest from the sun</note> of Mars moves slowest.';
const KEPLER_OLD_ROW = 'even the aphelion the point in an orbit furthest from the sun of Mars moves slowest.';
const LATIN_BOOK = { id: 'b1', language: 'Latin' };
const ENGLISH_BOOK = { id: 'b2', language: 'English', translation_state: { english_original: true } };
const ENGLISH_OCR = 'It is a truth universally acknowledged that the motions of the planets are governed by the '
  + 'same harmony which the ancients heard in music, and that this harmony may be shown by number and by '
  + 'the figures of geometry, as we shall now set out in the chapters which follow in this book.';

const page = (over = {}) => ({ id: 'pg-1', book_id: 'b1', page_number: 12, translation: { data: KEPLER_TR }, ocr: { data: 'aphelium Martis' }, ...over });
const row = (over = {}) => ({ page_id: 'pg-1', translation: KEPLER_OLD_ROW, withheld_at: null, ...over });

describe('backfill-clean-snippets: what it would write', () => {
  it('the new text is cleanSnippetText of the page translation (the notes rule), not cleanPageText', () => {
    const plan = planRow(row(), page(), LATIN_BOOK);
    expect(plan.action).toBe('change');
    expect(plan.next).toBe(cleanSnippetText(KEPLER_TR));
    expect(plan.next).toBe('even the aphelion of Mars moves slowest.');
  });

  it('writes exactly what buildPageEmbeddingRow now writes for the same page', () => {
    const raw = Array.from({ length: EMBED_DIMS }, (_, i) => Math.sin(i * 12.9898 + 1) * 43758.5453 % 1);
    const norm = Math.hypot(...raw);
    const vec = raw.map((x) => x / norm);
    const p = page();
    const input = pageEmbeddingInput(p, { book: LATIN_BOOK })!;
    const built = buildPageEmbeddingRow({ page: p, book: LATIN_BOOK, ...input, embedding: vec, model: GEMINI_TEXT_MODEL });
    expect(storedSnippetForPage(p, { book: LATIN_BOOK })).toBe(built.translation);
    expect(planRow(row(), p, LATIN_BOOK).next).toBe(built.translation);
  });

  it('an already-clean row is unchanged', () => {
    expect(planRow(row({ translation: cleanSnippetText(KEPLER_TR) }), page(), LATIN_BOOK).action).toBe('unchanged');
  });
});

describe('backfill-clean-snippets: keyed by pages.id', () => {
  it('a row whose page is missing in Mongo is never changed', () => {
    expect(planRow(row(), undefined, LATIN_BOOK)).toEqual({ action: 'skip', reason: 'page-missing-in-mongo' });
  });

  it('a page whose id is not the row key is never used (an _id match is not a match)', () => {
    const reminted = page({ id: 'new-id', _id: 'pg-1' });
    expect(planRow(row(), reminted, LATIN_BOOK)).toEqual({ action: 'skip', reason: 'page-id-mismatch' });
  });

  it('the script looks pages up by `id`, never by `_id.toString()`', () => {
    const src = readFileSync(path.join(__dirname, '../../scripts/maintenance/backfill-clean-snippets.mjs'), 'utf8');
    expect(src).toMatch(/collection\('pages'\)\.find\(\{ id: \{ \$in: ids \} \}/);
    expect(src).not.toMatch(/_id\.toString\(\)/);
  });

  it('a page whose book is missing is never changed', () => {
    expect(planRow(row(), page(), undefined)).toEqual({ action: 'skip', reason: 'book-missing-in-mongo' });
  });
});

describe('backfill-clean-snippets: never puts OCR in an English column, never empties a row', () => {
  it('no OCR fallback: a page with no translation would store empty, so the row is skipped', () => {
    const plan = planRow(row(), page({ translation: undefined, ocr: { data: 'Lorem ipsum dolor sit amet consectetur adipiscing' } }), LATIN_BOOK);
    expect(plan.action).toBe('skip');
    expect(plan.reason).toBe('would-empty:no-translation');
    expect(plan.next).toBe('');
  });

  it('an English-original page is skipped (#7100: its stored translation is never served)', () => {
    const p = page({ book_id: 'b2', translation: { data: 'A modern rewording of the passage.' }, ocr: { data: ENGLISH_OCR } });
    const plan = planRow(row({ translation: 'A modern rewording of the passage.' }), p, ENGLISH_BOOK);
    expect(plan).toMatchObject({ action: 'skip', reason: 'would-empty:english-original' });
  });

  it('the book projection carries every field the #7100 rule reads', () => {
    expect(Object.keys(BOOK_PROJECTION)).toEqual(expect.arrayContaining(['language', 'translation_state.english_original', 'facing_translation.source']));
  });

  it('an empty stored row and a withheld row are left alone', () => {
    expect(planRow(row({ translation: '' }), page(), LATIN_BOOK)).toEqual({ action: 'skip', reason: 'stored-empty' });
    expect(planRow(row({ withheld_at: new Date() }), page(), LATIN_BOOK)).toEqual({ action: 'skip', reason: 'withheld' });
  });
});

describe('backfill-clean-snippets: the UPDATE', () => {
  it('sets the translation column only; the vector columns are not in the statement', () => {
    expect(UPDATE_SQL).not.toMatch(/embedding/i);
    expect(UPDATE_SQL).toMatch(/SET translation = v\.next\s+FROM/);
  });

  it('is compare-and-set on the text it read, and never touches a withheld row', () => {
    expect(UPDATE_SQL).toMatch(/p\.translation = v\.prev/);
    expect(UPDATE_SQL).toMatch(/p\.withheld_at IS NULL/);
  });

  it('dry run is the default; --write needs --limit', () => {
    const src = readFileSync(path.join(__dirname, '../../scripts/maintenance/backfill-clean-snippets.mjs'), 'utf8');
    expect(src).toMatch(/const WRITE = argv\.includes\('--write'\)/);
    expect(src).toMatch(/if \(WRITE && !LIMIT\)/);
  });
});

describe('a marginal number is not fused to the next word (dry run, 2026-11-20)', () => {
  const src = 'friends.</note>\n<margin>31</margin>->Do that which I cannot say.<-';
  it('both twins of pageWordsForSnippet keep a space after a margin', () => {
    expect(pageWordsForSnippet(src).replace(/\s+/g, ' ')).toContain('31 Do that');
    expect(pageWordsMjs(src).replace(/\s+/g, ' ')).toContain('31 Do that');
    expect(cleanSnippetText(src)).toContain('31 Do that');
  });
  it('an inline gloss inside a word is not split', () => {
    expect(cleanSnippetText('Ma<unclear>gn</unclear>us')).toBe('Magnus');
  });
});
