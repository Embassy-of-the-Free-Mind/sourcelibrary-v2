/**
 * Match-quality assessment for merged search results (#4281).
 *
 * Search lanes are combined by rank (RRF-style), which discards absolute
 * relevance — the API cannot tell a strong result set from scraped-together
 * token noise. This helper answers one narrow question honestly: does ANY
 * result contain ALL the query's tokens? If none does, the whole set is a
 * partial-word match and the UI should say so instead of presenting it as
 * an answer ("Rainer Maria Rilke" → a person named Rainer + Hölderlin essays).
 *
 * Verdicts:
 *   'strong'  — at least one result covers every query token
 *   'weak'    — results exist, none covers every token
 *   null      — abstained: the check cannot judge this query
 *
 * Abstentions (per non-latin-text-operations.md — an empty comparable set is
 * UNJUDGEABLE, never a negative): queries that fold to fewer than two tokens.
 * That covers single words (presence IS coverage), contiguous CJK runs (one
 * token regardless of word count), and anything the tokenizer erases. A null
 * verdict must render exactly like today's behavior.
 */

// Elide marks that sit INSIDE words (ayn, hamza, apostrophes) so `Saʻdī`
// reaches the tokenizer as `sadi`, not two fragments. Then NFD + strip
// combining marks so café/cafe and Rilke/Rílke compare equal. Applied
// identically to query and haystack — a fold must normalize BOTH sides.
import commonWordNames from './common-word-names.json';

function fold(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ʻʼ‘’']/g, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
}

function tokenize(text: string): string[] {
  return fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

export type MatchQuality = 'strong' | 'weak' | null;

/**
 * @param query    the raw user query
 * @param haystacks one string per result — the concatenation of that result's
 *                  reader-visible text fields (title, author, snippet, …)
 */
export function assessMatchQuality(query: string, haystacks: string[]): MatchQuality {
  const tokens = [...new Set(tokenize(query))];
  if (tokens.length < 2) return null;
  if (haystacks.length === 0) return null; // zero results is the empty state, not a weak one

  for (const hay of haystacks) {
    if (!hay) continue;
    const folded = fold(hay);
    if (tokens.every(t => folded.includes(t))) return 'strong';
  }
  return 'weak';
}

/** True when `text` contains every token of a query of two or more tokens. */
export function coversEveryToken(query: string, text: string): boolean {
  const tokens = [...new Set(tokenize(query))];
  if (tokens.length < 2 || !text) return false;
  const folded = fold(text);
  return tokens.every(t => folded.includes(t));
}

/**
 * Does `author` bear every word of the query as a whole word (#1755)? The
 * reader who types "alberti" means Leon Battista Alberti, not a title holding
 * the genitive "Alberti", and "hus" means Jan Hus, not Barchusen. Whole words,
 * not word starts: a surname is not inflected inside a byline the way a title
 * word is, and "begins" would let "hus" claim every Husserl. Folded like every
 * other test here, so "Bohme" finds "Böhme". One word is enough: a surname is
 * the common case.
 */
export function authorBearsEveryWord(query: string, author: string | null | undefined): boolean {
  if (!author || !mayNameAPerson(query)) return false;
  const have = new Set(tokenize(author));
  return [...new Set(tokenize(query))].every(w => have.has(w));
}

const COMMON_WORD_NAMES = new Set<string>(commonWordNames.words);

/**
 * Can this query be read as a person's name (#1755)? Not when it is only a
 * particle ("de", "von": in every other byline), not in an unspaced script, and
 * not when every word is an ordinary English word that some author also bears
 * ("law", "church", "grace"): there the reader more likely means the subject,
 * and on PR #1758's topical panel the author-first order turned "law" into
 * William Law's sermons. The list is the corpus's own English
 * (scripts/eval/search-recall/build-common-word-names.mjs). Abstaining keeps
 * today's title-first order; it never hides a book.
 */
export function mayNameAPerson(query: string): boolean {
  const words = [...new Set(tokenize(query))];
  if (words.length === 0 || words.some(w => UNSPACED_SCRIPT.test(w))) return false;
  if (!words.some(w => w.length >= 3)) return false;
  return !words.every(w => COMMON_WORD_NAMES.has(w));
}

/** Scripts written without spaces between words: a token there is a run, not a word. */
const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Khmer}\p{Script=Lao}\p{Script=Myanmar}\p{Script=Tibetan}]/u;

/**
 * How many of the query's words (three or more letters) begin a word of `text`
 * (#8309). "Getica" begins "Getica" and "Geticae", so both count; it sits inside
 * "exegetica", which does not, and neither does "optic" in "Coptic".
 *
 * The test is deliberately "begins" and not "equals". Most of this corpus is
 * inflected: a whole-word test put *De magia disputatio* above Porta's *Magiae
 * naturalis* for "Magia". Pass the author with the title, or a book that does not
 * repeat its author's name loses to one that does ("Aristotle Metaphysics").
 *
 * Returns 0 for a query it cannot judge: a word in a script with no word
 * boundaries, where a run of characters says nothing about where words fall. The
 * caller compares two rows, so 0 on both sides leaves their order alone.
 */
export function wordStartHits(query: string, text: string): number {
  const words = [...new Set(tokenize(query))].filter(w => w.length >= 3);
  if (words.length === 0 || !text || words.some(w => UNSPACED_SCRIPT.test(w))) return 0;
  const textTokens = tokenize(text);
  return words.filter(w => textTokens.some(t => t.startsWith(w))).length;
}

/**
 * Pictures for a query that names an author. Rows whose text names the person come
 * first ("Roger Bacon as a monk" beats a coat of arms on the binding of his book);
 * pictures from the author's own books fill what is left, because a caption rarely
 * names the author (Bouvet's book has a portrait captioned "Kangxi Emperor").
 */
export function namedAuthorGallery<T extends { id: string; description?: string; bookTitle?: string; matchText?: string }>(
  query: string,
  laneRows: T[],
  fromAuthorBooks: T[],
  limit: number,
): T[] {
  const named = laneRows.filter(r => coversEveryToken(query, [r.description, r.bookTitle, r.matchText].filter(Boolean).join(' ')));
  const seen = new Set(named.map(r => r.id));
  return [...named, ...fromAuthorBooks.filter(r => !seen.has(r.id))].slice(0, limit);
}

/** Words that may stand beside a surname without making it someone else. */
const NAME_HONORIFICS = new Set(['father', 'fr', 'p', 'pere', 'pater', 'padre', 'dr', 'saint', 'st', 'sir', 'mr', 'rev']);

/**
 * An index term that means the person the query names: "Joachim Bouvet" accepts
 * "Joachim Bouvet", "Bouvet" and "Father Bouvet"; it refuses "Joachim" and
 * "Joachim of Fiore" (first name only) and "Lozier Bouvet" (another man's surname
 * match). Whole tokens, so "Bouvety" is not "Bouvet".
 */
export function termIsNamedPerson(query: string, term: string): boolean {
  const queryTokens = tokenize(query);
  if (queryTokens.length < 2) return false;
  const termTokens = tokenize(term).filter(t => !NAME_HONORIFICS.has(t));
  if (termTokens.length === 0) return false;
  return termTokens.includes(queryTokens[queryTokens.length - 1])
    && termTokens.every(t => queryTokens.includes(t));
}
