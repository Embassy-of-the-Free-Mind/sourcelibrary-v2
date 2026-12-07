import { ObjectId } from 'mongodb';

/**
 * Canonical author thesaurus read-path resolver (GitHub #2250, step 2.5 of #2179).
 *
 * The `authors` collection is a built-but-orphaned authority file: one doc per
 * canonical person, with `variant_slugs[]` (every URL form that should resolve
 * to this person), `variants[]` (every author-string form), and `entity_ids[]`
 * (the legacy `entities` ids merged into this person). Until now NOTHING on the
 * site read it — `/author/[slug]` resolved via the per-string `author_slugs`
 * cache, so one person had many URLs (Athanasius Kircher had 8).
 *
 * This module resolves an incoming slug to its ONE canonical author and the full
 * deduplicated book set, signalling a 301 when the requested slug is a non-
 * canonical variant. It is gated behind AUTHOR_THESAURUS_READPATH — when off,
 * callers fall back to the legacy entity/string path unchanged.
 *
 * Book matching is deliberately a UNION of two keys:
 *   - author_entity_id ∈ entity_ids   (books already linked to a merged entity)
 *   - author ∈ variants               (books with the right author STRING but no
 *                                       entity link — ~2,278 live books today)
 * The second arm is why the migration fixes the "cheaply linkable" tail for free
 * at read time: a book authored "John Calvin" with no entity_id still lands on
 * the canonical John Calvin page because "John Calvin" is one of his variants.
 */

/**
 * Whether the canonical read-path is enabled. Read at RUNTIME (per call), not as
 * a module-level const — a const is evaluated at build/compile time and gets
 * baked into the importing page's bundle, so a cached page module keeps the old
 * value and flipping the env var has no effect without a clean rebuild. A
 * function read at request time picks up the env var on the next request.
 */
export function authorThesaurusReadpathEnabled(): boolean {
  return (
    process.env.AUTHOR_THESAURUS_READPATH === '1' ||
    process.env.AUTHOR_THESAURUS_READPATH === 'true'
  );
}

/** NFD-strip + lowercase, matching how variants/variant_slugs were built. */
function norm(s: string): string {
  return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

export interface AuthorThesaurusDoc {
  _id: string;            // canonical slug
  canonical_name: string;
  slug: string;
  variants?: string[];
  variant_slugs?: string[];
  entity_ids?: string[];
  viaf_id?: string;
  wikidata_id?: string;
  /** Deutsche Nationalbibliothek authority ids (d-nb.info/gnd/<id>). */
  gnd_ids?: string[];
  book_count?: number;
  merged_into?: string;   // dedup-2250 tombstone → canonical primary slug
  /**
   * `false` on headings that are not people — institutions, work titles,
   * publisher series, cataloguer placeholders. Written by
   * quarantine-non-person-authors.mjs (#2179); read by the page via
   * `classifyNonPersonAuthor` to drop the person framing (#3483). Absent on
   * every real person, so consumers must test `=== false`, not falsiness.
   */
  is_person?: boolean;
  quarantine_reason?: string;
  /** Wikidata, filled by backfill-author-aliases.mjs (#7786); never overwritten there. */
  aliases?: string[];
  wikidata_description?: string;
  wikidata_birth_year?: number;
  wikidata_death_year?: number;
  /** The person's name per language, for a heading in another script (#8035). */
  localized?: Record<string, { name?: string }>;
}

export interface AuthorEntityEnrichment {
  /** Absent when the enrichment comes from the thesaurus doc alone (no entities row). */
  _id?: ObjectId;
  name?: string;
  canonical_name?: string;
  description?: string;
  aliases?: string[];
  viaf_id?: string;
  wikidata_id?: string;
  wikipedia_url?: string;
  wikidata_birth_date?: string;
  wikidata_death_date?: string;
  portrait_url?: string;
}

export interface ResolvedAuthor {
  /** The canonical author doc. */
  doc: AuthorThesaurusDoc;
  /** Canonical URL slug. If this differs from the requested slug, 301 to it. */
  canonicalSlug: string;
  /** Display name (entity canonical_name wins, else thesaurus canonical_name). */
  canonicalName: string;
  /** Legacy entity doc for description/portrait/life-date enrichment (or null). */
  entity: AuthorEntityEnrichment | null;
  /** Raw book docs (caller projects/partitions). */
  books: any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
}

const ENTITY_PROJECTION = {
  name: 1, canonical_name: 1, description: 1, aliases: 1,
  viaf_id: 1, wikidata_id: 1, wikipedia_url: 1,
  wikidata_birth_date: 1, wikidata_death_date: 1, portrait_url: 1,
};

/**
 * The three-key union that defines "this author's books" (see module header).
 * Every consumer of author membership must use this same $or — a filter that
 * checks only `author_id` silently drops the ~26% of live books whose link is
 * an entity id or a not-yet-backfilled author string.
 */
function buildAuthorBookOr(doc: AuthorThesaurusDoc): Record<string, unknown>[] {
  const canonicalSlug = doc.slug || doc._id;
  const entityIds = (doc.entity_ids || []).filter(Boolean);
  const variants = (doc.variants || []).filter(Boolean);
  const orClauses: Record<string, unknown>[] = [{ author_id: canonicalSlug }];
  if (entityIds.length) orClauses.push({ author_entity_id: { $in: entityIds } });
  if (variants.length) orClauses.push({ author: { $in: variants } });
  // Safety net: a doc with no variants/entities still matches by canonical_name.
  if (orClauses.length === 1) orClauses.push({ author: doc.canonical_name });
  return orClauses;
}

/** The slug's words in every other starting position, so `lynn-thorndike` gives `thorndike-lynn`. */
export function reorderedSlugs(slug: string): string[] {
  const words = slug.split('-');
  if (words.length < 2 || words.length > 6) return [];
  return words.slice(1).map((_, i) => [...words.slice(i + 1), ...words.slice(0, i + 1)].join('-'));
}

/**
 * The canonical slug of the one author whose name is this slug's words in
 * another order: writers compose both `charles-babbage` and `babbage-charles`.
 * Canonical slugs only, because `variants` have matched the wrong person before
 * (author-identity.md), and a slug that fits two people resolves to neither.
 * For a slug nothing else resolved (#8216).
 */
export async function findAuthorByReorderedSlug(
  db: any, // eslint-disable-line @typescript-eslint/no-explicit-any
  slug: string,
): Promise<string | null> {
  const candidates = reorderedSlugs(slug);
  if (candidates.length === 0) return null;
  const docs: Array<{ _id: string; slug?: string }> = await db.collection('authors')
    .find({ $or: [{ _id: { $in: candidates } }, { slug: { $in: candidates } }], merged_into: { $exists: false } })
    .project({ slug: 1 })
    .limit(2)
    .toArray();
  if (docs.length !== 1) return null;
  return docs[0].slug || docs[0]._id;
}

/**
 * Whether /author/<slug> renders, in the order the page tries: the thesaurus,
 * the `author_slugs` cache, a title-cased author string, then a reordered name.
 * Checked against the live route on 100 cited slugs with no disagreement
 * (2026-11-05, #8216). Keep it in step with loadAuthorData in that page.
 */
export async function authorPageExists(
  db: any, // eslint-disable-line @typescript-eslint/no-explicit-any
  slug: string,
): Promise<boolean> {
  const hasBook = async (filter: Record<string, unknown>) =>
    !!(await db.collection('books').findOne({ ...filter, visible: true }, { projection: { _id: 1 } }));

  if (authorThesaurusReadpathEnabled()) {
    const canonical = await resolveAuthorBookFilter(db, slug);
    if (canonical && await hasBook(canonical.match)) return true;
  }
  const config = await db.collection('system_config').findOne(
    { _id: 'author_slugs' },
    { projection: { [`slugs.${slug}`]: 1 } },
  );
  const titled = slug.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
  if (await hasBook({ author: config?.slugs?.[slug] ?? titled })) return true;
  return !!(await findAuthorByReorderedSlug(db, slug));
}

export interface AuthorBookFilter {
  /** Canonical slug — echo to the caller so they see the canonicalization. */
  canonicalSlug: string;
  canonicalName: string;
  /** Drop-in Mongo condition selecting this author's books ({ $or: [...] }). */
  match: { $or: Record<string, unknown>[] };
}

/**
 * Resolve an author slug (canonical or variant, tombstones followed) to a Mongo
 * filter over `books`, for API routes that filter a listing by author rather
 * than render the author page. Unlike resolveCanonicalAuthor this does not
 * fetch books or entity enrichment, and it skips the legacy `author_slugs`
 * cache fallback — API callers get slugs from /api/catalog/author-search or
 * from `author_id` on listing rows, both of which are thesaurus-backed.
 * Returns null for an unknown slug.
 */
export async function resolveAuthorBookFilter(
  db: any, // eslint-disable-line @typescript-eslint/no-explicit-any
  slug: string,
): Promise<AuthorBookFilter | null> {
  const authors = db.collection('authors');
  let doc: AuthorThesaurusDoc | null = await authors.findOne({
    $or: [{ _id: slug }, { variant_slugs: slug }, { slug }],
  });
  if (doc?.merged_into) {
    const primary: AuthorThesaurusDoc | null = await authors.findOne({
      $or: [{ _id: doc.merged_into }, { slug: doc.merged_into }],
    });
    if (primary) doc = primary;
  }
  if (!doc) return null;
  return {
    canonicalSlug: doc.slug || doc._id,
    canonicalName: doc.canonical_name,
    match: { $or: buildAuthorBookOr(doc) },
  };
}

// Memoized normalized-name → canonical-slug index for the orphan-slug fallback
// (step 2 below). Built once per server instance and refreshed every 10 min,
// instead of scanning the whole `authors` collection on every cache-miss render.
// Names that map to >1 person are dropped (ambiguous → no fallback resolution,
// safer than picking an arbitrary match).
let canonicalNameIndex: { map: Map<string, string>; builtAt: number } | null = null;
const NAME_INDEX_TTL_MS = 10 * 60 * 1000;

async function getCanonicalNameIndex(
  authors: any, // eslint-disable-line @typescript-eslint/no-explicit-any
): Promise<Map<string, string>> {
  const now = Date.now();
  if (canonicalNameIndex && now - canonicalNameIndex.builtAt < NAME_INDEX_TTL_MS) {
    return canonicalNameIndex.map;
  }
  const docs = await authors
    .find({ variants: { $exists: true, $ne: [] } }, { projection: { slug: 1, canonical_name: 1, variants: 1 } })
    .toArray();
  const map = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const d of docs) {
    for (const v of [d.canonical_name, ...(d.variants || [])]) {
      if (!v) continue;
      const n = norm(v);
      if (ambiguous.has(n)) continue;
      const existing = map.get(n);
      if (existing && existing !== d.slug) { map.delete(n); ambiguous.add(n); }
      else if (!existing) map.set(n, d.slug);
    }
  }
  canonicalNameIndex = { map, builtAt: now };
  return map;
}

/**
 * The canonical slug of the one doc that answers to a name as written, or null
 * when none does or two do. For a /author/ URL in Han characters, which
 * `authorSlug` folds to nothing (#8035).
 */
export async function resolveAuthorSlugByName(
  db: any, // eslint-disable-line @typescript-eslint/no-explicit-any
  name: string,
): Promise<string | null> {
  const index = await getCanonicalNameIndex(db.collection('authors'));
  return index.get(norm(name)) ?? null;
}

/**
 * Resolve an incoming author slug to its canonical author via the `authors`
 * thesaurus. Returns null when the slug maps to no canonical person (caller
 * should fall back to the legacy path or notFound()).
 *
 * @param db        a read DB handle (getReadDb()).
 * @param slug      the requested /author/[slug] segment (already hyphen-normalized).
 * @param bookProjection  projection for the returned book docs.
 */
export async function resolveCanonicalAuthor(
  db: any, // eslint-disable-line @typescript-eslint/no-explicit-any
  slug: string,
  bookProjection: Record<string, number>,
): Promise<ResolvedAuthor | null> {
  const authors = db.collection('authors');

  // 1. Direct hit: the slug is a known canonical slug or variant slug.
  let doc: AuthorThesaurusDoc | null = await authors.findOne({
    $or: [{ _id: slug }, { variant_slugs: slug }, { slug }],
  });

  // 2. Indirect: the slug is a stale/title-contaminated cache entry not present
  //    as a variant_slug (e.g. `kircher-mundus`). Resolve the cache name string
  //    to a canonical author by matching its normalized form against variants.
  if (!doc) {
    const config = await db.collection('system_config').findOne(
      { _id: 'author_slugs' },
      { projection: { slugs: 1 } },
    );
    const cachedName: string | undefined = config?.slugs?.[slug];
    if (cachedName) {
      // Resolve via the memoized name→slug index, then one indexed fetch by slug
      // (was: scan the entire `authors` collection in JS on every request here).
      const index = await getCanonicalNameIndex(authors);
      const canonSlug = index.get(norm(cachedName));
      if (canonSlug) doc = await authors.findOne({ slug: canonSlug });
    }
  }

  if (!doc) return null;

  // Follow a dedup tombstone to its primary (dedup-2250): a folded doc carries
  // `merged_into` and its slug lives in the primary's variant_slugs, so the URL
  // 301s to the canonical person.
  if (doc.merged_into) {
    const primary: AuthorThesaurusDoc | null = await authors.findOne({ $or: [{ _id: doc.merged_into }, { slug: doc.merged_into }] });
    if (primary) doc = primary;
  }

  const canonicalSlug = doc.slug || doc._id;

  // 3. Fetch the full deduplicated book set as a UNION of three keys, in order of
  //    authority:
  //      a. author_id == slug      — the persisted canonical link (backfill-2250).
  //      b. author_entity_id ∈ ids — books linked to a merged legacy entity.
  //      c. author ∈ variants      — self-healing fallback for not-yet-backfilled
  //                                   books (and freshly imported ones).
  const entityIds = (doc.entity_ids || []).filter(Boolean);
  const orClauses = buildAuthorBookOr(doc);

  const books = await db.collection('books')
    .find({ visible: true, $or: orClauses }, { projection: bookProjection })
    .sort({ year: 1, title: 1 })
    .toArray();

  // 4. Entity enrichment (description/portrait/dates) from the first linked entity.
  let entity: AuthorEntityEnrichment | null = null;
  const enrichId = entityIds.find(id => ObjectId.isValid(id))
    || books.find((b: any) => b.author_entity_id && ObjectId.isValid(b.author_entity_id))?.author_entity_id; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (enrichId) {
    try {
      entity = await db.collection('entities').findOne(
        { _id: new ObjectId(enrichId) },
        { projection: ENTITY_PROJECTION },
      ) as AuthorEntityEnrichment | null;
    } catch { /* invalid ObjectId — leave entity null */ }
  }

  return {
    doc,
    canonicalSlug,
    canonicalName: entity?.canonical_name || entity?.name || doc.canonical_name,
    entity: withThesaurusEnrichment(entity, doc),
    books,
  };
}

/** A life year as an ISO 8601 date string the page and schema.org read, or undefined. */
function yearAsDate(y: unknown): string | undefined {
  // BCE years are left out: the page reads the year as `date.split('-')[0]`, which a
  // leading minus would empty.
  return typeof y === 'number' && Number.isInteger(y) && y > 0 ? String(y).padStart(4, '0') : undefined;
}

/**
 * The legacy `entities` row supplies description, life dates and authority ids, but only
 * ~a third of thesaurus docs have one (#7786). Fill what it lacks from the thesaurus doc's
 * Wikidata fields; never override what the entity row says.
 */
export function withThesaurusEnrichment(
  entity: AuthorEntityEnrichment | null,
  doc: AuthorThesaurusDoc,
): AuthorEntityEnrichment | null {
  const fill: AuthorEntityEnrichment = {
    canonical_name: doc.canonical_name,
    description: doc.wikidata_description || undefined,
    aliases: doc.aliases?.length ? doc.aliases : undefined,
    wikidata_id: doc.wikidata_id || undefined,
    viaf_id: doc.viaf_id || undefined,
    wikidata_birth_date: yearAsDate(doc.wikidata_birth_year),
    wikidata_death_date: yearAsDate(doc.wikidata_death_year),
  };
  if (!entity) {
    const hasAny = fill.description || fill.wikidata_birth_date || fill.wikidata_id || fill.viaf_id;
    return hasAny ? fill : null;
  }
  const merged: AuthorEntityEnrichment = { ...entity };
  // A life range is taken whole from one source: if the entity row has either date, it keeps both.
  const entityHasDates = !!(entity.wikidata_birth_date || entity.wikidata_death_date);
  const keys = ['description', 'aliases', 'wikidata_id', 'viaf_id'] as const;
  for (const k of entityHasDates ? keys : [...keys, 'wikidata_birth_date', 'wikidata_death_date'] as const) {
    const v = merged[k];
    const empty = v == null || v === '' || (Array.isArray(v) && v.length === 0);
    if (empty && fill[k] !== undefined) (merged as Record<string, unknown>)[k] = fill[k];
  }
  return merged;
}
