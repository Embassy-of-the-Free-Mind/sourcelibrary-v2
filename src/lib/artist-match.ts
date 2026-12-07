/**
 * Artist-slug matching — shared by `/artwork/artist/[slug]` and the
 * `artist=` filter on `/api/artwork/search` (#4509).
 *
 * Extracted so the page and the API cannot drift: an API filter that resolved
 * a different set than the page it mirrors would be worse than no filter,
 * because both look authoritative.
 */

/** Names that are cataloguing placeholders, not people. */
const NON_ARTIST_NAMES = ['Various', 'Unknown', 'Anonymous', 'Splendor Solis'];

export function isNonArtist(name: string): boolean {
  return NON_ARTIST_NAMES.some(n => name.toLowerCase().startsWith(n.toLowerCase()));
}

/**
 * Build the `books.author` match for an artist slug.
 *
 * Link builders write `author.replace(/\s+/g, '-')`, which makes a slug dash
 * AMBIGUOUS: it may stand for a space or for a real hyphen in the name
 * ("Abbas Al-Musavi" → "Abbas-Al-Musavi"). Turning every dash into a literal
 * space could never resolve hyphenated names — a real 404 class, logged
 * 2026-08. So each dash-or-space position matches either character.
 *
 * Returns null for a slug that resolves to nothing worth a page (empty, or a
 * placeholder like "Various").
 */
export function artistAuthorRegex(slug: string): { $regex: string; $options: string } | null {
  const decoded = decodeURIComponent(slug);
  if (isNonArtist(decoded.replace(/-/g, ' '))) return null;
  const tokens = artistTokens(slug);
  if (tokens.length === 0) return null;
  return { $regex: `^${tokens.join('[-\\s]+')}$`, $options: 'i' };
}

/**
 * Index bounds for a case-insensitive anchored author match (#1498).
 *
 * A `/…/i` regex has no index bounds, so each artist page either walked the
 * whole `author` index (~600K keys) or fetched every non-artwork book through
 * `resource_type_1_visible_1` (~71K docs) to return a handful. A case-SENSITIVE
 * anchored prefix does bound. So every casing of the name's first
 * PREFIX_LEN characters becomes one range on the author index, and the `/i`
 * regex still decides the match inside those ranges. The ranges only have to
 * cover what the regex can match, never less: an extra range costs a few keys,
 * a missing one would drop a book.
 */
const PREFIX_LEN = 3;
// Characters PCRE's caseless match pairs with a letter beyond its plain
// upper/lower case (Unicode simple case folding). Keyed by the lower case.
const EXTRA_FOLDS: Record<string, string[]> = {
  k: ['K'],          // KELVIN SIGN
  s: ['ſ'],          // ſ long s
  'å': ['Å'],        // ANGSTROM SIGN
  'ß': ['ẞ'],        // ẞ capital sharp s
  'σ': ['ς'],        // ς final sigma
  'μ': ['µ'],        // µ micro sign
  'θ': ['ϑ'],        // ϑ
  'ι': ['ͅ', 'ι'],
  'β': ['ϐ'],
  'ε': ['ϵ'],
  'κ': ['ϰ'],
  'π': ['ϖ'],
  'ρ': ['ϱ'],
  'φ': ['ϕ'],
  'ω': ['Ω'],        // OHM SIGN
};

function caseVariants(ch: string): string[] {
  const out = new Set<string>([ch]);
  const add = (c: string) => { if ([...c].length === 1) out.add(c); };
  add(ch.toLowerCase());
  add(ch.toUpperCase());
  for (const c of [...out]) {
    for (const extra of EXTRA_FOLDS[c.toLowerCase()] ?? []) out.add(extra);
  }
  // An extra fold's own casings (ς → Σ, µ → Μ) are already in the set via
  // the plain letter; add them anyway so the set is closed.
  for (const c of [...out]) { add(c.toLowerCase()); add(c.toUpperCase()); }
  return [...out];
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every casing of `word`'s first PREFIX_LEN characters, as anchored case-sensitive regexes. */
export function casePrefixBounds(word: string): RegExp[] {
  const chars = [...word].slice(0, PREFIX_LEN);
  let prefixes = [''];
  for (const ch of chars) {
    const next: string[] = [];
    for (const p of prefixes) for (const v of caseVariants(ch)) next.push(p + v);
    prefixes = next;
  }
  return [...new Set(prefixes)].map(p => new RegExp(`^${escapeRegex(p)}`));
}

function rawTokens(slug: string): string[] {
  return decodeURIComponent(slug).split(/[-\s]+/).filter(Boolean);
}

type AuthorFilter = { $and: Array<{ author: unknown }> };

function boundedAuthorFilter(pattern: string, firstWord: string): AuthorFilter {
  return {
    $and: [
      { author: { $in: casePrefixBounds(firstWord) } },
      { author: { $regex: pattern, $options: 'i' } },
    ],
  };
}

/**
 * `artistAuthorRegex`, as a filter the author index can serve: the same
 * regex, inside ranges for each casing of the name's first characters.
 * Spread it into a find filter (`{ ...artistAuthorFilter(slug), visible: true }`).
 */
export function artistAuthorFilter(slug: string): AuthorFilter | null {
  const re = artistAuthorRegex(slug);
  if (!re) return null;
  return boundedAuthorFilter(re.$regex, rawTokens(slug)[0]);
}

/**
 * The reversed form ("Albrecht Dürer" → "Dürer, Albrecht") the artist page
 * tries when the forward form finds no books. Null under two tokens.
 */
export function reversedArtistAuthorFilter(slug: string): AuthorFilter | null {
  const parts = artistTokens(slug);
  if (parts.length < 2) return null;
  const pattern = `^${parts[parts.length - 1]},[-\\s]+${parts.slice(0, -1).join('[-\\s]+')}$`;
  const raw = rawTokens(slug);
  return boundedAuthorFilter(pattern, raw[raw.length - 1]);
}

/**
 * The regex-escaped name tokens behind `artistAuthorRegex`, and behind the
 * REVERSED-name pattern in `reversedArtistAuthorFilter` ("Albrecht Dürer" →
 * "Dürer, Albrecht"); both must split identically or the two lookups disagree.
 * `rawTokens` splits the same way, unescaped, for the prefix ranges.
 */
export function artistTokens(slug: string): string[] {
  return decodeURIComponent(slug)
    .split(/[-\s]+/)
    .filter(Boolean)
    .map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}
