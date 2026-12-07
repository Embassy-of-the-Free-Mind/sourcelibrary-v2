#!/usr/bin/env node
// PRIOR ART: scripts/eval/typed-edition-1028/score-zh.mjs — the kanripo-1028 window and the read's folded body are built
// exactly as it builds them (workInfo/pbPages, the page's ref_pb with one pb page either side; foldHan(bodyText)); this
// writes them as token lists for the check instead of scoring them.
//
//   node scripts/eval/reference-check-1126/prep-zh.mjs --dir=$JOB_SCRATCH/pull/zh --out=$JOB_SCRATCH/pages-kanripo-1028.json
// DIR holds the #1028 run's sample.json, packet.json, key.json and scores-zh.json (main:/mnt/HC_Volume_105839809/jobs/kanripo-1028/zh).
import fs from 'node:fs';
import path from 'node:path';
import { workInfo, pbPages } from '../zh-skqs-5568-kanripo.mjs';
import { bodyText, foldHan, bodyCer } from '../ground-truth-5935/lib.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const DIR = path.resolve(arg('dir')), OUT = arg('out');
const J = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
const s = J('sample.json').cells['zh-dice'];
const items = new Map(J('packet.json').items.map((i) => [i.id, i]));
const key = J('key.json').filter((k) => k.kind === 'item' && k.cell === 'zh-dice');
const scores = J('scores-zh.json');
const toks = (t) => [...t].map((c) => [c, c]);
const out = [];
for (const sp of s.pages) {
  const krId = sp.ref_repo.replace(/^kanripo\//, '');
  const w = await workInfo(krId);
  const j = Number(sp.ref_pb.match(/_(\d{3})-\d+[ab]$/)[1]);
  const pbs = await pbPages(krId, 'WYG', (w.juan_files || []).filter((x) => Math.abs(x - j) <= 1));
  const k = pbs.findIndex((x) => x.pb === sp.ref_pb);
  if (k < 0) { console.log(`${sp.page_id}: ${sp.ref_pb} not in the WYG text; skipped`); continue; }
  const W = pbs.slice(Math.max(0, k - 1), k + 2).map((x) => x.text).join('');
  const arms = {}; let image_url = null, drift = [];
  for (const kr of key.filter((x) => x.page_id === sp.page_id)) {
    const it = items.get(kr.judged_as); if (!it?.text) continue;
    image_url ||= it.image_url;
    const Q = foldHan(bodyText(it.text));
    arms[kr.route] = toks(Q);
    // the score row's CER, recomputed: a mismatch means the text or the window moved since #1028 scored it
    const sc = scores.find((r) => r.page_id === sp.page_id && r.route === kr.route);
    const c = bodyCer(Q, W, { expected: pbs[k].text.length }).cer;
    if (sc && Math.abs(sc.cer_fold - c) > 0.0005) drift.push(`${kr.route} ${sc.cer_fold}->${c.toFixed(4)}`);
  }
  if (drift.length) console.log(`${sp.page_id}: CER drift ${drift.join(', ')}`);
  out.push({ source: 'kanripo-1028', page_id: sp.page_id, book_id: sp.book_id, score_cell: 'kanripo-dice-lt090|manuscript', image_url, leaf: null, script: 'han', lang: 'Classical Chinese',
    ref: toks(foldHan(W)), ref_id: `${krId} ${sp.ref_pb} +-1 (witness ${w.witness_sha})`, arms });
}
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(`${out.length} pages -> ${OUT}`);
