#!/usr/bin/env node
/**
 * PRIOR ART: scripts/eval/error-zoo/risk-table-replay.mjs (replays the paired-fifths DRAW, not the second read) and
 * policy-replay.py (audit-page choice, single-page stratum). Neither looks at which flagged pages the weekly Gemini
 * second read confirms. This replays that: the weekly loop's second-read ledger joined to each week's repair queue.
 * Reads files only: no Mongo, no model.
 *
 *   node scripts/eval/error-zoo/second-read-order-replay.mjs [--loop=/mnt/HC_Volume_105839809/jobs/convergent-audit-6420/loop]
 *
 * Prints, per week with second reads: confirmations for pages with 2+ serious classes vs one class, and the AUC of
 * the class count and of book readership. Then, for each week's queue, the confirmations expected in an 80-page draw
 * under the old order (most-read books first) and under secondReadPick (2+ classes first), using per
 * (language group × class bucket) rates shrunk toward the bucket's pooled rate (k=5). The expectation is a model:
 * it is fitted on the same 187 verdicts, and its "other languages" cells rest on 12 pages.
 */
import fs from 'node:fs';
import path from 'node:path';
import { secondReadPick } from './repair-queue.mjs';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const LOOP = arg('loop', '/mnt/HC_Volume_105839809/jobs/convergent-audit-6420/loop');
const weeks = fs.readdirSync(LOOP).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && fs.existsSync(path.join(LOOP, d, 'repair-queue.json'))).sort();
const queues = new Map(weeks.map((w) => [w, JSON.parse(fs.readFileSync(path.join(LOOP, w, 'repair-queue.json'), 'utf8'))]));
const verdicts = fs.readFileSync(path.join(LOOP, 'second-reads.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// A verdict belongs to the queue of the day it was read (the weekly run builds the queue, then second-reads from it).
const joined = [];
for (const v of verdicts) {
  const q = queues.get(v.at.slice(0, 10)); const r = q?.rows.find((x) => x.page_id === v.page_id);
  if (r) joined.push({ v, r, week: v.at.slice(0, 10) });
}
console.log(`second reads on file: ${verdicts.length}; joined to their week's queue row: ${joined.length}`);

const multi = (r) => (r.classes || []).length >= 2;
const frac = (xs) => `${xs.filter(Boolean).length}/${xs.length}`;
console.log('\nweek        2+ classes   1 class');
for (const w of [...new Set(joined.map((j) => j.week))]) {
  const js = joined.filter((j) => j.week === w);
  console.log(`${w}  ${frac(js.filter((j) => multi(j.r)).map((j) => j.v.serious_ocr)).padEnd(11)}  ${frac(js.filter((j) => !multi(j.r)).map((j) => j.v.serious_ocr))}`);
}
console.log(`all         ${frac(joined.filter((j) => multi(j.r)).map((j) => j.v.serious_ocr)).padEnd(11)}  ${frac(joined.filter((j) => !multi(j.r)).map((j) => j.v.serious_ocr))}`);

const auc = (score) => {
  const pos = joined.filter((j) => j.v.serious_ocr).map((j) => score(j.r)), neg = joined.filter((j) => !j.v.serious_ocr).map((j) => score(j.r));
  let t = 0; for (const p of pos) for (const n of neg) t += p > n ? 1 : p === n ? 0.5 : 0;
  return (t / pos.length / neg.length).toFixed(3);
};
console.log(`\nAUC for confirmation: class count ${auc((r) => (r.classes || []).length)}, book readership ${auc((r) => r.book_reads)}`);

const lang = (r) => (['Latin', 'German'].includes(r.language) ? r.language : 'other');
const bucket = (r) => Math.max(1, Math.min((r.classes || []).length, 3));
const cell = new Map(), pooled = new Map();
const add = (m, k, y) => { const c = m.get(k) || [0, 0]; c[0] += y ? 1 : 0; c[1]++; m.set(k, c); };
for (const { v, r } of joined) { add(cell, `${lang(r)}|${bucket(r)}`, v.serious_ocr); add(pooled, bucket(r), v.serious_ocr); }
const p = (r) => { const [c, n] = cell.get(`${lang(r)}|${bucket(r)}`) || [0, 0], [gc, gn] = pooled.get(bucket(r)); return (c + 5 * gc / gn) / (n + 5); };
const oldPick = (rows, max) => rows.filter((r) => r.status === 'needs-second-read' && r.families.length === 1 && r.families[0] === 'claude').slice(0, max);
const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];

console.log('\nqueue       pool   2+ in pool  old order: expected / 1-class / median book reads   2+ first: expected / 1-class / median book reads');
for (const [w, q] of queues) {
  const pool = oldPick(q.rows, Infinity); if (!pool.length) continue;
  const a = oldPick(q.rows, 80), b = secondReadPick(q.rows, 80);
  const row = (s) => `${s.reduce((t, r) => t + p(r), 0).toFixed(1)} / ${s.filter((r) => !multi(r)).length} / ${median(s.map((r) => r.book_reads))}`;
  console.log(`${w}  ${String(pool.length).padEnd(5)}  ${String(pool.filter(multi).length).padEnd(10)}   ${row(a).padEnd(38)}   ${row(b)}`);
}
