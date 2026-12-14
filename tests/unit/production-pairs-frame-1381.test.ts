/**
 * v3 #1381, 2026-12-01: OCR production pairs never got a live stamp. The first-read lane called pairChunk without a
 * read frame, so the pairs were drawn from the whole book, mostly pages that already had text, and the lane then read
 * only the unread ones: 74 of 76 paired pages were read by neither arm. The pairs must be drawn from the pages the lane
 * will read, and each of them must get both arms' stamps.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';

// The challenger's login check reads this box's Claude limits; keep the test off the box state.
vi.mock('../../scripts/lib/model-limits.mjs', () => ({ claudeBlocked: () => null }));

import { loadPairsConfig, pairChunk, pairStampFor } from '../../scripts/lib/production-pairs.mjs';
import { loadEngines } from '../../scripts/lib/engines.mjs';

const committed = loadPairsConfig();
// Every book drawn (weight 1, OCR uncapped), so the test is about the frame, not the coin.
const cfg = { ...committed, enabled: true, weight: { ...committed.weight, max: 1, max_by_function: {}, by_cell: {} } };
// The cell's challenger is agy (agy-h4-low-read); these tests are about the frame, so they run with agy available. The
// with agy unavailable pairChunk reads no challenger: the last test pins that, on a fixture.
// Both states are fixtures, so turning agy back on in the committed file turns no test here red (#2182).
const agyAs = (status: string) => { const t = loadEngines(); t.engines = t.engines.map((e: { id: string; status: string }) => (e.id === 'agy' ? { ...e, status, since: '2026-12-05', issue: 182, review_by: '2026-12-18' } : e)); return t; };
const ENGINES_AGY_ON = agyAs('available');
const ENGINES_AGY_OFF = agyAs('unavailable');
const CELL = 'french-blank/print';   // an OCR cell Haiku is still admitted to (#1570 withdrew it from Latin and German print)
const pagesOf = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: `p${from + i}`, page_number: from + i }));

/** A books + pages store: pages 1..read have text, the rest none. Records the book writes. */
function fakeDb(n: number) {
  const stored: Record<string, unknown> = {};
  const writes: unknown[] = [];
  const all = pagesOf(1, n);
  return {
    writes, stored,
    collection: (name: string) => name === 'books' ? {
      findOne: async () => (Object.keys(stored).length ? { production_pairs: { ...stored } } : null),
      updateOne: async (_q: unknown, u: { $set: Record<string, unknown> }) => {
        writes.push(u);
        for (const [k, v] of Object.entries(u.$set)) stored[k.split('.')[1]] = v;
        return { modifiedCount: 1 };
      },
    } : { find: () => ({ toArray: async () => all }) },
  };
}

/** The lane, in small: chunks of the unread pages; the challenger's env and the live apply's env per page. */
async function runLane({ db, frame, chunk, withFrame, engines = ENGINES_AGY_ON }: { db: ReturnType<typeof fakeDb>; frame: { id: string; page_number: number }[]; chunk: number; withFrame: boolean; engines?: unknown }) {
  const challenger = new Set<string>(), live = new Set<string>();
  const book = { id: 'b1381frame', language: 'Latin' };
  for (let i = 0; i < frame.length; i += chunk) {
    const take = frame.slice(i, i + chunk).map((p) => p.id);
    const r = await pairChunk({
      db, cfg, fn: 'ocr', book, ctx: { cell: CELL, live: 'agy-flash-low-written', open: 1 }, chunkIds: take,
      root: '/repo', dir: fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'pp-1381-')), job: 't', apply: true, env: {},
      spawn: async (_argv: string[], env: Record<string, string>) => { for (const id of take) if (pairStampFor(id, env)?.arm === 'challenger') challenger.add(id); return 0; },
      log: () => {},
      engines,
      ...(withFrame ? { pagesOf: async () => frame } : {}),
    });
    for (const id of take) if (pairStampFor(id, r.env)?.arm === 'live') live.add(id);
  }
  const a = db.stored.ocr as { pages: string[]; drawn: boolean } | undefined;
  return { a, challenger, live };
}

describe('OCR pairs are drawn from the pages the lane reads (#1381)', () => {
  it('a mostly-read book: every paired page is unread and gets both a challenger and a live stamp', async () => {
    const db = fakeDb(200);
    const frame = pagesOf(161, 180);   // the lane reads 20 pages, all inside the book's interior (21..180, #1570)
    const { a, challenger, live } = await runLane({ db, frame, chunk: 6, withFrame: true });
    expect(a?.drawn).toBe(true);
    expect(a!.pages.length).toBeGreaterThan(0);
    const unread = new Set(frame.map((p) => p.id));
    for (const id of a!.pages) {
      expect(unread.has(id)).toBe(true);
      expect(challenger.has(id)).toBe(true);
      expect(live.has(id)).toBe(true);
    }
  });

  it('a book with one unread page left pairs that page', async () => {
    const db = fakeDb(60);
    const frame = pagesOf(48, 48);
    const { a, challenger, live } = await runLane({ db, frame, chunk: 6, withFrame: true });
    expect(a!.pages).toEqual(['p48']);
    expect([...challenger]).toEqual(['p48']);
    expect([...live]).toEqual(['p48']);
  });

  it('#2182: with agy unavailable in infrastructure/engines.json (the committed file) no challenger is read and no page is stamped', async () => {
    const db = fakeDb(60);
    const { challenger, live } = await runLane({ db, frame: pagesOf(48, 48), chunk: 6, withFrame: true, engines: ENGINES_AGY_OFF });
    expect([...challenger]).toEqual([]);
    expect([...live]).toEqual([]);
  });

  it('the draw is seeded: the same frame gives the same pages', async () => {
    const frame = pagesOf(101, 400);
    const one = await runLane({ db: fakeDb(400), frame, chunk: 50, withFrame: true });
    const two = await runLane({ db: fakeDb(400), frame, chunk: 50, withFrame: true });
    expect(one.a!.pages).toEqual(two.a!.pages);
    expect(one.a!.pages.length).toBe(3);   // 1% of 300, at least 2
  });

  it('without a read frame nothing is assigned (the whole-book draw paired pages neither arm read)', async () => {
    const db = fakeDb(200);
    const { a, challenger, live } = await runLane({ db, frame: pagesOf(161, 180), chunk: 6, withFrame: false });
    expect(a).toBeUndefined();
    expect(db.writes).toHaveLength(0);
    expect(challenger.size + live.size).toBe(0);
  });

  it('the first-read lane hands pairChunk its unread pages', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../scripts/batch/cli-ocr-lane.mjs'), 'utf8');
    const call = src.match(/pairChunk\(\{ db, fn: 'ocr'[^\n]*/)?.[0] ?? '';
    expect(call).toMatch(/pagesOf: async \(\) => c\.open/);
  });
});
