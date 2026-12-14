#!/usr/bin/env node
// PRIOR ART: scripts/eval/capacity-1380/draw.mjs (writes ocr-set.json + ocr-page-ids.json for the readers). Selects the working rows
// of each step of #1961 from the sealed frame, in the frame's own draw_rank order. Reserve rows never leave lib.mjs.
//   node scripts/eval/testset-stage3-1961/select.mjs <probe|gateA|gateB|layer> --out=DIR
import fs from 'node:fs';
import path from 'node:path';
import { loadFrame, decisionCells } from './lib.mjs';
const step = process.argv[2];
const OUT = process.argv.find((a) => a.startsWith('--out='))?.slice(6);
const { rows, waiting } = loadFrame();
const dc = decisionCells(waiting).sort((a, b) => waiting[b] - waiting[a]);
const byRank = (a, b) => a.draw_rank - b.draw_rank || a.row.localeCompare(b.row);
// paired-arm-judge R1: one page per book. A book that sits in two frame cells is judged in the first (largest pages_waiting); the later cell
// takes its next row in draw order. `skippedDupBooks` is reported.
const seenBook = new Set(), skippedDupBooks = [];
const judgedOrder = dc.map((c) => [c, rows.filter((r) => r.frame_cell === c).sort((a, b) => (!!a.ref - !!b.ref) || byRank(a, b))]);
const gateB = [];
for (const [c, rs] of judgedOrder) { let k = 0; for (const r of rs) { if (k >= 10) break; if (seenBook.has(r.book_id)) { skippedDupBooks.push([c, r.row]); continue; } seenBook.add(r.book_id); gateB.push(r); k++; } }
let set;
if (step === 'probe') set = rows.filter((r) => r.frame_cell === 'latin-lite/print' && r.ref).sort(byRank).slice(0, 3);
else if (step === 'gateA') set = rows.filter((r) => r.ref).sort(byRank);
else if (step === 'gateB') set = gateB;
else if (step === 'layer') { const b = new Set(gateB.map((r) => r.row)); set = []; for (const c of dc) for (const r of rows.filter((q) => q.frame_cell === c && !b.has(q.row)).sort(byRank)) { if (seenBook.has(r.book_id)) { skippedDupBooks.push([c, r.row]); continue; } seenBook.add(r.book_id); set.push(r); } }
else { console.error('step: probe|gateA|gateB|layer'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, `${step}-set.json`), JSON.stringify(set, null, 1));
fs.writeFileSync(path.join(OUT, `${step}-page-ids.json`), JSON.stringify(set.map((r) => r.page_id)));
const tally = {}; for (const r of set) tally[r.frame_cell] = (tally[r.frame_cell] ?? 0) + 1;
console.log(step, set.length, 'rows', JSON.stringify(tally), 'rows left out because their book is judged in another cell:', JSON.stringify(skippedDupBooks));
