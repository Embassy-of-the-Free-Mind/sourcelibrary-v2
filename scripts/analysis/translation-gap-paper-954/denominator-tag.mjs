#!/usr/bin/env node
/**
 * #1303: tag every sampled work of the translation-gap frames as (a) a translation INTO its language or not, and
 * (b) ephemeral or a book, from its USTC edition records. Input: $JOB_SCRATCH/works.jsonl from
 * denominator-composition.py build (titles stay on the box). Output: $JOB_SCRATCH/tags-<pass>.jsonl, resumable.
 *
 * PRIOR ART: scripts/analysis/translation-network-889/adjudicate.mjs (text-only agy batches through
 * scripts/lib/agy-cli.mjs gatedTextCall, 20–50 catalogue records a call; its prompts ask other questions, so this
 * copies the batching and parse, not the modes); worldcat-screen-v2.mjs (the lean `claude -p` call, here with no tools).
 *
 * Passes (--pass):
 *   flash-a, flash-b   gemini-3.8-flash-low through agy, two wordings of the same questions and JSON schema
 *   haiku-a, haiku-b   the same two prompts on claude -p haiku. Used for #1303 because the agy Gemini pools were spent
 *                      for the week on 2026-11-28 (default 0.1% left, the other two 7–9% and needed by the OCR lanes)
 *   sonnet-tiebreak    claude -p sonnet on the works where the two first passes (--first haiku|flash) disagree on
 *                      either tag (prompt A wording)
 *   opus-check         claude -p opus, blind to the Flash tags, 50 works a language from the headline frames (seed 1303)
 * --conc N (agy cap 4), --batch N, --limit N, --frames nov-783,nov-832-latin,...
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { gatedTextCall, firstJson } from '../../lib/agy-cli.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = process.env.JOB_SCRATCH || arg('dir', '.');
const PASS = arg('pass', 'flash-a');
const CONC = Number(arg('conc', 4));
const BATCH = Number(arg('batch', 25));
const FIRST = arg('first', 'haiku');
const LIMIT = Number(arg('limit', 1e9));
const FRAMES = new Set(arg('frames', 'nov-783,nov-832-latin,june-latin,nov-832-vern').split(','));
const MODEL = 'gemini-3.8-flash-low';
const TMP = process.env.TMPDIR || '/tmp';
const rd = (f) => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const id = (w) => `${w.frame}|${w.key}`;
const OUTF = path.join(DIR, `tags-${PASS}.jsonl`);
const done = new Set(rd(OUTF).filter((r) => !r.fail).map(id));

let works = rd(path.join(DIR, 'works.jsonl')).filter((w) => !w.newspaper && FRAMES.has(w.frame));
if (PASS === 'sonnet-tiebreak') {
  const A = new Map(rd(path.join(DIR, `tags-${FIRST}-a.jsonl`)).filter((r) => !r.fail).map((r) => [id(r), r]));
  const B = new Map(rd(path.join(DIR, `tags-${FIRST}-b.jsonl`)).filter((r) => !r.fail).map((r) => [id(r), r]));
  works = works.filter((w) => A.has(id(w)) && B.has(id(w)) && (A.get(id(w)).translation_into !== B.get(id(w)).translation_into || A.get(id(w)).ephemeral !== B.get(id(w)).ephemeral));
} else if (PASS === 'opus-check') {
  // 50 per language from the headline frames: a seeded shuffle (mulberry32), Latin only from well-posed clusters
  let s = 1303; const rnd = () => { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = [];
  for (const lang of ['german', 'french', 'italian', 'spanish', 'dutch', 'latin']) {
    const pool = works.filter((w) => w.language === lang && (lang === 'latin' ? w.frame === 'nov-832-latin' && w.well_posed : w.frame === 'nov-783'))
      .sort((a, b) => a.key.localeCompare(b.key));
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    pick.push(...pool.slice(0, 50));
  }
  works = pick;
}
works = works.filter((w) => !done.has(id(w))).slice(0, LIMIT);
console.log(`${PASS}: ${works.length} works to tag (${done.size} done), batches of ${BATCH}, ${CONC} at a time`);

const LANG = { german: 'German', french: 'French', italian: 'Italian', spanish: 'Spanish', dutch: 'Dutch', latin: 'Latin' };
function item(w, i) {
  const eds = w.editions.slice(0, 3).map((e) => ({
    title: clip(e.title, 320), author: e.author_1 || undefined, author_role: e.author_role_1 && e.author_role_1 !== 'Principal Author' ? e.author_role_1 : undefined,
    second_name: e.author_2 || undefined, imprint: clip(e.imprint, 120) || undefined, year: e.year || undefined, type: e.type || undefined,
    format: e.format || undefined, pagination: e.pagination || undefined, signatures: clip(e.signatures, 80) || undefined,
    classes: [e.classification_1, e.classification_2, e.classification_3, e.classification_4].filter(Boolean),
    languages: [e.language_1, e.language_2, e.language_3, e.language_4].filter(Boolean),
  }));
  return JSON.stringify({ id: i + 1, language: LANG[w.language], editions_in_catalogue: w.editions.length, editions: eds });
}
const SCHEMA = `Reply with ONE JSON array and nothing else, one object per item:
[{"id": <id>, "translation_into": "yes"|"no"|"unclear", "source_language": "<language>"|null, "ephemeral": "yes"|"no", "ephemeral_kind": "broadsheet"|"under-8-leaves"|"thesis/disputation"|"funeral or occasional sermon"|"ordinance/placard/edict"|"almanac"|"occasional verse"|"other"|null}]`;

const PROMPT_A = (b) => `You are a bibliographer of early-modern European print (1450–1700). Each item is one WORK drawn at random from all works printed in one language ("language"), with up to three of its USTC catalogue edition records: title, author, imprint, year, record type, format, pagination, signatures, catalogue classes and languages.

For each item answer two questions.

1. translation_into: is the text as printed a translation INTO the item's language from another language?
   - "yes" when the title says so (traduit de / translaté / mis en françois, overgeset uit / vertaald, verdeutscht / aus dem … übersetzt / verteutscht, tradotto / volgarizzato / tradotta in lingua toscana, traducido / en romance / vuelto en castellano, latine redditus / interprete … / e Graeco / Latinitate donatus), OR the named author is known to have written this work in another language (a French "Roland furieux" by Ariosto, a Latin Aristotle or Chrysostom, a German Luis de Granada, a Dutch Bunyan). Give source_language.
   - "no" when it was composed in this language: an original work, or an edition of a text first written in this language (for Latin: classical, patristic and medieval Latin texts are "no").
   - For Latin, translations from Greek, Hebrew, Arabic or any vernacular are "yes". A bilingual edition counts as "yes" when the item's language is the translated side.
   - "unclear" only when neither the record nor what you know of the author settles it.

2. ephemeral: is it ephemeral print rather than a book? "yes" when one of these describes it; give the one that fits best as ephemeral_kind, using under-8-leaves only when no content kind applies:
   - broadsheet: a single sheet or a record of type broadsheet;
   - thesis/disputation: university theses, disputations, dissertations, positions defended;
   - funeral or occasional sermon: funeral sermons (Leichenpredigt, oraison funèbre, lijkpredicatie), wedding and other occasional sermons and orations;
   - ordinance/placard/edict: ordinances, placards, edicts, decrees, arrêts, mandates, proclamations, tariffs and other government or court notices;
   - almanac: almanacs, prognostications, calendars;
   - occasional verse: poems for a wedding, death, arrival, graduation or other event or person;
   - under-8-leaves: any other pamphlet of fewer than 8 leaves (under 16 pages; one quarto gathering A4 is 4 leaves);
   - other: another kind of occasional print (news pamphlet, single-event report, sale catalogue, lottery bill).
   "no" for a book. When the work has several editions, judge the work: ephemeral if its editions are.

${SCHEMA}

${b.map(item).join('\n')}`;

const PROMPT_B = (b) => `These are catalogue records from the Universal Short Title Catalogue, one numbered item per sampled work; each item gives the language the work was printed in and up to three of its editions. Classify each work for a study of what share of a language's printed output was original writing and what share was durable books.

Question A — ephemeral ("yes"/"no", with ephemeral_kind). Count as ephemeral: single-sheet prints (broadsheet); academic disputations and theses (thesis/disputation); sermons and orations for a funeral, wedding or other single occasion (funeral or occasional sermon); laws and official notices such as edicts, ordinances, placards, mandates, decrees, arrêts, proclamations, tariffs (ordinance/placard/edict); almanacs, calendars and annual prognostications (almanac); poems written for one person or occasion (occasional verse); other occasional print such as news reports and sale catalogues (other); and anything else with fewer than 8 leaves, i.e. under 16 pages (under-8-leaves). Prefer the content kind over under-8-leaves. Everything else is a book: "no", ephemeral_kind null. A work with several editions is ephemeral when its editions are.

Question B — translation_into ("yes"/"no"/"unclear", with source_language). Was this text written in another language and turned into the language of the item? Look for a translation statement in the title in any language, and use what you know about the author: an author who wrote in Spanish, English, Italian, Greek etc. printed in this language is a translation unless the author also wrote in it. Latin versions of Greek, Hebrew, Arabic or vernacular works are translations; classical and medieval Latin works printed in Latin are not. Works written in the item's language are "no". Say "unclear" only if you truly cannot tell. source_language is the language it was translated from, else null.

${SCHEMA}

${b.map(item).join('\n')}`;

const PROMPT_OPUS = (b) => PROMPT_A(b).replace('You are a bibliographer', 'You are a careful bibliographer. Read each record closely (pagination, signatures, classes, title wording) before answering. You are');

function parse(text, n) {
  const j = firstJson(text, '[');
  if (!Array.isArray(j)) return null;
  const by = new Map(j.filter((o) => o && Number.isInteger(o.id)).map((o) => [o.id, o]));
  return Array.from({ length: n }, (_, i) => by.get(i + 1) || null);
}
function claude(prompt, model) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn('claude', ['-p', '--model', model, '--strict-mcp-config', '--setting-sources', 'local', '--disable-slash-commands',
      '--no-session-persistence', '--tools', '', '--system-prompt', 'You are a careful bibliographer of early-modern print. Answer exactly in the requested JSON, from the records and what you know.',
      '--output-format', 'json'], { stdio: ['pipe', 'pipe', 'pipe'] });
    p.stdin.end(prompt);
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    const kill = setTimeout(() => p.kill('SIGTERM'), 15 * 60 * 1000);
    p.on('close', (code) => {
      clearTimeout(kill);
      try { const env = JSON.parse(out); resolve({ text: String(env.result || ''), cls: env.is_error ? 'error' : null, secs: (Date.now() - t0) / 1000 }); }
      catch { resolve({ text: '', cls: `exit_${code}`, err: (err || out).slice(0, 300), secs: (Date.now() - t0) / 1000 }); }
    });
  });
}
const yn = (v, ok) => (ok.includes(v) ? v : null);
const batches = []; for (let i = 0; i < works.length; i += BATCH) batches.push(works.slice(i, i + BATCH));
let next = 0, nOk = 0, nFail = 0, quota = false;
async function worker() {
  while (next < batches.length && !quota) {
    const b = batches[next++];
    let r;
    if (PASS === 'flash-a' || PASS === 'flash-b') {
      r = await gatedTextCall((PASS === 'flash-a' ? PROMPT_A : PROMPT_B)(b), { model: MODEL, task: 'translate', attempts: 2, tmp: TMP });
      if (r.cls === 'quota') { quota = true; console.log('quota:', r.err || r.locked_until); break; }
    } else if (PASS === 'haiku-a' || PASS === 'haiku-b') {
      r = await claude((PASS === 'haiku-a' ? PROMPT_A : PROMPT_B)(b), 'haiku');
    } else {
      r = await claude(PASS === 'opus-check' ? PROMPT_OPUS(b) : PROMPT_A(b), PASS === 'opus-check' ? 'opus' : 'sonnet');
    }
    const ans = r.text ? parse(r.text, b.length) : null;
    const date = new Date().toISOString();
    const rows = b.map((w, i) => {
      const a = ans?.[i];
      const base = { frame: w.frame, key: w.key, pass: PASS, model: PASS.startsWith('flash') ? `agy-${MODEL}` : PASS.startsWith('haiku') ? 'claude-haiku' : PASS === 'opus-check' ? 'claude-opus' : 'claude-sonnet', date };
      if (!a) return { ...base, fail: r.cls || 'no answer for item' };
      const ti = yn(a.translation_into, ['yes', 'no', 'unclear']), ep = yn(a.ephemeral, ['yes', 'no']);
      if (!ti || !ep) return { ...base, fail: 'bad values' };
      return { ...base, translation_into: ti, source_language: ti === 'yes' ? (a.source_language || null) : null, ephemeral: ep, ephemeral_kind: ep === 'yes' ? (a.ephemeral_kind || 'other') : null };
    });
    for (const row of rows) row.fail ? nFail++ : nOk++;
    fs.appendFileSync(OUTF, rows.map((x) => JSON.stringify(x)).join('\n') + '\n');
    if ((nOk + nFail) % (BATCH * 8) < BATCH) console.log(`${new Date().toISOString().slice(11, 19)} ok ${nOk} fail ${nFail} / ${works.length} (${Math.round(r.secs || 0)} s)`);
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
console.log(`done ok ${nOk} fail ${nFail}${quota ? ' (stopped on quota)' : ''}`);
