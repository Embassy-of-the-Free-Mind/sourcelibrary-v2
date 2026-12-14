// PRIOR ART: scripts/eval/capacity-1380/draw.mjs (its refOf() and ocr-set.json shape) and score-ocr.mjs (prep/cerOf, the
// benchmark-score normalisation); scripts/eval/route-judge-6740/judge.mjs (packet/key/judge: reused unchanged). This file
// only reads the sealed frame of #264 and names its working rows; it never opens a reserve row.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const TS = path.join(ROOT, 'scripts/eval/dataset/test-set-264');
export const ENGINES = { lite: 'gemini-3.1-flash-lite', haiku: 'haiku', sonnet: 'sonnet' };
export const DECISION_MIN_WAITING = 100000;
const readJsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

/** Working rows only: a reserve row is dropped here, before anything else can see it. */
export function loadFrame() {
  const all = readJsonl(path.join(TS, 'frame.jsonl'));
  const inv = JSON.parse(fs.readFileSync(path.join(TS, 'inventory.json'), 'utf8'));
  const waiting = Object.fromEntries(inv.cells.map((c) => [c.cell, c.pages_waiting]));
  const cov = new Map(readJsonl(path.join(TS, 'refs/coverage.jsonl')).map((r) => [r.row, r.outcome]));
  const refFiles = new Set(fs.readdirSync(path.join(TS, 'refs')).filter((f) => f.endsWith('.txt') && !f.endsWith('.raw.txt')).map((f) => f.slice(0, -4)));
  const refOf = (r) => {
    if (refFiles.has(r.row)) return `scripts/eval/dataset/test-set-264/refs/${r.row}.txt`;
    const slug = (r.truth_available || []).find((t) => t.kind === 'reference' && t.slug)?.slug;
    const p = slug && path.join(ROOT, 'scripts/eval/benchmark/refs', `${slug}.txt`);
    return p && fs.existsSync(p) ? path.relative(ROOT, p) : null;
  };
  const rows = all.filter((r) => !r.reserve).map((r) => ({
    row: r.row, origin: r.origin, frame_cell: r.frame_cell, router_cell: r.router_cell, book_id: r.book_id, page_id: r.page_id, page_number: r.page_number,
    language: r.catalogue?.language ?? null, kind: r.observed?.kind === 'manuscript' ? 'manuscript' : 'print', script: r.observed?.script ?? null,
    draw_rank: r.draw_rank, image_sha256: r.image?.sha256 ?? null, stored_engine: r.stored_text?.engine_bucket ?? null,
    stored_model: r.stored_text?.model ?? null, prior_text: !!r.prior_text, verdict_anchor: r.checks?.length ? r.checks : null,
    ref: (r.origin === 'reference' || cov.get(r.row) === 'accepted') ? refOf(r) : null,
    pages_waiting: waiting[r.frame_cell] ?? null,
  }));
  return { rows, waiting };
}
export const decisionCells = (waiting) => Object.entries(waiting).filter(([, n]) => n >= DECISION_MIN_WAITING).map(([c]) => c);
