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
