/**
 * The front matter of a deposited edition (v3#2181): the methodology, built from the
 * book's own records with a template and no model, and the introduction's "This
 * Edition" section from the same facts. Both sit inside an EPUB that can never be
 * withdrawn, so every sentence here is conditional on a record that says it.
 *
 * PRIOR ART: the two front-matter routes (`src/app/api/books/[id]/editions/front-matter`
 * and its tenant twin) had the methodology written by a model from a fixed list of
 * claims, several false of some books ("Early modern German" for Weber 1922, "the
 * previous page's translation" where no page records it, "this PDF" for an EPUB);
 * src/lib/deposit-facts.ts `pageModels` names the models of the deposited pages for the
 * Zenodo record, without counts; src/lib/book-checks.ts reads `book_checks` for the API.
 * This module counts per model and says what the checks found, for prose.
 */
import type { Db } from 'mongodb';
import { resolveHoldingCopy } from './holding-library';
import { isEnglishBook, publishedYear } from './translation-pane-state';
import { getTranslationText, TRANSLATION_TEXT_PROJECTION } from './translation-text';
import { TEXT_CHECK_FILTER, type BookCheck } from './book-checks';
import { isReaderListedPage, readerPageListFilter } from './reader-pages';
import { declaredPageLanguage } from './english-page-language';
import { codeFamily, languageCode, languageName, parseLanguageField, toLanguageCodes } from './language-normalize';
import type { Book, Page } from './types';
import { bookRecordUrl } from './source-record-url';

/** The only model the generate path may call (paid Gemini is flash-lite only; ai-models.md). */
export const FRONT_MATTER_MODEL = 'gemini-3.1-flash-lite';

/** Written where a page was not made by a model: typed by a person, or loaded from a text corpus. */
const NOT_A_MODEL = /^(human|manual\b.*|.*\bcorpus)$/i;

export interface ModelCount { model: string; pages: number }

export interface CheckFact {
  method: string;
  date: Date;
  verdict: BookCheck['verdict'];
  pagesRead: number;
  reader: string;
  /** The reader opened the page images. A detector, or a row that does not record it, did not (v3#2264). */
  imageOpened: boolean;
  /** Pages read with a serious finding; null when the run kept no per-page record. */
  pagesWithFindings: number | null;
}

export interface FrontMatterFacts {
  language: string;
  year: number | null;
  /** Printed in English: the text is a transcription, and nothing was translated from it. */
  printedInEnglish: boolean;
  pages: number;
  transcribed: { pages: number; models: ModelCount[]; byPerson: number; unrecorded: number };
  translated: { pages: number; models: ModelCount[]; byPerson: number; unrecorded: number; withPreviousPage: number; correctedByPerson: number; blank: number };
  /**
   * The language each translated page's transcription declares (its first `<language>`),
   * counted, most pages first; `null` for pages that declare none. The book's `language`
   * names one language; Leibniz vol. 7 is catalogued German and its pages are Latin (265),
   * French (162), German (131) and English (42), so "translated from German" was false of
   * most of it (v3#2264 E).
   */
  sourceLanguages: { language: string | null; pages: number }[];
  scan: { holder: string | null; shelfmark: string | null; archive: string | null; identifier: string | null; url: string | null };
  checks: CheckFact[];
  derived: { summary: boolean; index: boolean; chapters: boolean };
  asOf: Date;
}

type FactPage = Pick<Page, 'ocr' | 'translation'>;

/** How a set of pages came to be: by models, by a person, or no record (counts). */
interface Agents { models: ModelCount[]; byPerson: number; unrecorded: number }

function countModels(models: (string | null | undefined)[]): { models: ModelCount[]; byPerson: number; unrecorded: number } {
  const counts = new Map<string, number>();
  let byPerson = 0, unrecorded = 0;
  for (const m of models) {
    if (!m) unrecorded++;
    else if (NOT_A_MODEL.test(m)) byPerson++;
    else counts.set(m, (counts.get(m) ?? 0) + 1);
  }
  return { models: [...counts].map(([model, pages]) => ({ model, pages })).sort((a, b) => b.pages - a.pages), byPerson, unrecorded };
}

// 'system' writes "[Blank page — no translatable content]": nothing was translated there.
const isBlank = (p: FactPage) => (p.translation?.source as string | undefined) === 'system';

/** Who transcribed and who translated a set of pages, from each page's own record. */
export function pageAgents(pages: FactPage[]): { transcribed: Agents; translated: Agents } {
  return {
    transcribed: countModels(pages.filter(p => p.ocr?.data?.trim()).map(p => p.ocr?.model)),
    translated: countModels(pages.filter(p => !isBlank(p) && getTranslationText(p as Page)).map(p => p.translation?.model)),
  };
}

/**
 * The deposit's one line on how the text was made, for the EPUB's title page (v3#2264).
 * "With the help of language models" only where every page's record names a model;
 * otherwise who made what, counted.
 */
export function howMadeSentence(book: Pick<Book, 'language'>, pages: FactPage[]): string {
  const { transcribed, translated } = pageAgents(pages);
  const allModels = (a: Agents) => !a.byPerson && !a.unrecorded && a.models.length > 0;
  if (isEnglishBook(book.language)) {
    return allModels(transcribed)
      ? 'This text was transcribed from the page scans by Source Library with the help of language models.'
      : `This text was transcribed from the page scans by Source Library${agentsPhrase(transcribed) ? `: ${agentsPhrase(transcribed)}` : ''}.`;
  }
  if (allModels(transcribed) && allModels(translated)) {
    return 'This translation was made by Source Library, working from a transcription of the scans with the help of language models.';
  }
  const t = agentsPhrase(transcribed), r = agentsPhrase(translated);
  return `This translation was made by Source Library, working from a transcription of the scans. The pages were transcribed${t ? ` ${t}` : ''}, and translated into English${r ? ` ${r}` : ''}.`;
}

/** The language each translated page's transcription declares (its first), counted, most pages first. */
function declaredLanguages(pages: FactPage[]): { language: string | null; pages: number }[] {
  const declared = new Map<string | null, number>();
  for (const p of pages) {
    if (isBlank(p) || !getTranslationText(p as Page)) continue;
    const l = parseLanguageField(declaredPageLanguage(p.ocr?.data))[0] ?? null;
    declared.set(l, (declared.get(l) ?? 0) + 1);
  }
  return [...declared].map(([language, pages]) => ({ language, pages })).sort((a, b) => b.pages - a.pages);
}

/**
 * The catalogue's language holds for the translation only when no translated page declares
 * another. Otherwise the languages the pages declare, counted (v3#2264 E). Null when the
 * catalogue holds, or the book was printed in English (a transcription, nothing translated).
 */
function otherLanguagesOf(language: string, sourceLanguages: { language: string | null; pages: number }[]) {
  const own = parseLanguageField(language)[0] ?? null;
  return sourceLanguages.some(s => s.language && s.language !== own) ? sourceLanguages : null;
}

/**
 * A language is named as a source of the translation when at least this share of the translated
 * pages declare it. Each translated page that is not blank counts once, under the first language
 * its transcription declares; a page that declares none counts in the total and under no language.
 */
export const SOURCE_LANGUAGE_MIN_SHARE = 0.05;

/**
 * The languages a deposit's English was translated from, for the EPUB's title page and the
 * Zenodo description: the ones the translated pages declare, most pages first, where any of
 * them is not the catalogue's; null where the catalogue's one language holds (v3#2273 B1).
 * Leibniz vol. 7 is catalogued German; its pages declare Latin, French, German and English.
 *
 * Three rules keep one stray page from naming a language (v3#2273, section A's finding: 56 of
 * the 189 deposited books gained "English", 17 gained labels that are not language names):
 * a label is named only as the vocabulary's one name for it, and a label the vocabulary does
 * not know is not named; modern English is never a language the English was translated from
 * (a library slip, a modern preface, or English printed in the original); and a language is
 * named only when `SOURCE_LANGUAGE_MIN_SHARE` of the translated pages declare it.
 */
export function pageSourceLanguages(book: Pick<Book, 'language'>, pages: FactPage[]): string[] | null {
  if (isEnglishBook(book.language)) return null;
  const declared = declaredLanguages(pages);
  const total = declared.reduce((sum, s) => sum + s.pages, 0);
  if (!total) return null;
  const byCode = new Map<string, number>();
  for (const s of declared) {
    const code = languageCode(s.language);
    if (!code || code === 'eng') continue;
    byCode.set(code, (byCode.get(code) ?? 0) + s.pages);
  }
  const named = [...byCode]
    .filter(([, n]) => n / total >= SOURCE_LANGUAGE_MIN_SHARE)
    .sort((a, b) => b[1] - a[1])
    .map(([code]) => code);
  // Compared by family: pages tagged Early New High German do not contradict a catalogue that says German.
  const own = codeFamily(toLanguageCodes(book.language).codes[0]);
  if (!named.some(code => codeFamily(code) !== own)) return null;
  return named.map(code => languageName(code)).filter((l): l is string => !!l);
}

/** The facts the methodology may state, from the book, its pages as they are now, and its checks. Pure. */
export function frontMatterFacts(
  book: Book,
  pages: FactPage[],
  checks: BookCheck[],
  { hasIndex, asOf = new Date() }: { hasIndex: boolean; asOf?: Date },
): FrontMatterFacts {
  const b = book as Book & { ia_identifier?: string; chapters?: unknown[]; index?: { bookSummary?: { brief?: string; abstract?: string; detailed?: string } } };
  const src = (b.image_source ?? {}) as { provider_name?: string; identifier?: string; source_url?: string };
  const copy = resolveHoldingCopy(b as Parameters<typeof resolveHoldingCopy>[0]);
  const transcribedPages = pages.filter(p => p.ocr?.data?.trim());
  const blank = isBlank;
  const translatedPages = pages.filter(p => !blank(p) && getTranslationText(p as Page));
  const { transcribed: ocr, translated: tr } = pageAgents(pages);
  const context = (p: FactPage) => {
    const input = p.translation?.engine?.input as { context?: { previous_translation?: boolean } } | undefined;
    return input?.context?.previous_translation === true;
  };
  return {
    language: (book.language || '').trim(),
    year: publishedYear(book.published),
    printedInEnglish: isEnglishBook(book.language),
    pages: pages.length,
    transcribed: { pages: transcribedPages.length, ...ocr },
    translated: {
      pages: translatedPages.length,
      ...tr,
      withPreviousPage: translatedPages.filter(context).length,
      correctedByPerson: translatedPages.filter(p => p.translation?.source === 'manual').length,
      blank: pages.filter(blank).length,
    },
    sourceLanguages: declaredLanguages(pages),
    scan: {
      holder: copy?.holding_library ?? null,
      shelfmark: copy?.shelfmark ?? null,
      archive: src.provider_name?.trim() || null,
      identifier: b.ia_identifier || src.identifier || null,
      url: bookRecordUrl(b) || null,
    },
    checks: checks
      .map(c => ({
        method: c.method_id,
        date: new Date(c.checked_at),
        verdict: c.verdict,
        pagesRead: c.pages_read?.length ?? 0,
        reader: c.reader?.kind === 'human' ? 'a person' : c.reader?.kind === 'detector' ? 'an automatic detector' : `an AI reviewer${c.reader?.model ? ` (${c.reader.model})` : ''}`,
        // Only `true` on the row is an image opened: a detector reads text, and 'unrecorded' is not a yes.
        imageOpened: c.reader?.kind !== 'detector' && c.reader?.image_opened === true,
        pagesWithFindings: c.page_findings ? c.page_findings.length : null,
      }))
      .sort((a, b) => b.date.getTime() - a.date.getTime()),
    derived: {
      summary: !!(b.index?.bookSummary?.detailed || b.index?.bookSummary?.abstract || b.index?.bookSummary?.brief),
      index: hasIndex,
      chapters: !!b.chapters?.length,
    },
    asOf,
  };
}

/**
 * The pages a deposit is made of (v3#2264). With an edition, exactly its `page_ids`: the
 * mint builds the file from those and nothing else. Without one (front matter written
 * before POST /editions), the pages a reader pages through: an archived split parent, a
 * soft-hidden duplicate or a repeat capture is a row, not a page of the book, and counting
 * it said "1,356 pages" of a book of 664.
 */
export function depositPagesFilter(bookId: string, pageIds?: string[] | null): Record<string, unknown> {
  return pageIds ? { book_id: bookId, id: { $in: pageIds } } : readerPageListFilter(bookId);
}

/** Reads what `frontMatterFacts` needs: the pages' provenance, the text checks, whether an index exists. */
export async function loadFrontMatterFacts(db: Db, book: Book, { pageIds }: { pageIds?: string[] | null } = {}): Promise<FrontMatterFacts> {
  const ids = [book.id, String((book as { _id?: unknown })._id ?? '')].filter((v, i, a) => v && a.indexOf(v) === i);
  const [pages, checks, hasIndex] = await Promise.all([
    db.collection('pages').find(
      depositPagesFilter(book.id, pageIds),
      { projection: { id: 1, page_number: 1, page_type: 1, repeat_of: 1, 'ocr.data': 1, 'ocr.model': 1, ...TRANSLATION_TEXT_PROJECTION, 'translation.model': 1, 'translation.source': 1, 'translation.engine.input.context': 1 } },
    ).toArray().then(rows => (pageIds ? rows : rows.filter(isReaderListedPage))) as unknown as Promise<FactPage[]>,
    db.collection('book_checks').find(
      { book_id: { $in: ids }, ...TEXT_CHECK_FILTER },
      { projection: { method_id: 1, checked_at: 1, verdict: 1, pages_read: 1, reader: 1, page_findings: 1 } },
    ).toArray() as unknown as Promise<BookCheck[]>,
    db.collection('book_indexes').countDocuments({ book_id: book.id }, { limit: 1 }).then(n => n > 0),
  ]);
  return frontMatterFacts(book, pages, checks, { hasIndex });
}

const day = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const n = (k: number, one: string, many = `${one}s`) => `${k.toLocaleString('en-GB')} ${k === 1 ? one : many}`;
const were = (k: number) => (k === 1 ? 'was' : 'were');
const list = (parts: string[]) => (parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);
const byModel = (models: ModelCount[]) => list(models.map(m => `${m.model} (${n(m.pages, 'page')})`));

const VERDICT: Record<BookCheck['verdict'], string> = {
  show: 'judged that the text can be shown without a notice',
  caveat: 'judged that the text should be shown with a notice to readers',
  fix: 'judged that the text needs correcting',
};

/** Where the page images came from, as one sentence. */
function scanSentence(f: FrontMatterFacts): string {
  const { holder, shelfmark, archive, identifier, url } = f.scan;
  const copy = holder ? `the copy held by ${holder}${shelfmark ? ` (shelfmark ${shelfmark})` : ''}` : null;
  const host = archive ? `${archive}${identifier ? ` (${identifier})` : ''}` : identifier;
  if (copy && host) return `The page images are of ${copy}, as served by ${host}${url ? `: ${url}` : ''}.`;
  if (copy) return `The page images are of ${copy}${url ? `: ${url}` : ''}.`;
  if (host) return `The page images come from ${host}${url ? `: ${url}` : ''}. We hold no record of which library's copy they show.`;
  return 'We hold no record of where the page images came from or whose copy they show.';
}

/** Spelling and orthography notes that hold for this language and this year only. */
function orthographyNote(f: FrontMatterFacts): string | null {
  const lang = f.language.toLowerCase();
  if (f.year === null) return null;
  if (lang.startsWith('german') && f.year < 1650) return `The text is Early New High German (Frühneuhochdeutsch) of ${f.year}: its spelling, abbreviations and letter forms differ from modern German, and are a common source of misreadings.`;
  if (lang.startsWith('latin') && f.year >= 1450 && f.year < 1800) return `The text is Latin printed in ${f.year}: its abbreviations, ligatures and spellings differ from classical Latin, and are a common source of misreadings.`;
  if (f.year >= 1450 && f.year < 1800 && f.language) return `The text is ${f.language} printed in ${f.year}: its spelling and abbreviations differ from the modern language, and are a common source of misreadings.`;
  return null;
}

function checksParagraph(f: FrontMatterFacts): string {
  if (!f.checks.length) return `No check of this text is on record (as of ${day(f.asOf)}).`;
  const lines = f.checks.map(c => {
    const found = c.pagesWithFindings === null ? '' : `; serious errors on ${c.pagesWithFindings} of ${n(c.pagesRead, 'page')} read`;
    // "against their images" only where the row says the images were opened (v3#2264).
    const how = c.imageOpened
      ? `read ${n(c.pagesRead, 'page')} against ${c.pagesRead === 1 ? 'its image' : 'their images'}`
      : c.reader === 'an automatic detector'
        ? `checked the text of ${n(c.pagesRead, 'page')}`
        : `read ${n(c.pagesRead, 'page')} (the record does not show that the page images were opened)`;
    return `- ${day(c.date)}: ${c.reader} ${how} (method \`${c.method}\`) and ${VERDICT[c.verdict] ?? `gave the verdict "${c.verdict}"`}${found}.`;
  });
  return [`These checks of the text are on record (as of ${day(f.asOf)}):`, '', ...lines].join('\n');
}

const notTextOf = (f: FrontMatterFacts) => (f.printedInEnglish ? 'the transcription' : 'the translation');

/**
 * The catalogue's language holds for the translation only when no translated page declares
 * another. Otherwise the languages the pages declare, counted (v3#2264 E).
 */
function otherLanguages(f: FrontMatterFacts): { language: string | null; pages: number }[] | null {
  return otherLanguagesOf(f.language, f.sourceLanguages);
}
const languagesPhrase = (langs: { language: string | null; pages: number }[]) =>
  list(langs.map(s => (s.language ? `${s.language} on ${n(s.pages, 'page')}` : `none on ${n(s.pages, 'page')}`)));

/** The methodology, from the facts alone. Markdown with `##` headings. */
export function buildMethodology(f: FrontMatterFacts): string {
  const out: string[] = ['## How This Text Was Produced', '', scanSentence(f), ''];
  const t = f.transcribed;
  const ocr: string[] = [];
  const byModels = t.models.reduce((s, m) => s + m.pages, 0);
  if (byModels) ocr.push(`${n(byModels, 'page')} of ${f.pages} ${were(byModels)} transcribed from the images by a model: ${byModel(t.models)}.`);
  if (t.byPerson) ocr.push(`${n(t.byPerson, 'page')} ${t.byPerson === 1 ? 'was' : 'were'} typed by a person or taken from a published text.`);
  if (t.unrecorded) ocr.push(`${n(t.unrecorded, 'page')} ${t.unrecorded === 1 ? 'carries' : 'carry'} no record of how ${t.unrecorded === 1 ? 'it was' : 'they were'} transcribed.`);
  if (ocr.length) out.push(ocr.join(' '), '');

  const r = f.translated;
  if (f.printedInEnglish) {
    out.push(`This book was printed in English. The text of this edition is a transcription of it, not a translation.`);
    if (r.pages) out.push(`On ${n(r.pages, 'page')} a model also wrote a reading in modern English: ${r.models.length ? byModel(r.models) : 'the model is not recorded'}.`);
    out.push('');
  } else if (r.pages) {
    const mixed = otherLanguages(f);
    const tr: string[] = [`${n(r.pages, 'page')} ${were(r.pages)} translated ${mixed ? '' : `from ${f.language || 'the original'} `}into English, one page at a time${r.models.length ? `, by ${byModel(r.models)}` : ''}.`];
    if (mixed) tr.push(`The catalogue gives the book's language as ${f.language || 'not recorded'}; the transcriptions of the translated pages declare ${languagesPhrase(mixed)}.`);
    if (r.byPerson) tr.push(`${n(r.byPerson, 'page')} ${r.byPerson === 1 ? 'was' : 'were'} translated by a person.`);
    if (r.unrecorded) tr.push(`${n(r.unrecorded, 'page')} ${r.unrecorded === 1 ? 'carries' : 'carry'} no record of the engine that translated ${r.unrecorded === 1 ? 'it' : 'them'}.`);
    if (r.withPreviousPage) tr.push(`For ${n(r.withPreviousPage, 'page')} the record shows that the model was given the previous page's translation, for continuity.`);
    if (r.correctedByPerson) tr.push(`${n(r.correctedByPerson, 'page')} ${r.correctedByPerson === 1 ? 'was' : 'were'} corrected by a person afterwards.`);
    if (r.blank) tr.push(`${n(r.blank, 'page')} ${r.blank === 1 ? 'is' : 'are'} blank or ${r.blank === 1 ? 'has' : 'have'} nothing to translate.`);
    const none = f.pages - r.pages - r.blank;
    if (none > 0) tr.push(`${n(none, 'page')} ${none === 1 ? 'has' : 'have'} no translation.`);
    out.push(tr.join(' '), '');
  }

  // That they exist is all the records show: `book_indexes` keeps a date and a page count, the
  // chapter rows nothing, and neither names what made them or from what (v3#2273 B2). So no "a
  // model wrote … from the translation": Leibniz's index covers 33 pages of 611.
  const derived = [f.derived.summary && 'a summary of the book', f.derived.index && 'a subject index', f.derived.chapters && 'a list of chapters'].filter((d): d is string => !!d);
  if (derived.length) out.push(`Source Library also holds ${list(derived)} for this book. Our records do not say what made ${derived.length === 1 ? 'it' : 'them'}, or from what text.`, '');

  out.push('## Checks', '', checksParagraph(f), '');
  out.push(`No person has read the whole of ${notTextOf(f)} against the original.`, '');

  out.push('## Editorial Conventions', '', `${f.printedInEnglish ? 'The text' : 'The translation'} may carry these marks:`, '',
    '- [Note: ...] an explanatory note added to the text',
    '- [Margin: ...] a note printed or written in the margin of the original page',
    '- [?...] an uncertain or unclear reading', '');

  const ortho = otherLanguages(f) ? null : orthographyNote(f);
  out.push('## Limitations', '');
  if (ortho) out.push(ortho, '');
  out.push('This edition is versioned. Corrections are published as new versions under the same concept DOI, and are welcome at sourcelibrary.org.');
  return out.join('\n').trim() + '\n';
}

/**
 * Who made a set of pages, as a phrase: "by models", "by a person", "by models (12 pages
 * by a person; 3 with no record)". Empty when no page is counted. A claim about every page
 * holds only where every page's record says it (v3#2264).
 */
export function agentsPhrase(a: Agents): string {
  const byModels = a.models.reduce((s, m) => s + m.pages, 0);
  const parts: string[] = [];
  if (byModels) parts.push(a.models.length === 1 ? 'by a model' : 'by models');
  if (a.byPerson) parts.push(byModels ? `${n(a.byPerson, 'page')} by a person or from a published text` : 'by a person or from a published text');
  if (a.unrecorded) parts.push(byModels || a.byPerson ? `${n(a.unrecorded, 'page')} with no record of how` : 'with no record of how');
  if (parts.length <= 1) return parts.join('');
  return `${parts[0]} (${parts.slice(1).join('; ')})`;
}

/** The introduction's last section, from the same facts as the methodology. */
export function thisEditionSection(f: FrontMatterFacts): string {
  const lines: string[] = [];
  const mixed = !f.printedInEnglish && otherLanguages(f);
  const of = `${f.language && !mixed ? `the ${f.language} text` : 'the text'}${f.year ? ` of the edition of ${f.year}` : ''}${mixed ? ` (its pages are in ${list(mixed.filter(s => s.language).map(s => s.language as string))})` : ''}`;
  // Who made the text, from the page records: never "by models" where a person did it or no record says (v3#2264).
  const made = agentsPhrase(f.transcribed);
  if (f.printedInEnglish) lines.push(`This edition gives a transcription of ${of}, made from page images${made ? ` ${made}` : ''}.`);
  else {
    const tr = agentsPhrase(f.translated);
    lines.push(`This edition gives the English translation that Source Library made of ${of}. The pages were transcribed from page images${made ? ` ${made}` : ''}, and translated into English${tr ? ` ${tr}` : ''}.`);
  }
  lines.push('The Methodology section names the models and the number of pages each made, where the page images came from, and the checks on record.');
  lines.push(f.checks.length
    ? `${n(f.checks.length, 'check')} of the text ${f.checks.length === 1 ? 'is' : 'are'} on record, reading ${n(f.checks.reduce((s, c) => s + c.pagesRead, 0), 'page')} in all. No person has read the whole of ${notTextOf(f)} against the original.`
    : `No check of the text is on record, and no person has read the whole of ${notTextOf(f)} against the original.`);
  lines.push('At sourcelibrary.org each page image is shown beside its transcription and translation.');
  return `## This Edition\n\n${lines.join(' ')}\n`;
}

/** The prompt for the introduction's first two sections; "This Edition" is appended from the facts. */
export function introductionPrompt(context: string): string {
  return `You are writing the introduction to a scholarly digital edition published by Source Library, which publishes historical primary sources with page images, transcriptions and English translations.

Write two sections (600-1000 words in all) for this edition:

${context}

## The Author and the Work
Ground this in verifiable facts. Use the bibliographic data above. If you know specific, well-documented facts about the author (birth/death dates, city of activity, patrons, documented controversies), include them. If you are uncertain about a biographical detail, omit it; do not guess. Describe what the text actually contains, drawing on the table of contents and summary provided above. Name specific chapters or sections.

## Historical Significance
Place this work in its documented context: who influenced the author, who was influenced by them, what debates or movements this text was part of. Be specific, but only where you are confident it is true. If the work is obscure and you cannot confidently place it, say so plainly: "This work has received limited scholarly attention" or "The author is not well documented beyond what appears on the title page."

Rules:
- Write only these two sections, with these two ## headings, and nothing after them. Do not describe how this edition was made; that section is written separately.
- Clear, scholarly prose for educated general readers. Short, direct sentences.
- NEVER use em-dashes. Use commas, colons, semicolons, or separate sentences.
- No vague praise ("groundbreaking", "seminal", "masterpiece", "profoundly influential") and no stock phrases ("delves into", "rich tapestry", "sheds light on", "offers a window into").
- Do NOT fabricate biographical details, publication histories, or scholarly reception.
- Do NOT assign the work to a tradition the data above does not support.
- Do NOT include any preamble. Start directly with the first heading.`;
}

export interface SuppliedFrontMatter {
  introduction: string;
  methodology: string;
  generated_by: string;
  generated_at: Date;
  /** 'template' when the methodology was built here because none was supplied. */
  methodology_source?: 'supplied' | 'template';
}

/**
 * The save path's body, checked: introduction, generated_by and generated_at are
 * required and kept exactly as given; a methodology not supplied is built from the facts.
 */
export function readSuppliedFrontMatter(raw: unknown, facts: () => Promise<FrontMatterFacts>):
  Promise<{ ok: true; front_matter: SuppliedFrontMatter } | { ok: false; error: string }> {
  return (async () => {
    const fm = raw as Record<string, unknown> | null;
    if (!fm || typeof fm !== 'object') return { ok: false, error: 'front_matter must be an object' };
    const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);
    const introduction = text(fm.introduction);
    const generatedBy = text(fm.generated_by);
    const at = typeof fm.generated_at === 'string' || fm.generated_at instanceof Date ? new Date(fm.generated_at as string) : null;
    if (!introduction) return { ok: false, error: 'front_matter.introduction is required' };
    if (!generatedBy) return { ok: false, error: 'front_matter.generated_by is required: who wrote it' };
    if (!at || Number.isNaN(at.getTime())) return { ok: false, error: 'front_matter.generated_at is required: an ISO date' };
    if (fm.methodology !== undefined && !text(fm.methodology)) return { ok: false, error: 'front_matter.methodology, when given, must be text' };
    const methodology = text(fm.methodology);
    return {
      ok: true,
      front_matter: {
        introduction,
        methodology: methodology ?? buildMethodology(await facts()),
        generated_by: generatedBy.trim(),
        generated_at: at,
        methodology_source: methodology ? 'supplied' : 'template',
      },
    };
  })();
}

/** The context the introduction is written from: the record and what was derived from the text. */
export function bookContext(book: Book, pageSummaries: { page_number: number; summary?: { data?: string } }[], extras: { place?: string | null; ustc?: string | null }): string {
  const b = book as Book & { is_first_translation?: boolean; categories?: string[]; chapters?: { pageNumber: number; title?: string; titleEn?: string; confidence?: string }[]; index?: { bookSummary?: { detailed?: string; abstract?: string }; people?: { term: string }[]; concepts?: { term: string }[] } };
  const parts: string[] = ['=== BIBLIOGRAPHIC DATA ==='];
  parts.push(`Title: ${book.title}`);
  if (book.display_title) parts.push(`English title: ${book.display_title}`);
  parts.push(`Author: ${book.author}`);
  parts.push(`Language: ${book.language}`);
  parts.push(`Published: ${book.published}`);
  if (extras.place) parts.push(`Place of publication: ${extras.place}`);
  if (book.publisher) parts.push(`Printer/Publisher: ${book.publisher}`);
  if (extras.ustc) parts.push(`USTC catalogue number: ${extras.ustc}`);
  if (b.is_first_translation) parts.push('NOTE: This is believed to be the first English translation of this work.');
  if (b.categories?.length) parts.push(`\nCategories: ${b.categories.join(', ')}`);
  const summary = b.index?.bookSummary?.detailed || b.index?.bookSummary?.abstract;
  if (summary) parts.push(`\n=== BOOK SUMMARY (written by a model from the translation) ===\n${summary}`);
  const chapters = (b.chapters ?? []).filter(c => c.confidence === 'high').slice(0, 15);
  if (chapters.length) parts.push(`\n=== TABLE OF CONTENTS ===\n${chapters.map(c => `  p.${c.pageNumber}: ${c.titleEn || c.title}`).join('\n')}`);
  if (b.index?.people?.length) parts.push(`\nPeople mentioned: ${b.index.people.slice(0, 15).map(p => p.term).join(', ')}`);
  if (b.index?.concepts?.length) parts.push(`Concepts: ${b.index.concepts.slice(0, 15).map(c => c.term).join(', ')}`);
  const sample = [...pageSummaries.slice(0, 5), ...pageSummaries.slice(-3)]
    .filter(p => p.summary?.data)
    .map(p => `  Page ${p.page_number}: ${p.summary!.data!.slice(0, 200)}`);
  if (sample.length) parts.push(`\n=== SAMPLE PAGE SUMMARIES ===\n${sample.join('\n')}`);
  return parts.join('\n');
}
