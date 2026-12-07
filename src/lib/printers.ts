/**
 * Read path for printer pages (#1870): the `printers` collection, built offline
 * by scripts/maintenance/build-printers-collection.mjs from live books whose
 * USTC number is verified as this edition (citableUstcId) and USTC's own
 * printer headings (`ustc_editions.printer_1/printer_2`).
 *
 * PRIOR ART: src/lib/author-thesaurus.ts — resolves author slugs through the
 * `authors` thesaurus with variant-slug redirects; printers need none of that
 * (one doc per USTC heading, `_id` = slug), so this is a few indexed reads.
 * Every query here is bounded: by `_id`, by the `books.id` index, by the
 * `surname` index, or by the `book_count` index with a limit.
 */
import type { Db } from 'mongodb';

export interface PrinterPlace { place: string; n: number }

export interface PrinterBookRef {
  id: string;
  sn: number;
  role: 'printer_1' | 'printer_2';
  year: number | null;
  place: string | null;
}

export interface PrinterDoc {
  _id: string;
  slug: string;
  name: string;
  surname?: string;
  variants?: string[];
  role_counts?: { printer_1: number; printer_2: number };
  places: PrinterPlace[];
  year_min: number | null;
  year_max: number | null;
  book_count: number;
  books: PrinterBookRef[];
  built_at?: Date;
}

export type PrinterSummary = Pick<PrinterDoc, 'slug' | 'name' | 'places' | 'year_min' | 'year_max' | 'book_count'>;

/** A book page's link target: just enough to render the name. */
export interface PrinterLink { slug: string; name: string }

const SUMMARY_PROJECTION = { _id: 0, slug: 1, name: 1, places: { $slice: 3 }, year_min: 1, year_max: 1, book_count: 1 } as const;

export function printerUrl(slug: string): string {
  return `/printer/${encodeURIComponent(slug)}`;
}

/** "1515–1555", "1515", or null. */
export function printerYears(p: Pick<PrinterDoc, 'year_min' | 'year_max'>): string | null {
  if (p.year_min == null) return null;
  return p.year_max == null || p.year_max === p.year_min ? String(p.year_min) : `${p.year_min}–${p.year_max}`;
}

export async function getPrinter(db: Db, slug: string): Promise<PrinterDoc | null> {
  return db.collection<PrinterDoc>('printers').findOne({ _id: slug }, { maxTimeMS: 5000 });
}

/** Printers holding at least `minBooks` of our books, most first. */
export async function listPrintersByHoldings(db: Db, minBooks: number): Promise<PrinterSummary[]> {
  return db.collection<PrinterDoc>('printers')
    .find({ book_count: { $gte: minBooks } }, { projection: SUMMARY_PROJECTION, maxTimeMS: 10000 })
    .sort({ book_count: -1, name: 1 })
    .toArray() as unknown as Promise<PrinterSummary[]>;
}

/** Every printer whose heading starts with `letter` (A–Z, accents folded), A–Z. */
export async function listPrintersByLetter(db: Db, letter: string): Promise<PrinterSummary[]> {
  // The collection is ~3K small docs; a letter page reads the summaries and
  // folds accents in JS so "Ángel" files under A, which a prefix query cannot.
  const all = await db.collection<PrinterDoc>('printers')
    .find({}, { projection: SUMMARY_PROJECTION, maxTimeMS: 10000 })
    .toArray() as unknown as PrinterSummary[];
  const L = letter.toUpperCase();
  return all
    .filter(p => printerLetter(p.name) === L)
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}

/** The A–Z letter a heading files under, or '#' for anything else. */
export function printerLetter(name: string): string {
  const c = name.normalize('NFD').replace(/[̀-ͯ]/g, '').charAt(0).toUpperCase();
  return /[A-Z]/.test(c) ? c : '#';
}

/** Other headings with the same surname — named alike, NOT asserted to be one house. */
export async function listPrintersSameSurname(db: Db, p: PrinterDoc): Promise<PrinterSummary[]> {
  // A firm heading has no comma ("Plantiniana"); its surname is the whole name,
  // which still finds "Plantiniana, Officina" — USTC's second heading for it.
  if (!p.surname) return [];
  return db.collection<PrinterDoc>('printers')
    .find({ surname: p.surname, _id: { $ne: p._id } }, { projection: SUMMARY_PROJECTION, maxTimeMS: 5000 })
    .sort({ book_count: -1, name: 1 })
    .limit(24)
    .toArray() as unknown as Promise<PrinterSummary[]>;
}

/** The printers USTC names for one book (usually one; two for a shared imprint). */
export async function getPrintersForBook(db: Db, bookId: string): Promise<PrinterLink[]> {
  const docs = await db.collection<PrinterDoc>('printers')
    .find({ 'books.id': bookId }, { projection: { _id: 0, slug: 1, name: 1, books: { $elemMatch: { id: bookId } } }, maxTimeMS: 3000 })
    .limit(4)
    .toArray();
  // printer_1 before printer_2, as USTC orders them.
  return docs
    .sort((a, b) => (a.books?.[0]?.role === 'printer_1' ? 0 : 1) - (b.books?.[0]?.role === 'printer_1' ? 0 : 1))
    .map(d => ({ slug: d.slug, name: d.name }));
}
