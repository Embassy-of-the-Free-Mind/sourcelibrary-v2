/**
 * Pages of a book that readers look for or that are quoted: the evidence the front page reads to show
 * those passages first (#1187), and the store #1158's highlight-page list is built from
 * (scripts/seo/build-highlight-page-list.mjs -> src/lib/highlight-pages.ts).
 *
 * PRIOR ART: src/lib/book-opening-passage.ts chooses passages by position only, and stays the one place
 * that decides what may be shown; this module only says which pages come first. src/lib/shortlink-visit-log.ts
 * and src/lib/mcp-usage.ts write two of the logs the evidence is measured from, and keep no per-page tally.
 * scripts/maintenance/build-book-highlights.mjs writes the store; nothing else does.
 *
 * THE STORE. Mongo `book_highlights`, one document per (book_id, page_id), never a field on books or
 * pages (field-sprawl.md):
 *   { book_id, page_id, page_number, evidence: [{ type, source, date, visitors?, days?, calls?, quote?,
 *     quote_source?, our_text?, confirmed? }], created_at, updated_at, updated_by }
 * `type` is one of EVIDENCE_ORDER, strongest first, in #1158's order. `source` is the URL or the query the
 * evidence was read from; `date` the day it was measured. A wikiquote entry counts only with
 * `confirmed: { by, at, method: 'by eye' }`: someone read the page image and saw the passage printed there.
 * A model's opinion of "the most quotable page" is not evidence and has no type in EVIDENCE_ORDER.
 *
 * MODEL PICKS (#1196). The same documents may carry `model_pick` entries: a model (agy, or Claude Sonnet since
 * #1949, both on subscriptions) read the book's numbered candidate passages (bookCandidatePassages) and named the best
 * three BY NUMBER; it wrote no text. Each entry: { type: 'model_pick', source, date, model, rank (1 best),
 * block (the English prose block the passage starts at), hash (passageTextHash of the passage it saw),
 * candidates (how many the book had), shown (how many the model read), run, prompt }. They are written by
 * scripts/maintenance/model-pick-passages.mts only, after a blind test (#1228, prompt v2) found picks preferred
 * to the positional opening on 86% of the books where they differ; prompt v3 (#1949, a search criterion) then
 * beat v2 on the search question 19 of 24 without losing the open question beyond noise. A pick is never usable evidence (usableEvidence refuses its type), never labelled
 * as famous or quoted, and never opens a page past the free sample: the card shows it after every
 * evidenced passage and before position, only while the stored text still hashes the same.
 *
 * The book page reads the store with one indexed read (`{ book_id }`), at most MAX_READ documents.
 * A page listed here is still quoted only under every rule of book-opening-passage.ts (free sample,
 * listed page, no warning, whole paragraphs, the original under the English).
 */
import type { Db } from 'mongodb';

export const BOOK_HIGHLIGHTS_COLLECTION = 'book_highlights';

export type HighlightEvidenceType = 'search_landing' | 'article' | 'shortlink' | 'get_quote' | 'wikiquote';
/** Not evidence (see the file comment): a model's pick among the book's candidates. */
export const MODEL_PICK_TYPE = 'model_pick';

export interface ModelPickEntry {
  type: typeof MODEL_PICK_TYPE;
  source: string;
  date: string;
  model: string;
  rank: number;
  block: number;
  hash: string;
  candidates: number;
  shown: number;
  run: string;
  /** The pick prompt's version (scripts/lib/model-pick-passages.ts PICK_CRITERION): the one the passing test ran. */
  prompt?: string;
}

/** What the card needs of a pick: where it is and the text it was made on. */
export interface ModelPickRef { pageNumber: number; block: number; hash: string; rank: number }

/** Strongest first: readers arrive there from search; we already quote it; it holds a famous line (#1158). */
export const EVIDENCE_ORDER: readonly HighlightEvidenceType[] = ['search_landing', 'article', 'shortlink', 'get_quote', 'wikiquote'];

export interface HighlightEvidence {
  type: HighlightEvidenceType;
  source: string;
  date: string;
  visitors?: number;
  days?: number;
  calls?: number;
  /** Wikiquote: the quotation as Wikiquote prints it, and where it says it is from. */
  quote?: string;
  quote_source?: string | null;
  confirmed?: { by: string; at: string; method: string; seen?: string | null } | null;
}

export interface BookHighlight {
  book_id: string;
  page_id: string;
  page_number: number;
  evidence: (HighlightEvidence | ModelPickEntry)[];
}

/** The evidence the front page may act on: a known type, and a Wikiquote match only once seen on the image. */
export function usableEvidence(e: HighlightEvidence | ModelPickEntry | null | undefined): e is HighlightEvidence {
  if (!e || !EVIDENCE_ORDER.includes(e.type as HighlightEvidenceType)) return false;
  if (e.type === 'wikiquote') return e.confirmed?.method === 'by eye' && !!e.confirmed.by;
  return true;
}

/** The strongest usable evidence for a page, or null. */
export function strongestEvidence(h: { evidence: readonly (HighlightEvidence | ModelPickEntry)[] }): HighlightEvidence | null {
  let best: HighlightEvidence | null = null;
  for (const e of h.evidence ?? []) {
    if (!usableEvidence(e)) continue;
    if (!best || EVIDENCE_ORDER.indexOf(e.type) < EVIDENCE_ORDER.indexOf(best.type)
      || (e.type === best.type && (e.visitors ?? 0) > (best.visitors ?? 0))) best = e;
  }
  return best;
}

/** One entry per page number, strongest evidence first, then most visitors, then page order. */
export function rankHighlights(list: readonly BookHighlight[]): { pageNumber: number; evidence: HighlightEvidence }[] {
  const byPage = new Map<number, HighlightEvidence>();
  for (const h of list) {
    if (!h || typeof h.page_number !== 'number' || h.page_number < 1) continue;
    const e = strongestEvidence(h);
    if (!e) continue;
    const prev = byPage.get(h.page_number);
    if (!prev || strongestEvidence({ evidence: [prev, e] }) === e) byPage.set(h.page_number, e);
  }
  return [...byPage.entries()]
    .map(([pageNumber, evidence]) => ({ pageNumber, evidence }))
    .sort((a, b) => EVIDENCE_ORDER.indexOf(a.evidence.type) - EVIDENCE_ORDER.indexOf(b.evidence.type)
      || (b.evidence.visitors ?? 0) - (a.evidence.visitors ?? 0)
      || a.pageNumber - b.pageNumber);
}

/** The book's model picks, best first, one per page (the best rank on it). Entries missing a field are dropped. */
export function rankModelPicks(list: readonly BookHighlight[]): ModelPickRef[] {
  const byPage = new Map<number, ModelPickRef>();
  for (const h of list) {
    if (!h || typeof h.page_number !== 'number' || h.page_number < 1) continue;
    for (const e of h.evidence ?? []) {
      if (e?.type !== MODEL_PICK_TYPE) continue;
      const m = e as ModelPickEntry;
      if (!Number.isInteger(m.block) || m.block < 0 || typeof m.hash !== 'string' || !Number.isInteger(m.rank)) continue;
      const prev = byPage.get(h.page_number);
      if (!prev || m.rank < prev.rank) byPage.set(h.page_number, { pageNumber: h.page_number, block: m.block, hash: m.hash, rank: m.rank });
    }
  }
  return [...byPage.values()].sort((a, b) => a.rank - b.rank || a.pageNumber - b.pageNumber);
}

/** Documents read for one book, at most. */
const MAX_READ = 30;

/** The book's highlight documents. One indexed read; throws on a failed read (the caller decides). */
export async function loadBookHighlights(db: Db, bookId: string): Promise<BookHighlight[]> {
  const docs = await db.collection(BOOK_HIGHLIGHTS_COLLECTION)
    .find({ book_id: bookId }, { projection: { _id: 0, book_id: 1, page_id: 1, page_number: 1, evidence: 1 } })
    .limit(MAX_READ)
    .maxTimeMS(2000)
    .toArray();
  return docs as unknown as BookHighlight[];
}
