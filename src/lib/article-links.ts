// PRIOR ART: src/generated/article-books.json + scripts/maintenance/generate-article-books.mjs
// already map article slug -> book refs; this only inverts and ranks that map
// (no second source of truth). No existing reverse lookup or shared-book ranking.
import articleBooks from '@/generated/article-books.json';

export type ArticleBookMap = Record<string, string[]>;
export type LinkablePost = { slug: string; kind?: string; date: string };

const MAP = articleBooks as ArticleBookMap;

/** Slugs of the articles that link any of `refs` (a book's id, slug and old slugs), in map order. */
export function articlesForBook(refs: Array<string | undefined | null>, map: ArticleBookMap = MAP): string[] {
  const want = new Set(refs.filter((r): r is string => !!r));
  if (!want.size) return [];
  return Object.entries(map)
    .filter(([, books]) => books.some((b) => want.has(b)))
    .map(([slug]) => slug);
}

/**
 * Order candidate articles for "Related articles": most shared books first,
 * then the same kind, then newest. Articles that share no book keep the old
 * ordering (same kind, newest), so nothing already shown drops out.
 */
export function rankRelated<T extends LinkablePost>(current: T, candidates: T[], map: ArticleBookMap = MAP): T[] {
  const mine = new Set(map[current.slug] || []);
  const shared = (p: T) => (map[p.slug] || []).filter((b) => mine.has(b)).length;
  const time = (p: T) => Date.parse(p.date) || 0;
  return candidates
    .filter((p) => p.slug !== current.slug)
    .map((p) => ({ p, s: shared(p), k: p.kind !== undefined && p.kind === current.kind ? 1 : 0 }))
    .sort((a, b) => b.s - a.s || b.k - a.k || time(b.p) - time(a.p))
    .map((x) => x.p);
}
