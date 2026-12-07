#!/usr/bin/env node
/**
 * Recall test cards (#783): a seeded 100 non-newspaper works per language that BOTH instruments (Gemini via agy and
 * Sonnet) read as untranslated, each enriched with what the frame knows beyond the first edition title: every edition
 * title, the USTC subject classes and the places of printing. gap-validation-cli-adjudicate.mjs --recall reads them.
 *
 * PRIOR ART: scripts/analysis/translation-share-sample.mjs — draws and writes the blind cards, but from the whole frame
 * and without USTC fields; this draws only from the works the two reads left negative, after they are in, and adds the
 * classification and places from ustc-<lang>-editions.jsonl.
 *
 * Usage: node scripts/analysis/translation-share-recall-cards.mjs --lang french [--n 100]
 *          [--graph work-graph-french.jsonl] [--editions ustc-french-editions.jsonl(.gz)]
 * Writes: scripts/output/translation-share/<lang>-recall-in.json
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(__dir, '../../scripts/output/translation-share');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const L = arg('lang'); const N = Number(arg('n', 100));
const GRAPH = arg('graph', path.join(__dir, `../output/work-graph-${L}.jsonl`));
const EDS = arg('editions', path.join(__dir, `../output/ustc-${L}-editions.jsonl`));
if (!L) throw new Error('--lang');

const lines = (p) => (p.endsWith('.gz') ? zlib.gunzipSync(fs.readFileSync(p)) : fs.readFileSync(p)).toString('utf8').split('\n').filter(Boolean);
const readV = (p) => new Map(lines(p).map((l) => JSON.parse(l)).filter((r) => r.translation_verdict && r.translation_verdict !== 'FAIL').map((r) => [r.key, r]));
const neg = (v) => v && v.translation_verdict === 'untranslated' && v.relationship !== 'container';

const frame = JSON.parse(fs.readFileSync(path.join(DIR, `${L}-frame.json`), 'utf8'));
const G = readV(path.join(DIR, `${L}-agy-verdicts.jsonl`)), S = readV(path.join(DIR, `${L}-sonnet-verdicts.jsonl`));
const nonIssue = frame.works.filter((w) => !w.periodical_issue);
const unread = nonIssue.filter((w) => !G.has(w.key) || !S.has(w.key));
// a work whose read keeps failing (a FAIL row after retries) does not hold the test back if there are at most 10 of them
const tried = new Set(['agy', 'sonnet'].flatMap((x) => lines(path.join(DIR, `${L}-${x}-verdicts.jsonl`)).map((l) => JSON.parse(l).key)));
const stuck = unread.filter((w) => tried.has(w.key));
if (unread.length && (stuck.length < unread.length || stuck.length > 10) && !process.argv.includes('--allow-partial')) throw new Error(`${unread.length} non-issue works lack a read (e.g. ${unread.slice(0, 3).map((w) => w.key)}): wait for both reads`);
const pool = nonIssue.filter((w) => neg(G.get(w.key)) && neg(S.get(w.key))).sort((a, b) => a.key.localeCompare(b.key));

let seed = 783; const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
const pick = pool.slice(0, N);

const want = new Map(pick.map((w) => [w.work, w]));
const sns = new Map();
for (const l of lines(GRAPH)) { const g = JSON.parse(l); if (want.has(g.work)) { const w = want.get(g.work);
  // The frame title joins variant titles with " || " and may differ from the graph in accents and case.
  const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  if (w.title && g.title && !w.title.split(' || ').some((t) => fold(t).startsWith(fold(g.title.slice(0, 20).trim())))) throw new Error(`work ${g.work}: graph title "${g.title}" ≠ frame "${w.title}" — wrong work graph`);
  for (const sn of g.ustc_sns) sns.set(sn, w.key); } }
const cls = new Map(), places = new Map();
for (const l of lines(EDS)) { const e = JSON.parse(l); const k = sns.get(e.sn); if (!k) continue;
  for (const [m, v] of [[cls, e.classification_1], [places, e.place]]) if (v) (m.get(k) ?? m.set(k, new Set()).get(k)).add(v); }
const works = pick.map((w) => ({ key: w.key, author: w.author, title: w.title, titles: w.titles, print_year: w.print_year, n_editions: w.n_editions,
  classification: [...(cls.get(w.key) ?? [])], places: [...(places.get(w.key) ?? [])].slice(0, 6) }));
fs.writeFileSync(path.join(DIR, `${L}-recall-in.json`), JSON.stringify({ lang: L, seed: 783, n: works.length, both_negative_non_issue: pool.length, unread_after_retries: unread.map((w) => w.key), works }, null, 1));
console.log(`${L}: ${pool.length} both-negative non-issue works; drew ${works.length}; with USTC class ${works.filter((w) => w.classification.length).length}, with place ${works.filter((w) => w.places.length).length}`);
