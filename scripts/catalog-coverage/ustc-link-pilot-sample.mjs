#!/usr/bin/env node
/**
 * Draw the USTC scan-link pilot sample (#1779): Latin works in the catalogue of
 * Latin print that we hold no book of, stratified by century of first printing.
 *
 * PRIOR ART: scripts/translation-layer/12-latin-priority.mjs — lists the works we
 * HOLD; this draws from the ones we do not. scripts/translation-layer/05-spotcheck.mjs
 * samples matched clusters for precision, not unheld works. Neither fits.
 *
 * Input: a phase-11 work graph (scripts/translation-layer/11-work-graph.mjs output,
 * work-graph.jsonl) and the USTC Latin edition list it was built from
 * (ustc-latin-editions.jsonl, one row per edition with `sn` and `year`).
 * Read-only: no database, no network.
 *
 * Output (JSONL): one row per work {work, century, year_min, author, title, sns:[...]}
 * with up to --per-work USTC edition numbers, earliest first; plus an --sns-out file
 * with one number per line, the input of harvest-ustc-holdings.mjs --sns-file.
 *
 * --standing writes the list of the standing harvest unit instead of a sample (Derek,
 * 2026-12-03): every not-held work's earliest edition, 1400s → 1500s → 1600s → 1700,
 * by year within a century; then the second and later editions of the same works in the
 * same order. Only --graph, --editions and --sns-out are read.
 *
 * --work-map FILE (with --standing) also writes one row per work of the graph, held or not:
 * {work, held, sns:[earliest first]}. ustc-link-import.mjs `sample` reads it to turn what the
 * standing harvest found into works (#1868), and drops a work the graph says we hold.
 *
 * Usage:
 *   node scripts/catalog-coverage/ustc-link-pilot-sample.mjs --standing [--work-map work-map.jsonl] \
 *     --graph work-graph.jsonl --editions ustc-latin-editions.jsonl --sns-out standing.txt
 *   node scripts/catalog-coverage/ustc-link-pilot-sample.mjs \
 *     --graph work-graph.jsonl --editions ustc-latin-editions.jsonl \
 *     --works 1200 --seed 1779 --per-work 2 --max-sns 2000 \
 *     --out sample.jsonl --sns-out sns.txt
 */
import fs from 'node:fs';
import readline from 'node:readline';

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  const eq = process.argv.find(a => a.startsWith(`--${name}=`));
  return eq ? eq.split('=').slice(1).join('=') : dflt;
}
const GRAPH = arg('graph');
const EDITIONS = arg('editions');
const WORKS = Number(arg('works', 1200));
const SEED = Number(arg('seed', 1779));
const PER_WORK = Number(arg('per-work', 2));
const MAX_SNS = Number(arg('max-sns', 2000));
const OUT = arg('out');
const SNS_OUT = arg('sns-out');
const STANDING = process.argv.includes('--standing');
const WORK_MAP = arg('work-map');
if (!GRAPH || !EDITIONS || (!OUT && !STANDING) || !SNS_OUT) {
  console.error('need --graph --editions --out --sns-out');
  process.exit(1);
}

// mulberry32: small, seeded, reproducible across node versions.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function* lines(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const l of rl) if (l.trim()) yield JSON.parse(l);
}

const year = new Map();
for await (const e of lines(EDITIONS)) year.set(Number(e.sn), e.year == null ? null : Number(e.year));

// Not held = the work has catalogue editions and no book of ours. Newspapers out.
const strata = new Map();
let total = 0, newspapers = 0;
for await (const w of lines(GRAPH)) {
  if (!w.ustc_sns?.length || w.sl_books?.length) continue;
  if (w.newspaper) { newspapers++; continue; }
  const c = w.year_min ? Math.floor(w.year_min / 100) * 100 : 'unknown';
  if (!strata.has(c)) strata.set(c, []);
  strata.get(c).push(w);
  total++;
}

if (STANDING && WORK_MAP) {
  const out = fs.createWriteStream(WORK_MAP);
  let n = 0;
  for await (const w of lines(GRAPH)) {
    if (!w.ustc_sns?.length) continue;
    const sns = [...new Set(w.ustc_sns.map(Number))].sort((x, y) => (year.get(x) ?? 9999) - (year.get(y) ?? 9999) || x - y);
    out.write(JSON.stringify({ work: w.work, held: !!w.sl_books?.length, newspaper: !!w.newspaper, sns }) + '\n');
    n++;
  }
  await new Promise(r => out.end(r));
  console.log(`work map: ${n} works → ${WORK_MAP}`);
}

if (STANDING) {
  const centuryRank = c => (c === 'unknown' ? 9999 : c);
  const works = [...strata.entries()].flatMap(([c, ws]) => ws.map(w => ({ c, w })))
    .sort((a, b) => centuryRank(a.c) - centuryRank(b.c) || (a.w.year_min ?? 9999) - (b.w.year_min ?? 9999) || a.w.work - b.w.work)
    .map(({ w }) => [...new Set(w.ustc_sns.map(Number))].sort((x, y) => (year.get(x) ?? 9999) - (year.get(y) ?? 9999) || x - y));
  const seen = new Set(), first = [], rest = [];
  for (const sns of works) { if (!seen.has(sns[0])) { seen.add(sns[0]); first.push(sns[0]); } }
  for (const sns of works) for (const sn of sns.slice(1)) if (!seen.has(sn)) { seen.add(sn); rest.push(sn); }
  fs.writeFileSync(SNS_OUT, [...first, ...rest].join('\n') + '\n');
  console.log(JSON.stringify({ not_held_works: total, newspapers_left_out: newspapers,
    strata: Object.fromEntries([...strata].map(([k, v]) => [k, v.length])),
    first_editions: first.length, later_editions: rest.length, total: first.length + rest.length,
    days_at_8640: +((first.length + rest.length) / 8640).toFixed(1) }, null, 1));
  process.exit(0);
}

// Proportional allocation, largest remainder.
const keys = [...strata.keys()].sort((a, b) => String(a).localeCompare(String(b)));
const alloc = keys.map(k => {
  const exact = (WORKS * strata.get(k).length) / total;
  return { k, n: Math.floor(exact), rem: exact - Math.floor(exact) };
});
let left = WORKS - alloc.reduce((s, a) => s + a.n, 0);
for (const a of [...alloc].sort((x, y) => y.rem - x.rem)) { if (left-- <= 0) break; a.n++; }

const rand = rng(SEED);
const picked = [];
for (const a of alloc) {
  const pool = strata.get(a.k).slice().sort((x, y) => x.work - y.work);
  if (a.n > pool.length) throw new Error(`stratum ${a.k}: ${a.n} wanted, ${pool.length} available`);
  for (let i = 0; i < a.n; i++) {               // partial Fisher-Yates
    const j = i + Math.floor(rand() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
    const w = pool[i];
    const sns = [...new Set(w.ustc_sns.map(Number))]
      .sort((x, y) => (year.get(x) ?? 9999) - (year.get(y) ?? 9999) || x - y);
    picked.push({ work: w.work, century: a.k, year_min: w.year_min, author: w.author, title: w.title,
      editions_in_work: sns.length, sns: sns.slice(0, PER_WORK) });
  }
}

// Cap: first editions of every work, then second editions in draw order until MAX_SNS.
let budget = MAX_SNS - picked.length;
if (budget < 0) throw new Error(`--max-sns ${MAX_SNS} is below --works ${WORKS}`);
for (const p of picked) {
  if (p.sns.length > 1) {
    const extra = p.sns.length - 1;
    if (extra > budget) p.sns = p.sns.slice(0, 1 + budget);
    budget -= p.sns.length - 1;
  }
}

fs.writeFileSync(OUT, picked.map(p => JSON.stringify(p)).join('\n') + '\n');
const allSns = picked.flatMap(p => p.sns);
fs.writeFileSync(SNS_OUT, allSns.join('\n') + '\n');
console.log(JSON.stringify({
  not_held_works: total, newspapers_left_out: newspapers,
  strata: Object.fromEntries(keys.map(k => [k, strata.get(k).length])),
  drawn: Object.fromEntries(alloc.map(a => [a.k, a.n])),
  works: picked.length, sns: allSns.length,
  works_with_two: picked.filter(p => p.sns.length > 1).length,
}, null, 1));
