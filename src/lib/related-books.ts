import { unstable_cache } from 'next/cache';
import { browseBooks, type CatalogBook } from '@/lib/books-catalog';

/**
 * "Related books" — a weighted, multi-signal recommender (replaces the old
 * collection→category→language fallback, where a shared collection dominated).
 *
 * We gather candidate pools from the strongest independent signals (same author,
 * same subject/category, same era, same place-ish, same collection, same
 * language), merge them, then score each candidate by how much it shares with
 * the seed book. Weights lean on author + subject + LOCATION × TIME-PERIOD, and
 * treat a shared collection as only a minor nudge.
 */

export interface RelatedSeed {
  id: string;
  author?: string | null;
  categories?: string[] | null;
  collections?: string[] | null;
  language?: string | null;
  year?: number | null;
  place?: string | null;
  /** The seed's work: other copies of it are not "related books" (the book page has its own other-scans rail). */
  work_id?: string | null;
  /** The seed's original title, to leave out its other copies when their work_id differs. */
  title?: string | null;
}

const GENERIC_AUTHOR = /^(unknown|anonymous|anon\.?|unidentified|various|no author|n\/a)\b/i;

/** Normalise a place-of-publication to a matchable city token.
 *  "Amsterdam: Johannes Janssonius, 1660" → "amsterdam". */
function placeKey(p?: string | null): string | null {
  if (!p) return null;
  const first = p.split(/[:,;(\/]/)[0]
    .normalize('NFKD').replace(/[̀-ͯ]/g, '') // strip accents
    .replace(/[^a-z\s-]/gi, ' ')
    .trim().toLowerCase();
  return first.length >= 3 ? first : null;
}

const norm = (s: string) => s.trim().toLowerCase();

/** The first named author: "Kepler, Johannes; Hansch, Michael Gottlieb (ed.)" → "Kepler, Johannes". */
const firstAuthor = (a: string) => a.split(';')[0].replace(/\([^)]*\)/g, '').trim();

/** "Fludd, Robert" and "Robert Fludd" are one author: the same words, in either order. First author only. */
const authorKey = (a: string) => firstAuthor(a).toLowerCase().normalize('NFKD').replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');

/** The two ways the catalogue writes one name: "Kepler, Johannes" and "Johannes Kepler" (#1911). The author
 *  pool asks for both, as prefixes, so "Kepler, Johannes; Tycho Brahe" is found too. */
export function authorForms(author: string): string[] {
  const a = firstAuthor(author);
  if (!a) return [];
  const comma = a.indexOf(',');
  if (comma > 0) {
    const surname = a.slice(0, comma).trim(), given = a.slice(comma + 1).trim();
    return given ? [a, `${given} ${surname}`] : [surname];
  }
  const words = a.split(/\s+/);
  return words.length >= 2 ? [a, `${words[words.length - 1]}, ${words.slice(0, -1).join(' ')}`] : [a];
}

const TITLE_STOPWORDS = new Set(['a', 'an', 'the', 'of', 'on', 'in', 'and', 'or', 'de', 'et', 'seu', 'sev', 'sive', 'vel', 'la', 'le', 'il', 'der', 'die', 'das', 'von', 'tomus', 'tomi', 'vol', 'volume', 'liber', 'libri']);

/** A guess at the work when work_ids disagree (Fludd's Utriusque Cosmi Historia: 11 live copies under 5
 *  work_ids, #740): the author, and the first two words of the ORIGINAL title that are neither function words
 *  nor the author's own name ("Ioannis Kepleri ... Strena" → "ioannis strena"). Volumes of one work share it,
 *  which a rail wants. Fewer than two such words: the one there is; none: no key (null). */
function workGuessKey(b: { author?: string | null; title?: string | null }): string | null {
  const ak = b.author ? authorKey(b.author) : '';
  const nameStems = ak.split(' ').filter((w) => w.length >= 4).map((w) => w.slice(0, 5));
  const words = String(b.title || '').toLowerCase().normalize('NFKD').replace(/[^a-z\s]/g, ' ').split(/\s+/)
    .filter((w) => w.length > 1 && !TITLE_STOPWORDS.has(w) && !nameStems.some((n) => w.startsWith(n)));
  return words.length ? `${ak}|${words.slice(0, 2).join(' ')}` : null;
}

/** Most places one author may take in a rail of someone else's book. */
const MAX_PER_AUTHOR = 2;

/** Most places the seed's own author may take: half the rail, so a prolific author (Kepler, 45 live books)
 *  leaves room for the rest of the subject (#1911). */
const MAX_SEED_AUTHOR = 6;

/** A signal many books share: one subject, one collection or one language. */
export type SharedSignal = { category: string } | { collection: string } | { language: string };

/**
 * The candidate pool of a SHARED signal: the most-read books of one category, one
 * collection or one language. It is the same for every book that shares the signal,
 * so it is stored a day per value (the landing page's own `revalidate`) and not asked
 * again by every landing page (#929).
 *
 * Measured 2026-11-25/26 over 23.6 hours: these three pools were 126,088 catalogue
 * queries, and the language pool alone had 3,101 cut off by the database's time limit,
 * 29% of all catalogue timeouts (v3 #916). There are a few hundred values in all.
 * The author pool and the era pool are NOT stored: they differ from book to book,
 * and storing them would keep tens of thousands of copies.
 *
 * Only a complete answer is stored. A failed query throws (the caller turns that into
 * an empty pool for one render, outside this call). When the cover lookup inside
 * browseBooks() failed, the rows are served once and not kept: for a day they would
 * be heavier covers on every landing page that shares the signal.
 */
export async function sharedPool(signal: SharedSignal, limit: number): Promise<{ books: CatalogBook[] }> {
  const [kind, value] = Object.entries(signal)[0] as [string, string];
  try {
    return await unstable_cache(
      async () => {
        const { books } = await browseBooks({ ...signal, sort: 'popular', limit, withWorkId: true });
        if (books.length > 0 && books.every((b) => b.image_card === undefined)) throw new PoolNotStored(books);
        return { books };
      },
      ['related-pool-v2', kind, value, String(limit)],
      { revalidate: 86400, tags: ['related-pools'] },
    )();
  } catch (err) {
    if (err instanceof PoolNotStored) return { books: err.books };
    // Outside a Next server there is nothing to store in, and unstable_cache refuses to run.
    // scripts/maintenance/pick-up-where-you-left-off.ts builds its emails from this function:
    // it asks the catalogue directly, as it always has.
    if (err instanceof Error && /incrementalCache missing/.test(err.message)) {
      return { books: (await browseBooks({ ...signal, sort: 'popular', limit, withWorkId: true })).books };
    }
    throw err;
  }
}

/** Carries usable rows out of the cached call, so they are served once and not stored. */
class PoolNotStored extends Error {
  constructor(readonly books: CatalogBook[]) { super('related pool served without card covers; not stored'); }
}

/**
 * What the five candidate queries are asked with. Two seeds with the same inputs get the same
 * pools, so the pools can be started from the catalogue row before the full book is read, and
 * kept only if the full book gives the same inputs (#929: the batch waited 110-125 ms on the
 * page's Mongo reads that it does not need).
 */
export interface RelatedPoolInputs {
  author: string | null;      // a known author, trimmed; null for none or "Unknown"/"Anonymous"
  category: string | null;    // the first category
  collection: string | null;  // the first collection
  language: string | null;
  year: number | null;
}

export interface RelatedPools {
  byAuthor: CatalogBook[];
  byCategory: CatalogBook[];
  byEra: CatalogBook[];
  byCollection: CatalogBook[];
  byLanguage: CatalogBook[];
}

/** The year the rail is matched on: the first 3-4 digits of `published`, else `year`. */
export function relatedYearOf(book: { published?: unknown; year?: unknown }): number | null {
  return Number(String(book.published ?? '').match(/\d{3,4}/)?.[0])
    || (book.year as number | undefined)
    || null;
}

export function relatedPoolInputs(seed: Omit<RelatedSeed, 'id' | 'place'>): RelatedPoolInputs {
  const author = seed.author?.trim();
  const knownAuthor = !!author && !GENERIC_AUTHOR.test(author);
  return {
    author: knownAuthor ? author! : null,
    category: (seed.categories || []).filter(Boolean)[0] ?? null,
    collection: (seed.collections || []).filter(Boolean)[0] ?? null,
    language: seed.language?.trim() || null,
    year: typeof seed.year === 'number' && seed.year > 0 ? seed.year : null,
  };
}

/** One string per set of inputs, fixed key order: equal strings mean the same five queries. */
export function relatedPoolsKey(inputs: RelatedPoolInputs): string {
  const { author, category, collection, language, year } = inputs;
  return JSON.stringify([author, category, collection, language, year]);
}

/** Starts the five queries. Never rejects: a failed query is an empty pool. */
export async function startRelatedPools(inputs: RelatedPoolInputs): Promise<RelatedPools> {
  const { author, category, collection, year } = inputs;
  const lang = inputs.language || undefined;
  const pool = async (p: Promise<{ books: CatalogBook[] }>): Promise<CatalogBook[]> => {
    try { return (await p).books; } catch { return []; }
  };

  // Candidate pools — each keyed off one signal so the merged set is diverse.
  // Subject, collection and language are shared by many books and come from the
  // day's stored copy (sharedPool); author and era are this book's own and are asked.
  const [byAuthor, byCategory, byEra, byCollection, byLanguage] = await Promise.all([
    author ? pool(browseBooks({ authorAnyPrefix: authorForms(author), withWorkId: true, limit: 24 })) : Promise.resolve([]),
    category ? pool(sharedPool({ category }, 40)) : Promise.resolve([]),
    year != null ? pool(browseBooks({ yearMin: year - 60, yearMax: year + 60, language: lang, sort: 'popular', limit: 40, withWorkId: true })) : Promise.resolve([]),
    collection ? pool(sharedPool({ collection }, 20)) : Promise.resolve([]),
    lang ? pool(sharedPool({ language: lang }, 20)) : Promise.resolve([]),
  ]);
  return { byAuthor, byCategory, byEra, byCollection, byLanguage };
}

/**
 * The rail for `seed`. `pools` may be passed in when they were started earlier; they are used
 * only if they were asked with this seed's own inputs (`early.key`), else they are asked again.
 */
export async function getRelatedBooks(
  seed: RelatedSeed,
  renderable: (thumb?: string | null) => boolean,
  limit = 12,
  early?: { key: string; pools: Promise<RelatedPools> } | null,
): Promise<CatalogBook[]> {
  const inputs = relatedPoolInputs(seed);
  const pools = early && early.key === relatedPoolsKey(inputs) ? early.pools : startRelatedPools(inputs);
  return scoreRelated(seed, await pools, renderable, limit);
}

/** Merges and ranks the pools against the seed. Pure. */
export function scoreRelated(
  seed: RelatedSeed,
  pools: RelatedPools,
  renderable: (thumb?: string | null) => boolean,
  limit = 12,
): CatalogBook[] {
  const { byAuthor, byCategory, byEra, byCollection, byLanguage } = pools;
  const author = seed.author?.trim();
  const knownAuthor = !!author && !GENERIC_AUTHOR.test(author);
  const cats = (seed.categories || []).filter(Boolean);
  const cols = (seed.collections || []).filter(Boolean);
  const lang = seed.language?.trim() || undefined;
  const year = typeof seed.year === 'number' && seed.year > 0 ? seed.year : null;
  const placeK = placeKey(seed.place);

  const merged = new Map<string, CatalogBook>();
  for (const b of [...byAuthor, ...byCategory, ...byEra, ...byCollection, ...byLanguage]) {
    if (!b || b.id === seed.id || merged.has(b.id)) continue;
    if (!renderable(b.thumbnail)) continue;
    merged.set(b.id, b);
  }

  const catSet = new Set(cats.map(norm));
  const colSet = new Set(cols.map(norm));

  const scored = [...merged.values()].map((b) => {
    let s = 0;
    const reasons: string[] = [];

    // Author — the strongest signal.
    if (knownAuthor && b.author && authorKey(b.author) === authorKey(author!)) { s += 6; reasons.push('author'); }

    // Subject / category overlap — the topical signal.
    const catOverlap = (b.categories || []).map(norm).filter((c) => catSet.has(c)).length;
    if (catOverlap) { s += Math.min(catOverlap, 3) * 3; reasons.push('subject'); }

    // Time period.
    let eraMatch = false;
    if (year != null && b.year != null && b.year > 0) {
      const d = Math.abs(b.year - year);
      if (d <= 25) { s += 4; eraMatch = true; }
      else if (d <= 60) { s += 2; eraMatch = true; }
      else if (d <= 120) { s += 1; }
      if (eraMatch) reasons.push('era');
    }

    // Location (place of publication).
    let placeMatch = false;
    const bpk = placeKey(b.place_published);
    if (placeK && bpk && bpk === placeK) { s += 3; placeMatch = true; reasons.push('place'); }

    // Location × time-period — a book from the same place AND era is especially kin.
    if (placeMatch && eraMatch) s += 2;

    // Shared collection — only a minor nudge (used to dominate).
    const colOverlap = (b.collections || []).map(norm).filter((c) => colSet.has(c)).length;
    if (colOverlap) s += Math.min(colOverlap, 2);

    // Same language — weak.
    if (lang && b.language && norm(b.language) === norm(lang)) s += 1;

    return { b, s, reasons };
  });

  scored.sort((a, z) => z.s - a.s || (z.b.read_count || 0) - (a.b.read_count || 0));
  // Prefer genuinely-related books — a real signal (same author, shared
  // subject, or same era/place), score >= 3 — over weak filler that merely
  // shares a language (1) or a loose century (1). Only relax if too few clear
  // matches exist, so the rail is never empty.
  // Another author fills at most MAX_PER_AUTHOR places: a shared subject pool is sorted by readership, so a
  // single prolific author (Fludd, seven of twelve places on Kepler's snowflake book, 2026-12) can fill the rail
  // with one voice. The seed's own author is wanted, but takes at most MAX_SEED_AUTHOR, half the rail (#1911).
  // One place per work: other copies of the seed's own work are left out, and of several copies of one work the
  // best-scored stays (a shared work_id, or failing that the same author and title).
  const seenWork = new Set<string>(seed.work_id ? [seed.work_id] : []);
  const seedGuess = workGuessKey({ author: seed.author, title: seed.title });
  const seenTitle = new Set<string>(seedGuess ? [seedGuess] : []);
  const oneCopy = scored.filter((x) => {
    const w = (x.b as { work_id?: string | null }).work_id;
    const t = workGuessKey(x.b);
    if ((w && seenWork.has(w)) || (t && seenTitle.has(t))) return false;
    if (w) seenWork.add(w);
    if (t) seenTitle.add(t);
    return true;
  });
  const perAuthor = new Map<string, number>();
  const diverse = oneCopy.filter((x) => {
    const a = x.b.author ? authorKey(x.b.author) : '';
    if (!a) return true;
    const own = knownAuthor && a === authorKey(author!);
    const n = (perAuthor.get(a) || 0) + 1;
    perAuthor.set(a, n);
    return n <= (own ? MAX_SEED_AUTHOR : MAX_PER_AUTHOR);
  });
  const strong = diverse.filter((x) => x.s >= 3);
  const chosen = strong.length >= 6 ? strong : diverse.filter((x) => x.s >= 1);
  return chosen.slice(0, limit).map((x) => x.b);
}
