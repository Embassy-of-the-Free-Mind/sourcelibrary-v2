import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { pageWordsForSnippet, stripEditorialWrappers } from '@/lib/strip-editorial-wrappers';
import { pageWordsForSnippet as pageWordsMjs } from '../../scripts/lib/strip-editorial-wrappers.mjs';
import { stripAnnotationsForSnippet, stripAnnotations } from '@/lib/semantic-alignment';
import { ocrSnippet } from '@/lib/search/concept-search';
import { cleanPageText, cleanSnippetText, pageEmbeddingInput, buildPageEmbeddingRow, EMBED_DIMS } from '../../scripts/lib/page-embedding-text.mjs';
import { GEMINI_TEXT_MODEL } from '../../scripts/lib/vector-truth.mjs';

/**
 * A translator's gloss is not the author's sentence (#594).
 *
 * The translation and OCR prompts (src/lib/types/prompt.ts) store the model's own
 * interpretive notes inline as <note>…</note>. Every snippet cleaner stripped the
 * TAG and kept the WORDS, so a search snippet read our definition as Kepler's prose
 * and agents quoted it. Fixtures are the stored text of the two pages that showed it.
 */

// Kepler, book 697d9ca2e930671f09614566, scan 341 (stored translation, excerpt).
const KEPLER = 'For even the aphelion <note>the point in an orbit furthest from the sun</note> of Mars is present in the proportion.';
const KEPLER_WORDS = 'For even the aphelion of Mars is present in the proportion.';
const NOTE_WORDS = 'the point in an orbit furthest from the sun';
// Cotton MS Tiberius C I, book 6991bf5f734f402cad489a10, scan 89: a note holding the source phrase.
const COTTON = 'This is the <term>music of the world</term> <note>original: "musica mundana"</note>; it is heard in the heavens.';

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
// What every snippet cleaner did before #594: wrappers out, then the generic tag strip.
const OLD = (s: string) => collapse(stripEditorialWrappers(s).replace(/<[^>]+>/g, ''));

describe('pageWordsForSnippet: the model\'s notes are not page text', () => {
  it('control: the old cleaner fuses the note into Kepler\'s sentence', () => {
    expect(OLD(KEPLER)).toContain(`aphelion ${NOTE_WORDS} of Mars`);
  });

  it('drops the note content-and-all, leaving the sentence as printed', () => {
    expect(collapse(pageWordsForSnippet(KEPLER))).toBe(KEPLER_WORDS);
  });

  it('the scripts twin agrees', () => {
    expect(pageWordsMjs(KEPLER)).toBe(pageWordsForSnippet(KEPLER));
    expect(pageWordsMjs(COTTON)).toBe(pageWordsForSnippet(COTTON));
  });

  it('keeps a <term> word and drops its note (Cotton)', () => {
    const out = collapse(pageWordsForSnippet(COTTON));
    expect(out).toContain('music of the world');
    expect(out).not.toContain('musica mundana');
  });

  it('the old book-search `original:` regex is dead: no `original:` survives the helper', () => {
    expect(OLD(COTTON)).toContain('original:');
    expect(pageWordsForSnippet(COTTON)).not.toMatch(/original:/i);
    // And the regex is gone from the route (it could eat page text up to the next `;`).
    const src = readFileSync(path.join(process.cwd(), 'src/app/api/books/[id]/search/route.ts'), 'utf8');
    expect(src).not.toContain(".replace(/original:");
  });

  it('keeps page marks: a <margin> and a printed <gloss> keep their words', () => {
    const page = 'The first motion <margin>Of the primum mobile</margin> moves all; the word <gloss>id est, the heavens</gloss> follows.';
    const out = collapse(pageWordsForSnippet(page));
    expect(out).toContain('Of the primum mobile');
    expect(out).toContain('id est, the heavens');
    expect(out).not.toMatch(/<[^>]+>/);
  });

  it('keeps a <term>word</term> standing in the sentence', () => {
    expect(collapse(pageWordsForSnippet('the <term>harmonia</term> of the spheres'))).toBe('the harmonia of the spheres');
  });

  it('drops an <image-desc> and a nested note whole (normalised first)', () => {
    const page = 'Text <note>outer <note>inner</note> tail of the gloss</note> more text. <image-desc type="diagram">a circle</image-desc>';
    const out = collapse(pageWordsForSnippet(page));
    expect(out).toBe('Text more text.');
  });

  it('a hit only inside a note yields no note text', () => {
    // The snippet routes search the cleaned text: the query is absent, so no window opens on it.
    const out = pageWordsForSnippet(KEPLER).toLowerCase();
    expect(out.indexOf('furthest')).toBe(-1);
    expect(collapse(ocrSnippet(KEPLER))).not.toContain('furthest');
  });
});

describe('the other read-time snippet cleaners', () => {
  it('Embassy source cards (stripAnnotationsForSnippet) drop the note and the apparatus', () => {
    const page = `<header>HARMONICES MUNDI</header>${KEPLER}<page-num>187</page-num>`;
    expect(stripAnnotations(page)).toContain(NOTE_WORDS); // the alignment input is unchanged
    const out = collapse(stripAnnotationsForSnippet(page));
    expect(out).toBe(KEPLER_WORDS);
  });

  it('concept-search ocrSnippet drops the note', () => {
    expect(collapse(ocrSnippet(KEPLER))).toBe(KEPLER_WORDS);
  });

  it('every listed snippet surface goes through the helper, not a bare tag strip', () => {
    const files = [
      'src/app/api/search/route.ts',
      'src/app/api/books/[id]/search/route.ts',
      'src/app/api/[tenant]/books/[id]/search/route.ts',
      'src/lib/search/librarian-search.ts',
      'src/lib/search/concept-search.ts',
      'src/app/api/likes/popular/route.ts',
      'src/app/api/likes/mine/route.ts',
      'src/app/api/[tenant]/likes/popular/route.ts',
      'src/app/api/[tenant]/likes/mine/route.ts',
    ];
    for (const f of files) {
      const src = readFileSync(path.join(process.cwd(), f), 'utf8');
      expect(src, f).toContain('pageWordsForSnippet(');
      expect(src, f).not.toMatch(/stripEditorialWrappers\([^)]*\)\s*\.replace\(\/<\[\^>\]\+>\/g/);
    }
  });
});

describe('the stored snippet column (embed composer)', () => {
  const page = { id: 'p341', book_id: '697d9ca2e930671f09614566', page_number: 341, translation: { data: KEPLER } };
  // A unit vector with no e5 signature, as vector-truth requires of a stored Gemini vector.
  const raw = Array.from({ length: EMBED_DIMS }, (_, i) => Math.sin(i * 12.9898 + 1) * 43758.5453 % 1);
  const norm = Math.hypot(...raw);
  const vec = raw.map(x => x / norm);

  it('the vector input is unchanged (cleanPageText keeps the old rule)', () => {
    expect(pageEmbeddingInput(page, {})!.text).toContain(NOTE_WORDS);
    expect(cleanPageText(KEPLER)).toBe(collapse(KEPLER.replace(/<[^>]+>/g, ' ')));
  });

  it('the stored translation column is the notes-free text', () => {
    expect(cleanSnippetText(KEPLER)).toBe(KEPLER_WORDS);
    const input = pageEmbeddingInput(page, {})!;
    const row = buildPageEmbeddingRow({ page, book: {}, text: input.text, hasTranslation: true, embedding: vec, model: GEMINI_TEXT_MODEL });
    expect(row.translation).toBe(KEPLER_WORDS);
  });

  it('an OCR-only row still stores an empty column', () => {
    const row = buildPageEmbeddingRow({ page, book: {}, text: 'x', hasTranslation: false, embedding: vec, model: GEMINI_TEXT_MODEL });
    expect(row.translation).toBe('');
  });
});
