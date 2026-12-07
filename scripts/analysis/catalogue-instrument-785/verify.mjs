#!/usr/bin/env node
/**
 * #785 step 4: an Opus check (claude -p, subscription) of catalogue captures, in the shape of #783's --verify read so
 * the rows merge with its verdicts: translation_verdict, relationship, origin N/V/E/X, first English year.
 *
 * Who is checked (--keys): every work the catalogue judge captured that the web instruments' verified truth does not
 * already call translated (a catalogue-only find, or a catalogue claim on a work #783/#784 rejected), plus a seeded
 * draw of catalogue captures on confirmed positives to measure the judge's precision. The read is told the catalogue
 * records the judge matched and may open them and search the web: verifying a capture is not capturing, so the
 * catalogue instrument itself stays free of web search.
 *
 * PRIOR ART: scripts/analysis/gap-validation-cli-adjudicate.mjs --verify (#783, PR #807) — same questions, origin tags
 * and claude -p flags; it takes two adjudicators' verdicts as its input, not catalogue records, so the prompt differs.
 *
 * Usage: node verify.mjs --sample S --judge J --keys k1,k2|@file --out O [--model opus] [--concurrency 3]
 */
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const readJ = (p) => fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const OUT = arg('out'), MODEL = arg('model', 'opus'), CONC = Number(arg('concurrency', 3));
const sample = new Map(readJ(arg('sample')).map((w) => [w.key, w]));
const judge = new Map(readJ(arg('judge')).map((r) => [r.key, r]));
let keys = arg('keys'); keys = keys.startsWith('@') ? fs.readFileSync(keys.slice(1), 'utf8').split(/\s+/).filter(Boolean) : keys.split(',');
const done = new Set(fs.existsSync(OUT) ? readJ(OUT).filter((r) => r.translation_verdict && r.translation_verdict !== 'FAIL').map((r) => r.key) : []);
const todo = keys.filter((k) => !done.has(k));

const LW = { german: 'German', french: 'French', italian: 'Italian', spanish: 'Spanish', dutch: 'Dutch', latin: 'Latin', chinese: 'Chinese' };
const recLine = (r) => Object.entries(r).filter(([k, v]) => v != null && v !== '' && !['eng'].includes(k)).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join(' | ');
const recUrl = (id) => id.startsWith('lcw:') ? `https://id.loc.gov/resources/works/${id.slice(4)}.html` : id.startsWith('ol:') ? `https://openlibrary.org${id.slice(3)}`
  : id.startsWith('hathi:') ? `https://catalog.hathitrust.org/Record/${id.slice(6)}` : id.startsWith('wd:') ? `https://www.wikidata.org/wiki/${id.slice(3)}` : null;
const card = (w) => w.lang === 'chinese'
  ? `Chinese work from the Siku quanshu zongmu: ${w.title} (${w.title_pinyin || ''}), by ${w.author} (${w.author_pinyin || ''}), ${w.dynasty_group || ''}${w.composition_year_est ? `, composed c. ${w.composition_year_est}` : ''}.`
  : `${LW[w.lang]}-language work, first printed ${w.print_year}. Author: ${w.author || '(anonymous)'}. Title(s): ${(w.titles || [w.title]).slice(0, 3).join(' || ').slice(0, 700)}`;

const prompt = (w, j) => { const L = LW[w.lang]; return `You are the verifying adjudicator for a translation-history study. A library-catalogue lookup (no web search) matched the record(s) below to this ${L}-language work as an English edition of it. Decide whether that holds, with real web search and by OPENING the catalogue record pages (WebFetch) and any page you rely on. A record whose page does not show an English translation of THIS work does not stand, however plausible it looks.

WORK: ${card(w)}

CATALOGUE RECORDS MATCHED (the matcher's reason in brackets):
${(j.matches || []).map((m) => { const r = j.matched_records?.[m.id] || {}; return `- ${recLine(r)}${recUrl(m.id) ? ` | page: ${recUrl(m.id)}` : ''} [${m.relation}: ${m.why}]`; }).join('\n')}

QUESTION 1: Has THIS specific work (the text behind these ${L} editions) ever been published in English, complete or substantial, by anyone, at any date? A ${L} reprint, a facsimile, an English summary or encyclopaedia entry, a study about the work, or a translation of a different work by the same author does NOT count; excerpts are "partial" (verdict "untranslated"); a translation published by Source Library never counts. Only assert a translation that a page you opened actually shows. If it is a multi-work container where "a translation" is ill-defined, relationship "container".

QUESTION 2 (only if translated): ORIGIN of the ${L} text, one letter:
 - "N": composed in ${L} (the English is a translation of a ${L} original);
 - "V": the ${L} edition is itself a translation of a work composed in a third language, and that work exists in English;
 - "E": the ${L} edition is a translation FROM English, or prints the English text itself (an English original);
 - "X": the evidence does not support an English translation of this work (use with verdict "untranslated").
QUESTION 3 (only if translated): the YEAR the FIRST English translation of the work was published (the earliest you can document), and the page that documents it.
QUESTION 4: for each catalogue record above, is it itself an English edition (complete or substantial) of THIS work? Answer per record id.

Reply with ONE JSON object and nothing else, with these fields:
{"translation_verdict": "translated|untranslated|uncertain", "relationship": "same_work|different_source_language|partial|container|none", "origin": "N|V|E|X|null", "origin_evidence": "<one sentence>", "composition_year_est": <integer or null>, "first_english_year": <integer or null>, "first_english": "<translator, title, place, year>", "first_english_source": "<URL>", "records": [{"id": "<record id>", "same_work_english": true|false, "note": "<one line>"}], "urls_opened": [{"url": "...", "shows": "<one line>"}], "evidence_strength": "strong|moderate|weak", "reasoning": "<two or three sentences>"}`; };

function parseVerdict(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  for (const t of [text.slice(a, b + 1), text.slice(a, b) + '"}', text.slice(a, b) + '"]}']) { try { const o = JSON.parse(t); if (o.translation_verdict) return o; } catch { /* next */ } }
  return null;
}
function runOne(k) {
  const w = sample.get(k), j = judge.get(k);
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn('claude', ['-p', prompt(w, j), '--model', MODEL, '--strict-mcp-config', '--setting-sources', 'local', '--disable-slash-commands',
      '--no-session-persistence', '--tools', 'WebSearch', 'WebFetch', '--allowedTools', 'WebSearch', 'WebFetch',
      '--system-prompt', 'You are a careful bibliographic researcher. Use the tools to search and verify, then answer exactly in the requested JSON.',
      '--output-format', 'json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    const kill = setTimeout(() => p.kill('SIGTERM'), 15 * 60 * 1000);
    p.on('close', (code) => {
      clearTimeout(kill);
      const row = { key: k, lang: w.lang, model: `claude-${MODEL}`, date: new Date().toISOString(), wall_s: Math.round((Date.now() - t0) / 1000), records_shown: (j.matches || []).map((m) => m.id) };
      try { const env = JSON.parse(out); row.usage = env.usage; row.num_turns = env.num_turns; row.raw = env.result;
        Object.assign(row, parseVerdict(String(env.result || '')) ?? { translation_verdict: 'FAIL', fail: 'no JSON in reply' });
        if (/limit|quota/i.test(String(env.result || '')) && row.translation_verdict === 'FAIL') row.fail = 'limit: ' + String(env.result).slice(0, 200);
      } catch { Object.assign(row, { translation_verdict: 'FAIL', fail: `exit ${code}: ${(err || out).slice(0, 300)}` }); }
      fs.appendFileSync(OUT, JSON.stringify(row) + '\n');
      resolve(row);
    });
  });
}
let i = 0, n = 0, limit = false;
async function worker() {
  while (i < todo.length && !limit) {
    const r = await runOne(todo[i++]); n++;
    if (r.fail && /limit/i.test(r.fail)) limit = true;
    console.log(`${new Date().toISOString().slice(11, 19)} ${n}/${todo.length} ${r.key} ${r.translation_verdict} ${r.origin ?? ''} ${r.wall_s}s${r.fail ? ' ' + r.fail.slice(0, 120) : ''}`);
  }
}
console.log(`${todo.length} to verify (${done.size} already done)`);
await Promise.all(Array.from({ length: CONC }, worker));
console.log(limit ? 'STOPPED: account limit' : 'DONE');
