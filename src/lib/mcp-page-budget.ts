/**
 * Which MCP tools draw on the caller's daily page budget, and how many pages
 * of text one result served.
 *
 * PRIOR ART: src/app/api/mcp/route.ts held both inline until 2026-12-01; moved
 * here unchanged (plus the review-shift tools) so a test can pin the list.
 * src/lib/api-budget.ts is the budget itself (pickLimit, checkPageBudget); it
 * knows nothing about tool names.
 *
 * One pool per caller covers every text door (api-budgets.md). The review-shift
 * tools were outside it (red team round 2, v3 #1470): /api/review/book-run
 * refuses an anonymous walk, but trusts our own MCP server, so through MCP an
 * anonymous caller could walk any book page by page with both texts, bounded
 * only by the hourly request limit. A volunteer's shift is ten pages; the
 * anonymous pool is 500 a day.
 */
export const PAGE_BUDGET_TOOLS = new Set([
  'get_book_text',
  'get_quote',
  'get_quotes',
  'start_review_shift',
  'continue_review_shift',
]);

export function pagesServedByTool(name: string, result: unknown): number {
  const r = result as Record<string, unknown> | null;
  if (!r || typeof r !== 'object' || r.error) return 0;
  if (name === 'get_quote') return r.quote ? 1 : 0;
  if (name === 'get_quotes') {
    const quotes = r.quotes as Array<Record<string, unknown>> | undefined;
    return Array.isArray(quotes) ? quotes.filter((q) => q && q.quote).length : 0;
  }
  if (name === 'get_book_text') {
    const n = Number(r.pages_returned);
    if (Number.isFinite(n) && n > 0) return n;
    const pages = r.pages as unknown[] | undefined;
    return Array.isArray(pages) ? pages.length : 0;
  }
  // A shift serves one page per call, with its transcription and translation.
  if (name === 'start_review_shift' || name === 'continue_review_shift') {
    return r.page && typeof r.page === 'object' ? 1 : 0;
  }
  return 0;
}

/**
 * The most pages one call of a PAGE_BUDGET_TOOLS tool can serve, read from its
 * arguments: what the MCP route reserves before running it (#855). It is
 * settled afterwards to pagesServedByTool, so asking too much only holds pages
 * for the length of the call. get_book_text is not here: /text reserves for it,
 * because only /text knows the span a chapter covers.
 */
export const GET_QUOTES_MAX_PAGES = 25;

/** Longest book reference a usage row keeps. An id is 24 or 36 characters; the longest slug is 102 (measured 2026-12-13). */
export const BOOK_REF_MAX = 200;

/**
 * The book a PAGE_BUDGET_TOOLS call names, as the caller wrote it (an id or a
 * slug), for the call's api_usage row (#2223). The connector's rows all carry
 * the path /api/mcp, so without this a key's connector reading could be counted
 * in pages but never in books. The review-shift tools name no book in their
 * arguments (the shift picks it), so they return null.
 */
export function bookRefOfTool(name: string, args: Record<string, unknown>): string | null {
  if (name !== 'get_book_text' && name !== 'get_quote' && name !== 'get_quotes') return null;
  const ref = typeof args.book_id === 'string' ? args.book_id.trim() : '';
  return ref && ref.length <= BOOK_REF_MAX ? ref : null;
}

export function pagesWantedByTool(name: string, args: Record<string, unknown>): number {
  if (name === 'get_quotes') {
    if (Array.isArray(args.pages)) {
      const unique = new Set((args.pages as unknown[]).map(Number).filter((n) => Number.isFinite(n)));
      return Math.min(GET_QUOTES_MAX_PAGES, unique.size);
    }
    const from = Number(args.from);
    const to = Number(args.to);
    if (Number.isFinite(from) && Number.isFinite(to) && to >= from) {
      return Math.min(GET_QUOTES_MAX_PAGES, to - from + 1);
    }
    return 0;
  }
  // get_quote and the review shifts serve one page a call.
  return 1;
}
