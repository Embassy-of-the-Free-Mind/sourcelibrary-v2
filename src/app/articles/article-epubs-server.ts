import { unstable_cache } from 'next/cache';
import { getShelf, type ShelfManifest } from '@/lib/shelf';
import { mergeArticleEpubs, type ArticleEpub } from './article-epubs';
import { posts } from './posts';

/**
 * How long a read of the shelf manifest is reused. It also becomes the ISR interval of every page under
 * /articles (a layout's cached data caps the route's `revalidate`), so a rebuilt EPUB reaches an article's
 * origin render within the hour. Cloudflare still holds the HTML up to 24 h on top of that, so a shorter
 * interval would re-render about a hundred article pages more often and show readers nothing sooner.
 * An hour is what /shelf/[slug] uses.
 */
export const SHELF_REVALIDATE_SECONDS = 3600;

// getShelf() throws on a failed read; unstable_cache does not cache a throw, so the next request retries.
const cachedShelf = unstable_cache(async (): Promise<ShelfManifest> => getShelf(), ['article-epubs-shelf'], {
  revalidate: SHELF_REVALIDATE_SECONDS,
  tags: ['shelf'],
});

/** Slug → EPUB links, from the shelf manifest when it can be read, else from posts.ts alone (silently). */
export async function getArticleEpubs(): Promise<Record<string, ArticleEpub>> {
  let shelf: ShelfManifest | null = null;
  try {
    shelf = await cachedShelf();
  } catch {
    // No R2 credentials (local dev, CI build) or a failed read: the links in posts.ts stand.
  }
  return mergeArticleEpubs(posts, shelf);
}
