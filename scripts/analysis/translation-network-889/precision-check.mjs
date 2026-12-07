#!/usr/bin/env node
/**
 * Translation network (#889), step 4: precision of the relations, from an Opus read of a seeded random 200.
 *
 * PRIOR ART: the #783 Opus verify reads (gap-validation-cli-adjudicate.mjs --verify) check one work's English; here each
 * item is one relation (a version of a work in a target language, and its source), checked against sources the reader
 * opens. Packets are read by Opus subagents of the job session (subscription), not by a script: this file draws the
 * sample (--draw) and scores the verdicts (--score).
 *
 *   --draw  --n 200 --packets 10   → <dir>/precision/sample.jsonl, packet-01.json … (seed 889; simple random sample
 *                                    of all relations, so precision is per relation; strata reported separately)
 *   --score                        → <dir>/precision.json from <dir>/precision/verdicts-*.jsonl
 *   --flow vernacular-latin        (#937) draw only relations INTO Latin FROM a vernacular (not Latin, Greek, Hebrew, Arabic,
 *                                  Aramaic, Syriac): the flow whose share is the paper's headline, measured on its own
 * Verdict row: {"id", "match": "yes|no|unsure", "direction": "yes|no|unsure", "true_source": "<lang|null>", "note", "urls": []}
 */
import fs from 'node:fs';
import path from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = arg('dir', process.env.JOB_SCRATCH || '.');
// --sub: a second draw (e.g. precision2, seed 8892) after the filters the first draw led to; --exclude <dir>: skip items already read there
const SUB = arg('sub', 'precision');
const PD = path.join(DIR, SUB);
fs.mkdirSync(PD, { recursive: true });
const wilson = (k, n, z = 1.96) => { if (!n) return null; const p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return { k, n, p, lo: Math.max(0, c - h), hi: Math.min(1, c + h) }; };
let seed = Number(arg('seed', 889)); const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

if (process.argv.includes('--draw')) {
  const N = Number(arg('n', 200)), P = Number(arg('packets', 10));
  const rels = fs.readFileSync(path.join(DIR, 'relations.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((r) => r.trans_year >= 1450 && r.trans_year <= 1700);
  const FLOW = arg('flow', null);
  const CLASSICAL = ['Latin', 'Greek', 'Hebrew', 'Arabic', 'Aramaic', 'Syriac'];
  const inFlow = (r) => !FLOW || (FLOW === 'vernacular-latin' && r.target === 'Latin' && !CLASSICAL.includes(r.source));
  if (FLOW && FLOW !== 'vernacular-latin') throw new Error(`unknown --flow ${FLOW}`);
  const EXCL = arg('exclude', null);
  const seen = new Set((EXCL ? EXCL.split(',') : []).flatMap((d) => fs.readFileSync(path.join(DIR, d, 'sample.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).rid)));
  const pick = rels.map((r) => [rnd(), r]).sort((a, b) => a[0] - b[0]).map((x) => x[1]).filter((r) => inFlow(r) && !seen.has(`${r.cid}:${r.target}`)).slice(0, N);
  const ID = { precision: 'P', precision2: 'Q', precision3: 'R', precision4: 'S', precision5: 'T' }[SUB] || 'X';
  const items = pick.map((r, i) => ({ id: `${ID}${String(i + 1).padStart(3, '0')}`, rid: `${r.cid}:${r.target}`, kind: r.kind, rule: r.rule,
    claim: r.kind === 'matched'
      ? `The ${r.target} edition (first ${r.trans_year}) is a translation of the same work as the ${r.original} edition (first ${r.orig_year}); it was translated from ${r.source}.`
      : `The ${r.target} edition (${r.trans_year}) is a translation from ${r.source} (its title page says so).`,
    author: r.author, original_side: r.orig_sn ? { lang: r.original, year: r.orig_year, ustc: r.orig_sn, url: `https://www.ustc.ac.uk/editions/${r.orig_sn}`, title: r.orig_title } : null,
    translation_side: { lang: r.target, year: r.trans_year, ustc: r.trans_sn, url: `https://www.ustc.ac.uk/editions/${r.trans_sn}`, title: r.trans_title },
    claimed_source: r.source }));
  fs.writeFileSync(path.join(PD, 'sample.jsonl'), items.map((x) => JSON.stringify(x)).join('\n') + '\n');
  const per = Math.ceil(items.length / P);
  for (let p = 0; p < P; p++) fs.writeFileSync(path.join(PD, `packet-${String(p + 1).padStart(2, '0')}.json`), JSON.stringify(items.slice(p * per, (p + 1) * per), null, 1));
  const kinds = {}; for (const x of items) kinds[x.kind] = (kinds[x.kind] || 0) + 1;
  console.log(`drew ${items.length} of ${rels.filter(inFlow).length}${FLOW ? ` in flow ${FLOW}` : ''} (${seen.size} excluded as read before)`, kinds);
}

if (process.argv.includes('--score')) {
  const sample = new Map(fs.readFileSync(path.join(PD, 'sample.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => { const x = JSON.parse(l); return [x.id, x]; }));
  const v = fs.readdirSync(PD).filter((f) => /^verdicts-.*\.jsonl$/.test(f)).flatMap((f) => fs.readFileSync(path.join(PD, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
  const byId = new Map(v.map((x) => [x.id, x]));
  const strata = { all: () => true, matched: (s) => s.kind === 'matched', statement_only: (s) => s.kind === 'statement_only' };
  const rules = [...new Set([...sample.values()].map((s) => s.rule))];
  for (const r of rules) strata[`rule:${r}`] = (s) => s.rule === r;
  const out = { generated: new Date().toISOString(), drawn: sample.size, read: byId.size, match: {}, direction_given_match: {}, both: {}, unsure: {} };
  for (const [k, sel] of Object.entries(strata)) {
    const ids = [...sample.values()].filter(sel).map((s) => s.id).filter((id) => byId.has(id));
    const rows = ids.map((id) => byId.get(id));
    const sure = rows.filter((r) => r.match !== 'unsure' && !(r.match === 'yes' && r.direction === 'unsure'));
    out.unsure[k] = rows.length - sure.length;
    out.match[k] = wilson(sure.filter((r) => r.match === 'yes').length, sure.length);
    const m = sure.filter((r) => r.match === 'yes');
    out.direction_given_match[k] = wilson(m.filter((r) => r.direction === 'yes').length, m.length);
    out.both[k] = wilson(sure.filter((r) => r.match === 'yes' && r.direction === 'yes').length, sure.length);
  }
  // the true source languages the reader gave where the direction failed
  out.direction_errors = v.filter((r) => r.match === 'yes' && r.direction === 'no').map((r) => ({ id: r.id, claimed: sample.get(r.id)?.claimed_source, true_source: r.true_source, rule: sample.get(r.id)?.rule }));
  fs.writeFileSync(path.join(DIR, `${SUB}.json`), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
}
