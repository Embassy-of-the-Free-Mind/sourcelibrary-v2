#!/usr/bin/env node
// PRIOR ART: scripts/eval/ground-truth-5935/kanripo.mjs (the Kanripo window and the body CER used here, imported through
// lib.mjs and zh-skqs-5568-kanripo.mjs, not copied; it scores the one stored read only, with no invented-line count);
// scripts/eval/route-judge-6740/results/typed-gt-845/bin/score.py (the invented-line rule, ported here; it scores
// against eye-checked spans of ITKC/Wikisource/Ganjoor, not Kanripo pb pages); scripts/eval/route-judge-6740/judge.mjs
// `packet` (the arm texts with the house semantics: UNCHANGED = the draft, CONTAIN or a stale draft = no text).
//
// #1028: every on-menu route of zh-paddle-dice-lt090/manuscript against Kanripo WYG, on the seeded draw of draw.mjs.
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/typed-edition-1028/score-zh.mjs --out=DIR
//
// DIR holds judge.mjs's sample.json, packet.json and key.json (`judge.mjs packet` builds the last two from the stored
// draft and the corrector reads in DIR/corr). Writes DIR/scores-zh.json: one row per (page, route) in the per-page shape
// rules.json typed_edition reads ({page_id, book_id, cell, route, cer_fold, invented_lines, lines, ...}).
//
// Window: as kanripo.mjs: the page's 5935 Kanripo pb page (ref_pb, its own Dice >= 0.6 or the neighbour rule) with one pb
// page either side, juan +-1; expected = that pb page's length (text the read left out beyond 10% of it is charged).
// CER = bodyCer (fitting alignment, free window edges, Han only, Kanripo variants folded).
// Invented line (typed-gt-845): a line of the read with >= 6 Han letters whose best fitting alignment anywhere in the
// matched span +-200 letters has CER >= 0.5, and fewer than half of whose letters are in that span at all (#1028: a
// line read in another order, a two-tier list column read row by row, is not invented).
import fs from 'node:fs';
import path from 'node:path';
import { workInfo, pbPages } from '../zh-skqs-5568-kanripo.mjs';
import { bodyText, foldHan, bodyCer, fitAlign } from '../ground-truth-5935/lib.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const OUT = path.resolve(arg('out'));
const J = (f) => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8'));
const CELL = 'zh-dice';
const s = J('sample.json').cells[CELL];
const texts = new Map(J('packet.json').items.map((i) => [i.id, i.text]));
const key = J('key.json').filter((k) => k.kind === 'item' && k.cell === CELL);

export function inventedLines(text, ctx) {
  let inv = 0, lines = 0;
  const which = [];
  for (const line of bodyText(text).split('\n')) {
    const lf = foldHan(line);
    if ([...lf].length < 6) continue;
    lines++;
    const a = fitAlign(lf, ctx);
    // #1028 refinement: a line whose letters are mostly in the span but in another order (a two-tier list column read
    // row by row, 350c09 by eye) is reordered, not invented: invented also needs < half its letters in the span's bag.
    const bag = new Map(); for (const ch of ctx) bag.set(ch, (bag.get(ch) || 0) + 1);
    const found = [...lf].filter((ch) => { const n = bag.get(ch) || 0; if (n) bag.set(ch, n - 1); return n > 0; }).length;
    if (a.d / [...lf].length >= 0.5 && found / [...lf].length < 0.5) { inv++; which.push({ line: lf.slice(0, 60), cer: +(a.d / [...lf].length).toFixed(3) }); }
  }
  return { inv, lines, which };
}

const rows = [];
for (const sp of s.pages) {
  const krId = sp.ref_repo.replace(/^kanripo\//, '');
  const w = await workInfo(krId);
  const j = Number(sp.ref_pb.match(/_(\d{3})-\d+[ab]$/)[1]);
  const pbs = await pbPages(krId, 'WYG', (w.juan_files || []).filter((x) => Math.abs(x - j) <= 1));
  const k = pbs.findIndex((x) => x.pb === sp.ref_pb);
  if (k < 0) { console.log(`${sp.page_id}: ${sp.ref_pb} not in the current WYG text; skipped`); continue; }
  const W = pbs.slice(Math.max(0, k - 1), k + 2).map((x) => x.text).join('');
  const expected = pbs[k].text.length;
  for (const kr of key.filter((x) => x.page_id === sp.page_id)) {
    const t = texts.get(kr.judged_as);
    if (!t) continue;
    const Q = foldHan(bodyText(t));
    const sc = bodyCer(Q, W, { expected });
    const ctx = [...W].slice(Math.max(0, sc.start - 200), sc.end + 200).join('');
    const { inv, lines, which } = inventedLines(t, ctx);
    rows.push({ page_id: sp.page_id, book_id: sp.book_id, cell: 'kanripo-dice-lt090|manuscript', route: kr.route, cer_fold: +sc.cer.toFixed(4), invented_lines: inv, lines, invented: which.length ? which : undefined,
      q_chars: sc.q_chars, expected, span: sc.span, d: sc.d, omitted: sc.omitted, ref_pb: sp.ref_pb, leaf: sp.leaf, witness_sha: w.witness_sha, cer_5935: kr.route === 'paddle' ? sp.cer_5935 : undefined });
  }
}
fs.writeFileSync(path.join(OUT, 'scores-zh.json'), JSON.stringify(rows, null, 0));
const by = {};
for (const r of rows) (by[r.route] ||= []).push(r);
for (const [rt, rs] of Object.entries(by)) {
  const c = rs.map((r) => r.cer_fold).sort((a, b) => a - b);
  console.log(`${rt}: n ${rs.length}, median ${c[c.length >> 1]}, mean ${(c.reduce((a, b) => a + b, 0) / c.length).toFixed(4)}, invented ${rs.reduce((a, r) => a + r.invented_lines, 0)} on ${rs.filter((r) => r.invented_lines).length} pages`);
}
