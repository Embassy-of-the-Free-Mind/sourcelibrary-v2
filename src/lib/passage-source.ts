/**
 * Staff answer to "who copied this?": the passage matcher plus what a person needs to act on a hit:
 * the shortlink, the book's address, and the edition's DOI and date, if it has one (#2208).
 *
 * PRIOR ART: src/lib/passage-match.ts finds the page and is called, not restated. src/lib/citation.ts
 * picks an edition for a citation, but needs a whole book record and shapes it for a bibliography;
 * here one projected read and the newest DOI-bearing edition are all that is wanted.
 */
import type { Db } from 'mongodb';
import { matchPassage, type PassageVerdict } from './passage-match';
import { getShortUrl } from './shortlinks';
import { bookUrl } from './slugify';

export interface PassageSource extends PassageVerdict {
  title?: string;
  book_url?: string;
  short_url?: string;
  doi?: string;
  doi_url?: string;
  edition_date?: string;
}

interface BookRow {
  id?: string;
  slug?: string;
  title?: string;
  display_title?: string;
  editions?: Array<{ doi?: string; status?: string; published_at?: Date | string }>;
}

export async function findPassageSource(db: Db, text: string): Promise<PassageSource> {
  const verdict = await matchPassage(db, text);
  if (!verdict.ours || !verdict.book_id || verdict.page_number == null) return verdict;

  const out: PassageSource = { ...verdict, short_url: getShortUrl(verdict.book_id, verdict.page_number) };
  // `id` OR `_id`: some books have a re-minted _id and are invisible to an _id-only lookup.
  const book = (await db.collection<any>('books').findOne(
    { $or: [{ id: verdict.book_id }, { _id: verdict.book_id as any }] },
    { projection: { id: 1, slug: 1, title: 1, display_title: 1, 'editions.doi': 1, 'editions.status': 1, 'editions.published_at': 1 } },
  )) as BookRow | null;
  if (!book) return out;

  out.title = book.display_title || book.title; // imprint-write-ok: fills the answer returned to the caller, no books write
  if (book.id) out.book_url = bookUrl({ id: book.id, slug: book.slug });
  // The newest edition that carries a DOI: the date that shows we published first.
  const dated = (book.editions || [])
    .filter((e) => e.doi)
    .sort((a, b) => +new Date(b.published_at || 0) - +new Date(a.published_at || 0))[0];
  if (dated?.doi) {
    out.doi = dated.doi;
    out.doi_url = `https://doi.org/${dated.doi}`;
    if (dated.published_at) {
      const d = new Date(dated.published_at);
      if (!Number.isNaN(+d)) out.edition_date = d.toISOString().slice(0, 10);
    }
  }
  return out;
}
