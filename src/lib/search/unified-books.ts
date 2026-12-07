/**
 * The order of the book rows on the search page's "All" tab, and which edition
 * represents each work (`/api/search/unified`, #1755).
 *
 * PRIOR ART: src/app/api/search/route.ts — the Books tab's ladder
 * (`sourceRungs` + `ladderCompare`) over its four fused lanes; this is the
 * unified lane's shorter ladder over catalogue rows, moved out of its route so
 * a test can call it (a route file may export only handlers). The two share
 * the representative rule (`readableTakesRow`, readable-edition.ts) and the
 * grouping (`collapseByWork`, work-grouping.ts); neither is restated here.
 *
 * WHY
 * ---
 * On 2026-12-03 a reader who had read Vitruvius in English searched "alberti".
 * We hold Alberti's architecture translated in two Latin editions; the page
 * showed her the untranslated 1553 French copy, which she opened and left.
 * The lane had sorted "title contains the query" first and kept whichever
 * edition sorted first. Measured on the 200 most-held authors searched by
 * surname: 63 searches showed none of the author's readable books, 33 showed a
 * row for a work in an unreadable edition while a translated one existed.
 */
import { textRoleRank } from '@/lib/text-role';
import { authorBearsEveryWord } from '@/lib/search/match-quality';
import { collapseByWork, type WorkGroupable } from '@/lib/search/work-grouping';
import {
  catalogReadabilitySource,
  readabilityTier,
  readableTakesRow,
  TIER_READABLE,
  type CatalogReadabilityRow,
} from '@/lib/search/readable-edition';

/** The catalogue fields this reads. */
export interface UnifiedBookRow extends CatalogReadabilityRow, WorkGroupable {
  id: string;
  title?: string | null;
  display_title?: string | null;
  author?: string | null;
  language?: string | null;
  text_role?: string | null;
  published?: string | null;
  quality_score?: number | null;
}

/** Year from free-text `published` — handles 3-digit years ("895") and 4-digit. */
function parsePublishedYear(published: string | null | undefined): number {
  if (!published) return 9999;
  const match = published.match(/\d{3,4}/);
  return match ? parseInt(match[0], 10) : 9999;
}

/**
 * Sort `books` in place and collapse them to one row per work.
 *
 * The ladder, first difference wins:
 *   0. between two books of the author the query names, the readable one;
 *   1. the query names the book's AUTHOR, as whole words;
 *   2. the title contains the query;
 *   3. closeness to the source (#2395);
 *   4. older edition; 5. quality score.
 * Rungs 1–3 are the source rungs: within one work, a strictly more readable
 * edition takes the row only when it is no worse on them (`readableTakesRow`).
 */
export function rankAndCollapseCatalogBooks<T extends UnifiedBookRow>(
  query: string,
  books: T[],
  opts?: {
    /**
     * A tenant request: keep the order and representative the lane had before
     * #1755. The rows here are library-wide and the tenant filter runs after
     * the cut to `limit`, so promoting a library-wide edition or author book
     * would push a reading room's own copy off the page and then drop it.
     */
    tenantScoped?: boolean;
  },
) {
  const tierOf = new Map<string, number>(
    books.map(b => [b.id, readabilityTier(catalogReadabilitySource(b))]),
  );

  const trimmed = query.trim();
  const isPhrase = /^".*"$/.test(trimmed);
  const stripped = isPhrase ? trimmed.slice(1, -1) : query;
  const queryLower = stripped.toLowerCase();
  // A quoted phrase asks for those words in that order, which is a title, not a name.
  const namesAuthor = (b: T) => !opts?.tenantScoped && !isPhrase && authorBearsEveryWord(stripped, b.author);

  const sourceRungs = (a: T, b: T): number => {
    // 1. A title that merely contains the string ("Godofredi Alberti…", a
    // commentary on Aristotle) is not the author the reader typed. Same order
    // as rung 2c of /api/search, which puts the author's own text above a
    // title about them.
    const aNamed = namesAuthor(a);
    const bNamed = namesAuthor(b);
    if (aNamed !== bNamed) return aNamed ? -1 : 1;

    // 2. Title match
    const aTitle = (a.display_title || a.title || '').toLowerCase();
    const bTitle = (b.display_title || b.title || '').toLowerCase();
    const aTitleMatch = aTitle.includes(queryLower);
    const bTitleMatch = bTitle.includes(queryLower);
    if (aTitleMatch !== bTitleMatch) return aTitleMatch ? -1 : 1;

    // 3. Closeness to the source (#2395): originals beat period translations
    // beat modern translations; language is the fallback for unclassified rows.
    return textRoleRank(a.text_role ?? undefined, a.language ?? undefined)
      - textRoleRank(b.text_role ?? undefined, b.language ?? undefined);
  };

  books.sort((a, b) => {
    // 0. Among the named author's books, the ones a reader can read first.
    // Only there: across unrelated books readability is not relevance, and
    // within one work the collapse below decides.
    if (namesAuthor(a) && namesAuthor(b)) {
      const aReadable = tierOf.get(a.id) === TIER_READABLE;
      const bReadable = tierOf.get(b.id) === TIER_READABLE;
      if (aReadable !== bReadable) return aReadable ? -1 : 1;
    }

    const bySource = sourceRungs(a, b);
    if (bySource !== 0) return bySource;

    // 4. Older editions rank higher (earlier = closer to source)
    const aYear = parsePublishedYear(a.published);
    const bYear = parsePublishedYear(b.published);
    if (aYear !== bYear) return aYear - bYear;

    // 5. Quality score tie-breaker
    return (b.quality_score || 0) - (a.quality_score || 0);
  });

  // One row per work, the best-ranked edition representing it (#4300), unless a
  // sibling is strictly more readable and no worse on the source rungs (#5975).
  // `collapseByWork` also honours `duplicate_of` and folds retired work_ids into
  // their survivor; `edition_key` is deliberately not a grouping key.
  const asCandidate = (b: T) => ({ tier: tierOf.get(b.id), title: b.title, display_title: b.display_title });
  const collapsed = collapseByWork(books, opts?.tenantScoped ? undefined : {
    betterRepresentative: (candidate, primary) =>
      readableTakesRow(asCandidate(candidate), asCandidate(primary), sourceRungs(candidate, primary)),
  });

  return { collapsed, tierOf };
}
