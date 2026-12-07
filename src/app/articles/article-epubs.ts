/**
 * Which offline editions (EPUBs) each article links to, at the end of the article (ArticleEnd).
 *
 * Two sources. The shelf manifest (src/lib/shelf.ts, written to R2 by the book builder after every build) is
 * current: a rebuilt book appears there with a new content-hashed URL and needs no commit here. The `epub` field
 * in posts.ts is the hand-copied fallback, used when the manifest has no entry for the article or cannot be read.
 * This file is the pure merge; article-epubs-server.ts fetches the manifest.
 */
import type { ShelfBook, ShelfManifest } from '@/lib/shelf';
import type { BlogPost } from './post-kinds';

export type ArticleEpub = NonNullable<BlogPost['epub']>;

/** A shelf book as the article's EPUB links, or null when it has no file. The colour link falls back to e-ink. */
export function epubFromShelf(book: ShelfBook): ArticleEpub | null {
  const colour = book.colour ?? book.eink;
  if (!colour) return null;
  return {
    colour: { href: colour.url, mb: colour.mb },
    ...(book.eink && book.colour ? { eink: { href: book.eink.url, mb: book.eink.mb } } : {}),
  };
}

/**
 * Slug → EPUB links for every listed article that has any. A manifest entry for the article's slug wins over
 * posts.ts; no manifest (null: not configured, failed to read) means posts.ts alone.
 */
export function mergeArticleEpubs(
  posts: Pick<BlogPost, 'slug' | 'epub'>[],
  shelf: Pick<ShelfManifest, 'books'> | null,
): Record<string, ArticleEpub> {
  const fromShelf = new Map<string, ArticleEpub>();
  for (const book of shelf?.books ?? []) {
    const epub = epubFromShelf(book);
    if (epub) fromShelf.set(book.slug, epub);
  }
  const out: Record<string, ArticleEpub> = {};
  for (const post of posts) {
    const epub = fromShelf.get(post.slug) ?? post.epub;
    if (epub) out[post.slug] = epub;
  }
  return out;
}
