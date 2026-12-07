/**
 * v3 #1570 (Derek, 2026-12-02): four changes to the production pairs after #1549's judged round and #1548.
 *   1. haiku-read withdrawn from Latin and German print (worse in both tests), kept where it is untested;
 *   2. judge.weekly_cap 150, translation draws capped at weight 0.025;
 *   3. paired pages drawn from the BOOK's interior, not the frame's: a translation frame is often the book's first
 *      OCR'd chunk, whose own interior is title pages and dedications the judge cannot pair (17 of 88, 19%);
 *   4. the daily pairs-only judge round (hetzner-crontab).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../scripts/lib/model-limits.mjs', () => ({ claudeBlocked: () => null }));

import {
  loadPairsConfig, validatePairsConfig, challengerFor, cellWeight, drawPairPages, interiorIds, pairChunk, pairStampFor, pairWithdrawn,
} from '../../scripts/lib/production-pairs.mjs';
import { waitingPairPages } from '../../scripts/eval/paired-fifths-check.mjs';

// The config as of #1790 (2026-12-03), frozen: these tests pin mechanics on the Haiku and Sonnet challengers they were
// written for. #1792 retired both (tests/unit/production-pairs-challengers-1792.test.ts pins the committed config).
const committed = validatePairsConfig(JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/production-pairs-1790.json'), 'utf8')));
const pagesOf = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: `p${from + i}`, page_number: from + i }));

describe('the committed settings (#1570)', () => {
  it('Haiku reads no Latin or German print pairs, and keeps the cells where it is untested', () => {
    expect(challengerFor(committed, 'ocr', 'latin-blank/print')).toBeNull();
    expect(challengerFor(committed, 'ocr', 'german-blank/print')).toBeNull();
    for (const c of ['french-blank/print', 'italian-lite/print', 'spanish-lite/print', 'english-blank-pre1800/print']) expect(challengerFor(committed, 'ocr', c)?.id).toBe('haiku-read');
    const haiku = committed.challengers.find((c: { id: string }) => c.id === 'haiku-read');
    for (const k of ['latin-blank/print', 'german-blank/print']) expect(haiku.withdrawn_from[k]).toMatchObject({ on: '2026-12-02', issue: 1570 });
  });
  it('refuses a withdrawn cell put back into cells, and a withdrawal without its reason', () => {
    const put = (ch: (c: Record<string, unknown>) => Record<string, unknown>) => ({ ...committed, challengers: committed.challengers.map((c: Record<string, unknown>) => (c.id === 'haiku-read' ? ch(c) : c)) });
    expect(() => validatePairsConfig(put((c) => ({ ...c, cells: [...(c.cells as string[]), 'latin-blank/print'] })))).toThrow(/withdrawn/);
    expect(() => validatePairsConfig(put((c) => ({ ...c, withdrawn_from: { 'latin-blank/print': { on: '2026-12-02' } } })))).toThrow(/needs \{on, issue, why\}/);
  });
  it('judge cap 150; translation at most 0.025; OCR, share and the page counts unchanged', () => {
    expect(committed.judge.weekly_cap).toBe(150);
    expect(committed.weight.max_by_function).toEqual({ translation: 0.025 });
    expect(cellWeight(committed, 1, 'translation')).toBe(0.025);
    expect(cellWeight(committed, 0.5, 'translation')).toBeCloseTo(0.0125);
    expect(cellWeight(committed, 1, 'ocr')).toBe(0.05);
    expect(committed.weight.max).toBe(0.05);
    expect([committed.share, committed.min_pages, committed.max_pages]).toEqual([0.01, 2, 6]);
    expect(() => validatePairsConfig({ ...committed, weight: { ...committed.weight, max_by_function: { translation: 0.06 } } })).toThrow(/max_by_function/);
  });
});

describe('the draw is from the book interior (#1570)', () => {
  const book200 = interiorIds(pagesOf(1, 200), committed);   // pages 21..180
  it('a frame of front matter has no interior page; a later frame does', () => {
    expect(drawPairPages(pagesOf(1, 20), 7, committed, book200)).toEqual([]);
    // the frame's own interior (the old rule) would have drawn front matter
    expect(drawPairPages(pagesOf(1, 20), 7, committed).every((id: string) => Number(id.slice(1)) <= 20)).toBe(true);
    const later = drawPairPages(pagesOf(1, 40), 7, committed, book200);
    expect(later.length).toBe(2);
    for (const id of later) expect(Number(id.slice(1))).toBeGreaterThan(20);
  });

  /** books + pages store: the book has `n` pages; records the book writes. */
  function fakeDb(n: number) {
    const stored: Record<string, unknown> = {};
    const writes: unknown[] = [];
    let pageQueries = 0;
    return {
      writes, stored, get pageQueries() { return pageQueries; },
      collection: (name: string) => name === 'books' ? {
        findOne: async () => (Object.keys(stored).length ? { production_pairs: { ...stored } } : null),
        updateOne: async (_q: unknown, u: { $set: Record<string, unknown> }) => {
          writes.push(u);
          for (const [k, v] of Object.entries(u.$set)) stored[k.split('.')[1]] = v;
          return { modifiedCount: 1 };
        },
      } : { find: () => { pageQueries++; return { toArray: async () => pagesOf(1, n) }; } },
    };
  }

  it('a book whose first translation chunk is front matter draws when a later chunk is ready, and is not redrawn', async () => {
    const cfg = { ...committed, weight: { ...committed.weight, max: 1, max_by_function: {}, by_cell: {} } };   // every book drawn
    const db = fakeDb(184);   // interior: pages 19..166
    const book = { id: 'b1570front', language: 'Latin' };
    const call = (frame: { id: string; page_number: number }[], chunk: string[]) => pairChunk({
      db, cfg, fn: 'translation', book, ctx: { cell: 'latin-cli-agy4', live: 'latin-cli-agy4:agy', open: 1 }, chunkIds: chunk,
      root: '/repo', dir: fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'pp-1570-')), job: 't', apply: true, env: {},
      spawn: async () => 0, log: () => {}, pagesOf: async () => frame,
    });
    // chunk 1: only pages 1..12 are OCR'd (title, dedication, preface): nothing is stored, nothing paired
    const one = await call(pagesOf(1, 12), pagesOf(1, 12).map((p) => p.id));
    expect(one.paired).toEqual([]);
    expect(one.note).toMatch(/later chunk draws/);
    expect(db.writes).toHaveLength(0);
    // chunk 2: pages 13..60 are ready: the assignment is drawn from the book's interior pages among them
    const frame2 = pagesOf(13, 60);
    const two = await call(frame2, frame2.map((p) => p.id));
    expect(db.writes).toHaveLength(1);
    const a = db.stored.translation as { pages: string[]; drawn: boolean };
    expect(a.drawn).toBe(true);
    expect(a.pages.length).toBe(2);
    for (const id of a.pages) { expect(Number(id.slice(1))).toBeGreaterThanOrEqual(19); expect(Number(id.slice(1))).toBeLessThanOrEqual(60); }
    expect(two.paired.sort()).toEqual([...a.pages].sort());
    for (const id of a.pages) expect(pairStampFor(id, two.env)?.arm).toBe('live');
    // chunk 3: the stored pages stand; no redraw, no further page query
    const q = db.pageQueries;
    const frame3 = pagesOf(61, 184);
    await call(frame3, frame3.map((p) => p.id));
    expect(db.writes).toHaveLength(1);
    expect((db.stored.translation as { pages: string[] }).pages).toEqual(a.pages);
    expect(db.pageQueries).toBe(q);
  });

  it('a book the coin does not draw is stored at once and never asks for its page list', async () => {
    const cfg = { ...committed, weight: { ...committed.weight, max: 0, max_by_function: {}, by_cell: {} } };
    const db = fakeDb(184);
    const r = await pairChunk({
      db, cfg, fn: 'translation', book: { id: 'b1570undrawn' }, ctx: { cell: 'latin-cli-agy4', live: 'x', open: 1 }, chunkIds: ['p1'],
      root: '/repo', dir: '/tmp', job: 't', apply: true, env: {}, spawn: async () => 0, log: () => {}, pagesOf: async () => pagesOf(1, 12),
    });
    expect(r.paired).toEqual([]);
    expect((db.stored.translation as { drawn: boolean }).drawn).toBe(false);
    expect(db.pageQueries).toBe(0);
  });
});

describe('a withdrawn challenger is not judged (#1570)', () => {
  it('pairWithdrawn: Haiku assignments stored in Latin and German print before the withdrawal; not French print or Sonnet', () => {
    const at = (cell: string, id = 'haiku-read') => ({ cell, challenger: { id } });
    expect(pairWithdrawn(committed, at('latin-blank/print'))).toBe(true);
    expect(pairWithdrawn(committed, at('german-blank/print'))).toBe(true);
    expect(pairWithdrawn(committed, at('french-blank/print'))).toBe(false);
    expect(pairWithdrawn(committed, at('latin-cli-agy4', 'sonnet-translate'))).toBe(false);
    expect(pairWithdrawn(committed, null)).toBe(false);
  });
  it('the pairs-only round leaves those pages out of the waiting list, and says so', async () => {
    const exp = committed.experiment;
    const a = (cell: string) => ({ experiment: exp, drawn: true, pages: [`${cell}-p`], cell, challenger: { id: 'haiku-read', route: 'haiku-read' }, at: '2026-12-01T20:00:00Z' });
    const books = [{ id: 'bl', production_pairs: { ocr: a('latin-blank/print') } }, { id: 'bf', production_pairs: { ocr: a('french-blank/print') } }];
    const rows = ['latin-blank/print-p', 'french-blank/print-p'].map((id) => ({ id, ocr: { engine: { run: { experiment: { id: exp, arm: 'live', page_id: id } } } } }));
    const db = { collection: (name: string) => ({ find: () => ({ toArray: async () => (name === 'books' ? books : rows) }), distinct: async () => [] }) };
    const w = await waitingPairPages(db, committed, { reads: async (_b: string, _f: string, ids: string[]) => ids.map((page_id) => ({ page_id })) });
    expect(w.pages.map((p: { page_id: string }) => p.page_id)).toEqual(['french-blank/print-p']);
    expect(w.skipped).toEqual({ 'ocr: challenger withdrawn from the cell': 1 });
  });
});
