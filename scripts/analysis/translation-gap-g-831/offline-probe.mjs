#!/usr/bin/env node
/**
 * #831 part 4: are there English translations that none of the three instruments can see because they are not on the
 * open web as books — theses, articles, appendices, chapters? Probe a seeded draw (offline_probe_sample.py) through the
 * open scholarly indexes that answer a keyless call from a job box.
 *
 * Stages (each resumable, each writes its own JSONL under --dir):
 *   variants  Sonnet, no tools, 15 works a call: author-name variants (Latin / vernacular / English / pinyin forms), the
 *             short or uniform title, the Latin title where the work circulated in Latin, and up to three English
 *             renderings of the title. The model is asked for forms, not for whether a translation exists.
 *   search    keyless APIs, every query logged with its hit count:
 *               OpenAlex /autocomplete/works (free; titles, all OpenAlex types incl. dissertations), per title form and
 *                 per surname + title keyword;
 *               Crossref /works query.bibliographic (works, books, chapters, dissertations with DOIs), surname + title
 *                 form, and surname + "translation".
 *             Not reachable keylessly from this box on 2026-11-24 (tested): OATD and HathiTrust full-text search
 *             (Cloudflare 403, also through Claude's WebFetch), BASE, DOAB and OpenAIRE (APIs refuse unregistered IPs),
 *             DART-Europe (retired; redirects to UCL), scholar.archive.org (a rate-limit page on every call), and
 *             OpenAlex `search=` (keyless budget $0.10/day per IP = 100 searches, shared by the box).
 *             The Opus verify step searches the open web for each hit, so it reaches what these block.
 *   screen    Sonnet, no tools: given the work and every record returned for it, which records could be an English
 *             translation of this work, whole or in part (a thesis, an article, an appendix, a chapter)? Generous.
 *   verify    Opus, WebSearch + WebFetch, for every work with a screened hit: open the record and say whether it is an
 *             English translation of THIS work, its extent, and whether it is a print book the web reads should have
 *             found or a "hidden" form (thesis, article, chapter, appendix).
 *
 * PRIOR ART: scripts/analysis/catalogue-instrument-785/harvest.py (#785: HathiTrust hathifile, id.loc.gov, Open Library,
 * translation_catalogs, Wikidata — catalogues of BOOKS; this probe targets the scholarly-index layer it did not touch)
 * and judge.mjs (its record-id-checked judge; the screen here is the same idea with a model that may not add records);
 * gap-validation-cli-adjudicate.mjs (the lean claude -p call shape, copied).
 *
 * Usage: node offline-probe.mjs --stage variants|search|screen|verify --dir <probe dir with sample.jsonl> [--concurrency 3]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const STAGE = arg('stage'), DIR = arg('dir'), CONC = Number(arg('concurrency', 3));
const readj = (f) => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const append = (f, r) => fs.appendFileSync(f, JSON.stringify(r) + '\n');
const sample = readj(path.join(DIR, 'sample.jsonl'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'SourceLibrary-research/1.0 (translation-gap study; mailto:team@sourcelibrary.org)';

function claude(prompt, model, tools) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const toolArgs = tools ? ['--tools', ...tools, '--allowedTools', ...tools] : ['--tools', ''];
    const p = spawn('claude', ['-p', prompt, '--model', model, '--strict-mcp-config', '--setting-sources', 'local',
      '--disable-slash-commands', '--no-session-persistence', ...toolArgs,
      '--system-prompt', tools ? 'You are a careful bibliographic researcher. Use the tools to search and verify, then answer exactly in the requested JSON.' : 'You are a careful bibliographer. Answer exactly in the requested JSON.',
      '--output-format', 'json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    const kill = setTimeout(() => p.kill('SIGTERM'), 15 * 60 * 1000);
    p.on('close', (code) => {
      clearTimeout(kill);
      try { const env = JSON.parse(out); resolve({ text: String(env.result || ''), usage: env.usage, wall_s: Math.round((Date.now() - t0) / 1000) }); }
      catch { resolve({ fail: `exit ${code}: ${(err || out).slice(0, 300)}`, wall_s: Math.round((Date.now() - t0) / 1000) }); }
    });
  });
}
const parseJson = (text, open = '{', close = '}') => {
  const a = text.indexOf(open), b = text.lastIndexOf(close);
  if (a < 0 || b < a) return null;
  try { return JSON.parse(text.slice(a, b + 1)); } catch { return null; }
};
async function pool(items, fn) { let i = 0; await Promise.all(Array.from({ length: CONC }, async () => { while (i < items.length) await fn(items[i++]); })); }
const card = (w) => w.lang === 'chinese'
  ? `${w.key} | Chinese | ${w.title} (${w.title_pinyin || ''}) | author ${w.author} (${w.author_pinyin || ''}) | ${w.dynasty_group || ''}`
  : `${w.key} | ${w.lang} | "${(w.titles || [w.title]).slice(0, 2).join(' || ').slice(0, 300)}" | author ${w.author || 'anonymous'} | printed ${w.print_year}`;

// ---- variants
async function variants() {
  const OUT = path.join(DIR, 'variants.jsonl');
  const done = new Set(readj(OUT).map((r) => r.key));
  const todo = sample.filter((w) => !done.has(w.key));
  const batches = []; for (let i = 0; i < todo.length; i += 15) batches.push(todo.slice(i, i + 15));
  console.log(`variants: ${todo.length} works in ${batches.length} calls`);
  await pool(batches, async (b) => {
    const prompt = `For each early-modern work below, give the NAME and TITLE forms under which an English translation or a scholarly study of it would be catalogued. Do not say whether a translation exists; give forms only. Use your knowledge of naming conventions (Latinised and vernacular forms of the author's name, the uniform/short title scholars use, the Latin title if the work also circulated in Latin, pinyin and common English renderings for Chinese).

WORKS:
${b.map(card).join('\n')}

Reply with ONE JSON array, one object per work, and nothing else:
[{"key": "<key>", "surname": "<the one name an index would file the author under, or empty if anonymous>", "author_variants": ["<up to 4 forms>"], "short_title": "<uniform or short title in the original language>", "latin_title": "<or empty>", "english_titles": ["<up to 3 plausible English renderings of the title>"], "keywords": ["<2-3 distinctive content words, in English>"]}]`;
    const r = await claude(prompt, 'sonnet', null);
    const arr = r.text ? parseJson(r.text, '[', ']') : null;
    if (!Array.isArray(arr)) { console.log(`variants FAIL ${b[0].key}: ${r.fail || r.text?.slice(0, 200)}`); return; }
    for (const v of arr) if (b.some((w) => w.key === v.key)) append(OUT, v);
    console.log(`variants ok ${b[0].key}.. (${arr.length}) ${r.wall_s}s`);
  });
}

// ---- search
async function getJson(url, tries = 4) {
  for (let t = 0; t < tries; t++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
      if (res.status === 429 || res.status >= 500) { await sleep(5000 * (t + 1)); continue; }
      const text = await res.text();
      try { return { status: res.status, json: JSON.parse(text) }; } catch { return { status: res.status, error: text.slice(0, 120) }; }
    } catch (e) { await sleep(3000 * (t + 1)); if (t === tries - 1) return { status: 0, error: String(e).slice(0, 120) }; }
  }
  return { status: 429, error: 'rate limited' };
}
const clean = (s) => String(s || '').replace(/[^\p{L}\p{N} '-]+/gu, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set(['and', 'the', 'for', 'with', 'from', 'into', 'des', 'der', 'die', 'und', 'del', 'della', 'les', 'van', 'het', 'een']);
const words = (s, n) => clean(s).split(' ').filter((x) => x.length > 2 && !STOP.has(x.toLowerCase())).slice(0, n).join(' ');
async function search() {
  const OUT = path.join(DIR, 'search.jsonl');
  const done = new Set(readj(OUT).map((r) => r.key));
  const V = new Map(readj(path.join(DIR, 'variants.jsonl')).map((v) => [v.key, v]));
  const todo = sample.filter((w) => !done.has(w.key) && V.has(w.key));
  console.log(`search: ${todo.length} works (${sample.length - V.size} without variants skipped)`);
  for (const w of todo) {
    const v = V.get(w.key), sur = clean(v.surname || ''), recs = new Map(), queries = [];
    const add = (src, id, rec) => { if (id && !recs.has(id)) recs.set(id, { id, src, ...rec }); };
    const titleForms = [...new Set([...(v.english_titles || []).slice(0, 3), v.short_title, v.latin_title].map((t) => words(t, 6)).filter((t) => t.split(' ').length >= 2))];
    // OpenAlex autocomplete (free): each title form, and surname + each title form's first two words
    const oaQ = [...titleForms, ...(sur ? titleForms.slice(0, 2).map((t) => `${sur} ${words(t, 2)}`) : [])];
    for (const q of oaQ) {
      const r = await getJson(`https://api.openalex.org/autocomplete/works?q=${encodeURIComponent(q)}`);
      const res = r.json?.results || [];
      queries.push({ src: 'openalex-autocomplete', q, status: r.status, n: res.length });
      for (const x of res) add('openalex', x.id, { title: x.display_name, authors: x.hint, year: null, type: x.entity_type, url: x.id, cited_by: x.cited_by_count });
      await sleep(300);
    }
    // Crossref: surname + title form (2), surname + translation
    const crQ = sur ? [...titleForms.slice(0, 2).map((t) => `${sur} ${t}`), `${sur} ${(v.keywords || []).slice(0, 2).join(' ')} translation`] : titleForms.slice(0, 2);
    for (const q of crQ) {
      const r = await getJson(`https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(q)}&rows=10&select=DOI,title,author,issued,type,container-title&mailto=team@sourcelibrary.org`);
      const items = r.json?.message?.items || [];
      queries.push({ src: 'crossref', q, status: r.status, n: items.length });
      for (const x of items) add('crossref', x.DOI, { title: (x.title || [])[0], authors: (x.author || []).slice(0, 3).map((a) => `${a.given || ''} ${a.family || ''}`.trim()).join('; '),
        year: x.issued?.['date-parts']?.[0]?.[0] ?? null, type: x.type, venue: (x['container-title'] || [])[0], url: `https://doi.org/${x.DOI}` });
      await sleep(1000);
    }
    append(OUT, { key: w.key, lang: w.lang, queries, records: [...recs.values()] });
    console.log(`search ${w.key}: ${queries.length} queries, ${recs.size} records`);
  }
}

// ---- screen
async function screen() {
  const OUT = path.join(DIR, 'screen.jsonl');
  const done = new Set(readj(OUT).filter((r) => !r.fail).map((r) => r.key));
  const SR = new Map(readj(path.join(DIR, 'search.jsonl')).map((r) => [r.key, r]));
  const todo = sample.filter((w) => SR.has(w.key) && !done.has(w.key));
  console.log(`screen: ${todo.length} works`);
  await pool(todo, async (w) => {
    const recs = SR.get(w.key).records;
    if (!recs.length) { append(OUT, { key: w.key, n_records: 0, hits: [] }); return; }
    const prompt = `An early-modern work, and the records an index search returned for it. Which records COULD be an English translation of THIS work, whole or in part: a book, a thesis or dissertation, a journal article or chapter that contains a translation, an appendix, an anthology selection? Be generous: list a record if it plausibly contains English text of this work, even if you are unsure. Do not list studies that only discuss the work or its author, editions in the original language, or translations of other works.

WORK: ${card(w)}

RECORDS:
${recs.map((r, i) => `[${i}] ${r.src} | ${r.title} | ${r.authors || ''} | ${r.year || ''} | ${r.type || ''} | ${r.venue || ''}`).join('\n').slice(0, 12000)}

Reply with ONE JSON object and nothing else: {"hits": [{"i": <record index>, "why": "<one line>"}]}`;
    const r = await claude(prompt, 'sonnet', null);
    const o = r.text ? parseJson(r.text) : null;
    if (!o || !Array.isArray(o.hits)) { append(OUT, { key: w.key, fail: r.fail || r.text?.slice(0, 200) }); return; }
    const hits = o.hits.filter((h) => recs[h.i]).map((h) => ({ ...recs[h.i], why: h.why }));
    append(OUT, { key: w.key, n_records: recs.length, hits, usage: r.usage });
    console.log(`screen ${w.key}: ${recs.length} records, ${hits.length} hits`);
  });
}

// ---- verify
async function verify() {
  const OUT = path.join(DIR, 'verify.jsonl');
  const done = new Set(readj(OUT).filter((r) => r.verdict && r.verdict !== 'FAIL').map((r) => r.key));
  const SC = readj(path.join(DIR, 'screen.jsonl')).filter((r) => r.hits?.length);
  const W = new Map(sample.map((w) => [w.key, w]));
  const todo = SC.filter((r) => !done.has(r.key));
  console.log(`verify: ${todo.length} works with screened hits`);
  await pool(todo, async (s) => {
    const w = W.get(s.key);
    const prompt = `You are a bibliographic adjudicator for a translation-history study. Three earlier instruments (two web searches and a library-catalogue lookup) found NO English translation of the work below. A search of open scholarly indexes then returned the records listed, which a screen thought might contain English text of it. OPEN each record (WebFetch the URL; WebSearch for it if the URL fails) and decide. Report only what a page you opened shows. Do NOT answer from memory alone.

WORK: ${card(w)}

CANDIDATE RECORDS:
${s.hits.map((h, i) => `[${i}] ${h.title} | ${h.authors || ''} | ${h.year || ''} | ${h.type || ''} | ${h.venue || ''} | ${h.url || ''} | screen: ${h.why}`).join('\n')}

QUESTION 1: Does any candidate contain an English translation of THIS work (the text behind the edition above, not another work by the same author, not a study that only paraphrases or quotes a line or two)?
QUESTION 2 (if yes): its EXTENT: "complete", "substantial" (most of the work, or a continuous abridgement), or "excerpt" (passages, a chapter, selections).
QUESTION 3 (if yes): its FORM: "book" (a published monograph or edition), "thesis" (dissertation), "article" (journal or chapter in a collection), "appendix" (inside a study of something else), or "other".
QUESTION 4 (if yes): is it the kind a plain web search for an English translation of this title should have found (a book catalogued as a translation), or HIDDEN (inside a thesis, article, or larger work, or catalogued only under an English title with no link to this one)?

Reply with ONE JSON object and nothing else:
{"verdict": "translated|not_translated|uncertain", "record_index": <int or null>, "extent": "complete|substantial|excerpt|null", "form": "book|thesis|article|appendix|other|null", "hidden": <true|false|null>, "english": "<translator, title, venue, year>", "source_url": "<URL you opened that shows it>", "urls_opened": [{"url": "...", "shows": "<one line>"}], "reasoning": "<<=2 sentences>"}`;
    const r = await claude(prompt, 'opus', ['WebSearch', 'WebFetch']);
    const o = r.text ? parseJson(r.text) : null;
    append(OUT, { key: s.key, lang: w.lang, model: 'claude-opus', n_hits: s.hits.length, wall_s: r.wall_s, usage: r.usage, raw: r.text, ...(o || { verdict: 'FAIL', fail: r.fail || 'no JSON' }) });
    console.log(`verify ${s.key}: ${o?.verdict ?? 'FAIL'} ${o?.extent ?? ''} ${o?.form ?? ''} ${r.wall_s}s`);
    if (r.fail && /limit|quota|hit your/i.test(r.fail)) { console.log('usage limit; stopping'); process.exit(3); }
  });
}

await ({ variants, search, screen, verify })[STAGE]();
