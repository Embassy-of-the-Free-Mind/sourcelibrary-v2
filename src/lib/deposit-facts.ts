/**
 * The database reads a DOI deposit needs beyond the book and its edition (v3#2181):
 * what our author records say about the names in `books.author`, and which models made
 * the text being deposited. Both mint-doi routes use it, and the repair of the
 * published records uses the first half.
 *
 * PRIOR ART: src/lib/author-*.ts and scripts/lib/variant-shape.mjs — resolve or shape
 * one author string; neither returns a record's forms for a deposit.
 */
import type { Db } from 'mongodb';
import { namesToLookUp, type AuthorRecords } from './deposit-people';
import { isEnglishBook } from './translation-pane-state';
import { getTranslationText } from './translation-text';
import type { Book, Page } from './types';

export async function authorRecords(db: Db, book: Book): Promise<AuthorRecords> {
  const authors = db.collection<{ _id: string; canonical_name?: string; variants?: string[] }>('authors');
  const projection = { canonical_name: 1, variants: 1 };
  const authorId = (book as { author_id?: string | null }).author_id;
  const names = namesToLookUp(book.author);
  const own = authorId ? await authors.findOne({ _id: authorId }, { projection }) : null;
  const matches = names.length
    ? await authors.find({ $or: [{ variants: { $in: names } }, { canonical_name: { $in: names } }] }, { projection }).toArray()
    : [];
  const known: Record<string, string> = {};
  for (const name of names) {
    const match = matches.find(a => a.canonical_name === name || a.variants?.includes(name));
    if (match) known[name] = String(match._id);
  }
  return { headings: [own?.canonical_name, ...(own?.variants ?? [])].filter((h): h is string => !!h), known };
}

/** Written where a page was not made by a model: typed by a person, or loaded from a text corpus. */
const NOT_A_MODEL = /^(human|manual\b.*|.*\bcorpus)$/i;

/**
 * The models that made the text of these pages, each once, read off the pages as they
 * stand now: an edition's own list goes stale when a page is read again (14 pages of
 * the Huser Paracelsus were). A book printed in English was transcribed, not
 * translated, so the model that read its pages counts too.
 */
export function pageModels(book: Pick<Book, 'language'>, pages: Pick<Page, 'translation' | 'ocr'>[]): string[] {
  return pageEngines(book, pages).models;
}

/**
 * A blank leaf's placeholder, written by the pipeline and not by a model: "[Blank page —
 * no translatable content]" with `source: 'system'`. Weber 1922 has 12, Leibniz 9.
 */
const isBlankStub = (p: Pick<Page, 'translation'>) =>
  (p.translation as { source?: string } | undefined)?.source === 'system' || /^\[blank page\b/i.test((getTranslationText(p) ?? '').trim());

/**
 * `pageModels`, and how many pages with text name no model at all: a page whose record
 * is silent is counted (`unrecorded`) and said, never dropped. Blank leaves and hand
 * work are neither.
 */
export function pageEngines(book: Pick<Book, 'language'>, pages: Pick<Page, 'translation' | 'ocr'>[]): { models: string[]; unrecorded: number; byPerson: number } {
  const english = isEnglishBook(book.language);
  const read = pages.filter(p => getTranslationText(p) && !isBlankStub(p));
  const models = read
    .flatMap(p => [p.translation?.model, english ? p.ocr?.model : null])
    .filter((m): m is string => !!m && !NOT_A_MODEL.test(m));
  const unrecorded = read.filter(p => !p.translation?.model).length;
  // Typed or corrected by a person, or taken from a published text, at either step (v3#2264):
  // the record must not say "with language models" of these.
  const byPerson = read.filter(p => [p.translation?.model, p.ocr?.model].some(m => !!m && NOT_A_MODEL.test(m))).length;
  return { models: [...new Set(models)], unrecorded, byPerson };
}
