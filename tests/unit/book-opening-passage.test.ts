import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@/lib/types';
import { leadingSentences, cutAtSentence, PASSAGE_MIN_CHARS,
  pickBookPassages, pagePassage, passageParagraph, originalParagraph, pairBlocks, passageStartPage,
  laterCandidateNumbers, bookPassageExclusion, pageEndsSentence, looksClipped, ownEnglishParagraph,
  MAX_PASSAGES, PASSAGE_MAX_WORDS, PASSAGE_FLOOR_WORDS, bookNamesOthers, frontMatterOf, authorTextChapterPage,
  pageCandidatePassages, bookCandidatePassages, passageTextHash,
  type BookPassage, type OpeningPassageBook,
} from '@/lib/book-opening-passage';
import { rankHighlights, rankModelPicks, usableEvidence, strongestEvidence, MODEL_PICK_TYPE, type BookHighlight, type HighlightEvidence, type ModelPickEntry } from '@/lib/book-highlights';
import { openingRangeMaxPage } from '@/lib/free-preview';
import { schemaInLanguage } from '@/components/seo/SchemaOrgMetadata';

// ── Real pages (captured verbatim from production, 2026-11-26; see the fixture's note) ──────────
interface FixtureBook { book: OpeningPassageBook & { slug: string; language: string }; pages: Page[] }
const FIXTURE = JSON.parse(readFileSync(path.join(__dirname, '../fixtures/book-passages-96.json'), 'utf8')) as { books: FixtureBook[] };
const real = (language: string) => {
  const b = FIXTURE.books.find(x => x.book.language === language);
  if (!b) throw new Error(`no ${language} book in the fixture`);
  return b;
};

// ── Made-up pages for the rules (the words are not the point; the shapes are) ──────────────────
const PROSE = 'The Egyptians call this serpent the Oubaios, which in the Greek language is the Basilisk. '
  + 'They fashion it out of gold and place it around the statues of the gods. The Egyptians say that '
  + 'Eternity is represented by this animal because, among the three known kinds of serpents, the others '
  + 'are mortal, but this one alone is immortal.';
const LATIN = 'Aegyptii serpentem hunc Ubaeum vocant, quod Graeca lingua Basiliscum significat. Hunc ex auro '
  + 'fingunt et deorum simulacris circumponunt, quoniam inter tria serpentum genera solus immortalis est.';

const book: OpeningPassageBook = { id: 'b1', pages_count: 100, pages_translated: 90, language: 'Latin' };
/** A page whose text opens under a heading, so its first paragraph is a sentence start. */
const page = (n: number, translation = `# Caput\n\n${PROSE}`, extra: Record<string, unknown> = {}, ocr = `# Caput\n\n${LATIN}`): Page => ({
  id: `p${n}`, book_id: 'b1', page_number: n, page_type: 'text',
  ocr: { data: ocr }, translation: { data: translation, model: 'gemini-3-flash-preview', source: 'ai' },
  ...extra,
} as unknown as Page);
const words = (p: BookPassage) => p.paragraphs.reduce((n, x) => n + (x.en.match(/[A-Za-z']+/g) || []).length, 0);

describe('passageParagraph (the English rules kept from #164)', () => {
  it('keeps a paragraph of running English prose, verbatim', () => {
    expect(passageParagraph(PROSE)).toBe(PROSE);
  });
  it('removes emphasis marks and term tags but not the words', () => {
    expect(passageParagraph(PROSE.replace('Oubaios', '*Oubaios*').replace('Basilisk', '<term>Basilisk</term>'))).toBe(PROSE);
  });
  it.each([
    ['a heading', `# ${PROSE}`],
    ['a centred line', `->${PROSE}<-`],
    ['a paragraph with a note left in it', `${PROSE} <note>original: basiliscus</note>`],
    ['a paragraph with a translator supplement in brackets', PROSE.replace('this animal', '[this] animal')],
    ['a table row', `| Page | Line | ${PROSE} |`],
    ['a contents line with dot leaders', `${PROSE} .......... 12`],
    ['a short line', 'Here begins the first book.'],
    ['verse set on separate lines', PROSE.replace(/\. /g, '.\n')],
    ['untranslated source text', `${LATIN} ${LATIN}`],
    ['a dedication address in capitals', 'To the Most Excellent Lord LUIS DE VASCONCELLOS E SOUSA, COUNT OF CASTEL MELHOR, of the Council of State of His Majesty, and his Chief Steward, and the Secretary of State of the kingdom.'],
    ['a paragraph with a footnote call', PROSE.replace('gods. The', 'gods. 1) The')],
  ])('rejects %s', (_name, text) => {
    expect(passageParagraph(text)).toBeNull();
  });
  it('lets a short sentence stand inside a run, and still not a heading-like fragment', () => {
    expect(passageParagraph('And why are they contrary?', { short: true })).toBe('And why are they contrary?');
    expect(passageParagraph('And why are they contrary?')).toBeNull();
    expect(passageParagraph('Chapter III.', { short: true })).toBeNull();
  });
});

describe("cutAtSentence (#164's cut, kept for the chapter pages, #1096)", () => {
  it('returns a short complete paragraph whole', () => {
    expect(cutAtSentence(PROSE)).toEqual({ text: PROSE, truncated: false });
  });
  it('cuts a long paragraph at a sentence end and says so', () => {
    const long = `${PROSE} ${PROSE} ${PROSE}`;
    const cut = cutAtSentence(long)!;
    expect(cut.truncated).toBe(true);
    expect(cut.text.length).toBeLessThanOrEqual(600);
    expect(cut.text.length).toBeGreaterThanOrEqual(PASSAGE_MIN_CHARS);
    expect(long.startsWith(cut.text)).toBe(true);
    expect(cut.text.endsWith('.')).toBe(true);
  });
  it('does not treat an abbreviation as a sentence end', () => {
    const p = `${'It is told of St. Paul in the acts that he came to the city and taught there many days among the people of that place, '.repeat(6)}and so it ended. Then more was said.`;
    const cut = cutAtSentence(p);
    if (cut) expect(cut.text.endsWith('St.')).toBe(false);
  });
  it('gives nothing when no sentence ends inside the limit', () => {
    expect(cutAtSentence('word '.repeat(300).trim())).toBeNull();
  });
});

describe('originalParagraph', () => {
  it('keeps the transcription verbatim, line breaks included', () => {
    expect(originalParagraph('Κόσμον βουλόμενοι γράψαι, ὄφιν ζωγραφοῦ-\nσι τὴν ἑαυτοῦ ἐσθίοντα οὐρὰν.'))
      .toBe('Κόσμον βουλόμενοι γράψαι, ὄφιν ζωγραφοῦ-\nσι τὴν ἑαυτοῦ ἐσθίοντα οὐρὰν.');
  });
  it('runs Han lines together: a column end there is not a word break', () => {
    expect(originalParagraph('今世所謂養生者流。莽蕩無當。類皆取譏當時。貽\n累後學。')).toBe('今世所謂養生者流。莽蕩無當。類皆取譏當時。貽累後學。');
  });
  it('rejects a paragraph that opens on a small letter (the end of the one before), or holds mark-up', () => {
    expect(originalParagraph('aus dem stinckenden ein wohlriechendes, aus dem Gift einen Theriac.')).toBeNull();
    expect(originalParagraph('Ein Abgrund <note>x</note> den andern rufft heraus, sie machen zusammen.')).toBeNull();
  });
});

describe('pairBlocks', () => {
  it('pairs paragraph for paragraph when each keeps to the page proportion', () => {
    expect(pairBlocks([PROSE, PROSE], [LATIN, LATIN])).toEqual([0, 1]);
  });
  it('lets a short running head or heading on one side go unpaired', () => {
    expect(pairBlocks(['THE HIEROGLYPHICS', PROSE], [LATIN])).toEqual([null, 0]);
    expect(pairBlocks([PROSE], ['ΩΡΑΠΟΛΛΩΝΟΣ', LATIN])).toEqual([1]);
  });
  it('refuses a page where a long paragraph has no partner', () => {
    expect(pairBlocks([PROSE, PROSE], [LATIN])).toBeNull();
    // One long original block against four English paragraphs (a dialogue split by speaker).
    expect(pairBlocks([PROSE, PROSE, PROSE, PROSE], [`${LATIN} ${LATIN} ${LATIN} ${LATIN}`])).toBeNull();
  });
  it('refuses a pairing whose lengths are out of proportion with the page', () => {
    expect(pairBlocks([PROSE, PROSE.slice(0, 130)], [LATIN.slice(0, 120), `${LATIN} ${LATIN}`])).toBeNull();
  });
});

describe('pickBookPassages: what may be quoted', () => {
  it('takes whole paragraphs, the English with the original paragraph it translates', () => {
    const [got] = pickBookPassages([page(3)], book);
    expect(got).toMatchObject({ pageId: 'p3', pageNumber: 3, paragraphs: [{ en: PROSE, original: LATIN }] });
  });
  it('never quotes a page past the free sample, whatever is loaded', () => {
    const max = openingRangeMaxPage(book.pages_count!);
    expect(pickBookPassages([page(max + 1)], book)).toEqual([]);
    expect(pickBookPassages([page(max)], book).map(p => p.pageNumber)).toEqual([max]);
    // seo_indexable widens the reader's free set; the passages still keep to the sample.
    expect(pickBookPassages([page(60, undefined, { seo_indexable: true })], book)).toEqual([]);
  });
  it.each([
    ['a title page', { page_type: 'title-page' }],
    ['a contents page', { page_type: 'toc' }],
    ['a page the reader does not list', { page_type: 'digitizer-insert' }],
    ['a hidden repeat capture', { repeat_of: 'p2' }],
    ['a page marked unreadable', { ocr: { data: `# Caput\n\n${LATIN}`, unreadable: true } }],
    ['a leaf already printed in English', { ocr: { data: `# Head\n\n${PROSE}` } }],
  ])('skips %s', (_name, extra) => {
    expect(pickBookPassages([page(3, undefined, extra)], book)).toEqual([]);
  });
  it('skips a page a stored check has a warning on', () => {
    expect(pickBookPassages([page(3)], book, { warnedPages: { 3: {} } })).toEqual([]);
    expect(pickBookPassages([page(3), page(4)], book, { warnedPages: { 3: {} } }).map(p => p.pageNumber)).toEqual([4]);
  });
  it('gives nothing for a page whose translation is withheld (no translation served)', () => {
    const p = page(3);
    delete (p as unknown as { translation?: unknown }).translation;
    expect(pickBookPassages([p], book)).toEqual([]);
  });
  it('gives nothing for a book with no translation', () => {
    expect(pickBookPassages([page(3)], { ...book, pages_translated: 0 })).toEqual([]);
    expect(bookPassageExclusion({ ...book, pages_translated: 0 })).toBe('no-translation');
  });
  it('gives nothing for an excluded book: warned, unsplit, early access, facing edition', () => {
    expect(pickBookPassages([page(3)], book, { bookWarned: true })).toEqual([]);
    expect(pickBookPassages([page(3)], { ...book, needs_splitting: true })).toEqual([]);
    expect(pickBookPassages([page(3)], { ...book, needs_splitting: true, split_completed: true })).not.toEqual([]);
    expect(pickBookPassages([page(3)], { ...book, members_only_until: '2999-01-01' })).toEqual([]);
    expect(pickBookPassages([page(3)], { ...book, members_only_until: '2001-01-01' })).not.toEqual([]);
    expect(pickBookPassages([page(3)], { ...book, facing_translation: { source: 'published' } })).toEqual([]);
  });
  it('leaves the translator model commentary out of the quotation', () => {
    const [got] = pickBookPassages([page(3, `<meta>This page opens the treatise.</meta>\n\n# Caput\n\n${PROSE}<note>The basilisk is the uraeus.</note>`)], book);
    expect(got.paragraphs[0].en).toBe(PROSE);
  });
  it('never sets an unpaired original under the English: one English-only passage, as before #96', () => {
    // The English has two long paragraphs, the transcription one: they cannot be shown to match.
    const got = pickBookPassages([page(3, `# Caput\n\n${PROSE}\n\n${PROSE}`)], book);
    expect(got).toHaveLength(1);
    expect(got[0].paragraphs.every(p => p.original === null)).toBe(true);
    expect(got[0].paragraphs[0].en).toBe(PROSE);
  });
  it('a page that pairs wins over an earlier one that does not, and the fallback is never a second passage', () => {
    const unpaired = page(3, `# Caput\n\n${PROSE}\n\n${PROSE}`);
    const paired = page(9, `# Caput\n\n${PROSE}`);
    const got = pickBookPassages([unpaired, paired], book);
    expect(got.map(p => p.pageNumber)).toEqual([9]);
    expect(got[0].paragraphs[0].original).not.toBeNull();
  });
  it('the English-only fallback keeps every other rule (free sample, whole sentences)', () => {
    expect(pickBookPassages([page(3, `# Caput\n\n${PROSE}\n\n${PROSE.replace(/immortal\.$/, 'immortal and')}`)], book)
      .every(p => p.paragraphs.every(q => /[.!?]$/.test(q.en)))).toBe(true);
    expect(pickBookPassages([page(30, `# Caput\n\n${PROSE}\n\n${PROSE}`)], book)).toEqual([]);
  });
});

describe('a book printed in English quotes its own words (#103)', () => {
  const english: OpeningPassageBook = { id: 'b1', pages_count: 100, pages_translated: 0, language: 'English', translation_state: { english_original: true } };
  // The printed line ends as the transcription keeps them, a word broken across one, and italics.
  const WRAPPED = '<language>English</language>\n<page-type>text</page-type>\n<page-num>9</page-num>\n\n# Of Serpents\n\n'
    + 'The Egyptians call this ser-\npent the *Oubaios*, which in the Greek language is the Basilisk.\n'
    + 'They fashion it out of gold and place it around the statues of the gods. The Egyptians say that\n'
    + 'Eternity is represented by this animal because, among the three known kinds of serpents, the others\n'
    + 'are mortal, but this one alone is immortal.';
  const own = (n: number, ocr = WRAPPED, translation?: string): Page => ({
    id: `p${n}`, book_id: 'b1', page_number: n, page_type: 'text', ocr: { data: ocr },
    ...(translation ? { translation: { data: translation, model: 'gemini-3-flash-preview', source: 'ai' } } : {}),
  } as unknown as Page);

  it('quotes the transcription as running text, with no original under it', () => {
    const [got] = pickBookPassages([own(3)], english);
    expect(got).toMatchObject({ pageId: 'p3', paragraphs: [{ en: PROSE, original: null }] });
    expect(bookPassageExclusion(english)).toBeNull();
  });
  it("never quotes the model's rewording of an English leaf, and carries no translation label", () => {
    const [got] = pickBookPassages([own(3, WRAPPED, `# Of Serpents\n\nA modern rewording of the page that nobody printed, long enough to be a paragraph of prose in its own right and then some more words.`)], english);
    expect(got.paragraphs[0].en).toBe(PROSE);
    expect(got.page.translation).toBeUndefined();
  });
  it('an unstamped English book is read from its language', () => {
    const { translation_state: _t, ...unstamped } = english;
    expect(pickBookPassages([own(3)], unstamped)[0]?.paragraphs[0].en).toBe(PROSE);
  });
  it('keeps every other rule: free sample, page type, warnings', () => {
    expect(pickBookPassages([own(openingRangeMaxPage(100) + 1)], english)).toEqual([]);
    expect(pickBookPassages([{ ...own(3), page_type: 'title-page' } as Page], english)).toEqual([]);
    expect(pickBookPassages([own(3)], english, { warnedPages: { 3: {} } })).toEqual([]);
    expect(pickBookPassages([own(3)], english, { bookWarned: true })).toEqual([]);
  });
  it('gives nothing for a column cut by the scan edge (Agrippa, The vanity of arts and sciences, p. 17, verbatim)', () => {
    const clipped = '<language>English</language>\n<page-type>text</page-type>\n\nReader.\nEnemies of Scripture,\ntheir Bulwarks and\n'
      + 'formed: And it be-\nhow intolerable the\nis, to wander from\ned by so many Sci-\nnd by so many Au-\ns thereof. For how\n'
      + 't, what an arrogant\nrefer the Schools of\nthe Church of\nol or equal the Opi-\nthe Word of God?\na piece of Tyranny\n'
      + 'the Wits of Students\nrs, and to deprive\nhe liberty of search-\ning the Truth?\nso manifest, that\nied, I may be the\n'
      + 'd, if I seem to have\nterly inveighed a-\nSciences and their\nFarewel.';
    expect(looksClipped(clipped)).toBe(true);
    expect(looksClipped(WRAPPED)).toBe(false);
    expect(pickBookPassages([own(3, clipped)], english)).toEqual([]);
  });
  it('joins a line-end break the transcription already ran together, and drops bold marks (Witches of Northamptonshire, p. 3)', () => {
    expect(ownEnglishParagraph('There is none (I sup- pose) more distastefull to his Pu- rity, then this damna- ble and **Deuillish** sinne, pre- and post-war.'))
      .toBe('There is none (I suppose) more distastefull to his Purity, then this damnable and Deuillish sinne, pre- and post-war.');
  });
  it("gives nothing for a digitizer's notice", () => {
    const jstor = '<language>English</language>\n\nThis article is one of nearly 500,000 scholarly works digitized and made freely available to everyone in the world by JSTOR. Known as the Early Journal Content, this set of works include research articles, news, letters, and other writings.';
    expect(pickBookPassages([own(3, jstor)], english)).toEqual([]);
  });
  it('gives nothing for a leaf that is not English', () => {
    expect(pickBookPassages([own(3, `# Caput\n\n${LATIN}`)], english)).toEqual([]);
  });
});

describe('pickBookPassages: never cut mid-sentence', () => {
  it('never uses a paragraph that runs on to the next page, nor one ending in an ellipsis', () => {
    expect(pickBookPassages([page(3, `# Caput\n\n${PROSE.replace(/immortal\.$/, 'immortal and')}`)], book)).toEqual([]);
    expect(pickBookPassages([page(3, `# Caput\n\n${PROSE.replace(/immortal\.$/, 'immortal...')}`)], book)).toEqual([]);
  });
  it('a paragraph over the word limit is never paired; the fallback gives its leading whole sentences, English only', () => {
    const long = Array(6).fill(PROSE).join(' ');
    const got = pickBookPassages([page(3, `# Caput\n\n${long}`, {}, `# Caput\n\n${Array(6).fill(LATIN).join(' ')}`)], book);
    expect(got).toHaveLength(1);
    const [only] = got[0].paragraphs;
    expect(only.original).toBeNull();
    expect(got[0].truncated).toBe(true);
    expect(long.startsWith(only.en)).toBe(true);
    expect(only.en).toMatch(/[.!?]$/);
    expect(only.en.split(/\s+/).length).toBeLessThanOrEqual(PASSAGE_MAX_WORDS);
  });
  it('leadingSentences never ends on an abbreviation or an initial, and gives nothing with no sentence end in range', () => {
    const filler = 'The work of the art proceeds by slow degrees through many days and nights of labour';
    const lower = filler.toLowerCase();
    // The only full stop in range follows "St.": no cut there, so nothing (the next end is past 200 words).
    const abbrev = `${filler}, ${lower} and ${lower} as St. Paul teaches ${Array(10).fill(lower).join(' and ')}. ${filler}.`;
    expect(leadingSentences(abbrev)).toBeNull();
    // A real sentence end in range is used, and what is given is the paragraph's own beginning.
    const text = `${filler}, ${lower} and ${lower} as Paul teaches. ${filler} ${Array(10).fill(lower).join(' and ')}.`;
    expect(leadingSentences(text)).toBe(`${filler}, ${lower} and ${lower} as Paul teaches.`);
    // One sentence of 221 words: nothing to cut at inside the limit.
    expect(leadingSentences(`${Array(13).fill(filler).join(' ')}.`)).toBeNull();
  });
  it('every passage is whole sentences, within the word limits', () => {
    for (const fx of FIXTURE.books) {
      for (const p of pickBookPassages(fx.pages, fx.book)) {
        expect(words(p)).toBeGreaterThanOrEqual(PASSAGE_FLOOR_WORDS);
        expect(words(p)).toBeLessThanOrEqual(PASSAGE_MAX_WORDS);
        for (const para of p.paragraphs) expect(para.en).toMatch(/[.!?]["”'’)]?$/);
      }
    }
  });
  it('skips a page\'s first paragraph when it may continue the page before', () => {
    // No heading above it, and the page before is not loaded: it may be the end of a sentence.
    const bare = page(3, `${PROSE}\n\n${PROSE}`, {}, `${LATIN}\n\n${LATIN}`);
    const [got] = pickBookPassages([bare], book);
    expect(got.paragraphs).toHaveLength(1); // the second paragraph only
    // The page before ends a sentence: the first paragraph is a sentence start.
    expect(pageEndsSentence(page(2), book)).toBe(true);
    expect(pagePassage(bare, book, { previousEndsSentence: true })?.paragraphs).toHaveLength(2);
    // The page before ends mid-sentence: not used.
    const runsOn = page(2, `# Caput\n\n${PROSE.replace(/immortal\.$/, 'immortal and')}`);
    expect(pageEndsSentence(runsOn, book)).toBe(false);
    expect(pickBookPassages([runsOn, bare], book).find(p => p.pageNumber === 3)?.paragraphs).toHaveLength(1);
  });
});

describe('pickBookPassages: several passages from different places', () => {
  it('gives up to three, in page order, apart from each other, the opening first', () => {
    const pages = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].map(n => page(n));
    const got = pickBookPassages(pages, book);
    expect(got).toHaveLength(MAX_PASSAGES);
    expect(got[0].pageNumber).toBe(3);
    const n = got.map(p => p.pageNumber);
    expect([...n].sort((a, b) => a - b)).toEqual(n);
    for (let i = 1; i < n.length; i++) expect(n[i] - n[i - 1]).toBeGreaterThan(2);
  });
  it('prefers chapter openings for the later passages', () => {
    const pages = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].map(n => page(n));
    expect(pickBookPassages(pages, book, { chapterPages: [3, 9, 14] }).map(p => p.pageNumber)).toEqual([3, 9, 14]);
  });
  it('loads later pages only inside the free sample, chapter openings first', () => {
    const later = laterCandidateNumbers(100, 3, [5, 12, 15, 19, 40]);
    expect(later.length).toBeGreaterThan(0);
    expect(Math.max(...later)).toBeLessThanOrEqual(openingRangeMaxPage(100));
    expect(later).toEqual(expect.arrayContaining([12, 15, 19]));
    expect(later).not.toContain(40);
    expect(laterCandidateNumbers(20, 1)).toEqual([]); // a sample of 4 pages is all in the opening range
  });
  it('starts at the first chapter when it is inside the free sample, else at page 1', () => {
    expect(passageStartPage(100, 7)).toBe(7);
    expect(passageStartPage(100, 40)).toBe(1);
    expect(passageStartPage(100, null)).toBe(1);
  });
});

describe('evidenced passages first (#1187)', () => {
  const ev = (type: HighlightEvidence['type'], extra: Partial<HighlightEvidence> = {}): HighlightEvidence =>
    ({ type, source: 'test', date: '2026-11-26', ...extra });
  const pages = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].map(n => page(n));
  it('puts an evidenced page first, then positional passages in page order', () => {
    const got = pickBookPassages(pages, book, { highlights: [{ pageNumber: 15, evidence: ev('search_landing') }] });
    expect(got[0].pageNumber).toBe(15);
    expect(got[0].evidence?.type).toBe('search_landing');
    expect(got.slice(1).map(p => p.pageNumber)).toEqual([...got.slice(1).map(p => p.pageNumber)].sort((a, b) => a - b));
    expect(got.slice(1).every(p => !p.evidence)).toBe(true);
  });
  it('quotes an evidenced page past the free sample only when it is already free to every reader', () => {
    const past = page(60);
    expect(pickBookPassages([...pages, past], book, { highlights: [{ pageNumber: 60, evidence: ev('article') }] })
      .map(p => p.pageNumber)).not.toContain(60);
    const indexable = page(60, undefined, { seo_indexable: true });
    expect(pickBookPassages([...pages, indexable], book, { highlights: [{ pageNumber: 60, evidence: ev('article') }] })[0].pageNumber).toBe(60);
    // An indexable page past the sample that is not evidenced is not a positional passage.
    expect(pickBookPassages([...pages, indexable], book).map(p => p.pageNumber)).not.toContain(60);
  });
  it('ranks evidence strongest first and refuses a Wikiquote match nobody checked on the image', () => {
    const h = (n: number, e: HighlightEvidence[]): BookHighlight => ({ book_id: 'b1', page_id: `p${n}`, page_number: n, evidence: e });
    const ranked = rankHighlights([
      h(9, [ev('wikiquote', { confirmed: { by: 'x', at: '2026-11-26', method: 'by eye' } })]),
      h(5, [ev('get_quote')]),
      h(7, [ev('search_landing', { visitors: 2 })]),
      h(11, [ev('wikiquote')]),
      h(12, [ev('wikiquote', { confirmed: { by: 'x', at: '2026-11-26', method: 'by text' } })]),
    ]);
    expect(ranked.map(r => r.pageNumber)).toEqual([7, 5, 9]);
  });
});

describe('model picks after evidence, before position (#1196, #1228)', () => {
  const pages = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].map(n => page(n));
  const at = (n: number, ps = pages) => pagePassage(ps.find(p => p.page_number === n)!, book)!;
  const ref = (n: number, rank = 1, ps = pages) => { const p = at(n, ps); return { pageNumber: n, block: p.block!, hash: passageTextHash(p), rank }; };
  const pick = (n: number, rank: number, extra: Partial<ModelPickEntry> = {}): ModelPickEntry => ({
    type: MODEL_PICK_TYPE, source: 't', date: '2026-11-27', model: 'm', rank, block: 0, hash: 'abcd1234', candidates: 9, shown: 9, run: 'r', ...extra,
  });
  it('shows a pick first when nothing is evidenced, and marks it picked, with no evidence note', () => {
    const got = pickBookPassages(pages, book, { picks: [ref(12)] });
    expect(got[0].pageNumber).toBe(12);
    expect(got[0].picked).toBe(true);
    expect(got[0].evidence).toBeUndefined();
  });
  it('keeps evidenced passages ahead of a pick', () => {
    const got = pickBookPassages(pages, book, { picks: [ref(12)], highlights: [{ pageNumber: 6, evidence: { type: 'article', source: 't', date: '2026-11-27' } }] });
    expect(got.map(p => p.pageNumber).slice(0, 2)).toEqual([6, 12]);
  });
  it('drops a pick whose stored text no longer hashes the same', () => {
    const got = pickBookPassages(pages, book, { picks: [{ ...ref(12), hash: '00000000' }] });
    expect(got.some(p => p.picked)).toBe(false);
    expect(got[0].pageNumber).toBe(3);
  });
  it('never shows a pick past the free sample, even on a page already open to readers', () => {
    const indexable = page(60, undefined, { seo_indexable: true });
    const all = [...pages, indexable];
    const got = pickBookPassages(all, book, { picks: [ref(60, 1, all)] });
    expect(got.map(p => p.pageNumber)).not.toContain(60);
  });
  it('is never usable evidence, so it can open no page and earns no note', () => {
    expect(usableEvidence(pick(5, 1))).toBe(false);
    expect(strongestEvidence({ evidence: [pick(5, 1)] })).toBeNull();
    const h: BookHighlight = { book_id: 'b1', page_id: 'p5', page_number: 5, evidence: [pick(5, 1)] };
    expect(rankHighlights([h])).toEqual([]);
  });
  it('ranks picks best first, one per page, and drops entries missing a field', () => {
    const h = (n: number, e: ModelPickEntry[]): BookHighlight => ({ book_id: 'b1', page_id: `p${n}`, page_number: n, evidence: e });
    const got = rankModelPicks([h(9, [pick(9, 2)]), h(5, [pick(5, 3), pick(5, 1)]), h(7, [pick(7, 1, { hash: undefined as unknown as string })])]);
    expect(got.map(r => [r.pageNumber, r.rank])).toEqual([[5, 1], [9, 2]]);
  });
});

describe("someone else's front matter last (#1187)", () => {
  const chapters = [{ pageNumber: 3, title: 'Introduction' }, { pageNumber: 9, title: 'Book I' }];
  const pages = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].map(n => page(n));
  it('knows who else a record names: a translator or a role, not a co-author or the author as editor', () => {
    expect(bookNamesOthers({ id: 'x', author: 'Epictetus', translator: 'George Long' })).toBe(true);
    expect(bookNamesOthers({ id: 'x', author: 'John Brand; Henry Ellis (ed.)' })).toBe(true);
    expect(bookNamesOthers({ id: 'x', author: 'Plato; tr. Thomas Taylor' })).toBe(true);
    expect(bookNamesOthers({ id: 'x', author: 'Alfred Binet and Charles Fere' })).toBe(false);
    expect(bookNamesOthers({ id: 'x', author: 'Anna Kingsford and Edward Maitland' })).toBe(false);
    expect(bookNamesOthers({ id: 'x', author: 'Waite, Arthur Edward', editor: 'A. E. Waite' } as OpeningPassageBook)).toBe(false);
  });
  it("opens on the author's text when the introduction is a translator's", () => {
    const translated = { ...book, translator: 'T. Taylor' } as OpeningPassageBook;
    expect(frontMatterOf(translated, chapters)(4)).toBe(true);
    expect(authorTextChapterPage(translated, chapters)).toBe(9);
    const got = pickBookPassages(pages, translated, { chapterPages: [3, 9], chapters });
    expect(got[0].pageNumber).toBe(9);
    // Quoted at all only after the author's own passages.
    const fronts = got.filter(p => p.pageNumber < 9);
    expect(got.slice(got.length - fronts.length)).toEqual(fronts);
  });
  it("does not put someone else's front matter first because readers land on it", () => {
    const translated = { ...book, translator: 'T. Taylor' } as OpeningPassageBook;
    const got = pickBookPassages(pages, translated, {
      chapterPages: [3, 9], chapters, highlights: [{ pageNumber: 4, evidence: { type: 'search_landing', source: 't', date: '2026-11-26' } }],
    });
    expect(got[0].pageNumber).toBe(9);
  });
  it('keeps a preface in place when the record names no one else', () => {
    expect(frontMatterOf(book, chapters)(4)).toBe(false);
    expect(pickBookPassages(pages, book, { chapterPages: [3, 9], chapters })[0].pageNumber).toBe(3);
  });
});

describe('non-Latin originals (real pages)', () => {
  const cases: Array<[string, string, RegExp]> = [
    ['Greek', 'Horapollo, Hieroglyphics', /\p{Script=Greek}/u],
    ['Hebrew', 'Book of the Angel Raziel', /\p{Script=Hebrew}/u],
    ['Chinese', 'Four Daoist Classics', /\p{Script=Han}/u],
    ['Arabic', 'Ghayat al-Hakim', /\p{Script=Arabic}/u],
  ];
  it.each(cases)('%s (%s): the English with its original, in the original script, both on the page', (language, _title, script) => {
    const { book: b, pages } = real(language);
    const got = pickBookPassages(pages, b);
    expect(got.length).toBeGreaterThan(0);
    for (const p of got) {
      const stored = pages.find(x => x.id === p.pageId)!;
      for (const para of p.paragraphs) {
        expect(para.original).toMatch(script);
        expect(para.en).not.toMatch(script);
        // Verbatim: every word of the passage is on the page it links to (lines may be joined).
        const flat = (s: string) => s.replace(/\s+/g, '');
        expect(flat(stored.ocr!.data!)).toContain(flat(para.original));
        for (const w of para.en.split(/\s+/).slice(0, 12)) expect(stored.translation!.data).toContain(w.replace(/[.,;:!?"”“'’()]+$/, '').replace(/^[“"(]+/, ''));
      }
    }
  });
  it('Greek: the Latin version printed on the same page is not set under a "Greek" label', () => {
    const { book: b, pages } = real('Greek');
    // Page 31 carries the Greek and the Latin of one chapter; the English translates both.
    const got = pickBookPassages(pages, b);
    for (const p of got) for (const para of p.paragraphs) expect(para.original).not.toMatch(/Porrò annum/);
  });
  it('Arabic: the page that opens mid-sentence gives the paragraph under its heading, not its first', () => {
    const { book: b, pages } = real('Arabic');
    const p8 = pages.find(p => p.page_number === 8)!;
    const p7 = pages.find(p => p.page_number === 7)!;
    expect(pageEndsSentence(p7, b)).toBe(false); // "... certain of the correctness of..."
    const [got] = pickBookPassages([p7, p8], b).filter(p => p.pageNumber === 8);
    expect(got.paragraphs[0].en.startsWith('What one performs')).toBe(false);
    expect(got.paragraphs[0].en).toMatch(/^The first of them is the mansion of al-Sharatan/);
  });
});

describe('schemaInLanguage (book JSON-LD)', () => {
  it('gives a BCP 47 tag for a language we know', () => {
    expect(schemaInLanguage('Latin')).toBe('la');
    expect(schemaInLanguage('German')).toBe('de');
  });
  it('gives every tag of a compound label', () => {
    expect(schemaInLanguage('Latin, German')).toEqual(['la', 'de']);
  });
  it('passes an unknown label through and never guesses', () => {
    expect(schemaInLanguage('Enochian')).toBe('Enochian');
    expect(schemaInLanguage('Latin and Enochian')).toBe('Latin and Enochian');
    expect(schemaInLanguage(undefined)).toBeUndefined();
  });
});

// ── Candidates for a model's pick (#1196) ───────────────────────────────────────────────────────
const PROSE2 = 'Then the priests carry the image of the god around the temple, and the people follow it with '
  + 'lamps and branches of palm. Nothing is said aloud while it passes, for they hold that the god hears '
  + 'the thoughts of those who stand in silence, and answers them in dreams on the third night after.';
const LATIN2 = 'Tum sacerdotes simulacrum dei circum templum ferunt, populusque cum lucernis et palmarum ramis '
  + 'sequitur. Nihil dum transit clara voce dicitur, quia deum cogitationes tacentium audire putant.';
const twoParas = page(5, `# Caput\n\n${PROSE}\n\n${PROSE2}`, {}, `# Caput\n\n${LATIN}\n\n${LATIN2}`);

describe('pageCandidatePassages and startBlock (#1196)', () => {
  it('lists every run of whole paragraphs on a page, never two sharing a paragraph', () => {
    const got = pageCandidatePassages(twoParas, book);
    // The first run reaches the 80-word target with both paragraphs; there is nothing left for a second.
    expect(got).toHaveLength(1);
    expect(got[0].paragraphs.map(p => p.en)).toEqual([PROSE, PROSE2]);
  });
  it('gives each candidate exactly as pagePassage does with its startBlock, and its first as pagePassage does', () => {
    const p = page(6, `# Caput\n\n${PROSE} ${PROSE}\n\n${PROSE2} ${PROSE2}`, {}, `# Caput\n\n${LATIN} ${LATIN}\n\n${LATIN2} ${LATIN2}`);
    const got = pageCandidatePassages(p, book);
    // Each paragraph is long enough to be a passage alone: two candidates, at consecutive blocks.
    expect(got).toHaveLength(2);
    expect(got[1].block).toBe(got[0].block! + 1);
    for (const c of got) expect(pagePassage(p, book, { startBlock: c.block })).toEqual(c);
    expect(pagePassage(p, book)).toEqual(got[0]);
  });
  it('gives nothing for a startBlock that does not start a run', () => {
    expect(pagePassage(twoParas, book, { startBlock: 7 })).toBeNull();
    expect(pagePassage(twoParas, book, { startBlock: -1 })).toBeNull();
    // The page opens with no heading and the page before is not known to end a sentence: block 0 is not a start.
    const noHeading = page(8, `${PROSE}\n\n${PROSE2}`, {}, `${LATIN}\n\n${LATIN2}`);
    expect(pagePassage(noHeading, book, { startBlock: 0 })).toBeNull();
  });
  it('bookCandidatePassages keeps every page rule: the free sample, warnings, skipped page types', () => {
    const max = openingRangeMaxPage(book.pages_count!);
    const pages = [page(3), page(4, undefined, { page_type: 'toc' }), page(5), page(max + 1)];
    expect(bookCandidatePassages(pages, book).map(c => c.pageNumber)).toEqual([3, 5]);
    expect(bookCandidatePassages(pages, book, { warnedPages: { 5: {} } }).map(c => c.pageNumber)).toEqual([3]);
    expect(bookCandidatePassages(pages, book, { bookWarned: true })).toEqual([]);
  });
  it('leaves out someone else\'s front matter', () => {
    const edited = { ...book, translator: 'J. Smith' };
    const chapters = [{ title: "Translator's Preface", pageNumber: 2 }, { title: 'Liber I', pageNumber: 5 }];
    expect(bookCandidatePassages([page(3), page(5)], edited, { chapters }).map(c => c.pageNumber)).toEqual([5]);
  });
  it('passageTextHash pins the English and nothing else', () => {
    const [a] = pageCandidatePassages(twoParas, book);
    expect(passageTextHash(a)).toMatch(/^[0-9a-f]{8}$/);
    expect(passageTextHash({ paragraphs: a.paragraphs.map(p => ({ ...p, original: null })) })).toBe(passageTextHash(a));
    expect(passageTextHash({ paragraphs: [{ en: PROSE, original: null }] })).not.toBe(passageTextHash(a));
  });
});
