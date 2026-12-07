/**
 * The citable page reference of each search hit, read from Mongo in one query (#569).
 *
 * PRIOR ART: src/lib/citation.ts `pageLocator` builds the locator string and is
 * reused here; it takes a page already in hand. src/app/api/books/[id]/quote/route.ts
 * reads `printed_page` for the one page it serves. src/lib/search/diversity-facets.ts
 * is the same shape (one bounded Mongo read beside a search answer) for `books`.
 * Nothing read `printed_page` for a list of hits.
 *
 * WHY. A search hit carried only the scan index. An agent citing from it wrote
 * "p. 330" for a leaf printed 203, or spent one get_quote call per hit to learn
 * the printed number. The locator here is the same string get_quote returns as
 * `citation.locator`, so a hit and its quote never disagree.
 *
 * Bounded: one `$or` branch per book, each an equality on `book_id` and an `$in`
 * on `page_number`, served by `pages_book_pagenum_idx`. A search answer holds at
 * most 50 hits.
 */
import { getDb } from '@/lib/mongodb';
import { pageLocator } from '@/lib/citation';
import type { PrintedPage } from '@/lib/types';

export interface HitLocator {
  /** "p. 203 [scan 330]" where the printed number is known, else "p. 330" (the scan). */
  locator: string;
  /** The number printed on the leaf, only when one is recorded. */
  printed_page?: string;
}

export interface HitLocatorLookup {
  /** False when Mongo did not answer: hits then carry no locator, and the caller says so. */
  ok: boolean;
  /** Keyed by `locatorKey(bookId, page)`. Holds each hit whose page row was found. */
  locators: Map<string, HitLocator>;
}

export const locatorKey = (bookId: string, page: number) => `${bookId}:${page}`;

/** The locator of one page from its stored `printed_page`. */
export function hitLocator(page: number, printed?: PrintedPage | null): HitLocator {
  const l = pageLocator(page, printed);
  return { locator: l.inline, ...(l.printed ? { printed_page: l.printed } : {}) };
}

export async function loadHitLocators(hits: { bookId: string; page: number }[]): Promise<HitLocatorLookup> {
  const byBook = new Map<string, Set<number>>();
  for (const h of hits) {
    if (!h.bookId || !Number.isInteger(h.page) || h.page < 1) continue;
    if (!byBook.has(h.bookId)) byBook.set(h.bookId, new Set());
    byBook.get(h.bookId)!.add(h.page);
  }
  const locators = new Map<string, HitLocator>();
  if (byBook.size === 0) return { ok: true, locators };
  try {
    const db = await getDb();
    const docs = await db.collection('pages')
      .find(
        { $or: [...byBook].map(([book_id, pages]) => ({ book_id, page_number: { $in: [...pages] } })) },
        { projection: { _id: 0, book_id: 1, page_number: 1, printed_page: 1 }, maxTimeMS: 3000 },
      )
      .toArray();
    // Only a row that was read gets a locator. A hit whose row is missing (an id
    // the page rows are not keyed by) goes without: "p. <scan>" there would say
    // "no printed number is recorded" about a leaf nobody looked at.
    for (const d of docs) {
      const page = d.page_number as number;
      locators.set(locatorKey(d.book_id as string, page), hitLocator(page, d.printed_page as PrintedPage | undefined));
    }
    return { ok: true, locators };
  } catch {
    return { ok: false, locators };
  }
}
