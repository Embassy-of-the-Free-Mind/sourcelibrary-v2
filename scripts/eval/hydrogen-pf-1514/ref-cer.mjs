#!/usr/bin/env node
/**
 * Hydrogen vs flash-low OCR against typed references, paired, no judge (v3 #1514 spec v2, "OCR, now").
 *
 * PRIOR ART: scripts/eval/capacity-1380/score-ocr.mjs — its cerOf/FLOOR and its 60-page reference set are reused as is;
 * it read those pages with gemini-3.8-flash-low (engine `agy`, results/ocr-scores.jsonl) in November. That model is
 * withdrawn and none of the 60 accepted test-set-264 reference pages still serves flash-low text, so the flash-low
 * half of the pair is that recorded CER, and this script supplies the Hydrogen half on the same pages and references.
 *
 *   set    node scripts/eval/hydrogen-pf-1514/ref-cer.mjs set --out=DIR
 *          DIR/ocr-set.json + DIR/ocr-page-ids.json: capacity-1380's agy rows, each with its reference path (refOf).
 *   (read) AGY_HOME=… AGY_JOB=hydrogen-pf-1514-refcer node --env-file=… scripts/batch/cli-ocr.mjs read
 *            --page-ids-file=DIR/ocr-page-ids.json --out=DIR/ocr --model=gemini-4-hydrogen-low --job=hydrogen-pf-1514-refcer
 *   score  node scripts/eval/hydrogen-pf-1514/ref-cer.mjs score --out=DIR [--json=FILE]
 *          Per page CER of both engines; per language: usable (CER ≤ FLOOR) both/only, median CER, mean paired
 *          difference (flash − Hydrogen) with a bootstrap 95% CI by page. A page Hydrogen could not read counts CER 1,
 *          as capacity-1380 counted flash-low's failures.
 */
import fs from 'node:fs';
import path from 'node:path';
import { makeRng } from '../lib/paired-stats.mjs';
import { fileURLToPath } from 'node:url';
import { cerOf, FLOOR } from '../capacity-1380/score-ocr.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const OUT = arg('out');
const cmd = process.argv[2];
if (!OUT) { console.error('--out=DIR required'); process.exit(2); }
const readJsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

const CAP_ROWS = path.join(ROOT, 'scripts/eval/capacity-1380/results/ocr-scores.jsonl');
const FRAME = path.join(ROOT, 'scripts/eval/dataset/test-set-264/frame.jsonl');
const REFS = path.join(ROOT, 'scripts/eval/dataset/test-set-264/refs');

function refOf(r) { // capacity-1380/draw.mjs refOf
  if (fs.existsSync(path.join(REFS, `${r.row}.txt`))) return { path: `scripts/eval/dataset/test-set-264/refs/${r.row}.txt`, kind: 'test-set-264 stage 2' };
  const slug = (r.truth_available || []).find((t) => t.slug)?.slug;
  const p = slug && path.join(ROOT, 'scripts/eval/benchmark/refs', `${slug}.txt`);
  return p && fs.existsSync(p) ? { path: path.relative(ROOT, p), kind: 'benchmark refs', slug } : null;
}

if (cmd === 'set') {
  const frame = new Map(readJsonl(FRAME).map((r) => [r.row, r]));
  const set = readJsonl(CAP_ROWS).filter((r) => r.engine === 'agy').map((r) => {
    const f = frame.get(r.row);
    return { row: r.row, page_id: r.page_id, book_id: r.book_id, language: r.language, kind: r.kind, ref: f ? refOf(f) : null, flash: { read: r.read, cer: r.cer, usable: r.usable } };
  });
  const missing = set.filter((s) => !s.ref);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'ocr-set.json'), JSON.stringify(set, null, 1));
  fs.writeFileSync(path.join(OUT, 'ocr-page-ids.json'), JSON.stringify(set.map((s) => s.page_id)));
  console.log(`${set.length} pages, ${missing.length} without a reference now`);
} else if (cmd === 'score') {
  const set = JSON.parse(fs.readFileSync(path.join(OUT, 'ocr-set.json'), 'utf8')).filter((s) => s.ref);
  const rows = set.map((it) => {
    const ref = fs.readFileSync(path.join(ROOT, it.ref.path), 'utf8');
    const meta = readJson(path.join(OUT, 'ocr', `${it.page_id}.meta.json`));
    const tf = path.join(OUT, 'ocr', `${it.page_id}.txt`);
    const txt = fs.existsSync(tf) ? fs.readFileSync(tf, 'utf8') : '';
    const read = Boolean(meta && meta.exit === 0 && txt.trim() && !meta.chatter);
    const cer = read ? cerOf(txt, ref, it.language) : 1;
    const floor = FLOOR[it.kind === 'manuscript' ? 'manuscript' : 'print'];
    const u = meta?.usage?.[0] ?? null;
    return { row: it.row, page_id: it.page_id, language: it.language, kind: it.kind, floor, called: Boolean(meta),
      flash_cer: it.flash.cer ?? 1, flash_usable: Boolean(it.flash.usable), hyd_read: read, hyd_cer: cer == null ? null : +cer.toFixed(4),
      hyd_usable: cer != null && cer <= floor, usage: u };
  }).filter((r) => r.called);
  // seeded bootstrap of the mean paired difference
  const rnd = makeRng(1514);   // the shared seeded PRNG (a hand LCG in double arithmetic is lossy)
  const boot = (d) => { if (!d.length) return [null, null]; const m = []; for (let b = 0; b < 4000; b++) { let s = 0; for (let i = 0; i < d.length; i++) s += d[Math.floor(rnd() * d.length)]; m.push(s / d.length); } m.sort((x, y) => x - y); return [m[100], m[3899]]; };
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
  const groups = [...new Set(rows.map((r) => `${r.language}/${r.kind}`))].sort().map((g) => [g, rows.filter((r) => `${r.language}/${r.kind}` === g)]);
  groups.push(['**all**', rows]);
  const table = groups.map(([g, rs]) => {
    const d = rs.map((r) => r.flash_cer - r.hyd_cer);
    const mean = d.reduce((a, b) => a + b, 0) / (d.length || 1);
    const [lo, hi] = boot(d);
    return { cell: g, pages: rs.length, flash_usable: rs.filter((r) => r.flash_usable).length, hyd_usable: rs.filter((r) => r.hyd_usable).length,
      flash_only: rs.filter((r) => r.flash_usable && !r.hyd_usable).length, hyd_only: rs.filter((r) => !r.flash_usable && r.hyd_usable).length,
      flash_median: med(rs.map((r) => r.flash_cer)), hyd_median: med(rs.map((r) => r.hyd_cer)), diff_mean: +mean.toFixed(4), diff_ci: [lo && +lo.toFixed(4), hi && +hi.toFixed(4)] };
  });
  console.log('| cell | pages | usable flash-low / Hydrogen | flash-low only / Hydrogen only | median CER flash-low / Hydrogen | mean CER(flash-low) − CER(Hydrogen), 95% CI |');
  console.log('|---|---|---|---|---|---|');
  for (const t of table) console.log(`| ${t.cell} | ${t.pages} | ${t.flash_usable} / ${t.hyd_usable} | ${t.flash_only} / ${t.hyd_only} | ${t.flash_median?.toFixed(3)} / ${t.hyd_median?.toFixed(3)} | ${t.diff_mean >= 0 ? '+' : ''}${(t.diff_mean * 100).toFixed(1)} pts [${(t.diff_ci[0] * 100).toFixed(1)}, ${(t.diff_ci[1] * 100).toFixed(1)}] |`);
  console.log(`Hydrogen read ${rows.filter((r) => r.hyd_read).length}/${rows.length}; floor CER ≤ ${FLOOR.print} print, ≤ ${FLOOR.manuscript} manuscript. Positive difference = Hydrogen lower CER.`);
  const j = arg('json');
  if (j) fs.writeFileSync(j, JSON.stringify({ table, rows }, null, 1));
} else { console.error('set | score'); process.exit(2); }
