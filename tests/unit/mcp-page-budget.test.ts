/**
 * One page pool per caller covers every MCP tool that returns page text
 * (api-budgets.md). Red team round 2 (v3 #1470): the review-shift tools walked
 * a book page by page, with both texts, outside that pool.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { BOOK_REF_MAX, PAGE_BUDGET_TOOLS, bookRefOfTool, pagesServedByTool } from '@/lib/mcp-page-budget';

describe('MCP page budget', () => {
  it('covers every text-bearing tool, the review shifts included', () => {
    for (const t of ['get_book_text', 'get_quote', 'get_quotes', 'start_review_shift', 'continue_review_shift']) {
      expect(PAGE_BUDGET_TOOLS.has(t)).toBe(true);
    }
  });

  it('a shift result with a page counts one page; a refusal or an end of run counts none', () => {
    expect(pagesServedByTool('continue_review_shift', { page: { id: 'p1', ocr: 'x', translation: 'y' } })).toBe(1);
    expect(pagesServedByTool('start_review_shift', { page: { id: 'p1' } })).toBe(1);
    expect(pagesServedByTool('continue_review_shift', { done: true })).toBe(0);
    expect(pagesServedByTool('continue_review_shift', { error: 'x', page: { id: 'p1' } })).toBe(0);
  });

  it('keeps the existing counts for the text tools', () => {
    expect(pagesServedByTool('get_quote', { quote: {} })).toBe(1);
    expect(pagesServedByTool('get_quotes', { quotes: [{ quote: {} }, { quote: null }] })).toBe(1);
    expect(pagesServedByTool('get_book_text', { pages_returned: 7 })).toBe(7);
  });

  it('the MCP route reads the list from this module, not a copy of its own', () => {
    const route = readFileSync('src/app/api/mcp/route.ts', 'utf8');
    expect(route).toContain("from '@/lib/mcp-page-budget'");
    expect(route).not.toMatch(/const PAGE_BUDGET_TOOLS\s*=/);
  });
});

describe('the book a connector call names (#2223)', () => {
  it('is kept for the three tools whose arguments name a book, as the caller wrote it', () => {
    expect(bookRefOfTool('get_book_text', { book_id: '6a2f1c9e8b7d4a3c2b1a0f9e' })).toBe('6a2f1c9e8b7d4a3c2b1a0f9e');
    expect(bookRefOfTool('get_quote', { book_id: ' atalanta-fugiens ', page: 12 })).toBe('atalanta-fugiens');
    expect(bookRefOfTool('get_quotes', { book_id: 'atalanta-fugiens', from: 1, to: 5 })).toBe('atalanta-fugiens');
  });

  it('is null for a tool that names no book, and for anything that is not a plausible reference', () => {
    expect(bookRefOfTool('start_review_shift', { book_id: 'x' })).toBeNull();
    expect(bookRefOfTool('search_library', { book_id: 'x' })).toBeNull();
    expect(bookRefOfTool('get_quote', {})).toBeNull();
    expect(bookRefOfTool('get_quote', { book_id: 42 })).toBeNull();
    expect(bookRefOfTool('get_quote', { book_id: '   ' })).toBeNull();
    expect(bookRefOfTool('get_quote', { book_id: 'x'.repeat(BOOK_REF_MAX + 1) })).toBeNull();
  });
});
