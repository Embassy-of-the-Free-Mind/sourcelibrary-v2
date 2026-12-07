/**
 * "How many pages or leaves does this frame show?" — one agy question about one scanned image, on the subscription.
 *
 * PRIOR ART: scripts/audit/spread-confirm.mjs — the census that wrote this prompt (#7605 step 3) and its positive
 * control (3 archived spreads must come back 2, 3 live leaves 1); it moves here unchanged so the census and the
 * pipeline ask the same question. scripts/lib/agy-cli.mjs gatedImageCall() — the call itself (gated workspace, plan
 * mode); nothing here is a new client. Phase 1.25's old confirm (pipeline-orchestrator.mjs) asked gemini-3.1-flash-lite
 * on the paid API "spread or single wide page?", so at a $0 dial every wide book waited unchecked (#1078).
 *
 * Measured: scripts/eval/experiments/2026-10-28-split-cuts-agy-flash-low-5771.md — gemini-3.8-flash-low through agy
 * called 33/33 spreads two pages, 80/80 pecha frames the right leaf count, 9/10 single pages single (the tenth had a
 * strip of the facing page). The prompt counts leaves in either direction, because a first version called two stacked
 * palm leaves "1".
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { gatedImageCall, firstJson, CLI } from './agy-cli.mjs';
import { AGY_BULK_MODEL } from './agy-bulk-model.mjs';

/** Where agy is installed on the boxes, which cron's default PATH (/usr/bin:/bin) does not hold. */
const AGY_DIRS = ['/usr/local/bin', '/root/.local/bin'];
/**
 * Is the agy CLI reachable from this process? If it sits in a standard install dir that PATH lacks (a cron job), that
 * dir is added to PATH. Returns the path found, or null: the caller then does not ask (and says so).
 */
export function ensureAgyOnPath(env = process.env) {
  const dirs = String(env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) if (fs.existsSync(path.join(d, CLI))) return path.join(d, CLI);
  for (const d of AGY_DIRS) {
    if (fs.existsSync(path.join(d, CLI))) { env.PATH = [...dirs, d].join(path.delimiter); return path.join(d, CLI); }
  }
  return null;
}

export const LEAF_COUNT_MODEL = AGY_BULK_MODEL;

export const LEAF_COUNT_PROMPT = (f) => `Look at this scanned image from a book or manuscript: @./${f}
How many separate pages or leaves does it show? An open book photographed flat shows TWO facing pages side by side, joined at the binding. A frame can also hold several loose leaves (palm leaves, pothi folios) laid side by side or stacked one above another: count each. A single page, a cover, a plate or a fold-out counts as ONE, even if it is wide, has two columns, or has a thin strip of the facing page or the scanner bed at one edge.

Do not use any tool other than viewing the attached image. Reply with exactly one line of JSON and nothing else:
{"pages": the number of separate pages or leaves, "layout": "single", "side-by-side" or "stacked"}`;

/** Parse the reply: { pages: 1..8, layout } or null. */
export function parseLeafCount(text) {
  const j = firstJson(text);
  if (!j || !Number.isInteger(j.pages) || j.pages < 1 || j.pages > 8) return null;
  return { pages: j.pages, layout: String(j.layout || '') };
}

/**
 * What a split check does with an answer:
 *   'single'  one page (a wide plate, a fold-out, a pothi folio): no split
 *   'spread'  two pages side by side: the two-leaf splitter's case (needs_splitting)
 *   'multi'   three or more leaves, or leaves stacked: not the two-leaf splitter's; a human or split-pecha decides
 */
export function leafVerdict(a) {
  if (!a) return null;
  if (a.pages === 1) return 'single';
  if (a.pages === 2 && !/stack/i.test(a.layout)) return 'spread';
  return 'multi';
}

/**
 * Ask agy about one image buffer. Returns { pages, layout, verdict, cls, err, secs }:
 *   cls set (quota, timeout, exit_N, empty …) = agy did not answer; the caller decides whether to stop asking.
 *   cls null and verdict null = it answered, but not in the asked shape.
 * `call` is injectable for tests.
 */
export async function askLeafCount(buf, { call = gatedImageCall, tmp, model = LEAF_COUNT_MODEL } = {}) {
  const small = await sharp(buf).resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
  const r = await call(LEAF_COUNT_PROMPT, small, { model, ...(tmp ? { tmp } : {}) });
  if (r.cls) return { pages: null, layout: null, verdict: null, cls: r.cls, err: String(r.err || '').slice(-160), secs: r.secs ?? null };
  const a = parseLeafCount(r.text);
  return { pages: a?.pages ?? null, layout: a?.layout ?? null, verdict: leafVerdict(a), cls: null, err: a ? null : `unparsed: ${String(r.text || '').slice(0, 80)}`, secs: r.secs ?? null };
}
