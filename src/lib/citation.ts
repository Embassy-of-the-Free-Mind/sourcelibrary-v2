/**
 * The one place the site writes a citation (v3#2181): the quote API and the MCP
 * server, the Cite menu, the reader's Cite panel, the bibliographic panel and the
 * editions panel all print what this file returns. It is pure string work with no
 * server imports, so client components call it directly: the access date and the
 * host in the link belong to the reader's browser, not to a cached render.
 *
 * WHAT IS CITED. Where the English is ours, the thing cited is OUR edition: a
 * translation published by Source Library, in the year and version the record
 * holds, with the printing it was made from named after it ("from the edition
 * Basel: Conrad Waldkirch, 1589"). Each year then stands beside what it dates,
 * and the citation agrees with the DOI's own record. Where the text is the
 * original's own words (a book printed in English, or a page cited for its
 * transcription), the original edition is cited and our part follows it. Each
 * style is one entry in `STYLES`; change the form there.
 *
 * Lifted out of `src/app/api/books/[id]/quote/route.ts` so it can be tested.
 * It could not be, sitting in a route file, and that is how it came to assert
 * "Translated by Source Library" over an English book the translator's own
 * work — see the credit logic below and #3724.
 */
import { referenceName } from '@/lib/deposit-people';
import { resolveHoldingCopy, type HoldingCopy } from '@/lib/holding-library';
import { languageApparatus } from '@/lib/edition-language';
import { imprintStatement, statedName } from '@/lib/imprint-statement';
import { citationYear } from '@/lib/publication-date';
import { getShortUrl } from '@/lib/shortlinks';
import { bookUrl, readerPageUrl } from '@/lib/slugify';
import { citationTitle } from '@/lib/title-provenance';
import { isEnglishBook } from '@/lib/translation-pane-state';
import { citableUstcId } from '@/lib/ustc-citation';
import type { LanguageApparatusSource } from '@/lib/edition-language';
import type { Book, PrintedPage, TranslationEdition } from '@/lib/types';

export interface Citation {
  /**
   * The page part of every format below (#4291): "p. 217 [scan 219]" where the leaf's
   * printed number is known, else "p. 219" (the scan).
   */
  locator: string;
  /** The printed page number, only when the locator uses it. */
  printed_page?: string;
  inline: string;
  footnote: string;
  /** Chicago 17 bibliography entry. `footnote` is the Chicago 17 note. */
  bibliography: string;
  bibtex: string;
  /**
   * The same entry as RIS, for a reference manager's import (#2252). Zotero reads it as a
   * book with its translator and edition; the original printing has no RIS field Zotero
   * keeps, so it rides the note (N1), as in the BibTeX note.
   */
  ris: string;
  /** The BibTeX key, which also names a downloaded file. */
  key: string;
  /** Chicago author-date reference. */
  chicago: string;
  mla: string;
  /** The title as it stands in every form, so a screen can set it in italics. */
  title: string;
  /** APA 7 reference. */
  apa: string;
  url: string;
  short_url: string;
  doi_url?: string;
  /**
   * The physical copy behind the scan (#4360): holding institution and, when
   * known, its shelfmark there. Absent when we cannot name a genuine holder —
   * never filled with an aggregator or "unknown".
   */
  copy?: HoldingCopy;
}

/**
 * Where on the book the citation points (#4291). A scan index is not a page a reader can
 * find in the physical book: on Fludd's Utriusque cosmi (6952dac977f38f6761bc6cb0) scan 219
 * is printed 217, so "p. 219" sent every reader two pages wrong. With a printed number the
 * locator is the printed one, and the scan rides along in brackets so the link and the
 * page the reader opens still agree: "p. 217 [scan 219]". Leaves read "fol. 12v [scan 30]",
 * a two-page scan "pp. 12–13 [scan 7]". Without one, it stays "p. <scan>" as before.
 * `note` is the Chicago-note form, which drops "p."/"pp.".
 */
export function pageLocator(scan: number, printed?: PrintedPage | null): { inline: string; note: string; printed?: string } {
  const label = typeof printed?.label === 'string' ? printed.label.trim() : '';
  if (!label) return { inline: `p. ${scan}`, note: `${scan}` };
  const leaf = printed?.numbering === 'folio' || printed?.rate === 0.5;
  const body = `${label} [scan ${scan}]`;
  if (leaf) return { inline: `fol. ${body}`, note: `fol. ${body}`, printed: label };
  return { inline: `${printed?.rate === 2 ? 'pp.' : 'p.'} ${body}`, note: body, printed: label };
}

/** The fields a citation reads: pass these, not the whole record, to a client component. */
export type CitationBook = Pick<Book,
  | 'id' | 'slug' | 'title' | 'display_title' | 'author' | 'published' | 'language' | 'doi' | 'format'
  | 'publisher' | 'place_published' | 'place_of_publication' | 'publication_place' | 'ustc_id'
  | 'edition_external_ids' | 'content_type' | 'resource_type' | 'field_provenance'
  | 'pages_translated' | 'pages_ocr' | 'pages_count'
> & Pick<LanguageApparatusSource, 'text_role' | 'text_role_source' | 'is_translation'> & {
  image_source?: { contributing_library?: string; shelfmark?: string };
  contributing_library?: string;
  shelfmark?: string;
  last_translation_at?: string | Date | null;
  /** The WORK's language, held only where the edition is itself a translation. */
  original_language?: string | null;
  editions?: CitationEdition[];
};

/** The fields of a published edition a citation reads. */
export type CitationEdition = Pick<TranslationEdition, 'status' | 'doi' | 'version'> & {
  published_at?: string | Date;
};

const CITATION_FIELDS = [
  'id', 'slug', 'title', 'display_title', 'author', 'published', 'language', 'original_language', 'doi', 'format',
  'publisher', 'place_published', 'place_of_publication', 'publication_place', 'place', 'ustc_id',
  'edition_external_ids', 'content_type', 'resource_type', 'pages_translated', 'pages_ocr', 'pages_count',
  'contributing_library', 'shelfmark', 'last_translation_at',
  // `languageApparatus` reads these beside the two languages.
  'text_role', 'text_role_source', 'is_translation',
] as const;

/** What a query must ask for so that a citation can be written from its answer. */
export const CITATION_PROJECTION: Record<string, 1> = Object.fromEntries([
  ...CITATION_FIELDS,
  'image_source.contributing_library', 'image_source.shelfmark', 'field_provenance.display_title',
  'editions.status', 'editions.doi', 'editions.version', 'editions.published_at',
].map(f => [f, 1]));

/**
 * Cut a book record down to what a citation reads, for handing to a client
 * component: an edition carries every page id, and a book its whole index.
 */
export function citationBook(book: Book | CitationBook): CitationBook {
  const src = book as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const f of CITATION_FIELDS) if (src[f] != null) out[f] = src[f];
  const image = src.image_source as Record<string, unknown> | undefined;
  if (image) out.image_source = { contributing_library: image.contributing_library, shelfmark: image.shelfmark };
  const titleStamp = (src.field_provenance as Record<string, unknown> | undefined)?.display_title;
  if (titleStamp) out.field_provenance = { display_title: titleStamp };
  const editions = src.editions as CitationEdition[] | undefined;
  if (editions?.length) {
    out.editions = editions.map(({ status, doi, version, published_at }) => ({ status, doi, version, published_at }));
  }
  return JSON.parse(JSON.stringify(out)) as CitationBook;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MLA_MONTHS = ['Jan.', 'Feb.', 'Mar.', 'Apr.', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];

/** Year of a stored date, or null. Read in UTC so server and browser agree. */
function yearOf(date: unknown): number | null {
  if (!date) return null;
  const d = new Date(date as string | Date);
  return Number.isNaN(d.getTime()) ? null : d.getUTCFullYear();
}

const tidy = (v?: string | null) => (v || '').replace(/\s+/g, ' ').trim();
/**
 * A title some importers stored HTML-escaped ("&amp;": 3,272 live titles, 2026-12-11): the
 * printed title is cited as the reader would see it, not as the catalogue's markup (#2252).
 */
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unescaped = (v: string) => v.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
  const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
});
/** Drop the separator a catalogue left hanging, keep "..." and abbreviations' own full stops. */
const unhung = (v: string) => v.replace(/[\s,;:]+$/, '');
/** One sentence of a reference: ends with exactly one mark. */
const sentence = (v: string) => (/[.!?…]$/.test(v) ? v : `${v}.`);
const fold = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** BibTeX reads these as markup; left bare, "Wiley & Sons" stops the run. */
const tex = (v: string) => v.replace(/[{}]/g, '').replace(/([&%$#_])/g, '\\$1');

/** Title standing in for a missing author in a parenthetical: its first words, quoted. */
function shortTitle(title: string): string {
  const words = title.split(/[:;]|\.\s/)[0].trim().split(' ');
  return `"${unhung(words.slice(0, 6).join(' '))}"`;
}

/** Words that open a title without telling two apart. */
const TITLE_OPENERS = new Set((
  'the and for from with of on in to by a an der die das des dem den ein eine von vom und zum zur les des une sur la le el los las del ' +
  'il lo gli della delle dei degli de het een van liber libri libro book books treatise tractatus opera works'
).split(' '));

/** The first telling word of a title, for a BibTeX key: plain letters only. */
function keyWord(title: string): string {
  const words = title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z]+/).filter(w => w.length > 2);
  return words.find(w => !TITLE_OPENERS.has(w)) ?? words[0] ?? '';
}

/** What the style templates are written from. An absent part is an empty string. */
interface Parts {
  /** The English is ours: cite our edition. Otherwise the original edition is cited. */
  ours: boolean;
  author: string;
  /** "Valentin Weigel", for a note. `author` is the reference-list form, "Weigel, Valentin". */
  authorFirstLast: string;
  title: string;
  /** Our edition: its year and version ("version 1.1.0"), as recorded. */
  ourYear: string;
  version: string;
  /** The printing: "Basel: Conrad Waldkirch", "1589", both together, and "the edition Basel: …". */
  pub: string;
  year: string;
  /** The original's year where it stands beside ours in an author-date form; empty when unknown. */
  originalYear: string;
  imprint: string;
  source: string;
  /** What we did to a text that is not our translation: "transcription, Source Library". */
  ourPart: string;
  /** The page, with and without "p.". */
  page: string;
  notePage: string;
  /** Format, USTC number and the copy scanned, as finished sentences. */
  details: string;
  link: string;
  /** The day the link was opened; null when it is a DOI or a cached render. */
  day: Date | null;
}

const join = (sep: string, parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(sep);
const capital = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);
/** The reader's day, as BibTeX's `urldate` (2026-12-11) or RIS's `Y2` (2026/12/11) writes it. */
const isoDay = (d: Date, sep: string) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join(sep);
const longDate = (d: Date) => `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;

/** Our edition's and the original's halves of a reference-list entry, shared by its styles. */
const fromSource = (p: Parts) => (p.ours ? `From ${sentence(p.source)}` : p.ourPart && sentence(capital(p.ourPart)));
const accessedThenLink = (p: Parts) => join(' ', [p.day && `Accessed ${longDate(p.day)}.`, `${p.link}.`]);

/** One template per style. */
const STYLES = {
  /** Chicago 17 note. */
  footnote: (p: Parts) => {
    const core = join(', ', p.ours
      ? [p.authorFirstLast, p.title, `${join(', ', ['trans. Source Library', p.version])} (${join(', ', ['Source Library', p.ourYear])})`, p.notePage, `from ${p.source}`]
      : [p.authorFirstLast, `${p.title} (${p.imprint})`, p.notePage, p.ourPart]);
    const opened = p.day ? `ccessed ${longDate(p.day)}, ` : '';
    return p.details
      ? `${sentence(core)} ${p.details} ${opened && `A${opened}`}${p.link}.`
      : `${core}, ${opened && `a${opened}`}${p.link}.`;
  },
  /** Chicago 17 bibliography entry. */
  bibliography: (p: Parts) => join(' ', [
    p.author && sentence(p.author),
    sentence(p.title),
    ...(p.ours
      ? ['Translated by Source Library.', p.version && sentence(capital(p.version)), sentence(join(', ', ['Source Library', p.ourYear]))]
      : [sentence(p.imprint)]),
    fromSource(p), p.details, accessedThenLink(p),
  ]),
  /**
   * Chicago author-date. With no author the title leads and the year follows it. Our edition
   * carries both years, "(1618) 2026", as Chicago 17 (15.40) has it for a later edition; `inline`
   * is the same pair in running prose, where the inner brackets turn square.
   */
  chicago: (p: Parts) => {
    const year = sentence(p.ours ? join(' ', [p.originalYear && `(${p.originalYear})`, p.ourYear || 'n.d.']) : p.year);
    return join(' ', [
      ...(p.author ? [sentence(p.author), year, sentence(p.title)] : [sentence(p.title), year]),
      ...(p.ours ? ['Translated by Source Library.', p.version && sentence(capital(p.version)), 'Source Library.'] : [p.pub && sentence(p.pub)]),
      fromSource(p), p.details, accessedThenLink(p),
    ]);
  },
  /** MLA 9: the link, then the access date in MLA's own form. */
  mla: (p: Parts) => join(' ', [
    p.author && sentence(p.author),
    sentence(p.title),
    sentence(p.ours ? join(', ', ['Translated by Source Library', p.version, 'Source Library', p.ourYear]) : p.imprint),
    fromSource(p), p.details, `${p.link}.`,
    p.day && `Accessed ${p.day.getDate()} ${MLA_MONTHS[p.day.getMonth()]} ${p.day.getFullYear()}.`,
  ]),
  /** APA 7: a translation under its own year, the original in the closing parenthesis APA keeps for it. */
  apa: (p: Parts) => {
    const year = `(${p.ours ? p.ourYear || 'n.d.' : p.year}).`;
    const notes = join('; ', [p.ours && 'Source Library, Trans.', join(', ', [p.version && capital(p.version), p.page])]);
    const title = sentence(notes ? `${p.title} (${notes})` : p.title);
    return join(' ', [
      ...(p.author ? [sentence(p.author), year, title] : [title, year]),
      ...(p.ours ? ['Source Library.'] : [p.pub && sentence(p.pub), fromSource(p)]),
      p.details,
      p.day ? `Retrieved ${longDate(p.day)}, from ${p.link}` : p.link,
      p.ours && `(Original work published ${join(', ', [p.year, p.pub])})`,
    ]);
  },
};

/**
 * The share of a book's pages that must be translated before the whole book is cited as
 * our English translation (v3#2273). Below it the book is cited as its own printing, with
 * our address. Of the 34,140 live books not printed in English with any translated page,
 * 1,253 were under a tenth (314 with exactly one page) and 32,887 at or over it (stored
 * counters, measured 2026-12-12); each of the 1,253 was cited, tagged and harvested as
 * "trans. Source Library".
 */
export const OUR_TRANSLATION_SHARE = 0.1;

/**
 * Whether a whole-book citation is of our English translation: the stored counters, the
 * only ones the Cite menu has at request time. On 2026-12-11 they put 120 books on the
 * other side of the line from a page-row count (the list is on v3#2273; 115 of them on the
 * cautious side, cited as their printing). A record with no page count
 * (a projection that left it out) keeps the old reading, any translated page.
 */
export function citedAsOurTranslation(book: Pick<CitationBook, 'pages_translated' | 'pages_count'>): boolean {
  const translated = book.pages_translated ?? 0;
  if (translated <= 0) return false;
  const total = book.pages_count ?? 0;
  return total > 0 ? translated / total >= OUR_TRANSLATION_SHARE : true;
}

export interface BuildCitationInput {
  book: Book | CitationBook;
  /** The cited page. Absent: the citation is of the whole book. */
  page?: { id: string; page_number: number; printed_page?: PrintedPage | null };
  /** The published edition. Absent: the book's own published edition, when it carries one. */
  edition?: CitationEdition | TranslationEdition;
  /** Host the links are written on: the partner's own on a tenant subdomain. */
  baseUrl?: string;
  /** The link to print when there is no DOI, where the caller must decide it (a partner's frame). */
  link?: string;
  /**
   * The reading language of the text being cited (#4095). Only the links
   * change: the PROSE stays as it is, because the apparatus describes the
   * printed source, which a translation into Spanish does not alter. Passing a
   * language whose edition the book does not hold would mint a URL that 307s
   * back to English, so callers pass it only when they served that edition.
   */
  lang?: string;
  /**
   * The text being cited is the leaf's own transcription, not a translation, so
   * no rendering credit is ours to claim (#7458).
   */
  transcription?: boolean;
  /** When the cited page's translation was written (`pages.translation.updated_at`). */
  translatedAt?: string | Date | null;
  /** The day the reader opened the link. `null` leaves it out: a cached render has no such day. */
  accessed?: Date | null;
}

/** What a citation asserts, part by part, for a surface that cannot print a sentence (`citation-tags.ts`). */
export interface CitationFacts {
  /** The English is ours: our edition is cited, under our year. */
  ours: boolean;
  title: string;
  /** The original's own title. */
  printedTitle: string;
  /** The title the citation does not use: the printed one under our edition, our English one under a printing. */
  alternativeTitle: string;
  author: string;
  /** Our edition's year, else the original's where it is a bare year; empty when not recorded. */
  year: string;
  /** Source Library for our edition, else the original's printer. */
  publisher: string;
  /** "the edition Basel: Conrad Waldkirch, 1589". */
  source: string;
  /** The page's printed number; never a scan number. */
  printedPage: string;
  doi: string;
  copy?: HoldingCopy;
}

export const buildCitation = (input: BuildCitationInput): Citation => compose(input).citation;
export const citationFacts = (input: BuildCitationInput): CitationFacts => compose(input).facts;

function compose({
  book, page, edition: givenEdition, baseUrl = 'https://sourcelibrary.org', link, lang,
  transcription = false, translatedAt, accessed = new Date(),
}: BuildCitationInput): { citation: Citation; facts: CitationFacts } {
  const record = book as CitationBook;
  const edition = givenEdition ?? record.editions?.find(e => e.status === 'published');

  // The source printing, distinct from our translation: one tidier for this and the DOI
  // record (`imprint-statement.ts`). `published` is free text, 23% of it not a year.
  const { place, publisher, pub, year, imprint, source } = imprintStatement(record);
  const author = statedName(record.author);
  // NOT `display_title || title` (#4288). On an artwork record that field can
  // hold a label a vision model wrote by looking at the picture — "The Macrocosm
  // and the Human Intellect" over a Fludd engraving whose actual record title is
  // "El cerebro según Fludd" — and every format below would then assert a work
  // that was never published, under a real author and a real year. `citationTitle`
  // resolves the provenance stamp the enrichment script already writes and hands
  // back the SOURCE record's title. Textual books are unaffected: there
  // display_title is a translation of a real printed title, and still wins.
  // On a textual book that is the English title we gave it. It names OUR edition, so it is
  // cited only where the English is ours; further down, a book cited as its own printing
  // takes the title it was printed with (#2252).
  const shownTitle = unhung(tidy(unescaped(citationTitle(record))));
  const doi = edition?.doi || record.doi;
  const doiUrl = doi ? `https://doi.org/${doi}` : undefined;

  // "Lastname, Firstname" is the one stored form that can be turned round safely.
  const authorParts = author.split(',').map(s => s.trim());
  const authorFirstLast = authorParts.length === 2 ? `${authorParts[1]} ${authorParts[0]}` : author;
  // A reference list files by surname: "Jan Amos Comenius" stands there as "Comenius, Jan
  // Amos", read as the DOI record reads it (`deposit-people.ts`), which declines to guess
  // (Paracelsus, Leonardo da Vinci, an attributed work stay as written). A Chicago note
  // keeps natural order.
  const filed = author.includes(',') ? null : referenceName(author);
  const authorFiled = filed?.inverted ?? author;
  const surname = filed?.family ?? authorParts[0];

  // Only an edition-verified USTC number is printed (#1685); see ustc-citation.ts.
  const ustcId = citableUstcId(record);

  /**
   * WHAT DID WE ACTUALLY DO TO THIS TEXT? The credit has to match, in both
   * directions (#3724).
   *
   * Every format used to assert `Translated by Source Library` unconditionally.
   * On a book that was printed in English that is false twice over: we did not
   * translate Taylor's 1818 Aristotle — Taylor did — so the line claimed his
   * work and erased him in the same breath.
   *
   * The inverse error is the one #3724 was opened about: 91.6% of live books
   * serve English we produced, and the *inline* form — the one people paste into
   * running prose — said only "(Aristotle 1818, p. 46)".
   *
   * So: name the rendering when it is ours, stay silent when it is not, and
   * never claim a named translator's work. A whole-book citation of a book with
   * no translated page claims none either, and nor does one with a few (v3#2273): a
   * book is our translation from `OUR_TRANSLATION_SHARE` of its pages. A page with
   * English stays ours whatever the book's share; callers pass `transcription` for a
   * page without it.
   */
  const isEnglishOriginal = isEnglishBook(record.language);
  const ours = !isEnglishOriginal && !transcription && (!!page || citedAsOurTranslation(record));
  // The title on the original's own title page. A book in another language that we have
  // not translated is cited as its own printing, so it goes under that title: an English
  // title beside the 1618 printer and "German" names a book that was never printed (20,614
  // live books, 2026-12-11, #2252). A book printed in English keeps the title it shows,
  // which is no translation and is often the fuller one ("Aula Lucis, or The House of Light").
  const printedTitle = unhung(tidy(unescaped(record.title ?? '')));
  const title = ours || isEnglishOriginal ? shownTitle : printedTitle || shownTitle;
  // The year the translation was published or written, from the record. Never from
  // the clock: the same text would cite as 2027 from January. Unknown: left out.
  const translationYear = yearOf(edition?.published_at) ?? yearOf(translatedAt) ?? yearOf(record.last_translation_at);

  /**
   * The COPY clause (#4360). A scan is a photograph of one physical object; the
   * imprint above describes the EDITION (any copy of the 1609 printing reads
   * the same), but marginalia, provenance marks and bindings exist in exactly
   * one copy — so a citation of our images must say whose object it shows:
   * `Copy: Bibliotheca Philosophica Hermetica, Amsterdam, PH441`. Null when we
   * cannot name a genuine holder (no data, or only an aggregator like IA).
   */
  const copy = resolveHoldingCopy(record);
  const format = unhung(tidy(record.format));
  // What the book is and whose copy it is: sentences after the reference proper,
  // so the parts a style manual orders stay in its order.
  const details = [
    format && capital(format),
    ustcId && `USTC ${ustcId}`,
    copy?.statement,
  ].filter((d): d is string => !!d).map(sentence).join(' ');

  const locator = page ? pageLocator(page.page_number, page.printed_page) : null;

  // Direct URL to the page (pinned to edition version), or to the book. baseUrl
  // is derived from the request host so quotes returned from tenant subdomains
  // link back to the same subdomain.
  //
  // Built from the book's slug, not the requested id: this URL gets printed
  // into papers and footnotes, so it has to say which book it is. Calling the
  // API by id would otherwise mint a permanent citation to /book/<objectid>.
  const base = baseUrl.replace(/\/+$/, '');
  const localePrefix = lang && lang !== 'en' ? `/${lang}` : '';
  const vParam = edition?.version ? `?v=${edition.version}` : '';
  const url = `${base}${localePrefix}${page ? readerPageUrl(record, page.id) : bookUrl(record)}${vParam}`;
  const short_url = page ? getShortUrl(record.id, page.page_number, page.id, base, lang) : url;

  // Every form ends on an address a reader can follow: the DOI, else our link with
  // the day it was opened. A DOI needs no date; it does not move.
  const printedLink = doiUrl ?? link ?? short_url;
  const day = doiUrl ? null : accessed;
  // A version is a published edition's: without a DOI there is none to look up.
  const version = ours && doi && edition?.version ? `version ${edition.version}` : '';
  const transcribed = !!page || (record.pages_ocr ?? 0) > 0;

  const parts: Parts = {
    ours, author: authorFiled, authorFirstLast, title, version, pub, year, imprint, source, details, day,
    ourYear: translationYear ? String(translationYear) : '',
    originalYear: ours && year !== 'n.d.' ? year : '',
    ourPart: ours ? '' : `${transcribed ? 'transcription' : 'page images'}, Source Library`,
    page: locator?.inline ?? '',
    notePage: locator?.note ?? '',
    link: printedLink,
  };

  // Parenthetical for running prose. Carries the rendering credit when the English
  // is ours — this is the form that gets pasted, and it was the only one that said nothing.
  // Its years are those of the author-date entry it points to (`chicago`).
  const inline = `(${join(', ', [
    join(' ', [
      author ? surname : shortTitle(title),
      ...(ours ? [parts.originalYear && `[${parts.originalYear}]`, parts.ourYear || 'n.d.'] : [year]),
    ]),
    parts.page,
    ours && 'trans. Source Library',
  ])})`;

  // BibTeX cites the same thing the other styles do. For our edition `year` and `publisher`
  // are ours and the printing goes in biblatex's `orig…` fields, with the note saying it again
  // for classic BibTeX, which prints none of those. Source Library is never the publisher
  // beside the ORIGINAL's year: that would claim we published a 1610 book (#8570).
  // Keys stay alphanumeric: 'n.d.' would emit a key with dots. A title word sets apart an
  // author's books of one year; a key made from the title has its words already.
  const keyName = (author ? surname : title.split(' ').slice(0, 3).join('')).toLowerCase().replace(/[^a-z]/g, '');
  const bibtexKey = `${keyName || 'sourcelibrary'}${citationYear(record.published) ?? 'nd'}${author ? keyWord(title) : ''}`;
  // A French printing of an Arabic work was translated from the French: say both, or the
  // entry reads as though the work were French (#3959).
  const workLanguage = ours && languageApparatus(record).work_language;
  // The note names the printing in full, title too: a reference manager keeps no field for
  // it (BibTeX's `orig…` and RIS's `OP` arrive in Zotero as nothing, measured on #2181).
  const fromPrinting = fold(printedTitle) !== fold(title) ? `from ${printedTitle} (${imprint})` : `from ${source}`;
  const origin = ours
    ? `AI-assisted translation${workLanguage ? ` from ${tidy(record.language)}` : ''} by Source Library${workLanguage ? `; the work was written in ${workLanguage}` : ''}; ${fromPrinting}`
    : transcribed ? 'Text transcribed from the printed page by Source Library' : 'Page images at Source Library';
  const bareYear = citationYear(record.published);
  const note = [origin, page && `scan ${page.page_number}`, format, ustcId && `USTC ${ustcId}`, copy?.statement].filter(Boolean).join('; ');
  const fields: Array<[string, string | null | undefined | false]> = [
    ['author', tex(authorFiled)],
    ['title', tex(title)],
    ...((ours ? [
      ['year', parts.ourYear],
      ['publisher', 'Source Library'],
      // `edition`, not biblatex's `version`: Zotero keeps the one and drops the other, and
      // biblatex prints a non-numeric edition as written ("Version 1.1.0").
      ['edition', version && capital(version)],
      ['origtitle', fold(printedTitle) !== fold(title) && tex(printedTitle)],
      ['origdate', bareYear],
      ['origlocation', tex(place)],
      ['origpublisher', tex(publisher)],
    ] : [
      ['year', bareYear ?? 'n.d.'],
      ['address', tex(place)],
      ['publisher', tex(publisher)],
    ]) as Array<[string, string | null | undefined | false]>),
    // Doubled braces: a bare name is read as first name Source, surname Library.
    ['translator', ours && '{Source Library}'],
    // biblatex: `origlanguage` is what a translation was made from; our edition is in English.
    ['language', ours ? 'English' : tex(tidy(record.language))],
    ['origlanguage', ours && tex(tidy(record.language))],
    // A scan's number is not a page of the book: it goes in the note.
    ['pages', locator?.printed],
    ['doi', doi],
    ['url', printedLink],
    ['urldate', day && isoDay(day, '-')],
    // BibTeX has no standard copy field, so the clause rides the note.
    ['note', tex(note)],
  ];
  const bibtex = `@book{${bibtexKey},\n${fields.filter(([, v]) => v).map(([k, v]) => `  ${k} = {${v}}`).join(',\n')}\n}`;

  // RIS: the same facts under the tags Zotero, EndNote and Mendeley read (#2252). Measured
  // through Zotero's import (#2181): A4 arrives as the translator and ET as the edition.
  const risFields: Array<[string, string | null | undefined | false]> = [
    ['TY', 'BOOK'],
    // One AU per name; a field holding several keeps them apart with ";".
    ...author.split(/\s*;\s*/).filter(Boolean).map((a): [string, string] => ['AU', a]),
    ['TI', title],
    ['A4', ours && 'Source Library'],
    ['PY', ours ? parts.ourYear : bareYear],
    ['CY', !ours && place],
    ['PB', ours ? 'Source Library' : publisher],
    ['ET', version && capital(version)],
    ['LA', ours ? 'English' : tidy(record.language)],
    ['SP', locator?.printed],
    ['DO', doi],
    ['UR', printedLink],
    ['Y2', day && isoDay(day, '/')],
    ['N1', note],
    ['ER', ' '],
  ];
  const ris = risFields.filter(([, v]) => v)
    .map(([k, v]) => `${k}  -${k === 'ER' ? '' : ` ${tidy(String(v))}`}`).join('\r\n') + '\r\n';

  const citation: Citation = {
    locator: locator?.inline ?? '',
    ...(locator?.printed ? { printed_page: locator.printed } : {}),
    title,
    inline,
    footnote: STYLES.footnote(parts),
    bibliography: STYLES.bibliography(parts),
    bibtex,
    ris,
    key: bibtexKey,
    chicago: STYLES.chicago(parts),
    mla: STYLES.mla(parts),
    apa: STYLES.apa(parts),
    url,
    short_url,
    doi_url: doiUrl,
    ...(copy ? { copy } : {}),
  };
  const facts: CitationFacts = {
    ours, title, printedTitle, author, source,
    alternativeTitle: [printedTitle, shownTitle].find(t => t && fold(t) !== fold(title)) ?? '',
    year: ours ? parts.ourYear : bareYear ?? '',
    publisher: ours ? 'Source Library' : publisher,
    printedPage: locator?.printed ?? '',
    doi: doi ?? '',
    ...(copy ? { copy } : {}),
  };
  return { citation, facts };
}

/** The citation of one served page: `buildCitation` for the API routes' call sites. */
export function generateCitations(
  book: Book,
  pageNumber: number,
  bookId: string,
  pageId: string,
  baseUrl: string,
  edition?: TranslationEdition,
  lang?: string,
  /** The leaf's printed page, when one was fitted (#4291). See pageLocator. */
  printedPage?: PrintedPage | null,
  options: Pick<BuildCitationInput, 'transcription' | 'translatedAt' | 'accessed'> = {},
): Citation {
  return buildCitation({
    book: { ...book, id: bookId },
    page: { id: pageId, page_number: pageNumber, printed_page: printedPage },
    edition, lang, baseUrl,
    ...options,
  });
}

/** When the text of a page served in `lang` was written, for `translatedAt`. */
export function translationWrittenAt(page: unknown, lang?: string | null): string | Date | null {
  const p = page as {
    translation?: { updated_at?: string | Date };
    translations?: Record<string, { updated_at?: string | Date } | undefined>;
    /** Where Spanish was kept before `translations` (#2835). */
    translation_es?: { updated_at?: string | Date };
  } | null | undefined;
  if (lang && lang !== 'en') return (p?.translations?.[lang] ?? (lang === 'es' ? p?.translation_es : undefined))?.updated_at ?? null;
  return p?.translation?.updated_at ?? null;
}

/** The latest day any of these pages was translated, for a book that stores no date of its own. */
export function newestTranslationDate(pages: unknown[]): string | null {
  const times = pages.map(p => new Date(translationWrittenAt(p) ?? NaN).getTime()).filter(t => !Number.isNaN(t));
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
}
