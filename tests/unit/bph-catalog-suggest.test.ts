/**
 * "Did you mean?" in the BPH catalogue. The first two cases are the searches a
 * reader reported: both found nothing while the right spelling finds dozens.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  BPH_VOCABULARY_COLUMNS,
  buildBphVocabulary,
  suggestBphQueries,
  vocabularyFromWords,
  vocabularyToWords,
  widerBphSearch,
} from '../../src/lib/bph-catalog-suggest';
import {
  bphFewerWordQueries,
  readBphFilters,
  type BphFilters,
} from '../../src/lib/bph-catalog-filters';

const vocabulary = buildBphVocabulary([
  { title: 'Bhagavad Gita', author: 'Anonymous', place: 'Amsterdam' },
  { title: 'Bhagavad-Gita. Der Gesang des Erhabenen', keywords: 'Hinduism' },
  { title: 'Aurea carmina', author: 'Pythagoras' },
  { title: 'Die Lehre des Pythagoras', author: 'Pythagoras' },
  { title: 'PYTHAGORAS' },
  { title: 'Ψυχολογία', author: 'Müller' },
]);

describe('suggestBphQueries', () => {
  it('corrects a misspelt name to the spelling the catalogue prints', () => {
    expect(suggestBphQueries('pyttatgoras', vocabulary)[0]).toBe('Pythagoras');
  });

  it('corrects the misspelt word and keeps the known word as typed', () => {
    expect(suggestBphQueries('bhagvad gita', vocabulary)[0]).toBe('Bhagavad gita');
  });

  it('offers nothing when every word is already in the catalogue', () => {
    expect(suggestBphQueries('Bhagavad Gita', vocabulary)).toEqual([]);
  });

  it('offers nothing when no word is close', () => {
    expect(suggestBphQueries('xylophone', vocabulary)).toEqual([]);
  });

  it('leaves numbers and short words alone', () => {
    expect(suggestBphQueries('1545', vocabulary)).toEqual([]);
    expect(suggestBphQueries('gta', vocabulary)).toEqual([]);
  });

  it('compares without diacritics, so a plain spelling finds nothing to correct', () => {
    expect(suggestBphQueries('muller', vocabulary)).toEqual([]);
  });

  it('corrects non-Latin words too', () => {
    expect(suggestBphQueries('Ψυχολογίαα', vocabulary)[0]).toBe('Ψυχολογία');
  });

  // Each of these was offered by a looser rule against real logged searches.
  it('does not turn a different word into a catalogue word', () => {
    const v = buildBphVocabulary([
      { title: 'Empires Primo Gregorio Xenophon', author: 'Code' },
    ]);
    for (const typed of ['vampires', 'grimo', 'grimorio', 'xylophone', 'coxe']) {
      expect(suggestBphQueries(typed, v)).toEqual([]);
    }
  });
});

describe('buildBphVocabulary', () => {
  it('keeps the most common printed form and counts every occurrence', () => {
    expect(vocabulary.get('pythagoras')).toEqual({ display: 'Pythagoras', count: 4 });
  });

  it('survives the compact form used by the shared cache', () => {
    expect(vocabularyFromWords(vocabularyToWords(vocabulary))).toEqual(vocabulary);
  });

  it('reads only the public columns, so a staff note can never be suggested', () => {
    const v = buildBphVocabulary([
      { title: 'Aurea', internal_remarks: 'Confidential', price: 'Expensive', exhibition_history: 'Secretive' },
    ]);
    expect([...v.keys()]).toEqual(['aurea']);
    for (const column of ['internal_remarks', 'price', 'exhibition_history', 'acquisition_source']) {
      expect(BPH_VOCABULARY_COLUMNS as readonly string[]).not.toContain(column);
    }
  });
});

// José Bouman, 2026-11-25 (#984): she typed three spellings of the printer of
// UBN 26182 and was offered nothing, because the word list left printers out.
// The record below is that record's public fields as they stand in bph_works.
describe('the word list covers the names the Advanced form searches', () => {
  const alkoran = {
    title: 'Alkoran',
    uniform_title: 'Quran',
    editor: 'Glazemaker, Jan Hendrik',
    place: 'Amsterdam',
    printer: 'Houthaeck, Tymon',
    publisher: 'Rieuwertsz, Jan I',
    remarks: 'With engr. tp',
  };
  const v = buildBphVocabulary([alkoran]);

  it('corrects a misspelt printer', () => {
    for (const typed of ['houthaek', 'houthak', 'houthaak']) {
      expect(suggestBphQueries(typed, v)[0]).toBe('Houthaeck');
    }
  });

  it('corrects a misspelt publisher', () => {
    expect(suggestBphQueries('rieuwerts', v)[0]).toBe('Rieuwertsz');
  });

  // A suggestion discloses the word, so the list may only name columns the public
  // search box already reads. The migration that defines that box is the record.
  it('names only columns the public search column is built from', () => {
    const sql = readFileSync('scripts/migration/expand-bph-search-norm.sql', 'utf8');
    const expression = sql.slice(sql.indexOf('ADD COLUMN search_norm'), sql.indexOf('STORED'));
    const searched = new Set([...expression.matchAll(/COALESCE\((\w+)/g)].map((m) => m[1]));
    expect(searched.size).toBeGreaterThan(40);
    expect(searched.has('internal_remarks')).toBe(false);
    for (const column of BPH_VOCABULARY_COLUMNS) expect(searched.has(column), column).toBe(true);
  });
});

describe('widerBphSearch', () => {
  const filters = (q: string, extra: Partial<BphFilters> = {}): BphFilters => ({
    ...readBphFilters(new URLSearchParams()),
    q,
    sort: 'relevance',
    ...extra,
  });
  const vocab = async () => buildBphVocabulary([
    { title: 'Gog en Magog', printer: 'Houthaeck, Tymon' },
    { title: 'Siddhartha', author: 'Hesse, Hermann' },
  ]);
  // A stand-in catalogue: what each search finds, with and without the digitised view.
  const counter = (found: Record<string, number>) => {
    const asked: string[] = [];
    const count = async (f: BphFilters) => {
      const key = `${f.q}${f.digitized ? ' [digitised]' : ''}${f.keyword ? ` [${f.keyword}]` : ''}`;
      asked.push(key);
      return found[key] ?? 0;
    };
    return { asked, count };
  };

  it('says the full catalogue holds the words when only the view hides them', async () => {
    const { count, asked } = counter({ 'hermann hesse': 12 });
    const wider = await widerBphSearch(filters('hermann hesse', { digitized: 'sl' }), vocab, count);
    expect(wider).toMatchObject({ unfilteredTotal: 12, suggestion: null, fewerWords: [] });
    // The words were right, so nothing else is tried.
    expect(asked).toEqual(['hermann hesse']);
  });

  it('does not ask about filters when none is on', async () => {
    const { count, asked } = counter({ Houthaeck: 7 });
    const wider = await widerBphSearch(filters('houthaek'), vocab, count);
    expect(wider).toMatchObject({ unfilteredTotal: null, suggestion: 'Houthaeck', total: 7, suggestionOutsideFilters: false });
    expect(asked).toEqual(['Houthaeck']);
  });

  it('offers a spelling that only works outside the filters, and says so', async () => {
    const { count } = counter({ 'Hermann hesse': 12 });
    const wider = await widerBphSearch(filters('hermamn hesse', { digitized: 'sl' }), vocab, count);
    expect(wider).toMatchObject({ suggestion: 'Hermann hesse', total: 12, suggestionOutsideFilters: true });
  });

  it('prefers a spelling that works inside the filters', async () => {
    const { count } = counter({ 'Hermann hesse [digitised]': 2, 'Hermann hesse': 12 });
    const wider = await widerBphSearch(filters('hermamn hesse', { digitized: 'sl' }), vocab, count);
    expect(wider).toMatchObject({ suggestion: 'Hermann hesse', total: 2, suggestionOutsideFilters: false });
  });

  it('offers the search with one word left out, most specific first, two at most', async () => {
    const { count } = counter({ 'Gog magog': 2, 'Gog and': 17, 'and magog': 3 });
    const wider = await widerBphSearch(filters('Gog and magog'), vocab, count);
    expect(wider.suggestion).toBeNull();
    expect(wider.fewerWords).toEqual([
      { query: 'Gog magog', without: 'and', total: 2, outsideFilters: false },
      { query: 'and magog', without: 'Gog', total: 3, outsideFilters: false },
    ]);
  });

  it('offers nothing when nothing wider finds anything', async () => {
    const { count } = counter({});
    const wider = await widerBphSearch(filters('xylophone solstice', { keyword: 'tarot' }), vocab, count);
    expect(wider).toEqual({ unfilteredTotal: null, suggestion: null, suggestionOutsideFilters: false, total: 0, fewerWords: [] });
  });
});

describe('bphFewerWordQueries', () => {
  it('leaves each word out once, unless only short words would remain', () => {
    expect(bphFewerWordQueries('Gog and magog')).toEqual([
      { query: 'and magog', without: 'Gog' },
      { query: 'Gog magog', without: 'and' },
    ]);
  });

  it('never leaves only short words, which match half the catalogue', () => {
    // Logged searches: "mia leene" would offer "mia" (247 works), "Han byungchul" "Han" (4,927).
    expect(bphFewerWordQueries('mia leene')).toEqual([{ query: 'leene', without: 'mia' }]);
    expect(bphFewerWordQueries('Han byungchul')).toEqual([{ query: 'byungchul', without: 'Han' }]);
  });

  it('leaves phrases whole: quoted, a shelf mark, a single word, a long sentence', () => {
    expect(bphFewerWordQueries('"gog and magog"')).toEqual([]);
    expect(bphFewerWordQueries('M 309 hermes')).toEqual([]);
    expect(bphFewerWordQueries('mahomets')).toEqual([]);
    expect(bphFewerWordQueries('von der wahrhaftigen bereitung des philosophischen steines')).toEqual([]);
  });
});
