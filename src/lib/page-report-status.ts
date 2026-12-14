/**
 * PRIOR ART: src/lib/scan-gaps.ts and src/lib/book-warnings.ts give the reader one line per page from a stored row
 * (the same one-query-per-book shape, used here); neither knows about reader reports. src/lib/page-report.ts parses
 * the report a reader sends; nothing turned its outcome back into something the reader can see.
 *
 * What became of a reader's report on a page (v3#2307). Most page reports are anonymous, so the page itself is
 * the only place a reader can learn that a report was checked, agreed with, or fixed. The line is built from
 * structured state only: never the reader's words, a name, or the team's internal notes.
 *
 * Inputs, per page, from the NEWEST human page report:
 *  - `page_outcome` on the feedback row (set from /admin/feedback, PATCH /api/feedback/[id] or
 *    scripts/analytics/feedback-triage.mjs --outcome): confirmed | fixed | no_problem_found;
 *  - `addressed` / `addressed_at` (closed with no outcome recorded);
 *  - the page's own `ocr.updated_at` / `translation.updated_at`: text revised after the report is said to have been
 *    REVISED, not corrected, because a lane writing a first translation also moves those dates. Only a person
 *    marking the row `fixed` makes the line say "corrected".
 */
import type { Db } from 'mongodb';

export const PAGE_OUTCOMES = ['confirmed', 'fixed', 'no_problem_found'] as const;
export type PageOutcome = (typeof PAGE_OUTCOMES)[number];

export function isPageOutcome(v: unknown): v is PageOutcome {
  return typeof v === 'string' && (PAGE_OUTCOMES as readonly string[]).includes(v);
}

/** What the reader is told. `since` dates are ISO strings so the map crosses the server/client boundary. */
export type PageReportState =
  | { state: 'open' }
  | { state: 'confirmed' }
  | { state: 'fixed'; at: string }
  | { state: 'revised'; at: string }
  | { state: 'no_problem_found'; at: string }
  | { state: 'looked_into'; at: string };

export type PageReportStatus = { reported_at: string } & PageReportState;

/** page id → the status of the newest report on that page. */
export type PageReportStatuses = Record<string, PageReportStatus>;

export const NO_PAGE_REPORTS: PageReportStatuses = {};

interface ReportRow {
  created_at?: Date | string;
  addressed?: boolean;
  addressed_at?: Date | string | null;
  page_outcome?: unknown;
  page_outcome_at?: Date | string | null;
}

const iso = (d: Date | string | null | undefined): string | null => {
  if (!d) return null;
  const t = new Date(d);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
};

/**
 * The status of one report, given when the page's text last changed. Pure: the admin view uses it to show
 * the exact sentence readers see.
 */
export function pageReportState(row: ReportRow, textRevisedAt?: Date | string | null): PageReportState {
  const reported = iso(row.created_at);
  const revised = iso(textRevisedAt);
  const revisedSince = reported && revised && revised > reported ? revised : null;
  const outcomeAt = iso(row.page_outcome_at) || iso(row.addressed_at) || iso(row.created_at) || new Date(0).toISOString();

  if (row.page_outcome === 'no_problem_found') return { state: 'no_problem_found', at: outcomeAt };
  if (row.page_outcome === 'fixed') return { state: 'fixed', at: revisedSince || outcomeAt };
  // Agreed with, or never marked: say only that the text changed since.
  if (revisedSince) return { state: 'revised', at: revisedSince };
  if (row.page_outcome === 'confirmed') return { state: 'confirmed' };
  if (row.addressed) return { state: 'looked_into', at: outcomeAt };
  return { state: 'open' };
}

/** One indexed read of the book's reports and one of their pages; never throws. Most books have no rows. */
export async function getPageReportStatuses(db: Db, bookId: string): Promise<PageReportStatuses> {
  try {
    const rows = await db.collection('feedback')
      .find(
        { 'page_report.book_id': bookId, 'page_report.page_id': { $type: 'string' }, channel: { $ne: 'mcp' } },
        { projection: { _id: 0, 'page_report.page_id': 1, created_at: 1, addressed: 1, addressed_at: 1, page_outcome: 1, page_outcome_at: 1 } },
      )
      .sort({ created_at: -1 })
      .maxTimeMS(3000)
      .toArray();
    if (!rows.length) return NO_PAGE_REPORTS;

    const newest = new Map<string, ReportRow>();
    for (const r of rows) {
      const pageId = (r as { page_report?: { page_id?: string } }).page_report?.page_id;
      if (pageId && !newest.has(pageId) && iso(r.created_at)) newest.set(pageId, r as ReportRow);
    }

    const pages = await db.collection('pages')
      .find({ id: { $in: [...newest.keys()] } }, { projection: { _id: 0, id: 1, 'ocr.updated_at': 1, 'translation.updated_at': 1 } })
      .maxTimeMS(3000)
      .toArray();
    const revisedAt = new Map<string, string | null>();
    for (const p of pages as unknown as { id: string; ocr?: { updated_at?: Date }; translation?: { updated_at?: Date } }[]) {
      const times = [iso(p.ocr?.updated_at), iso(p.translation?.updated_at)].filter((t): t is string => !!t).sort();
      revisedAt.set(p.id, times.at(-1) ?? null);
    }

    const out: PageReportStatuses = {};
    for (const [pageId, row] of newest) {
      out[pageId] = { reported_at: iso(row.created_at)!, ...pageReportState(row, revisedAt.get(pageId)) };
    }
    return out;
  } catch (err) {
    console.error(`[page-report-status] could not read reports for ${bookId}:`, (err as Error).message);
    return NO_PAGE_REPORTS;
  }
}
