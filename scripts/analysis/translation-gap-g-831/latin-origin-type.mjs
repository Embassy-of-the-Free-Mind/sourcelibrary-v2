#!/usr/bin/env node
/**
 * #831 part 1b + 2 (Latin): one Opus read per Latin positive of the n=1,000 validation (§5, #2684) and the #785
 * catalogue additions. It opens the sources and returns, in one reply, what #783 got from two passes:
 * the ORIGIN of the English (N/V/E/X, as `--verify`), the FIRST English year, and the TYPE of the fullest English
 * (as `--type`): complete_modern | complete_pre1900 | abridged | partial, with `scholarly`.
 *
 * PRIOR ART: scripts/analysis/gap-validation-cli-adjudicate.mjs (#783 branch: `--verify` and `--type` prompts and the
 * lean `claude -p` call, copied here word for word where they apply). It is not extended in place because it conflicts
 * between main and the unmerged #783 PR (#807), and its `--verify` needs A/B verdict files in the vernacular layout;
 * the Latin reads (gap-validation-{gemini,claude,tiebreak}-verdicts.jsonl) are a different shape. Combining the two
 * questions halves the Opus calls (256 instead of 512).
 *
 * Input:  --sample <sample-785.jsonl> (rows with lang latin, final translated) and --works <works.jsonl from #785
 *         build_works.py> for the catalogue additions; the earlier Latin reads are read from eval-data.
 * Output: --out <jsonl>, one row per work, appended as each returns (resumable).
 * Usage:  node latin-origin-type.mjs --sample S --works W --out O [--concurrency 3] [--limit N]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const EVAL = path.join(__dir, '..', 'eval-data');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const CONC = Number(arg('concurrency', 3)), LIMIT = Number(arg('limit', 1e9)), OUT = arg('out');
const readj = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

const added = new Set(readj(arg('works')).filter((r) => r.lang === 'latin' && r.added_by).map((r) => r.key));
const works = readj(arg('sample')).filter((r) => r.lang === 'latin' && (r.final === 'translated' || added.has(r.key)));
const reads = {};
for (const [name, f] of [['gemini', 'gap-validation-gemini-verdicts.jsonl'], ['claude', 'gap-validation-claude-verdicts.jsonl'], ['tiebreak', 'gap-validation-tiebreak-verdicts.jsonl']])
  for (const r of readj(path.join(EVAL, f))) (reads[r.key] ??= {})[name] = { verdict: r.translation_verdict, relationship: r.relationship, prior: r.prior, evidence_url: r.evidence_url };
const ver = new Map(readj(arg('verify', '/dev/null')).map((r) => [r.key, r]));

const done = new Set(fs.existsSync(OUT) ? readj(OUT).filter((r) => r.translation_verdict !== 'FAIL').map((r) => r.key) : []);
const todo = works.slice(0, LIMIT).filter((w) => !done.has(w.key));
console.log(`${works.length} Latin positives (${added.size} catalogue additions); ${done.size} done; ${todo.length} to run`);

const prompt = (w) => {
  const ev = { ...(reads[w.key] || {}) };
  const v = ver.get(w.key);
  if (v) ev.catalogue_check = { verdict: v.translation_verdict, relationship: v.relationship, first_english: v.first_english, first_english_source: v.first_english_source };
  return `You are a bibliographic adjudicator for a translation-history study. Earlier readers say this Latin work, printed 1400–1700, exists in English. Check that claim with REAL web search, opening the pages (WebFetch). Report only what a page you opened shows. Do NOT answer from memory alone.

WORK: "${w.title}"
AUTHOR: ${w.author || 'unknown (anonymous in the catalogue)'}
FIRST PRINTED: ${w.print_year}

EARLIER READS (unverified): ${JSON.stringify(ev)}

QUESTION 1: Has THIS specific work (the text behind this Latin edition) ever been published in English, complete or substantial, by anyone, at any date? A Latin reprint, a facsimile, an English summary or encyclopaedia entry, or a translation of a different work does NOT count; an English translation published by Source Library (sourcelibrary.org) never counts. If only excerpts exist, answer "translated" with type "partial" below. If it is a multi-work container where "a translation" is ill-defined, relationship "container".

QUESTION 2 (only if translated): ORIGIN of the Latin text relative to the English, one letter:
 - "N": composed in Latin (the English is, or could be, a translation of a Latin original — ancient, medieval or Renaissance);
 - "V": the Latin edition is itself a translation of a work composed in a third language (Greek, Hebrew, Arabic, Italian, French …), and the English was made from that work or another version, not from this Latin;
 - "E": the Latin edition is a translation FROM English, or the English text is the original;
 - "X": the evidence does not support an English version of this work (use with verdict "untranslated").
QUESTION 3 (only if translated): the YEAR the FIRST English version was published (the earliest you can document), and the page that documents it.
QUESTION 4 (only if translated): the TYPE of the FULLEST English version that exists, one of:
 - "complete_modern": a complete translation published 1900 or later (say in "scholarly" whether it is a scholarly edition: introduction, notes, apparatus, academic press or series);
 - "complete_pre1900": a complete translation, the fullest of which was published before 1900;
 - "abridged": an abridgement, paraphrase or adaptation (no complete one exists);
 - "partial": only an excerpt or a part (say where in "partial_where": anthology, article, appendix, thesis, other).

Reply with ONE JSON object and nothing else, with these fields:
{"translation_verdict": "translated|untranslated|uncertain", "relationship": "same_work|different_source_language|partial|container|none", "composition_era": "antiquity|medieval|renaissance_early_modern|unknown", "composition_language": "<string>", "origin": "N|V|E|X|null", "origin_evidence": "<one sentence>", "first_english_year": <integer or null>, "first_english": "<translator, title, place, year>", "first_english_source": "<URL>", "translation_type": "complete_modern|complete_pre1900|abridged|partial|null", "scholarly": <true|false|null>, "partial_where": "anthology|article|appendix|thesis|other|null", "fullest_english": "<translator, title, place, year>", "urls_opened": [{"url": "...", "shows": "<one line>"}], "evidence_strength": "strong|moderate|weak", "reasoning": "<<=2 sentences>"}`;
};

function parseVerdict(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  for (const t of [text.slice(a, b + 1), text.slice(a, b) + '"}', text.slice(a, b) + '"]}']) {
    try { const o = JSON.parse(t); if (o.translation_verdict) return o; } catch { /* next */ }
  }
  return null;
}

function runOne(w) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn('claude', ['-p', prompt(w), '--model', 'opus', '--strict-mcp-config', '--setting-sources', 'local',
      '--disable-slash-commands', '--no-session-persistence', '--tools', 'WebSearch', 'WebFetch', '--allowedTools', 'WebSearch', 'WebFetch',
      '--system-prompt', 'You are a careful bibliographic researcher. Use the tools to search and verify, then answer exactly in the requested JSON.',
      '--output-format', 'json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    const kill = setTimeout(() => p.kill('SIGTERM'), 15 * 60 * 1000);
    p.on('close', (code) => {
      clearTimeout(kill);
      const row = { key: w.key, lang: 'latin', stratum: w.stratum, era_rule: w.era, catalogue_added: added.has(w.key), model: 'claude-opus', date: new Date().toISOString(), wall_s: Math.round((Date.now() - t0) / 1000) };
      try {
        const env = JSON.parse(out);
        row.usage = env.usage; row.num_turns = env.num_turns; row.raw = env.result;
        Object.assign(row, parseVerdict(String(env.result || '')) ?? { translation_verdict: 'FAIL', fail: `no JSON in reply: ${String(env.result || '').slice(0, 200)}` });
      } catch { Object.assign(row, { translation_verdict: 'FAIL', fail: `exit ${code}: ${(err || out).slice(0, 300)}` }); }
      fs.appendFileSync(OUT, JSON.stringify(row) + '\n');
      resolve(row);
    });
  });
}

let i = 0, n = 0;
async function worker() {
  while (i < todo.length) {
    const r = await runOne(todo[i++]);
    n++;
    console.log(`${new Date().toISOString().slice(11, 19)} ${n}/${todo.length} ${r.key} ${r.translation_verdict} ${r.origin ?? ''} ${r.translation_type ?? ''} ${r.wall_s}s${r.fail ? ' ' + r.fail.slice(0, 120) : ''}`);
    if (r.fail && /limit|quota|rate|hit your/i.test(r.fail)) { console.log('usage limit reached; stopping (resume later)'); process.exit(3); }
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
