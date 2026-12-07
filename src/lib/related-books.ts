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
        const { books } = await browseBooks({ ...signal, sort: 'popular', limit });
        if (books.length > 0 && books.every((b) => b.image_card === undefined)) throw new PoolNotStored(books);
        return { books };
      },
      ['related-pool-v1', kind, value, String(limit)],
      { revalidate: 86400, tags: ['related-pools'] },
    )();
  } catch (err) {
    if (err instanceof PoolNotStored) return { books: err.books };
    // Outside a Next server there is nothing to store in, and unstable_cache refuses to run.
    // scripts/maintenance/pick-up-where-you-left-off.ts builds its emails from this function:
    // it asks the catalogue directly, as it always has.
    if (err instanceof Error && /incrementalCache missing/.test(err.message)) {
      return { books: (await browseBooks({ ...signal, sort: 'popular', limit })).books };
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
    author ? pool(browseBooks({ authorPrefix: author, limit: 24 })) : Promise.resolve([]),
    category ? pool(sharedPool({ category }, 40)) : Promise.resolve([]),
    year != null ? pool(browseBooks({ yearMin: year - 60, yearMax: year + 60, language: lang, sort: 'popular', limit: 40 })) : Promise.resolve([]),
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
    if (knownAuthor && b.author && norm(b.author) === norm(author!)) { s += 6; reasons.push('author'); }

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
  const strong = scored.filter((x) => x.s >= 3);
  const chosen = strong.length >= 6 ? strong : scored.filter((x) => x.s >= 1);
  return chosen.slice(0, limit).map((x) => x.b);
}
