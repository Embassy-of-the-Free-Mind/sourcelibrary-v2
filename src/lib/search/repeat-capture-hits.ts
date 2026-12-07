/**
 * Search hits on a hidden repeat capture, answered with the leaf the reader keeps (#594).
 *
 * PRIOR ART: src/lib/reader-pages.ts `resolveRepeatKeepers` decides which page
 * a hidden repeat stands for (follows `repeat_of`, chains and split keepers),
 * and is the one rule for it; this module only batches it over a list of
 * search hits and reads the keeper's text. `NOT_REPEAT_CAPTURE`
 * (src/lib/page-counts.ts) is the query-side filter the Atlas lanes already
 * use; it drops the repeat but cannot put its keeper in its place, so a page
 * whose words or meaning only the second capture matched came back as nothing.
 *
 * WHY. A book can hold two captures of one leaf (#5056). The reader lists the
 * first and redirects the second to it. The vector lanes (Supabase rows, one
 * per page id) and the localized lexical lane did not know, so a search could
 * hand an agent scan 332 of Kepler's Harmonices mundi, which no reader turns
 * to, cited as a page whose number disagrees with the one a person sees
 * (scan 330, printed 203).
 *
 * Bounded: the caller has already read the hits' page rows by id (every lane
 * does, for `page_type`). Nothing further is read unless one of them carries
 * `repeat_of`; then one `id: {$in}` read for the keepers, and one more per hop
 * only for a chain or a split keeper.
 */
import type { Db } from 'mongodb';
import { resolveRepeatKeepers, REPEAT_KEEPER_PROJECTION } from '@/lib/reader-pages';
import { getTranslationText, type TranslationWithText } from '@/lib/translation-text';

/** What a hit lane must project on its page rows for `loadRepeatKeepers`. */
export const REPEAT_HIT_FIELDS = { id: 1, book_id: 1, page_number: 1, repeat_of: 1 } as const;

/**
 * What is read for a keeper: enough to resolve it and to cut a snippet from its own text.
 * The whole `translation` subdocument, because its words are read through getTranslationText
 * (#5942), which needs the stored text layer beside the raw output. Keepers only, so bounded.
 */
export const REPEAT_KEEPER_TEXT_PROJECTION = {
  ...REPEAT_KEEPER_PROJECTION, book_id: 1, translation: 1, 'ocr.data': 1,
} as const;

/** The leaf a hidden repeat capture resolves to. */
export interface KeeperPage {
  id: string;
  book_id: string;
  page_number: number;
  /** The keeper's own stored text, so a snippet is never the hidden capture's wording. */
  translation?: string;
  ocr?: string;
  /** The keeper's page row as read, for a field the caller projected itself (an edition's text). */
  raw: Record<string, unknown>;
}

type Row = { id?: unknown; book_id?: unknown; page_number?: unknown; repeat_of?: unknown; translation?: TranslationWithText | null; ocr?: { data?: unknown } };

/** Pages by id, with at least REPEAT_KEEPER_TEXT_PROJECTION. */
export type FindPagesByIds = (ids: string[]) => Promise<object[]>;

/** `extraProjection`: more keeper fields, e.g. `translations.es.data` for a localized lane. */
export function mongoFindPagesByIds(db: Db, extraProjection: Record<string, 1> = {}, maxTimeMS = 3000): FindPagesByIds {
  return (ids) => db.collection('pages')
    .find({ id: { $in: ids } }, { projection: { ...REPEAT_KEEPER_TEXT_PROJECTION, ...extraProjection }, maxTimeMS })
    .toArray();
}

/**
 * hidden repeat page id -> the page the reader keeps, for those of `loaded`
 * (page rows the lane already read, with REPEAT_HIT_FIELDS) that are hidden
 * repeats. Empty, with no read, when none is. A repeat whose keeper cannot be
 * resolved, or resolves into another book, is absent: the reader then renders
 * it at its own URL (reader-pages.ts), so it stays a hit.
 */
export async function loadRepeatKeepers(findByIds: FindPagesByIds, loaded: Iterable<object>): Promise<Map<string, KeeperPage>> {
  const out = new Map<string, KeeperPage>();
  const cache = new Map<string, Row>();
  for (const r of loaded as Iterable<Row>) if (typeof r.id === 'string') cache.set(r.id, r);
  const repeats = [...cache.values()].filter((r) => typeof r.repeat_of === 'string');
  if (repeats.length === 0) return out;

  // Rows read here carry findByIds' projection; the lane's own rows may not.
  const read = new Set<string>();
  const fetch = async (ids: string[]) => {
    for (const r of (await findByIds(ids)) as Row[]) {
      if (typeof r.id === 'string') { cache.set(r.id, r); read.add(r.id); }
    }
  };
  const cachedFind = async (ids: string[]) => {
    const missing = ids.filter((id) => !cache.has(id));
    if (missing.length) await fetch(missing);
    return ids.map((id) => cache.get(id)).filter((r): r is Row => !!r);
  };
  const keepers = await resolveRepeatKeepers(cachedFind, repeats.map((r) => r.id as string));
  // A keeper that was a hit itself came in with the lane's projection, not the text.
  const unread = [...new Set(keepers.values())].filter((id) => !read.has(id));
  if (unread.length) await fetch(unread);

  for (const [hiddenId, keeperId] of keepers) {
    const hidden = cache.get(hiddenId);
    const k = cache.get(keeperId);
    if (!k || typeof k.page_number !== 'number' || typeof k.book_id !== 'string') continue;
    if (typeof hidden?.book_id === 'string' && hidden.book_id !== k.book_id) continue;
    const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    const translation = text(getTranslationText(k));
    out.set(hiddenId, {
      id: keeperId,
      book_id: k.book_id,
      page_number: k.page_number,
      ...(translation ? { translation } : {}),
      ...(text(k.ocr?.data) ? { ocr: text(k.ocr?.data) } : {}),
      raw: k as Record<string, unknown>,
    });
  }
  return out;
}

/**
 * The hits in order, each hidden repeat replaced by `swap(hit, keeper)`, each
 * page once: the first hit to name a page keeps its place, so a repeat that
 * ranked above its keeper lends the keeper its rank. `keyOf` is the page's
 * identity in this lane's output (book and page number).
 */
export function foldRepeatHits<T>(
  hits: readonly T[],
  keepers: ReadonlyMap<string, KeeperPage>,
  idOf: (h: T) => string,
  keyOf: (h: T) => string,
  swap: (h: T, keeper: KeeperPage) => T,
): T[] {
  if (keepers.size === 0) return [...hits];
  const seen = new Set<string>();
  const out: T[] = [];
  for (const h of hits) {
    const keeper = keepers.get(idOf(h));
    const row = keeper ? swap(h, keeper) : h;
    const k = keyOf(row);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(row);
  }
  return out;
}
