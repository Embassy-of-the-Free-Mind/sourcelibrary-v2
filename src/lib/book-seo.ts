/**
 * SEO / AI-discoverability rules for the individual book-page <title> and
 * <meta description>. (schema.org JSON-LD is handled separately by
 * src/components/seo/SchemaOrgMetadata.tsx and is intentionally NOT duplicated here.)
 *
 * Rules, optimised for search + AI-search and respectable bibliographically:
 *  - Lead the <title> with the ORIGINAL-language title (book.title) — the
 *    catalogue/citation standard and the form scholars and AI actually query —
 *    plus the byline and year, degrading gracefully by length so long historical
 *    titles never mid-word-truncate. Fields separated by a vertical bar " | "
 *    (no em-dashes / middle dots).
 *  - Build the description from the real per-book summary (unique per page), and
 *    state translation status HONESTLY: "First English translation" only when it
 *    truly is, plain "English translation" for later translations, and NOTHING on
 *    English-language originals (the old blanket template mislabelled those).
 *
 * Pure functions: callers pass already-resolved primitives (the page's byline,
 * etc.) so this module stays decoupled from the Book type.
 */

const TITLE_MAX = 65;
/** Total length allowed once the original title is appended after the English one. */
const ORIGINAL_ROOM = 100;
const DESC_MAX = 155;

const isEnglish = (language?: string | null) => (language || '').trim().toLowerCase().startsWith('english');

/** Strip a trailing life-date / floruit parenthetical from a byline so the
 *  display name reads cleanly ("Anna Maria Hussey (1805-1853)" -> "Anna Maria
 *  Hussey"). Only removes a final paren that contains a digit, so "(ed.)" and
 *  "(attributed)" are kept. */
const cleanByline = (name?: string | null) => (name || '').replace(/\s*\([^)]*\d[^)]*\)\s*$/, '').trim();

/** Collapse an over-long historical title to its recognisable head without
 *  cutting a word — prefers a natural break (colon, sentence end, then first
 *  clause) so e.g. "Aurea Catena Homeri. Das ist: eine Beschreibung von dem" ->
 *  "Aurea Catena Homeri". The sentence-end break needs a 3+ letter word before
 *  the full stop so initials and "St." never count as one. */
export function headOfTitle(title: string, max = 56): string {
  const t = (title || '').trim();
  if (t.length <= max) return t;
  const colon = t.indexOf(' : ');
  if (colon > 12 && colon <= max) return t.slice(0, colon).trim();
  const sentence = /[A-Za-z\u00C0-\u024F]{3}[.:;] /.exec(t);
  if (sentence && sentence.index + 3 > 12 && sentence.index + 3 <= max) return t.slice(0, sentence.index + 3).trim();
  const comma = t.indexOf(', ');
  if (comma > 20 && comma <= max) return t.slice(0, comma).trim();
  const cut = t.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 20 ? cut.slice(0, lastSpace) : cut).trim();
}

export interface TitleInput {
  originalTitle: string;
  /** The English gloss (`books.display_title`), when the book has one. */
  englishTitle?: string | null;
  authorLabel?: string | null;
  year?: string | null;
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** True when a gloss says something the original title does not. `display_title`
 *  is not always English: sometimes it is the original's own head
 *  ("Henrici Alting Methodus theologiae didacticae") or a catalogue heading
 *  ("Eichler, Johann Christian: Discursum pol. ..."). Neither is an English
 *  title, so a gloss that is a prefix of the original, or starts with a
 *  "Surname, Given:" heading, is treated as no gloss (the original leads). */
const isDistinctGloss = (en?: string | null, orig?: string | null): en is string => {
  if (!en || !en.trim()) return false;
  const e = norm(en);
  const o = norm(orig || '');
  if (e === o || (o && (o.startsWith(e) || e.startsWith(o)))) return false;
  if (/^[^:]{3,40}, [^:]{2,30}: /.test(en.trim())) return false;
  return true;
};

/** With an English title: "{English head} | {author}, {year}", then " | {original}"
 *  when it fits in ORIGINAL_ROOM total. Without one: "{head of original title} |
 *  {author} ({year})". Year, then author, are dropped before a word is cut. The
 *  " - Source Library" brand is intentionally omitted so long titles keep their
 *  distinctive words; Google appends the site name itself. */
export function buildSeoTitle({ originalTitle, englishTitle, authorLabel, year }: TitleInput): string {
  const author = authorLabel ? cleanByline(authorLabel) : '';
  if (isDistinctGloss(englishTitle, originalTitle)) {
    const en = headOfTitle(englishTitle, TITLE_MAX - 8);
    const tails = [
      author && year ? `${author}, ${year}` : author || year || '',
      author,
      '',
    ];
    let main = en;
    for (const tail of tails) {
      const cand = tail ? `${en} | ${tail}` : en;
      if (cand.length <= TITLE_MAX) { main = cand; break; }
    }
    const room = ORIGINAL_ROOM - main.length - 3;
    if (originalTitle && room >= 15) {
      const orig = headOfTitle(originalTitle, room);
      if (orig.length <= room) return `${main} | ${orig}`;
    }
    return main;
  }
  const head = headOfTitle(originalTitle || 'Untitled');
  const yr = year ? ` (${year})` : '';
  const by = author ? ` | ${author}` : '';
  const full = `${head}${by}${yr}`;
  if (full.length <= TITLE_MAX) return full;
  const noYear = `${head}${by}`;
  if (noYear.length <= TITLE_MAX) return noYear;
  return head;
}

export interface DescriptionInput {
  originalTitle: string;
  /** The English gloss (`books.display_title`), when the book has one. */
  englishTitle?: string | null;
  authorLabel?: string | null;
  year?: string | null;
  language?: string | null;
  summary?: string | null;
  /**
   * The claim's register, not the badge flag (#3459). Only `confirmed` — a
   * first-family verdict backed by strong or moderate evidence — earns the
   * "First English translation" prefix here.
   *
   * A `candidate` gets the plain "English translation" prefix rather than a
   * search statement. 155 characters is not room to state a search AND its
   * limits, and a truncated caveat is worse than none: it would put the
   * assertion in front of search engines and AI crawlers with the qualifier
   * cut off. Saying less is the honest option at this length.
   */
  firstTranslationClaim?: string;
  pagesTranslated?: number | null;
}

function clamp(s: string, max = DESC_MAX): string {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).replace(/[.,;:\s]+$/, '') + '…';
}

/** Unique, accurate meta description from the real summary, with an honest
 *  translation claim (never on English-language originals). */
export function buildSeoDescription(input: DescriptionInput): string {
  const { originalTitle, englishTitle, authorLabel, year, language, summary, firstTranslationClaim, pagesTranslated } = input;
  const translated = (pagesTranslated ?? 0) > 0 && !isEnglish(language);

  // With an English title the description leads with what the book IS, then says
  // where a translation exists. The summary fills what room is left; the clamp
  // trims it, never the lead.
  if (isDistinctGloss(englishTitle, originalTitle)) {
    const who = authorLabel ? ` by ${cleanByline(authorLabel)}` : '';
    const when = year ? ` (${year})` : '';
    const lead = `${englishTitle.trim().replace(/[.\s]+$/, '')}${who}${when}. `;
    const read = translated
      ? (firstTranslationClaim === 'confirmed'
        ? 'Read the original and the first English translation. '
        : 'Read the original and an English translation. ')
      : '';
    const body = (summary && summary.trim()) || '';
    const bodyDup = body && norm(body.slice(0, englishTitle.length)) === norm(englishTitle);
    return clamp(lead + read + (bodyDup ? body.slice(englishTitle.length).replace(/^[\s.:,;-]+/, '') : body));
  }

  const core = (summary && summary.trim())
    ? summary.trim()
    : `${originalTitle}${authorLabel ? ` by ${cleanByline(authorLabel)}` : ''}${year ? ` (${year})` : ''}.`;

  const alreadySaysTranslation = /translat/i.test(core.slice(0, 60));
  let prefix = '';
  if (translated && !alreadySaysTranslation) {
    prefix = firstTranslationClaim === 'confirmed' ? 'First English translation. ' : 'English translation. ';
  }
  return clamp(prefix + core);
}
