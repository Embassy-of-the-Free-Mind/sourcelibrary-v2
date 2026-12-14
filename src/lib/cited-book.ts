// PRIOR ART: src/app/book/[id]/page.tsx getCitedBook — moved here unchanged so the /read view (#2252 item 4) cites the same record; a page file cannot export it.
import { getReadDb } from '@/lib/mongodb';
import { readerPageListFilter } from '@/lib/reader-pages';
import { CITATION_PROJECTION, newestTranslationDate } from '@/lib/citation';

/**
 * The book as a citation needs it. A catalogue row has no edition, no stored
 * translation date and only some imprint fields, so ask Mongo for the fields the
 * Cite menu reads, dated the same way getBook() dates them. On a miss the row
 * itself is cited: a tag is left out, never guessed.
 */
export async function getCitedBook<T extends { id?: string }>(book: T): Promise<T> {
  // A query for `id: undefined` answers with whatever record has no id: another book.
  if (!book.id) return book;
  try {
    const db = await getReadDb();
    const cited = await db.collection('books').findOne({ id: book.id }, { projection: { _id: 0, ...CITATION_PROJECTION, editor: 1 }, maxTimeMS: 3000 });
    if (!cited) return book;
    cited.last_translation_at ??= cited.pages_translated ? newestTranslationDate(await db.collection('pages')
      .find(readerPageListFilter(book.id), { projection: { _id: 0, 'translation.updated_at': 1 }, maxTimeMS: 3000 })
      .sort({ page_number: 1 }).limit(100).toArray()) : null;
    return cited as unknown as T;
  } catch {
    return book;
  }
}
