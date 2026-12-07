/**
 * scripts/eval/paired-fifths-check.mjs --pairs-only (v3 #1549): the production pairs judged in a round of their own.
 * Which pages wait for a verdict, and the facing-page pair each is judged in.
 */
import { describe, it, expect } from 'vitest';
import { pairsAround, waitingPairPages } from '../../scripts/eval/paired-fifths-check.mjs';
import { partnerIndex } from '../../scripts/lib/paired-fifths.mjs';

const pages = (n: number, ineligible: number[] = []) => Array.from({ length: n }, (_, i) => ({ page_number: i + 1, eligible: !ineligible.includes(i + 1) }));

describe('pairsAround', () => {
  it('pairs each paired page with the next page, else the previous, as the draw does', () => {
    expect(pairsAround(pages(10), [4], partnerIndex)).toEqual([{ anchor: 4, partner: 5, first: 4, second: 5, prefer: 'production-pair' }]);
    expect(pairsAround(pages(10), [10], partnerIndex)).toEqual([{ anchor: 10, partner: 9, first: 9, second: 10, prefer: 'production-pair' }]);
    expect(pairsAround(pages(10, [5]), [4], partnerIndex)[0]).toMatchObject({ first: 3, second: 4 });
  });
  it('judges two adjacent paired pages in one pair, and never reuses a page', () => {
    expect(pairsAround(pages(10), [5, 4], partnerIndex)).toEqual([{ anchor: 4, partner: 5, first: 4, second: 5, prefer: 'production-pair' }]);
    const out = pairsAround(pages(10), [4, 6], partnerIndex);
    expect(out.map((p) => [p.first, p.second])).toEqual([[4, 5], [6, 7]]);
  });
  it('leaves out an ineligible page, an unknown page and a page with no free partner', () => {
    expect(pairsAround(pages(10, [4]), [4], partnerIndex)).toEqual([]);
    expect(pairsAround(pages(10), [42], partnerIndex)).toEqual([]);
    expect(pairsAround(pages(3, [1, 3]), [2], partnerIndex)).toEqual([]);
  });
});

describe('waitingPairPages', () => {
  const exp = 'pp-test';
  const cfg = { experiment: exp };
  const a = (pages: string[], drawn = true) => ({ experiment: exp, drawn, pages, cell: 'latin-cli-agy4', challenger: { route: 'sonnet-translate@1' }, at: '2026-12-01T20:00:00Z' });
  const stamp = (id: string, arm = 'live', page_id = id) => ({ id, translation: { engine: { run: { experiment: { id: exp, arm, page_id } } } } });
  const db = (books: unknown[], pagesRows: unknown[], judgedIds: string[]) => ({
    collection: (name: string) => ({
      find: () => ({ toArray: async () => (name === 'books' ? books : pagesRows) }),
      distinct: async () => judgedIds,
    }),
  });
  it('keeps a live-stamped page with a kept challenger read and no verdict; says why each other page is left out', async () => {
    const books = [{ id: 'b1', production_pairs: { translation: a(['p1', 'p2', 'p3', 'p4', 'p5']) } }, { id: 'b2', production_pairs: { translation: a(['q1'], false) } }];
    const rows = [stamp('p1'), stamp('p2'), stamp('p3', 'challenger'), stamp('p4'), stamp('p5', 'live', 'other')];
    const reads = async (_b: string, _fn: string, ids: string[]) => ids.filter((id) => id !== 'p2').map((page_id) => ({ page_id }));
    const w = await waitingPairPages(db(books, rows, ['p4']), cfg, { reads });
    expect(w.pages).toEqual([{ book_id: 'b1', fn: 'translation', page_id: 'p1', cell: 'latin-cli-agy4', challenger: 'sonnet-translate@1', at: '2026-12-01T20:00:00Z' }]);
    expect(w.skipped).toEqual({ judged: 1, 'translation: no challenger read': 1, 'translation: served text is not the live arm': 2 });
  });
});
