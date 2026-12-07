#!/usr/bin/env node
/**
 * Instrument check for a Sanskrit translation census (#1304 part 2): do the two web-search models find the
 * English translation of a Sanskrit work named by its Catalogus Catalogorum headword (IAST), and do they
 * record German or French translations? A feasibility read on ~40 cards (famous controls + obscure draws),
 * not an estimate.
 *
 * PRIOR ART: scripts/analysis/gap-validation-cli-adjudicate.mjs — the same two engines (agy Gemini 3.8 Flash
 * low with a search-only tool gate; lean `claude -p` with WebSearch/WebFetch). Its prompts are written for an
 * "early-modern <language> work" with a print year; a Sanskrit headword has no print, no date and often no
 * author, and the question adds non-English European translations, so the prompt here is new. The call
 * plumbing is copied from it (agyCall, installToolGate, the claude flags) so the two read alike.
 *
 * Input:  --in cards.json  {"works":[{key, iast, author, subject, description}]}  (stratum is never shown)
 * Output: --out verdicts.jsonl, one row per (card, engine); resumable.
 * Usage:  node instrument-check.mjs --in cards.json --out v.jsonl --engine agy|claude [--model sonnet] [--concurrency 4]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { agyCall, installToolGate, gateCalls, CLI_SAFE_ARGS } from '../../lib/agy-cli.mjs';

// Copied from gap-validation-cli-adjudicate.mjs (importing it would run that script's top level).
function parseVerdict(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0) return null;
  const tail = text.slice(a).replace(/[\s,"]*}?\s*$/, '');
  for (const t of [text.slice(a, b + 1), text.slice(a, b) + '"}', text.slice(a, b) + '"]}', tail + '}', tail + '"}', tail + '"]}']) {
    try { const o = JSON.parse(t); if (o.translation_verdict) return o; } catch { /* next */ }
  }
  return null;
}

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const IN = arg('in'), OUT = arg('out'), ENGINE = arg('engine', 'agy'), MODEL = arg('model', 'sonnet');
const AGY_MODEL = arg('agy-model', 'gemini-3.8-flash-low');
const CONC = Number(arg('concurrency', 4));
if (!IN || !OUT) { console.error('need --in and --out'); process.exit(2); }

const works = JSON.parse(fs.readFileSync(IN, 'utf8')).works;
const done = new Set(fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  .filter((r) => r.translation_verdict !== 'FAIL').map((r) => r.key) : []);
const todo = works.filter((w) => !done.has(w.key));

const card = (w) => [
  `Title (IAST, as registered in Aufrecht's Catalogus Catalogorum, 1891-1903): ${w.iast}`,
  w.author ? `Author: ${w.author}` : 'Author: not given in the register',
  w.subject ? `Subject: ${w.subject}` : null,
  w.description ? `Aufrecht's entry (his abbreviations; numbers are manuscript catalogue references): ${w.description}` : null,
].filter(Boolean).join('\n');

const prompt = (w) => `You are a bibliographic adjudicator for a translation-history study. Investigate ONE Sanskrit work using REAL web search: Google Books, archive.org, HathiTrust, WorldCat, the major series (Sacred Books of the East, Harvard Oriental Series, Clay Sanskrit Library, Murty Classical Library), Karl Potter's Bibliography of Indian Philosophies, and Indological bibliographies. Search the IAST title, the title without diacritics, and common anglicised spellings. Do NOT answer from memory alone.

${card(w)}

Questions:
(1) Has THIS work ever been published in an English translation, complete or substantial, by anyone, at any date? Excerpts, an anthology selection, or a translation inside a study of a few verses are "partial". A summary, a description, or a catalogue entry does NOT count. A translation of a different work with a similar title does NOT count: Sanskrit titles repeat (many works share a title; a commentary is a different work from its root text).
(2) Has it been published in German or French (or another European language) translation? Name the language.
(3) Is the title ambiguous (several distinct works go by it)? If so, say which one you answered for.
Be skeptical of your own knowledge: only assert a translation that a search result actually shows. Never invent translators or years. If nothing turns up after a real search, the answer is "untranslated".

Reply with ONE JSON object and nothing else:
{"translation_verdict": "translated|untranslated|uncertain", "relationship": "same_work|partial|none", "translator": "<string>", "translation_year": "<string>", "evidence_url": "<string>", "other_european": [{"language": "German|French|...", "translator": "<string>", "year": "<string>", "url": "<string>"}], "ambiguous_title": true|false, "composition_period": "<string or unknown>", "evidence_strength": "strong|moderate|weak", "queries": ["..."], "reasoning": "<<=2 sentences>"}`;

async function runAgy(w) {
  const t0 = Date.now();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-search-'));
  const log = installToolGate(ws, { task: 'search' });
  const r = await agyCall(['-p', prompt(w), '--model', AGY_MODEL, ...CLI_SAFE_ARGS], ws);
  const tools = gateCalls(log);
  fs.rmSync(ws, { recursive: true, force: true });
  const row = { key: w.key, model: `agy-${AGY_MODEL}`, date: new Date().toISOString(), wall_s: Math.round((Date.now() - t0) / 1000), usage: r.usage, tool_calls: tools, raw: r.text };
  if (r.cls) Object.assign(row, { translation_verdict: 'FAIL', fail: `${r.cls}: ${(r.err || r.text || '').slice(0, 300)}` });
  else Object.assign(row, parseVerdict(r.text || '') ?? { translation_verdict: 'FAIL', fail: 'no JSON in reply' });
  if (!row.fail && !tools.some((t) => t === 'search_web')) row.no_search = true;
  fs.appendFileSync(OUT, JSON.stringify(row) + '\n');
  return row;
}

function runClaude(w) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn('claude', ['-p', prompt(w), '--model', MODEL, '--strict-mcp-config', '--setting-sources', 'local',
      '--disable-slash-commands', '--no-session-persistence', '--tools', 'WebSearch', 'WebFetch', '--allowedTools', 'WebSearch', 'WebFetch',
      '--system-prompt', 'You are a careful bibliographic researcher. Use the tools to search and verify, then answer exactly in the requested JSON.',
      '--output-format', 'json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    const kill = setTimeout(() => p.kill('SIGTERM'), 15 * 60 * 1000);
    p.on('close', (code) => {
      clearTimeout(kill);
      const row = { key: w.key, model: `claude-${MODEL}`, date: new Date().toISOString(), wall_s: Math.round((Date.now() - t0) / 1000) };
      try {
        const env = JSON.parse(out);
        row.usage = env.usage; row.num_turns = env.num_turns; row.raw = env.result;
        Object.assign(row, parseVerdict(String(env.result || '')) ?? { translation_verdict: 'FAIL', fail: 'no JSON in reply' });
      } catch { Object.assign(row, { translation_verdict: 'FAIL', fail: `exit ${code}: ${(err || out).slice(0, 300)}` }); }
      fs.appendFileSync(OUT, JSON.stringify(row) + '\n');
      resolve(row);
    });
  });
}

let i = 0;
async function worker() {
  while (i < todo.length) {
    const w = todo[i++];
    const r = await (ENGINE === 'agy' ? runAgy(w) : runClaude(w));
    console.log(`${r.key} ${r.translation_verdict} ${r.fail || ''} ${r.wall_s}s`);
  }
}
await Promise.all(Array.from({ length: Math.min(CONC, todo.length) }, worker));
