#!/usr/bin/env node
/**
 * Draw seeded pairs of USTC Latin editions to measure phase 11's grouping into works (#1803).
 *
 * PRIOR ART: scripts/analysis/gap-validation-cluster-audit.mjs (§5.10) audited the June
 * work_cluster_id frame one CLUSTER at a time with paid flash-lite; work-split-audit.mjs (#786)
 * audited phase-11 vernacular works one WORK at a time. Neither draws PAIRS of editions, which is
 * what a wrong-merge and a missed-merge rate over editions need, and neither touched the Latin graph.
 * 11-work-graph.mjs's own over_merge_sample (40 works, two titles each) is unjudged.
 *
 * Read-only. Reads a phase-11 build (work-graph.jsonl) and the editions cache it was built from,
 * fetches the full catalogue rows of the drawn editions from Postgres ustc_editions (SELECT only),
 * and writes, under --out:
 *   key.jsonl        one row per pair: id, arm, phase-11 answer, old work_cluster_id answer, sns, swap
 *   packets/pNN.json blind packets of ~20 pairs (shuffled; A/B order shuffled; no arm, no answer)
 *   draw-summary.json  frames and their sizes
 *
 * Arms (all weighted by edition: a random EDITION is drawn first, so an author or work is drawn in
 * proportion to its number of editions):
 *   merged   200: edition e uniform over editions in a multi-edition (non-newspaper) work; partner
 *                 uniform over the other editions of e's work.
 *   split_u  100: e uniform over editions whose author_1 spans ≥2 works; partner uniform over that
 *                 author_1's editions in OTHER works.
 *   split_r  100: as split_u, but the partner must share ≥1 rare title word (idf ≥ RARE_IDF) with e;
 *                 e is redrawn when no such partner exists.
 *   ctl_same  20: known same-work pairs from the gold works (hand-checked list below).
 *   ctl_diff  20: editions by DIFFERENT author_1 sharing a rare title word.
 *
 * Usage: node --env-file=.env.production.local scripts/eval/ustc-work-grouping-1803/draw-pairs.mjs \
 *          --graph <work-graph.jsonl> --editions <ustc-latin-editions.jsonl> --out <dir> [--seed 1803]
 */
import fs from 'fs';
import path from 'path';
import { distinctiveTokens, normTitle } from '../../translation-layer/lib.mjs';
import { newPgClient } from '../../lib/pg-client.mjs';

const argOf = (f, d) => { const i = process.argv.indexOf(f); return i === -1 ? d : process.argv[i + 1]; };
const GRAPH = argOf('--graph'), EDS = argOf('--editions'), OUT = argOf('--out');
const SEED = Number(argOf('--seed', 1803));
const N = { merged: 200, split_u: 100, split_r: 100, ctl_same: 20, ctl_diff: 20 };
const PACKET = 20;
const RARE_IDF = 6.0; // phase 11's STRONG_IDF: a token in ≤ ~1,240 of 499,604 Latin editions
if (!GRAPH || !EDS || !OUT) { console.error('need --graph --editions --out'); process.exit(1); }

// mulberry32
let s = SEED >>> 0;
const rnd = () => { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const readJsonl = (p) => fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const orth = (x) => (x || '').replace(/[vV]/g, 'u').replace(/[jJ]/g, 'i');

// --- editions + works ---
const ed = new Map();
for (const e of readJsonl(EDS)) if (e.sn && !ed.has(e.sn)) ed.set(e.sn, e);
const workOf = new Map(), works = [];
for (const w of readJsonl(GRAPH)) {
  if (w.newspaper || !w.ustc_sns?.length) continue;
  const sns = w.ustc_sns.filter((sn) => ed.has(sn));
  if (!sns.length) continue;
  works.push({ id: w.work, sns });
  for (const sn of sns) workOf.set(sn, w.work);
}
const workSize = new Map(works.map((w) => [w.id, w.sns.length]));
const membersOf = new Map(works.map((w) => [w.id, w.sns]));
console.log(`editions ${ed.size} | non-newspaper works with an sn ${works.length} | editions placed ${workOf.size}`);

// rare tokens per edition (IDF over all editions' distinctive tokens, as phase 11 counts them)
const df = new Map();
const toks = new Map();
for (const [sn, e] of ed) { const t = [...new Set(distinctiveTokens(orth(e.title)))]; toks.set(sn, t); for (const x of t) df.set(x, (df.get(x) || 0) + 1); }
const U = ed.size;
const idf = (t) => Math.log((U + 1) / ((df.get(t) || 0) + 1));
const rareSet = new Map();
for (const [sn, t] of toks) rareSet.set(sn, new Set(t.filter((x) => idf(x) >= RARE_IDF)));

// --- author index (author_1 exact) ---
const byAuthor = new Map();
for (const sn of workOf.keys()) { const a = (ed.get(sn).author_1 || '').trim(); if (!a) continue; if (!byAuthor.has(a)) byAuthor.set(a, []); byAuthor.get(a).push(sn); }
const multiWorkAuthor = new Set([...byAuthor].filter(([, l]) => new Set(l.map((x) => workOf.get(x))).size >= 2).map(([a]) => a));

const used = new Set();
const pairKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
const pairs = [];
const add = (arm, a, b, extra = {}) => { used.add(pairKey(a, b)); pairs.push({ arm, a, b, ...extra }); };

// merged
const mergedPool = [...workOf.keys()].filter((sn) => workSize.get(workOf.get(sn)) >= 2);
while (pairs.filter((p) => p.arm === 'merged').length < N.merged) {
  const a = pick(mergedPool); const b = pick(membersOf.get(workOf.get(a)).filter((x) => x !== a));
  if (used.has(pairKey(a, b))) continue;
  add('merged', a, b, { work_size: workSize.get(workOf.get(a)) });
}
// split arms
const splitPool = [...workOf.keys()].filter((sn) => multiWorkAuthor.has((ed.get(sn).author_1 || '').trim()));
for (const arm of ['split_u', 'split_r']) {
  let tries = 0;
  while (pairs.filter((p) => p.arm === arm).length < N[arm]) {
    if (++tries > 1e6) throw new Error(`cannot fill ${arm}`);
    const a = pick(splitPool); const au = ed.get(a).author_1.trim();
    let cand = byAuthor.get(au).filter((x) => workOf.get(x) !== workOf.get(a));
    if (arm === 'split_r') { const ra = rareSet.get(a); cand = cand.filter((x) => [...rareSet.get(x)].some((t) => ra.has(t))); }
    if (!cand.length) continue;
    const b = pick(cand);
    if (used.has(pairKey(a, b))) continue;
    add(arm, a, b);
  }
}
// controls: gold same-work (title must be the bare work, not a commentary on it or an omnibus)
const gold = [
  ['Imitatio', /kempis/i, /^\s*(de )?imitatione? christi/i, /comment|paraphras|concord|meditat/i],
  ['Adagia', /erasm/i, /^\s*(des\.? )?(erasmi )?(roterodami )?adagi/i, /epitom|comment|select/i],
  ['Consolatio', /boet/i, /consolation[ei]s? philosophiae/i, /comment|explanat|expositio/i],
  ['Aeneid', /vergil|virgil/i, /^\s*(p\.? )?(virgilii |vergilii )?(maronis )?aene[ia]d/i, /comment|explicat|annotat|travest|cento/i],
];
const goldSns = gold.map(([label, ar, tr, ex]) => [label, [...workOf.keys()].filter((sn) => { const e = ed.get(sn); return ar.test(e.author_1 || '') && tr.test(e.title || '') && !ex.test(e.title || ''); })]);
for (let k = 0; k < N.ctl_same; k++) {
  const [label, l] = goldSns[k % goldSns.length];
  let a, b; do { a = pick(l); b = pick(l); } while (a === b || used.has(pairKey(a, b)));
  add('ctl_same', a, b, { gold: label });
}
// controls: different author_1, sharing a rare title word
const allSn = [...workOf.keys()];
const byRare = new Map();
for (const sn of allSn) for (const t of rareSet.get(sn)) { if (!byRare.has(t)) byRare.set(t, []); byRare.get(t).push(sn); }
while (pairs.filter((p) => p.arm === 'ctl_diff').length < N.ctl_diff) {
  const a = pick(allSn); const ra = [...rareSet.get(a)]; if (!ra.length) continue;
  const aa = (ed.get(a).author_1 || '').trim(); if (!aa) continue;
  const cand = byRare.get(pick(ra)).filter((x) => { const bx = (ed.get(x).author_1 || '').trim(); return bx && bx !== aa; });
  if (!cand.length) continue;
  const b = pick(cand); if (used.has(pairKey(a, b))) continue;
  add('ctl_diff', a, b);
}

// --- full catalogue rows for every drawn edition ---
const sns = [...new Set(pairs.flatMap((p) => [p.a, p.b]))];
const c = newPgClient(); await c.connect();
const { rows } = await c.query(`select sn, author_1, author_role_1, author_2, author_3, title, imprint, colophon, place, printer_1, printer_2, year, format, pagination, classification_1, language_1, language_2, work_cluster_id from ustc_editions where sn = any($1::int[])`, [sns]);
await c.end();
const full = new Map(rows.map((r) => [r.sn, r]));
const missing = sns.filter((sn) => !full.has(sn));
if (missing.length) console.warn(`⚠️ ${missing.length} drawn sns not in Postgres: ${missing.slice(0, 10)}`);
let titleDrift = 0;
for (const sn of sns) if (full.has(sn) && normTitle(full.get(sn).title) !== normTitle(ed.get(sn).title)) titleDrift++;
console.log(`fetched ${rows.length}/${sns.length} rows; titles differing from the build's cache: ${titleDrift}`);

const show = (r) => ({
  author: r.author_1 || null, author_role: r.author_role_1 || null,
  other_authors: [r.author_2, r.author_3].filter(Boolean),
  title: r.title, imprint: r.imprint || null, colophon: r.colophon || null,
  place: r.place || null, printer: [r.printer_1, r.printer_2].filter(Boolean).join('; ') || null,
  year: r.year, format: r.format || null, pagination: r.pagination || null,
  language: [r.language_1, r.language_2].filter(Boolean).join(', '),
});

// --- blind ids, shuffle, A/B swap, packets ---
shuffle(pairs);
const key = [];
const items = [];
pairs.forEach((p, i) => {
  const id = `Q${String(i + 1).padStart(3, '0')}`;
  const swap = rnd() < 0.5;
  const [A, B] = swap ? [p.b, p.a] : [p.a, p.b];
  const ra = full.get(A) || ed.get(A), rb = full.get(B) || ed.get(B);
  key.push({ id, ...p, sn_A: A, sn_B: B, swap,
    p11_same: workOf.get(p.a) === workOf.get(p.b),
    old_same: (full.get(p.a)?.work_cluster_id ?? ed.get(p.a).work_cluster_id) === (full.get(p.b)?.work_cluster_id ?? ed.get(p.b).work_cluster_id),
    same_author_1: (ed.get(p.a).author_1 || '') === (ed.get(p.b).author_1 || ''),
    work_size_a: workSize.get(workOf.get(p.a)), work_size_b: workSize.get(workOf.get(p.b)) });
  items.push({ id, A: show(ra), B: show(rb) });
});
fs.mkdirSync(path.join(OUT, 'packets'), { recursive: true });
fs.writeFileSync(path.join(OUT, 'key.jsonl'), key.map((r) => JSON.stringify(r)).join('\n') + '\n');
for (let p = 0; p * PACKET < items.length; p++) {
  fs.writeFileSync(path.join(OUT, 'packets', `p${String(p + 1).padStart(2, '0')}.json`), JSON.stringify(items.slice(p * PACKET, (p + 1) * PACKET), null, 1));
}
const summary = {
  seed: SEED, graph: GRAPH, editions_file: EDS, rare_idf: RARE_IDF,
  frames: {
    merged: { editions_in_multi_edition_works: mergedPool.length, multi_edition_works: works.filter((w) => w.sns.length >= 2).length },
    split: { authors_spanning_2plus_works: multiWorkAuthor.size, editions_of_those_authors: splitPool.length },
    gold: Object.fromEntries(goldSns.map(([l, x]) => [l, x.length])),
  },
  pairs: Object.fromEntries(Object.keys(N).map((a) => [a, pairs.filter((p) => p.arm === a).length])),
  packets: Math.ceil(items.length / PACKET), title_drift_vs_cache: titleDrift, missing_in_pg: missing.length,
};
fs.writeFileSync(path.join(OUT, 'draw-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
