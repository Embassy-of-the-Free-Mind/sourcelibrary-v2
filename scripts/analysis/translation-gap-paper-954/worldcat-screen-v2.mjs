#!/usr/bin/env node
/**
 * WorldCat screen and verify, second version (#954, #1217): every record a work's search returned is shown to the
 * screen (in chunks, no cut), each with what its FULL record says it contains, and the screen runs on Gemini Flash
 * through agy (the Gemini subscription). Opus then verifies only the works where the screen names a record the first
 * screen did not.
 *
 * Why: the first screen (offline-probe.mjs --stage screen, Sonnet) cut each work's record list at 12,000 characters,
 * which hid 24% of the records (worldcat-screen-replay.py), and it saw brief records only: a title, a heading, a date.
 * A translation printed inside another book is catalogued under that book's title; the full record's uniform titles,
 * analytic entries (includes[]) and contents notes are where it shows (worldcat-full-records.mjs).
 *
 * PRIOR ART: scripts/analysis/translation-gap-g-831/offline-probe.mjs — the screen and verify prompts are its prompts,
 * with the record lines extended and the chunking added; its card() is copied. The agy call shape is
 * scripts/eval/citation-benchmark-8161/engines.mjs's. It is a sibling rather than an edit because the committed
 * wave-1 and wave-2 records must stay reproducible from the first version.
 *
 * Usage:
 *   node worldcat-screen-v2.mjs --stage screen --out <dir> --full <full-records.jsonl> [--keys <json array>] [--concurrency 4]
 *     [--frame zh] [--engine agy|claude]
 *   node worldcat-screen-v2.mjs --stage verify --out <dir> --full <full-records.jsonl> [--concurrency 3]
 * Reads both waves' works.json, search.jsonl(.gz), screen.jsonl(.gz). Writes <dir>/screen-v2.jsonl and verify-v2.jsonl
 * (resumable). The work list is blind: no answer key is read here.
 *
 * --frame zh (#1304): the Chinese probe (worldcat-api-zh/) instead of the two waves. It has no first screen, so every
 * screened record is new and every work with a hit goes to Opus.
 * --engine claude (#1304): the screen prompt runs through `claude -p --model sonnet` with no tools, for when the agy
 * pools are needed elsewhere. agy stays the default, and its calls are unchanged.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { assertGeminiModel } from '../../lib/agy-cli.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const STAGE = arg('stage'), OUT = arg('out'), FULL = arg('full');
const CONC = Number(arg('concurrency', 4)), MODEL = arg('model', 'gemini-3.8-flash-low'), CHUNK = Number(arg('chunk-chars', 10000));
const FRAME = arg('frame', 'waves'), ENGINE = arg('engine', 'agy');
if (!['waves', 'zh'].includes(FRAME) || !['agy', 'claude'].includes(ENGINE)) { console.error('--frame waves|zh, --engine agy|claude'); process.exit(2); }
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');
const EV = path.join(REPO, 'scripts/analysis/eval-data/translation-gap-paper-954');
const WAVES = FRAME === 'zh' ? ['worldcat-api-zh'] : ['worldcat-api', 'worldcat-api-wave2'];
if (!STAGE || !OUT) { console.error('usage: --stage screen|verify --out <dir> --full <full-records.jsonl>'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

const readj = (f) => {
  const p = fs.existsSync(f) ? f : `${f}.gz`;
  if (!fs.existsSync(p)) return [];
  const s = p.endsWith('.gz') ? zlib.gunzipSync(fs.readFileSync(p)).toString('utf8') : fs.readFileSync(p, 'utf8');
  return s.split('\n').filter(Boolean).map((l) => JSON.parse(l));
};
const append = (f, r) => fs.appendFileSync(f, JSON.stringify(r) + '\n');
// A reply that holds two objects (an answer, then a "Correction" with a second one) fails the first-to-last-brace parse;
// only then is the LAST balanced object that parses taken, so a reply that parsed before parses the same way (#1304).
const lastObject = (text) => {
  for (let b = text.lastIndexOf('}'); b >= 0; b = text.lastIndexOf('}', b - 1)) {
    for (let a = text.lastIndexOf('{', b); a >= 0; a = text.lastIndexOf('{', a - 1)) {
      try { const o = JSON.parse(text.slice(a, b + 1)); if (o && typeof o === 'object' && ('hits' in o || 'verdict' in o)) return o; } catch { /* keep looking */ }
    }
  }
  return null;
};
const parseJson = (text) => { const a = text.indexOf('{'), b = text.lastIndexOf('}'); if (a < 0 || b < a) return null; try { return JSON.parse(text.slice(a, b + 1)); } catch { return lastObject(text); } };
async function pool(items, fn) { let i = 0; await Promise.all(Array.from({ length: CONC }, async () => { while (i < items.length) await fn(items[i++]); })); }

// Blind inputs: works (with name variants), their search records, and the first screen's hits (to know what is new).
// v1Translated: works the first verify already confirmed; a second verify cannot change their verdict, so it skips them.
const works = [], search = new Map(), v1hits = new Map(), v1Translated = new Set();
for (const d of WAVES) {
  for (const w of JSON.parse(fs.readFileSync(path.join(EV, d, 'works.json'), 'utf8'))) works.push(w);
  for (const r of readj(path.join(EV, d, 'search.jsonl'))) search.set(r.key, r.records);
  for (const r of readj(path.join(EV, d, 'screen.jsonl'))) if (!r.fail) v1hits.set(r.key, new Set((r.hits || []).map((h) => String(h.id))));
  for (const r of readj(path.join(EV, d, 'verify.jsonl'))) if (r.verdict === 'translated') v1Translated.add(r.key);
}
const full = new Map(FULL ? readj(FULL).filter((r) => r.status === 200).map((r) => [r.oclc, r]) : []);
const keysArg = arg('keys');
const scope = keysArg ? new Set(JSON.parse(fs.readFileSync(keysArg, 'utf8'))) : null;

const card = (w) => w.lang === 'chinese'
  ? `${w.key} | Chinese | ${w.title} (${w.title_pinyin || ''}) | author ${w.author} (${w.author_pinyin || ''}) | ${w.dynasty_group || ''}`
  : `${w.key} | ${w.lang} | "${(w.titles || [w.title]).slice(0, 2).join(' || ').slice(0, 300)}" | author ${w.author || 'anonymous'} | printed ${w.print_year}`;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
function recLine(i, r) {
  const f = full.get(String(r.id));
  const parts = [`[${i}] ${r.title || ''} | ${r.authors || ''} | ${r.year || ''} | ${r.type || ''} | ${r.venue || ''}`];
  if (f) {
    if (f.uniform_titles?.length) parts.push(`uniform title: ${f.uniform_titles.join('; ')}`);
    const inc = (f.creators || []).filter((c) => c.includes?.length).map((c) => `${c.name}: ${c.includes.join('; ')}`);
    if (inc.length) parts.push(`contains: ${clip(inc.join(' | '), 500)}`);
    const others = (f.creators || []).filter((c) => !c.includes?.length).map((c) => c.name).filter(Boolean);
    if (others.length) parts.push(`names: ${clip(others.join('; '), 200)}`);
    if (f.contents?.length) parts.push(`contents: ${clip(f.contents.join(' -- '), 700)}`);
    if (f.notes?.length) parts.push(`notes: ${clip(f.notes.join(' / '), 300)}`);
    if (f.subjects?.length) parts.push(`subjects: ${clip(f.subjects.join('; '), 200)}`);
  }
  return parts.join(' | ');
}
function chunks(recs) {
  const out = []; let cur = [], len = 0;
  recs.forEach((r, i) => {
    const l = recLine(i, r);
    if (cur.length && len + l.length > CHUNK) { out.push(cur); cur = []; len = 0; }
    cur.push(l); len += l.length + 1;
  });
  if (cur.length) out.push(cur);
  return out;
}

function agy(prompt) {
  return new Promise((resolve) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-screen-'));
    const t0 = Date.now();
    const args = ['-p', prompt, '--model', MODEL, '--disable-slash-commands', '--output-format', 'json', '--print-timeout', '240s'];
    assertGeminiModel(args);   // agy runs Gemini only; a --model typo must not reach a Claude pool
    const p = spawn('agy', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => {
      fs.rmSync(cwd, { recursive: true, force: true });
      try { const env = JSON.parse(out); resolve({ text: String(env.response || ''), status: env.status, usage: env.usage, wall_s: Math.round((Date.now() - t0) / 1000) }); }
      catch { resolve({ fail: `exit ${code}: ${(err || out).slice(0, 300)}`, wall_s: Math.round((Date.now() - t0) / 1000) }); }
    });
  });
}
// The screen on a Claude subscription: offline-probe.mjs's tool-less Sonnet call, with the same prompt agy gets.
function claudeScreen(prompt) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn('claude', ['-p', prompt, '--model', 'sonnet', '--strict-mcp-config', '--setting-sources', 'local', '--disable-slash-commands',
      '--no-session-persistence', '--tools', '', '--system-prompt', 'You are a careful bibliographer. Answer exactly in the requested JSON.',
      '--output-format', 'json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    const kill = setTimeout(() => p.kill('SIGTERM'), 10 * 60 * 1000);
    p.on('close', (code) => {
      clearTimeout(kill);
      try { const env = JSON.parse(out); if (env.is_error) throw new Error(); resolve({ text: String(env.result || ''), usage: env.usage, wall_s: Math.round((Date.now() - t0) / 1000) }); }
      catch { resolve({ fail: `exit ${code}: ${(err || out).slice(0, 300)}`, wall_s: Math.round((Date.now() - t0) / 1000) }); }
    });
  });
}
function claude(prompt) {   // offline-probe.mjs's lean Opus call, with WebSearch and WebFetch
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tools = ['WebSearch', 'WebFetch'];
    const p = spawn('claude', ['-p', prompt, '--model', 'opus', '--strict-mcp-config', '--setting-sources', 'local', '--disable-slash-commands',
      '--no-session-persistence', '--tools', ...tools, '--allowedTools', ...tools,
      '--system-prompt', 'You are a careful bibliographic researcher. Use the tools to search and verify, then answer exactly in the requested JSON.',
      '--output-format', 'json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    const kill = setTimeout(() => p.kill('SIGTERM'), 15 * 60 * 1000);
    p.on('close', (code) => {
      clearTimeout(kill);
      try { const env = JSON.parse(out); resolve({ text: String(env.result || ''), usage: env.usage, wall_s: Math.round((Date.now() - t0) / 1000) }); }
      catch { resolve({ fail: `exit ${code}: ${(err || out).slice(0, 300)}`, wall_s: Math.round((Date.now() - t0) / 1000) }); }
    });
  });
}

const SCREEN_OUT = path.join(OUT, 'screen-v2.jsonl'), VERIFY_OUT = path.join(OUT, 'verify-v2.jsonl');

async function screen() {
  const done = new Set(readj(SCREEN_OUT).filter((r) => !r.fail).map((r) => `${r.key}|${r.chunk}`));
  const jobs = [];
  for (const w of works) {
    if (scope && !scope.has(w.key)) continue;
    const recs = search.get(w.key) || [];
    if (!recs.length) continue;
    const cs = chunks(recs);
    cs.forEach((lines, c) => { if (!done.has(`${w.key}|${c}`)) jobs.push({ w, recs, lines, c, n: cs.length }); });
  }
  const model = ENGINE === 'claude' ? 'claude-sonnet' : MODEL;
  console.log(`screen-v2 (${model}): ${jobs.length} calls`);
  let k = 0, stopped = false;
  // agy's weekly Gemini limit is shared with every other use of this login. Read it every 100 calls and stop below
  // --min-weekly (percent remaining), so this run cannot drain it; the run resumes where it stopped.
  const MIN_WEEKLY = Number(arg('min-weekly', 4));
  const weeklyLeft = () => {
    const r = spawnSync('agy', ['-p', '/quota', '--output-format', 'json'], { encoding: 'utf8', timeout: 60000 });
    const m = /Gemini Models\tWeekly Limit Remaining\t(\d+)%/.exec(JSON.parse(r.stdout || '{}').response || '');
    return m ? Number(m[1]) : null;
  };
  const left0 = ENGINE === 'agy' ? weeklyLeft() : null;
  if (ENGINE === 'agy') console.log(`agy weekly Gemini remaining at start: ${left0}%`);
  if (left0 !== null && left0 < MIN_WEEKLY) { console.log('below the floor; not starting'); return; }
  await pool(jobs, async ({ w, recs, lines, c, n }) => {
    if (stopped) return;
    if (ENGINE === 'agy' && k && k % 100 === 0) {
      const left = weeklyLeft();
      console.log(`agy weekly Gemini remaining after ${k} calls: ${left}%`);
      if (left !== null && left < MIN_WEEKLY) { stopped = true; console.log('below the floor; stopping (resumable)'); return; }
    }
    const prompt = `An early-modern work, and library catalogue records a search returned for it. Which records COULD contain an English translation of THIS work, whole or in part? That includes a book of its own, a thesis, a journal article or chapter, an appendix, an anthology or collection that prints it among other texts, or a larger work that includes it. A record's "uniform title" (for example "<original title>. English"), "contains" entries and "contents" note are where a catalogue says a book includes a work: read them. Be generous: list a record if it plausibly contains English text of this work, even if you are unsure. Do not list studies that only discuss the work or its author, editions in the original language, or translations of other works.

WORK: ${card(w)}

RECORDS (part ${c + 1} of ${n}):
${lines.join('\n')}

Reply with ONE JSON object and nothing else: {"hits": [{"i": <record index>, "why": "<one line>"}]}`;
    const r = ENGINE === 'claude' ? await claudeScreen(prompt) : await agy(prompt);
    const o = r.text ? parseJson(r.text) : null;
    if (!o || !Array.isArray(o.hits)) {
      append(SCREEN_OUT, { key: w.key, chunk: c, fail: r.fail || r.text?.slice(0, 200) || r.status });
      if (ENGINE === 'claude' && /limit|quota|hit your/i.test(r.fail || r.text || '')) { stopped = true; console.log('usage limit; stopping (resumable)'); }
      return;
    }
    const hits = o.hits.filter((h) => recs[h.i]).map((h) => ({ id: String(recs[h.i].id), i: h.i, why: h.why }));
    append(SCREEN_OUT, { key: w.key, chunk: c, n_chunks: n, n_lines: lines.length, chunk_chars: CHUNK, model, hits, usage: r.usage, wall_s: r.wall_s });
    if (++k % 25 === 0) console.log(`screen-v2 ${k}/${jobs.length}`);
  });
}

async function verify() {
  const byKey = new Map();
  for (const r of readj(SCREEN_OUT)) if (!r.fail) { if (!byKey.has(r.key)) byKey.set(r.key, []); byKey.get(r.key).push(...r.hits); }
  const done = new Set(readj(VERIFY_OUT).filter((r) => r.verdict && r.verdict !== 'FAIL').map((r) => r.key));
  const W = new Map(works.map((w) => [w.key, w]));
  // Only the records the first screen did not name (Opus already judged those), and only on works the first verify did
  // not confirm; every other work keeps its first verdict.
  const isNew = (k, h) => !(v1hits.get(k) || new Set()).has(String(h.id));
  const todo = [...byKey].map(([k, hits]) => [k, hits.filter((h) => isNew(k, h))])
    .filter(([k, hits]) => !done.has(k) && !v1Translated.has(k) && hits.length);
  console.log(`verify-v2: ${todo.length} works with a newly screened record`);
  await pool(todo, async ([key, hits]) => {
    const w = W.get(key), recs = search.get(key);
    const uniq = [...new Map(hits.map((h) => [String(h.id), h])).values()];
    const lines = uniq.map((h, j) => `${recLine(j, recs[h.i]).replace(/^\[\d+\]/, `[${j}]`)} | ${recs[h.i].url || ''} | screen: ${h.why}`);
    const prompt = `You are a bibliographic adjudicator for a translation-history study. Three earlier instruments (two web searches and a library-catalogue lookup) found NO English translation of the work below. A search of WorldCat then returned the records listed, which a screen thought might contain English text of it. Each line gives the brief record and, where available, what the full catalogue record says the book contains. OPEN each record (WebFetch the URL; WebSearch for it if the URL fails) and decide. Report only what a page you opened shows. Do NOT answer from memory alone.

WORK: ${card(w)}

CANDIDATE RECORDS:
${lines.join('\n')}

QUESTION 1: Does any candidate contain an English translation of THIS work (the text behind the edition above, not another work by the same author, not a study that only paraphrases or quotes a line or two)?
QUESTION 2 (if yes): its EXTENT: "complete", "substantial" (most of the work, or a continuous abridgement), or "excerpt" (passages, a chapter, selections).
QUESTION 3 (if yes): its FORM: "book" (a published monograph or edition), "thesis" (dissertation), "article" (journal or chapter in a collection), "appendix" (inside a study of something else), or "other".
QUESTION 4 (if yes): is it the kind a plain web search for an English translation of this title should have found (a book catalogued as a translation), or HIDDEN (inside a thesis, article, or larger work, or catalogued only under an English title with no link to this one)?

Reply with ONE JSON object and nothing else:
{"verdict": "translated|not_translated|uncertain", "record_index": <int or null>, "extent": "complete|substantial|excerpt|null", "form": "book|thesis|article|appendix|other|null", "hidden": <true|false|null>, "english": "<translator, title, venue, year>", "source_url": "<URL you opened that shows it>", "urls_opened": [{"url": "...", "shows": "<one line>"}], "reasoning": "<<=2 sentences>"}`;
    const r = await claude(prompt);
    const o = r.text ? parseJson(r.text) : null;
    append(VERIFY_OUT, { key, lang: w.lang, model: 'claude-opus', n_hits: uniq.length, hit_ids: uniq.map((h) => h.id), wall_s: r.wall_s, usage: r.usage, raw: r.text,
      ...(o || { verdict: 'FAIL', fail: r.fail || 'no JSON' }), record_id: o && Number.isInteger(o.record_index) ? uniq[o.record_index]?.id ?? null : null });
    console.log(`verify-v2 ${key}: ${o?.verdict ?? 'FAIL'} ${o?.extent ?? ''} ${o?.form ?? ''} ${r.wall_s}s`);
    if (r.fail && /limit|quota|hit your/i.test(r.fail)) { console.log('usage limit; stopping'); process.exit(3); }
  });
}

await ({ screen, verify })[STAGE]();
