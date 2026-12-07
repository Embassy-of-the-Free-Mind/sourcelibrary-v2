#!/usr/bin/env node
/**
 * #785 instrument 3, step 3: a model judges whether any catalogue record found for a work IS an English edition of
 * that work. It sees only the work's card and the candidate records (with ids); every tool is denied (agy narrow
 * agent "translate" + the tool gate), so it cannot search and is told not to add anything from its own knowledge.
 * A catalogue capture must name a record id from the list, and the id is checked against the list.
 *
 * PRIOR ART: scripts/analysis/gap-validation-cli-adjudicate.mjs (#783/#784 web instruments: agy grounded search,
 * one work per call) — reused for the agy call pattern (agyCall + installToolGate), but it SEARCHES the web; this step
 * must not. scripts/translation-layer/03-* uses a deterministic title score instead of a same-work judgment.
 *
 * Reads:  sample-785.jsonl, harvest.jsonl (live LoC SRU / OL), local.jsonl (HathiTrust, translation_catalogs, Wikidata)
 * Writes: <out>/judge.jsonl (one row per work: candidates sent, the judge's matches, the capture flag)
 * Usage:  node judge.mjs --sample S --harvest H --local L --out DIR [--concurrency 6] [--model gemini-3.8-flash-low] [--only KEY,KEY]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agyCall, installToolGate, installNarrowAgent, gateCalls, CLI_SAFE_ARGS } from '../../lib/agy-cli.mjs';
import { POOL_HOMES } from '../../lib/agy-pools.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const OUT = arg('out'); fs.mkdirSync(OUT, { recursive: true });
const JOUT = path.join(OUT, 'judge.jsonl');
const MODEL = arg('model', 'gemini-3.8-flash-low');
const CONC = Number(arg('concurrency', 6));
const CAP = Number(arg('cap', 60));
const ONLY = arg('only') ? new Set(arg('only').split(',')) : null;
const readJ = (p) => fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const sample = readJ(arg('sample'));
const harvest = new Map(readJ(arg('harvest')).map((r) => [r.key, r]));
const local = new Map(readJ(arg('local')).map((r) => [r.key, r]));
const done = new Set(fs.existsSync(JOUT) ? readJ(JOUT).filter((r) => r.status === 'ok' || r.status === 'no_candidates').map((r) => r.key) : []);

const fold = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ſ/g, 's').toLowerCase();
// author heading dates: "Gerhard, Johann, 1582-1637" -> 1582 (birth) ; a record whose author was born after the work
// was printed cannot be its author (modern namesakes in HathiTrust / LoC author-only lookups)
const birth = (a) => { const m = String(a || '').match(/\b(1[0-9]{3})\??-/); return m ? Number(m[1]) : null; };

function candidates(w) {
  const h = harvest.get(w.key), l = local.get(w.key);
  const recs = [...(h?.records || []), ...(l?.records || [])];
  const kws = (h?.kws || []).map(fold);
  const seen = new Set(), out = [];
  for (const r of recs) {
    if (seen.has(r.id)) continue; seen.add(r.id);
    const b = birth(r.author);
    if (w.lang !== 'chinese' && b && w.print_year && b > w.print_year) continue;
    const text = fold(`${r.uniform || ''} ${r.title || ''} ${r.original_title || ''}`);
    const score = kws.filter((k) => text.includes(k)).length * 3 + (r.uniform ? 2 : 0) + (r.src?.startsWith('tc') || r.src === 'wd' ? 2 : 0) + (b ? 1 : 0);
    out.push({ ...r, _s: score });
  }
  out.sort((a, b) => b._s - a._s);
  return out.slice(0, CAP).map(({ _s, ...r }) => r);
}

const show = (r) => {
  const f = [`[${r.id}]`, r.src];
  if (r.uniform) f.push(`uniform title: ${r.uniform}`);
  if (r.original_title) f.push(`original title: ${r.original_title}`);
  f.push(`title: ${r.title}`);
  if (r.variant_titles?.length) f.push(`variant titles: ${r.variant_titles.join(' ; ')}`);
  if (r.author) f.push(`author: ${r.author}`);
  if (r.translator) f.push(`translator: ${r.translator}`);
  if (r.imprint) f.push(`imprint: ${r.imprint}`); else if (r.publisher) f.push(`publisher: ${r.publisher}`);
  if (r.year) f.push(`year: ${r.year}`);
  if (r.lang041) f.push(`041: ${r.lang041}`);
  if (r.note500) f.push(`note: ${r.note500}`);
  if (r.langs) f.push(`languages: ${r.langs.join(',')}`);
  if (r.subjects) f.push(`subjects: ${r.subjects}`);
  return f.join(' | ');
};
const card = (w) => w.lang === 'chinese'
  ? `Chinese work: ${w.title} (${w.title_pinyin || ''}), author ${w.author} (${w.author_pinyin || ''}), ${w.dynasty_group || ''}${w.composition_year_est ? `, c. ${w.composition_year_est}` : ''}`
  : `${w.lang[0].toUpperCase() + w.lang.slice(1)} work, first printed ${w.print_year}: author ${w.author || '(anonymous)'}; title "${(w.titles || [w.title]).slice(0, 3).join(' || ').slice(0, 600)}"`;

const prompt = (ws) => `You are matching library catalogue records to early printed works for a bibliographic study. For each WORK below you get the English-language catalogue records that a search by its author or title returned. Decide, for each record, whether it is an English edition of THAT SAME WORK.

Rules:
- Judge only from the records shown. Do not add any translation you know of that is not in the list, and do not guess beyond what a record's title, uniform title, author, notes and dates support. Use only record ids from the list.
- "translation": the record is an English translation of this work (complete, or substantial: most of it). A 240/uniform title like "<original title>. English" is strong evidence.
- "partial": the record contains only an excerpt, selection, or one part of this work in English.
- "english_original": this work is itself a translation FROM English and the record is the English original (or an English edition of the same underlying work).
- Not a match: a different work by the same author (check the title carefully: e.g. "De iure belli libri tres" is not "De jure belli commentationes duae"), a study, biography or commentary about the work, a non-English edition, a modern author with the same name.
- For a Chinese work, a romanized title in the record (e.g. "Shitong", "Hua jian") plus a matching subject is the key evidence.

Reply with ONE JSON array and nothing else, one object per work, in the same order:
[{"key": "<work key>", "matches": [{"id": "<record id>", "relation": "translation|partial|english_original", "why": "<one short line>"}], "verdict": "translated|partial_only|none"}]
"verdict" is "translated" if any match is "translation" or "english_original", "partial_only" if only partial matches, else "none".

${ws.map((x) => `### WORK ${x.w.key}\n${card(x.w)}\nRECORDS:\n${x.c.map(show).join('\n')}`).join('\n\n')}`;

const parse = (t) => { const s = String(t || ''); const a = s.indexOf('['), b = s.lastIndexOf(']'); if (a < 0 || b < a) return null; try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; } };

const HOMES = [undefined, ...POOL_HOMES];
let homeIx = 0;
async function judgeBatch(batch, home) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-judge-'));
  const log = installToolGate(ws, { task: 'translate' });
  const agent = installNarrowAgent(ws, 'translate');
  const t0 = Date.now();
  const r = await agyCall(['-p', prompt(batch), '--model', MODEL, ...agent, ...CLI_SAFE_ARGS], ws, { agyHome: home, purpose: 'catalogue-judge-785' });
  const tools = gateCalls(log);
  fs.rmSync(ws, { recursive: true, force: true });
  const arr = parse(r.text);
  const out = [];
  for (const { w, c } of batch) {
    const ids = new Set(c.map((x) => x.id));
    const v = Array.isArray(arr) ? arr.find((x) => x && x.key === w.key) : null;
    if (!v) { out.push({ key: w.key, lang: w.lang, status: r.cls === 'quota' ? 'quota' : 'fail', err: String(r.err || '').slice(0, 200), n_candidates: c.length }); continue; }
    const matches = (v.matches || []).filter((m) => m && ids.has(m.id));
    const bad = (v.matches || []).filter((m) => m && !ids.has(m.id)).map((m) => m.id);
    const full = matches.filter((m) => m.relation === 'translation' || m.relation === 'english_original');
    const recs = Object.fromEntries(c.filter((x) => matches.some((m) => m.id === x.id)).map((x) => [x.id, x]));
    out.push({ key: w.key, lang: w.lang, status: 'ok', model: `agy-${MODEL}`, date: new Date().toISOString(), secs: Math.round((Date.now() - t0) / 1000), tool_calls: tools,
      n_candidates: c.length, sources_sent: [...new Set(c.map((x) => x.src.split(':')[0]))], matches, invented_ids: bad,
      capture: full.length > 0, partial: !full.length && matches.some((m) => m.relation === 'partial'),
      capture_sources: [...new Set(full.map((m) => recs[m.id]?.src))], matched_records: recs });
  }
  return out;
}

const todo = sample.filter((w) => !done.has(w.key) && (!ONLY || ONLY.has(w.key)) && harvest.has(w.key) && local.has(w.key));
const f = fs.openSync(JOUT, 'a');
const write = (rows) => { for (const r of rows) fs.writeSync(f, JSON.stringify(r) + '\n'); };
// works with no candidate at all are catalogue negatives without a call
const withC = [];
for (const w of todo) { const c = candidates(w); if (!c.length) write([{ key: w.key, lang: w.lang, status: 'no_candidates', n_candidates: 0, capture: false, partial: false, matches: [] }]); else withC.push({ w, c }); }
// batches: up to 5 works and ~140 records per call
const batches = []; let cur = [], n = 0;
for (const x of withC) { if (cur.length && (cur.length >= 5 || n + x.c.length > 140)) { batches.push(cur); cur = []; n = 0; } cur.push(x); n += x.c.length; }
if (cur.length) batches.push(cur);
console.log(`${todo.length} works to do; ${withC.length} with candidates in ${batches.length} calls; ${todo.length - withC.length} with none`);
let i = 0, finished = 0, quota = 0;
async function worker(k) {
  while (i < batches.length) {
    const b = batches[i++];
    const home = HOMES[k % HOMES.length];
    const rows = await judgeBatch(b, home);
    write(rows); finished++;
    if (rows.some((r) => r.status === 'quota')) quota++;
    if (finished % 20 === 0) console.log(new Date().toISOString().slice(11, 19), `${finished}/${batches.length} calls, quota ${quota}`);
  }
}
await Promise.all(Array.from({ length: CONC }, (_, k) => worker(k)));
fs.closeSync(f);
console.log('DONE', finished, 'calls; quota', quota);
