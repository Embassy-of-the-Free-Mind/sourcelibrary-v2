#!/usr/bin/env node
/**
 * Draw the #832 pace supplement: 2,000 more Latin works from the §5 GAP stratum and 1,000 more vernacular works
 * (proportional to frame size, newspaper issues excluded), with no overlap with the samples already read.
 *
 * PRIOR ART: scripts/analysis/gap-validation-sample.mjs — the June Latin draw (seed 2684, T 300 / G 700) over the
 * phase-2 clusters; it reads scripts/output/ustc-latin-clusters.jsonl and cluster-external-priors.jsonl, which are
 * laptop files rebuilt from an enrichment file that is not on the job boxes. This script re-pulls the phase-2 clusters
 * from Supabase (02-pull-ustc-clusters.mjs, same query): the 1480–1620 window reproduces June's 165,481 clusters
 * exactly. The June T/G split (6,744 matched / 158,737 gap) can NOT be rebuilt: 04-write-provenance.mjs never ran
 * with --write (translation_sources is null on every Latin edition, checked here), and phase 3 needs the laptop
 * enrichment. So the supplement is a simple random sample of the WHOLE window minus the June 1,000; about 96% of
 * it falls in G (158,737 / 165,481). The estimator (pace-supplement-estimate.mjs) counts the June 1,000 exactly and
 * expands the new sample over the other 164,481 clusters, which needs no stratum label and stays unbiased.
 * scripts/analysis/translation-share-sample.mjs — the #783 vernacular draw (seed 7751) over phase-11 work graphs; the
 * vernacular part here reuses its card builder by running it with --n large and taking works past the first 1,000.
 *
 * Latin. Frame: USTC Latin clusters, print year_min 1480–1620. New draw: seed 832, uniform over the window minus
 * the 1,000 June keys (matched by work_cluster_id). --shards K also writes latin-blind-<i>.json for K parallel
 * agy accounts. Writes the blind card shape gap-validation-cli-adjudicate.mjs reads (key, author, title,
 * print_year, n_editions) with keys L0000…
 *
 * Usage: node --env-file=/root/sourcelibrary/.env.production.local scripts/analysis/pace-supplement-sample.mjs \
 *          --part latin --n 2000 --shards 3 --out $JOB_SCRATCH/frames
 *        node scripts/analysis/pace-supplement-sample.mjs --part vernacular --n 1000 --frames <dir of seed-832 <lang>-frame.json> --out $JOB_SCRATCH/frames
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { supa, extractSurname } from '../translation-layer/lib.mjs';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const EVAL = path.join(__dir, 'eval-data');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const OUTDIR = arg('out', process.env.JOB_SCRATCH || '.');
const N = Number(arg('n', 2000));
const SEED = Number(arg('seed', 832));
const WINDOW = [1480, 1620];
fs.mkdirSync(OUTDIR, { recursive: true });

function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function shuffle(arr, rng) { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

async function pullLatin() {
  const cache = path.join(OUTDIR, 'ustc-latin-clusters-832.jsonl');
  if (fs.existsSync(cache)) return fs.readFileSync(cache, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const sb = supa();
  const clusters = new Map();
  let lastId = 0, total = 0;
  for (;;) {
    const { data, error } = await sb.from('ustc_editions')
      .select('id,work_cluster_id,author_1,title,year,translation_sources')
      .eq('language_1', 'Latin').gte('year', 1400).lte('year', 1700).gt('id', lastId)
      .order('id', { ascending: true }).limit(1000);
    if (error) throw new Error(error.message);
    if (!data.length) break;
    lastId = data[data.length - 1].id;
    for (const r of data) {
      const wc = r.work_cluster_id; if (!wc) continue;
      let c = clusters.get(wc);
      if (!c) { c = { work_cluster_id: wc, surname: extractSurname(r.author_1) || (wc.split('::')[0] || ''), title_repr: r.title || '', year_min: r.year || null, n_editions: 0, prior: false, authors: {} }; clusters.set(wc, c); }
      c.n_editions++;
      if (r.year && (!c.year_min || r.year < c.year_min)) c.year_min = r.year;
      if (r.title && r.title.length > c.title_repr.length) c.title_repr = r.title;
      if (r.translation_sources && (!Array.isArray(r.translation_sources) || r.translation_sources.length)) c.prior = true;
      if (r.author_1) c.authors[r.author_1] = (c.authors[r.author_1] || 0) + 1;
    }
    total += data.length;
    if (total % 100000 < 1000) process.stderr.write(`  ${total} editions, ${clusters.size} clusters\n`);
    if (data.length < 1000) break;
  }
  const arr = [...clusters.values()];
  fs.writeFileSync(cache, arr.map((c) => JSON.stringify(c)).join('\n') + '\n');
  return arr;
}

async function latin() {
  const all = await pullLatin();
  const win = all.filter((c) => c.year_min >= WINDOW[0] && c.year_min <= WINDOW[1]);
  const T = win.filter((c) => c.prior), G = win.filter((c) => !c.prior);
  const june = JSON.parse(fs.readFileSync(path.join(EVAL, 'gap-validation-n250-frame.json'), 'utf8'));
  const gSet = new Set(G.map((c) => c.work_cluster_id)), tSet = new Set(T.map((c) => c.work_cluster_id));
  const juneG = june.works.filter((w) => w.label === 'gap'), juneT = june.works.filter((w) => w.label === 'translated');
  const check = {
    window_total: win.length, june_window_total: june.pool_sizes.window_total,
    T: T.length, june_T: june.pool_sizes.translated, G: G.length, june_G: june.pool_sizes.gap,
    juneG_in_G: juneG.filter((w) => gSet.has(w.work_cluster_id)).length, juneG_n: juneG.length,
    juneT_in_T: juneT.filter((w) => tSet.has(w.work_cluster_id)).length, juneT_n: juneT.length,
  };
  console.log(JSON.stringify(check));
  const taken = new Set(june.works.map((w) => w.work_cluster_id));
  const pool = G.filter((c) => !taken.has(c.work_cluster_id)).sort((a, b) => (a.work_cluster_id < b.work_cluster_id ? -1 : 1));
  const draw = shuffle(pool, mulberry32(SEED)).slice(0, N);
  const modal = (o) => Object.entries(o).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  const works = draw.map((c, i) => ({
    key: `L${String(i).padStart(4, '0')}`, label: 'window', work_cluster_id: c.work_cluster_id,
    author: modal(c.authors) || c.surname, surname: c.surname, title: c.title_repr,
    print_year: c.year_min, print_year_min: c.year_min, n_editions: c.n_editions,
  }));
  const meta = { generated_for: 'issue #832 — Latin gap-stratum supplement', window: WINDOW, seed: SEED, n: N,
    pool_check: check, pool_for_draw: pool.length,
    note: 'Simple random sample of the 1480–1620 window minus the June 1,000 (T/G split not rebuildable: translation_sources is null throughout, so T=0 above). Weight (window − 1,000) / n; the June units count once each.' };
  fs.writeFileSync(path.join(OUTDIR, 'latin-frame.json'), JSON.stringify({ ...meta, works }, null, 1));
  fs.writeFileSync(path.join(OUTDIR, 'latin-blind.json'), JSON.stringify({ ...meta, works: works.map(({ key, author, title, print_year, n_editions }) => ({ key, author, title, print_year, n_editions })) }, null, 1));
  const K = Number(arg('shards', 0));
  for (let i = 0; i < K; i++) fs.writeFileSync(path.join(OUTDIR, `latin-blind-${i + 1}.json`), JSON.stringify({ ...meta, works: works.filter((_, j) => j % K === i).map(({ key, author, title, print_year, n_editions }) => ({ key, author, title, print_year, n_editions })) }, null, 1));
  console.log(`latin: drew ${works.length} of ${pool.length} → ${OUTDIR}/latin-{frame,blind}.json`);
}

// Vernaculars. Frames: #783's phase-11 work graphs rebuilt here with WG_NEWSPAPERS=0 (the #783 frame definition: one
// work per newspaper issue, an issue being a work whose editions all lack an sn), then
// `translation-share-sample.mjs --lang <lang> --n 3000 --seed 832` (its card builder; a fresh permutation). #783's own
// frame files are not on this box and its seed-7751 draw cannot be replayed (the rebuilt pools differ from #783's by
// 2–11 works), so this is an INDEPENDENT simple random sample of the non-issue works: pooled with #783's draw it stays
// unbiased; the expected overlap is ~2 works a language. Allocation: 1,000 by #783's non-issue frame sizes, largest
// remainder. Keys <XX>S0001… so they never collide with #783's (GE001…).
const NONISSUE = { german: 221931 - 69646, french: 124168 - 17599, italian: 68819 - 1, spanish: 59582 - 5, dutch: 74378 - 20958 };
function allocate(total) {
  const sum = Object.values(NONISSUE).reduce((a, b) => a + b, 0);
  const raw = Object.entries(NONISSUE).map(([l, n]) => [l, (total * n) / sum]);
  const out = Object.fromEntries(raw.map(([l, x]) => [l, Math.floor(x)]));
  let left = total - Object.values(out).reduce((a, b) => a + b, 0);
  for (const [l] of raw.sort((a, b) => (b[1] % 1) - (a[1] % 1))) { if (left-- <= 0) break; out[l]++; }
  return out;
}
function vernacular() {
  const SRC = arg('frames', path.join(OUTDIR, '..', 'wg', 'translation-share'));
  const alloc = allocate(Number(arg('n', 1000)));
  const summary = {};
  for (const [lang, k] of Object.entries(alloc)) {
    const fr = JSON.parse(fs.readFileSync(path.join(SRC, `${lang}-frame.json`), 'utf8'));
    if (fr.seed !== SEED) throw new Error(`${lang}: frame seed ${fr.seed}, want ${SEED}`);
    const picked = fr.works.filter((w) => !w.periodical_issue).slice(0, k)
      .map((w, i) => ({ ...w, key: `${lang.slice(0, 2).toUpperCase()}S${String(i + 1).padStart(4, '0')}`, draw_key: w.key }));
    if (picked.length < k) throw new Error(`${lang}: only ${picked.length} non-issue works in the draw`);
    const meta = { lang, seed: SEED, n: k, pool: fr.pool, pool_783: NONISSUE[lang], generated_for: 'issue #832 — vernacular supplement, non-issue works' };
    fs.writeFileSync(path.join(OUTDIR, `${lang}-frame.json`), JSON.stringify({ ...meta, works: picked }, null, 1));
    fs.writeFileSync(path.join(OUTDIR, `${lang}-blind.json`), JSON.stringify({ ...meta, works: picked.map((w) => ({ key: w.key, author: w.author, title: w.title, titles: w.titles, print_year: w.print_year, n_editions: w.n_editions })) }, null, 1));
    const last = fr.works.findIndex((w) => w.key === picked.at(-1).draw_key);
    summary[lang] = { n: k, rebuilt_pool: fr.pool, issues_skipped: fr.works.slice(0, last + 1).filter((w) => w.periodical_issue).length };
  }
  console.log(JSON.stringify(summary));
}

const part = arg('part', 'latin');
if (part === 'latin') await latin();
else if (part === 'vernacular') vernacular();
else throw new Error(`unknown --part ${part}`);
