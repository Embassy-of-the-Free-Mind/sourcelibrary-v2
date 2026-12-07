#!/usr/bin/env node
/**
 * WorldCat Search API (v2) check of the census paper's blind spot (#954, §7): for each sampled work, look for an
 * English-language record that could hold a translation of it. FETCH ONLY: this writes the candidate records; a
 * separate judging step decides which are translations of the work.
 *
 * PRIOR ART: the 2026-11-25 browser spot check (scripts/analysis/eval-data/translation-gap-paper-954/worldcat-spot-check/,
 * 30 works by hand in TU Delft's WorldCat Discovery, stopped at a Cloudflare human check: an API is the sanctioned way
 * to do this at scale) and scripts/analysis/translation-gap-g-831/offline-probe.mjs (the same 225 negatives and 45
 * controls against OpenAlex and Crossref; this script reuses its sample and name variants, not its search code).
 *
 * The key: requested by TU Delft Library for this project (ticket C261117900, Nov 2026); the library deactivates it
 * when the research is done. Credentials come from the environment only: OCLC_WSKEY and OCLC_SECRET (secret-lover).
 *
 * Two API details differ between OCLC pages and community guides, so both are settings, checked with --probe on day one:
 *   OCLC_SCOPE   token scope (default "wcapi:view_brief_bib"; some guides use "wcapi")
 *   --lang=param|query   English filter as the inLanguage=eng parameter (default) or as "AND ln:eng" in the query
 *
 * Usage:
 *   node scripts/analysis/translation-gap-paper-954/worldcat-check.mjs --probe            # one known query, prints status
 *   node scripts/analysis/translation-gap-paper-954/worldcat-check.mjs --out <dir> [--samples <dir>] [--limit N] [--delay-ms 2000]
 *   node scripts/analysis/translation-gap-paper-954/worldcat-check.mjs --frame zh --out <dir> [--delay-ms 1000]
 *     The Chinese frame (#1304): the sample, works.json and answer key in eval-data/.../worldcat-api-zh/ (built by
 *     worldcat-zh-sample.mjs), and its queries read from planned-queries.jsonl there instead of built by queriesFor().
 *   --frame ja: the Japanese frame (#1326), the same way, from worldcat-api-ja/ (japanese-census-1326/worldcat-ja-sample.py).
 *   --planned <file>   any sample's queries from a file of {key, q} rows (the --frame zh default); --build-only writes
 *     works.json and answer-key.json to --out and stops, with no key needed. Neither changes a run without them.
 * Output (resumable by key): <dir>/queries.jsonl, one line per query with the raw brief records returned;
 * <dir>/works.json, the blind work list (controls and negatives shuffled together; the answer key is written apart).
 */
import fs from 'node:fs';
import path from 'node:path';
import { makeRng } from '../../eval/lib/paired-stats.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const flag = (k) => process.argv.includes(`--${k}`);
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');
const G831 = path.join(REPO, 'scripts/analysis/eval-data/translation-gap-g-831');
const HOST = process.env.OCLC_SEARCH_HOST || 'https://americas.discovery.api.oclc.org/worldcat/search/v2';
const SCOPE = process.env.OCLC_SCOPE || 'wcapi:view_brief_bib';
const LANG = arg('lang', 'param');
const DELAY = Number(arg('delay-ms', 2000));
const FRAMES = { zh: path.join(REPO, 'scripts/analysis/eval-data/translation-gap-paper-954/worldcat-api-zh'),
  ja: path.join(REPO, 'scripts/analysis/eval-data/translation-gap-paper-954/worldcat-api-ja') };   // #1326, japanese-census-1326/worldcat-ja-sample.py
const FRAME_SEED = { zh: 1304, ja: 1326 };
const FRAME = arg('frame');
if (FRAME && !FRAMES[FRAME]) { console.error(`unknown --frame ${FRAME} (known: ${Object.keys(FRAMES).join(', ')})`); process.exit(2); }
const SAMPLES_DIR = arg('samples') ? path.resolve(arg('samples')) : FRAME ? FRAMES[FRAME] : null;
const PLANNED_FILE = arg('planned') ? path.resolve(arg('planned')) : FRAME ? path.join(FRAMES[FRAME], 'planned-queries.jsonl') : null;
const PLANNED = PLANNED_FILE ? fs.readFileSync(PLANNED_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  .reduce((m, r) => m.set(r.key, [...(m.get(r.key) || []), r.q]), new Map()) : null;

let token = null, tokenExp = 0;
async function getToken() {
  if (token && Date.now() < tokenExp - 60_000) return token;
  const id = process.env.OCLC_WSKEY, secret = process.env.OCLC_SECRET;
  if (!id || !secret) throw new Error('OCLC_WSKEY and OCLC_SECRET must be set (secret-lover); refusing to run without them');
  const r = await fetch('https://oauth.oclc.org/token', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: SCOPE }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`token request failed: HTTP ${r.status} ${JSON.stringify(j).slice(0, 300)}`);
  token = j.access_token; tokenExp = Date.now() + (j.expires_in || 1200) * 1000;
  return token;
}

async function search(q) {
  const params = new URLSearchParams({ q: LANG === 'query' ? `${q} AND ln:eng` : q, limit: '50' });
  if (LANG === 'param') params.set('inLanguage', 'eng');
  for (let attempt = 1; attempt <= 3; attempt++) {
    // 60 s limit: with none, a query the server never answered held the whole run (2026-11-27, 12 minutes on one request).
    const r = await fetch(`${HOST}/brief-bibs?${params}`, { headers: { Authorization: `Bearer ${await getToken()}`, Accept: 'application/json' }, signal: AbortSignal.timeout(60_000) })
      .catch((e) => { if (e.name === 'TimeoutError' || e.name === 'AbortError') return { status: 504 }; throw e; });
    if (r.status === 429 || r.status >= 500) { await new Promise((s) => setTimeout(s, 15_000 * attempt)); continue; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { status: r.status, error: JSON.stringify(j).slice(0, 300), records: [] };
    const recs = (j.briefRecords || []).map((b) => ({ oclc: b.oclcNumber, title: b.title, creator: b.creator, date: b.date,
      language: b.language, format: b.generalFormat, specific: b.specificFormat, publisher: b.publisher }));
    return { status: r.status, total: j.numberOfRecords ?? null, records: recs };
  }
  return { status: 'gave_up', records: [] };
}

const clean = (s) => String(s || '').replace(/["():;,.?!\[\]]/g, ' ').replace(/\s+/g, ' ').trim();
const quote = (s) => (s.includes(' ') ? `"${s}"` : s);
function queriesFor(w) {
  if (PLANNED) return PLANNED.get(w.key) || [];
  const sur = quote(clean(w.surname || (w.author_variants?.[0] || w.author || '').split(',')[0]));
  const full = clean(w.author_variants?.[0] || w.author || '');   // "Surname, Forename" -> "Surname Forename"
  const qs = [];
  // Name tokens joined with AND, not one quoted phrase: the author index files "Zeämann, Georg", so the phrase
  // "Georg Zeämann" found 2 records where the tokens in either order found 296 (measured 2026-11-26, no language filter).
  const nameTokens = full.split(' ').filter((t) => t.length > 2).slice(0, 3);
  if (nameTokens.length) qs.push(nameTokens.map((t) => `au:${t}`).join(' AND ')); else if (sur) qs.push(`au:${sur}`);
  const eng = (w.english_titles?.[0] || '').split(/\s+/).filter((t) => t.length > 4).slice(0, 2);
  if (sur && eng.length) qs.push(`kw:${sur} AND ${eng.map((t) => `kw:${clean(t)}`).join(' AND ')}`);
  const orig = clean(w.short_title || w.title).split(' ').filter((t) => t.length > 5).slice(0, 2);
  if (orig.length) qs.push(`${orig.map((t) => `kw:${t}`).join(' AND ')}${sur ? ` AND kw:${sur}` : ''}`);
  // Two cases the three queries above leave with one query or none (first full run, 2026-11-26: 38 works had a
  // single query and one, an anonymous Chinese title, had none):
  // an anonymous work has no surname to anchor its English title, so its English title words go alone;
  if (!sur) {
    const engOnly = (w.english_titles?.[0] || '').split(/\s+/).map(clean).filter((t) => t.length > 4).slice(0, 3);
    if (engOnly.length >= 2) qs.push(engOnly.map((t) => `kw:${t}`).join(' AND '));
  }
  // and a title in Chinese script has no spaces to split, so it goes as one quoted phrase.
  const script = clean(w.short_title || w.title);
  if (/[㐀-鿿]/.test(script)) qs.push(`kw:"${script}"`);
  return qs;
}

function buildWorks(outDir) {
  // --samples <dir>: a draw other than the first (#1217, worldcat-wave2-sample.py). It holds control-sample.jsonl and
  // probe-sample.jsonl, and ONE variants.jsonl made from the two shuffled together; the first draw has a variants file each.
  const SAMPLES = SAMPLES_DIR || G831;
  // A frame's committed blind list is the one its planned queries and answer key were checked against: copy it.
  if (FRAME && path.resolve(outDir) !== SAMPLES && fs.existsSync(path.join(SAMPLES, 'works.json'))) {
    for (const f of ['works.json', 'answer-key.json']) fs.copyFileSync(path.join(SAMPLES, f), path.join(outDir, f));
    return JSON.parse(fs.readFileSync(path.join(outDir, 'works.json'), 'utf8'));
  }
  const load = (f) => fs.readFileSync(path.join(SAMPLES, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const oneFile = fs.existsSync(path.join(SAMPLES, 'variants.jsonl'));
  const bare = [];
  const merge = (sample, variants, kind) => {
    const v = new Map(load(oneFile ? 'variants.jsonl' : variants).map((r) => [r.key, r]));
    return load(sample).map((r) => {
      if (!v.has(r.key)) bare.push(r.key);
      return { key: r.key, kind, lang: r.lang, author: r.author, title: r.title, print_year: r.print_year, ...(v.get(r.key) || {}) };
    });
  };
  const all = [...merge('control-sample.jsonl', 'control-variants.jsonl', 'control'), ...merge('probe-sample.jsonl', 'probe-variants.jsonl', 'negative')];
  // A work with no name variants would be searched by its catalogue heading alone and counted as a miss.
  if (bare.length) { console.error(`${bare.length} works have no name variants (${bare.slice(0, 6).join(', ')}); run the variants stage again first`); process.exit(1); }
  const rnd = makeRng(FRAME_SEED[FRAME] ?? 954);   // the repo's seeded generator; a hand-written LCG in double arithmetic cycles (#5373)
  for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
  fs.writeFileSync(path.join(outDir, 'answer-key.json'), JSON.stringify(Object.fromEntries(all.map((w) => [w.key, w.kind])), null, 1));
  const blind = all.map(({ kind, ...w }) => w);
  fs.writeFileSync(path.join(outDir, 'works.json'), JSON.stringify(blind, null, 1));
  return blind;
}

if (flag('probe')) {
  for (const q of ['au:Hegius', 'kw:Hegius AND kw:pedagogy']) {
    const r = await search(q);
    console.log(`scope=${SCOPE} lang=${LANG} q="${q}" -> HTTP ${r.status}, total ${r.total ?? '-'}, first: ${r.records[0]?.title ?? r.error ?? 'none'}`);
  }
  console.log('Expect HTTP 200 and the 1988 Matthews thesis on Hegius among English records. If 401/403, try OCLC_SCOPE=wcapi; if non-English titles come back, try --lang query.');
  process.exit(0);
}

const OUT = arg('out');
if (!OUT) { console.error('usage: --probe | --out <dir> [--limit N] [--delay-ms 2000] [--lang param|query]'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const works = fs.existsSync(path.join(OUT, 'works.json')) && !flag('build-only') ? JSON.parse(fs.readFileSync(path.join(OUT, 'works.json'), 'utf8')) : buildWorks(OUT);
if (flag('build-only')) { console.log(`${works.length} works written to ${path.join(OUT, 'works.json')}; answer key apart`); process.exit(0); }
if (PLANNED) { const none = works.filter((w) => !PLANNED.has(w.key)); if (none.length) { console.error(`${none.length} works have no planned queries (${none.slice(0, 6).map((w) => w.key).join(', ')})`); process.exit(1); } }
const qfile = path.join(OUT, 'queries.jsonl');
// Only an answered query is done. A failed row stays in the file as a record and the query runs again on the next
// start; readers of this file take the LAST row for a work and query (worldcat-to-probe.mjs does).
const answeredRows = (fs.existsSync(qfile) ? fs.readFileSync(qfile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  .filter((r) => r.status === 200 || r.status === 'no_query');
const done = new Set(answeredRows.map((r) => `${r.key}|${r.q}`));
const doneTotal = new Map(answeredRows.map((r) => [`${r.key}|${r.q}`, r.total ?? 0]));
// A query that gave up and whose stand-in was answered (below) is settled too: it fails the same way on every start,
// and three such queries cost each restart fourteen minutes.
for (const r of answeredRows) if (r.fallback_for) done.add(`${r.key}|${r.fallback_for}`);
const limit = Number(arg('limit', works.length));
let n = 0, errors = 0;
for (const w of works.slice(0, limit)) {
  const qs = queriesFor(w);
  // A catalogue row with no author and a blank title (FR372, "[ ]", second draw) gives nothing to search. It gets a
  // row saying so, so that the work stays in the sample and is counted, not dropped.
  if (!qs.length && !done.has(`${w.key}|null`)) fs.appendFileSync(qfile, JSON.stringify({ key: w.key, q: null, lang_mode: LANG, at: new Date().toISOString(), status: 'no_query', records: [] }) + '\n');
  for (const q of qs) {
    if (done.has(`${w.key}|${q}`)) continue;
    const r = await search(q);
    fs.appendFileSync(qfile, JSON.stringify({ key: w.key, q, lang_mode: LANG, at: new Date().toISOString(), ...r }) + '\n');
    n++; if (r.status !== 200) errors++;
    // Some author queries the server answers with 500, or not at all, on every try: "au:Díaz AND au:Montalvo AND
    // au:Alonso" and "au:Ghezzi AND au:Mariano" failed three tries each on three runs (2026-11-27), and each has a
    // common forename as a token. When an author query gives up, the filing surname alone runs in its place and says
    // so (fallback_for): au:"Díaz de Montalvo" returned 14 records. A surname that matches more than the 50 records
    // one query returns (au:Ghezzi, 6,105) is mostly other people, so the filing form then also runs as one phrase
    // (au:"Ghezzi Mariano", 1 record). The phrase is narrower than the query it stands in for; the row says which ran.
    const toks = q.split(' AND ');
    const sur = quote(clean(w.surname || (w.author_variants?.[0] || w.author || '').split(',')[0]));
    if (r.status === 'gave_up' && sur && toks.every((t) => t.startsWith('au:')) && q !== `au:${sur}`) {
      const phrase = `au:"${clean(w.author_variants?.[0] || w.author || '')}"`;
      let answered = false, wide = false;
      for (const fb of [`au:${sur}`, phrase]) {
        if (fb === phrase && !wide) break;
        if (done.has(`${w.key}|${fb}`)) { answered = true; wide = (doneTotal.get(`${w.key}|${fb}`) ?? 0) > 50; continue; }
        const r2 = await search(fb);
        fs.appendFileSync(qfile, JSON.stringify({ key: w.key, q: fb, fallback_for: q, lang_mode: LANG, at: new Date().toISOString(), ...r2 }) + '\n');
        if (r2.status === 200) answered = true;
        wide = (r2.total ?? 0) > 50;
      }
      if (answered) errors--;
    }
    if (errors >= 5 && errors > n / 4) { console.error(`stopping: ${errors} of ${n} queries failed (last: ${r.status} ${r.error || ''})`); process.exit(1); }
    await new Promise((s) => setTimeout(s, DELAY));
  }
}
console.log(`${n} queries run (${errors} not 200) for ${Math.min(limit, works.length)} works; output ${qfile}`);
