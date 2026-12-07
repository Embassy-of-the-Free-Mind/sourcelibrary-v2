#!/usr/bin/env node
/**
 * Translation network (#937, follow-up to #889): a title-language check on EVERY edition in the frame.
 *
 * PRIOR ART: assemble.mjs guessLang() (#889) counts function words per language and needs 3 hits at a 2:1 margin, so a
 * short Latin title ("Textus prime partis cum notis", labelled Greek) or a Portuguese one labelled Spanish ("Sermam de
 * s. Joam Evangelista") passes: the #889 spot check found 4 of 26 relations wrong this way. build-network.mjs
 * looksLatin() only asks "Latin under a vernacular label". Neither is a classifier over all labels; this is one.
 *
 * Method. A multinomial naive Bayes over title words and character trigrams, trained on the USTC language_1 labels of
 * the frame itself (1450–1700, no periodicals, single-language labels). The labels are mostly right, so the model learns
 * each language's spelling; an edition is FLAGGED when the model's best language is not its label, the log-odds margin
 * over the label is at least --margin, and the best language is not one of its other USTC languages (language_2–4: a
 * bilingual edition). A flag is a candidate, not a verdict: agy reads the flagged editions that the network uses
 * (adjudicate.mjs --mode langcheck) and assemble.mjs acts only on what agy confirms.
 *
 * Reads:  <dir>/ustc-all.jsonl.gz
 * Writes: <dir>/title-lang-flags.jsonl ({sn, L, pred, margin, others, other_label}), <dir>/title-lang-report.json
 * Usage:  node scripts/analysis/translation-network-889/title-lang.mjs --dir $JOB_SCRATCH [--margin 4]
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import readline from 'node:readline';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = arg('dir', process.env.JOB_SCRATCH || '.');
const MARGIN = Number(arg('margin', 4));
const MIN_CLASS = 300; // a language needs this many training titles to be a class
const Y0 = 1450, Y1 = 1700;

const norm = (s) => String(s || '').normalize('NFC').toLowerCase().replace(/ſ/g, 's').replace(/\[[^\]]*\]/g, ' ')
  .replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
function feats(title) {
  const w = norm(title).split(' ').filter((x) => x.length >= 2).slice(0, 30);
  const f = new Set();
  for (const x of w) { f.add('w' + x); const p = ` ${x} `; for (let i = 0; i + 3 <= p.length; i++) f.add('c' + p.slice(i, i + 3)); }
  return { f, nw: w.length };
}
const isNews = (e) => /^(Newspapers|Periodicals)$/.test(e.classification_1 || '') || /^(issue|newspaper)$/i.test(e.type || '');
const capL = (x) => (x ? x[0].toUpperCase() + x.slice(1) : x);
async function* editions() {
  const rl = readline.createInterface({ input: fs.createReadStream(path.join(DIR, 'ustc-all.jsonl.gz')).pipe(zlib.createGunzip()), crlfDelay: Infinity });
  for await (const l of rl) {
    if (!l) continue; const e = JSON.parse(l);
    if (!(e.year >= Y0 && e.year <= Y1) || isNews(e) || !e.title) continue;
    const L = capL((e.language_1 || '').trim()); if (!L || L === 'Multilingual') continue;
    yield { sn: e.sn, L, others: [e.language_2, e.language_3, e.language_4].filter(Boolean).map((x) => capL(x.trim())), t: e.title };
  }
}

// pass 1: class sizes
const nL = new Map();
for await (const e of editions()) nL.set(e.L, (nL.get(e.L) || 0) + 1);
const classes = [...nL].filter(([, n]) => n >= MIN_CLASS).map(([L]) => L).sort();
const ci = new Map(classes.map((L, i) => [L, i]));
console.log('classes', classes.length, classes.map((L) => `${L}:${nL.get(L)}`).join(' '));

// pass 2: feature counts (single-language editions only train: a bilingual title is not one language's spelling)
const C = classes.length;
const counts = new Map(); const tot = new Float64Array(C); const docs = new Float64Array(C);
for await (const e of editions()) {
  const k = ci.get(e.L); if (k == null || e.others.length) continue;
  docs[k]++;
  for (const x of feats(e.t).f) { let a = counts.get(x); if (!a) { a = new Float32Array(C); counts.set(x, a); } a[k]++; tot[k]++; }
}
const V = counts.size;
const logPrior = [...docs].map((d) => Math.log((d + 1) / ([...docs].reduce((s, x) => s + x, 0) + C)));
const logDen = [...tot].map((t) => Math.log(t + V));
console.log('features', V);

// pass 3: classify every edition
const out = fs.createWriteStream(path.join(DIR, 'title-lang-flags.jsonl'));
const rep = { generated: new Date().toISOString(), margin: MARGIN, classes: Object.fromEntries(classes.map((L) => [L, nL.get(L)])), features: V,
  editions: 0, scored: 0, flagged: 0, flagged_by_pair: {}, agree: 0 };
for await (const e of editions()) {
  rep.editions++;
  const k = ci.get(e.L); if (k == null) continue;
  const { f, nw } = feats(e.t); if (nw < 2) continue;
  rep.scored++;
  const s = logPrior.slice();
  for (const x of f) { const a = counts.get(x); for (let j = 0; j < C; j++) s[j] += Math.log(((a ? a[j] : 0) + 1)) - logDen[j]; }
  let b = 0; for (let j = 1; j < C; j++) if (s[j] > s[b]) b = j;
  if (b === k) { rep.agree++; continue; }
  const margin = s[b] - s[k], pred = classes[b];
  if (margin < MARGIN) continue;
  // the title is in one of the edition's OTHER USTC languages: a bilingual edition, or a first language set wrong
  // ("Textus prime partis cum notis", Villa Dei, Zwolle 1504: Greek, then Latin). Flagged apart; agy tells them apart.
  const other = e.others.includes(pred);
  if (other) { rep.flagged_other_label = (rep.flagged_other_label || 0) + 1; } else { rep.flagged++; const pk = `${e.L}→${pred}`; rep.flagged_by_pair[pk] = (rep.flagged_by_pair[pk] || 0) + 1; }
  out.write(JSON.stringify({ sn: e.sn, L: e.L, pred, margin: Math.round(margin * 10) / 10, others: e.others.length ? e.others : undefined, other_label: other || undefined }) + '\n');
}
out.end(); await new Promise((r) => out.on('finish', r));
rep.flagged_by_pair = Object.fromEntries(Object.entries(rep.flagged_by_pair).sort((a, b) => b[1] - a[1]));
fs.writeFileSync(path.join(DIR, 'title-lang-report.json'), JSON.stringify(rep, null, 1));
console.log(JSON.stringify({ ...rep, flagged_by_pair: Object.entries(rep.flagged_by_pair).slice(0, 25) }, null, 1));
