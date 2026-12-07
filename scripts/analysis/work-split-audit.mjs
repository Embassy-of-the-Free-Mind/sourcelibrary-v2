#!/usr/bin/env node
/**
 * Work-split audit for the vernacular translation-share frames (#786, child of #782).
 *
 * The French, Italian, Spanish, Dutch and German translation shares (#7751, #7954, #783) count PHASE-11 works
 * (scripts/translation-layer/11-work-graph.mjs: leader clustering within a surname stem, first 6 distinctive title
 * tokens). §5.10 of translation-gap-paper.md audited the Latin phase-2 clusters and found splitting common (43.6%) and
 * concentrated on translated works. This asks the same two questions of every sampled phase-11 work:
 *   OVER-MERGE: do its editions hold more than one work (m)?
 *   SPLIT:      which other phase-11 works in the same language frame are the same work (k = 1 + that count)?
 * and a third: does it map to a Wikidata work item (one shared definition of a work, #782)?
 *
 * Candidates for a split come from three channels, and each verdict records which channel found it:
 *   same_author   works under the same surname stem, ranked by IDF-weighted rare title words shared;
 *   name_variant  works under ANOTHER stem that is a form of the same person's name: the `authors` thesaurus
 *                 (variants[] + aliases[], qualified variants with ';' or '(' left out, author-identity.md) and the
 *                 Wikidata labels and aliases of the author's item (thesaurus wikidata_id, else a wbsearchentities hit
 *                 that is a human with a birth year before the print year and whose label or alias is the name exactly);
 *   rare_title    works by ANY author (or none) sharing rare title words (df <= 300): attribution differences and
 *                 anonymous editions of an authored work.
 * Wikidata work candidates: items with P50 = the author's item, plus a CirrusSearch title hit on written/literary
 * works. The judge picks one or none. Newspaper issues (every edition sn-less in phase 11's cache) are not judged:
 * each issue is its own text, k = m = 1, and they are reported in and out of the frame.
 *
 * Judges: --judge agy (Gemini 3.8 Flash-low through `agy -p`, no tools, the subscription; --batch 5 works a call) on every sampled work;
 * --judge sonnet (`claude -p --model sonnet`, no tools) on a seeded 200 per language. Titles only; neither sees a
 * translation verdict.
 *
 * PRIOR ART: scripts/analysis/gap-validation-cluster-audit.mjs — the §5.10 audit this adapts (prompt, reply schema,
 *   k = 1 + same-work groups, m = member works). It is keyed to the Latin phase-2 cluster id (surname::6 words) and the
 *   June n=1000 frame, has no name-variant channel, and judges with paid flash-lite or Sonnet. This reads the phase-11
 *   frames of translation-share-sample.mjs (seed 7751) instead. scripts/lib/name-equivalence.mjs — pairwise
 *   sameNameForm(); here the net is the thesaurus + Wikidata alias lists, and the judge decides.
 *
 * Reads:  scripts/output/translation-share/<lang>-frame.json (translation-share-sample.mjs --n 1000 --seed 7751),
 *         scripts/output/work-graph-<lang>.jsonl, scripts/output/ustc-<lang>-editions.jsonl, Mongo `authors` (read-only),
 *         Wikidata (keyless: wbsearchentities, wbgetentities, CirrusSearch, WDQS; cached in --cache).
 * Writes: <out>/<lang>-packets.jsonl (--prep), <out>/<lang>-<judge>.jsonl (--judge; resumable). Nothing else.
 * Usage:  node --env-file=.env.production.local scripts/analysis/work-split-audit.mjs --prep --lang french --out DIR --cache DIR
 *         node scripts/analysis/work-split-audit.mjs --judge agy|sonnet --lang french --out DIR [--subset 200] [--concurrency 4]
 *         --issues-sample 50 (with --prep or --judge): a seeded 50 newspaper issues get real packets (<lang>-issue-packets.jsonl)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { distinctiveTokens, deaccent, surnameStems, surnameStem, extractSurname } from '../translation-layer/lib.mjs';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT = path.join(__dir, '../../scripts/output');
const argv = process.argv;
const arg = (k, d) => { const i = argv.indexOf(`--${k}`); return i > 0 ? argv[i + 1] : d; };
const has = (k) => argv.includes(`--${k}`);
const ISSUES = Number(arg('issues-sample', 0)), PK = ISSUES ? 'issue-packets' : 'packets';  // --issues-sample N: see prep()
const LANG = String(arg('lang', 'french')).toLowerCase();
const OUT = arg('out', path.join(OUTPUT, 'work-split'));
const CACHE = arg('cache', path.join(OUT, 'wd-cache'));
fs.mkdirSync(OUT, { recursive: true });
const ISO = { french: 'fr', italian: 'it', spanish: 'es', dutch: 'nl', german: 'de' }[LANG];
const MAX_MEMBERS = 15, N_SAME = 20, N_VARIANT = 10, N_RARE = 8, N_WD = 8, RARE_DF = 300;
const clip = (s, n = 200) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n).replace(/\s\S*$/, '') + ' …' : s; };
const readJsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---------- name keys (both "Surname, Forename" and "Forename Surname") ----------
const nk = (s) => deaccent(String(s || '')).toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/\b\d{3,4}\b.*$/, ' ')
  .replace(/[^a-z\s,]/g, ' ').replace(/\s+/g, ' ').trim();
export function nameKeys(s) {
  const p = nk(s).split(',').map((x) => x.trim()).filter(Boolean);
  const out = new Set([p.join(' ')]);
  if (p.length >= 2) out.add(`${p[1]} ${p[0]}`);
  return [...out].filter((k) => k.length >= 4);
}
const latinScript = (s) => /^[\p{Script=Latin}\s.,'’\-]+$/u.test(String(s || '')) && /\p{L}{3}/u.test(String(s || ''));

// ---------- Wikidata (keyless, cached, polite) ----------
const UA = 'work-split-audit/1.0 (bibliographic research script; +https://www.mediawiki.org/wiki/API:Etiquette)';
fs.mkdirSync(CACHE, { recursive: true });
const cacheFile = path.join(CACHE, `wd-cache-${LANG}.jsonl`);  // one per language: --prep runs in parallel
const wdCache = new Map();
if (fs.existsSync(cacheFile)) for (const r of readJsonl(cacheFile)) wdCache.set(r.u, r.j);
let lastReq = 0, nRetry = 0, nFail = 0;
const SPACING_MS = Number(arg('spacing-ms', 1200));
async function wdGet(url) {
  if (wdCache.has(url)) return wdCache.get(url);
  // Five --prep processes in parallel drew 429s at 400 ms spacing each (2026-11-23): 1.2 s each, and a 429 or 5xx
  // waits its Retry-After (or 30 s and more). A failure is never cached, so a rerun asks again.
  for (let a = 1; a <= 8; a++) {
    const wait = lastReq + SPACING_MS - Date.now(); if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastReq = Date.now();
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
      if (res.status === 429 || res.status >= 500) {
        const ra = Number(res.headers.get('retry-after')) || 30 * a;
        nRetry++; await new Promise((r) => setTimeout(r, Math.min(600, ra) * 1000)); continue;
      }
      const j = res.ok ? await res.json() : { http: res.status };
      wdCache.set(url, j); fs.appendFileSync(cacheFile, JSON.stringify({ u: url, j }) + '\n');
      return j;
    } catch { await new Promise((r) => setTimeout(r, 5000 * a)); }
  }
  nFail++;
  return null;
}
const API = 'https://www.wikidata.org/w/api.php';
const WDQS = 'https://query.wikidata.org/sparql';
const LANGS = ['en', 'fr', 'it', 'es', 'nl', 'de', 'la'];
const yearOf = (claims, p) => { const t = claims?.[p]?.[0]?.mainsnak?.datavalue?.value?.time; const m = t && /^([+-]\d+)/.exec(t); return m ? Number(m[1]) : null; };
async function entities(ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    const j = await wdGet(`${API}?action=wbgetentities&format=json&props=labels|aliases|claims|descriptions&languages=${LANGS.join('|')}&ids=${ids.slice(i, i + 50).join('|')}`);
    for (const [id, e] of Object.entries(j?.entities || {})) if (!e.missing) out.set(id, e);
  }
  return out;
}
const entNames = (e) => [...Object.values(e.labels || {}).map((x) => x.value), ...Object.values(e.aliases || {}).flat().map((x) => x.value)];
const isHuman = (e) => (e.claims?.P31 || []).some((c) => c.mainsnak?.datavalue?.value?.id === 'Q5');

// ---------- prep: build one judge packet per sampled work ----------
async function prep() {
  const { MongoClient } = await import('mongodb');
  const frame = JSON.parse(fs.readFileSync(path.join(OUTPUT, 'translation-share', `${LANG}-frame.json`), 'utf8'));
  const works = readJsonl(path.join(OUTPUT, `work-graph-${LANG}.jsonl`)).filter((w) => w.ustc_sns.length >= 1);
  const eds = new Map(readJsonl(path.join(OUTPUT, `ustc-${LANG}-editions.jsonl`)).filter((e) => e.sn != null).map((e) => [e.sn, e]));
  const byWork = new Map(works.map((w) => [w.work, w]));
  const isIssue = (w) => w.ustc_sns.every((sn) => sn == null);
  // --issues-sample N (Derek's note, 2026-11-23): newspaper issues are skipped as k = m = 1, except a seeded N per
  // language that get real packets, as the check on that assumption; their candidate pool includes the other issues
  const pool = ISSUES ? works : works.filter((w) => !isIssue(w));
  console.log(`${LANG}: ${works.length} works, ${pool.length} not newspaper issues, ${eds.size} editions with sn; frame n=${frame.works.length}`);

  // IDF over one representative title per (non-issue) work; inverted indexes by stem and by rare token
  const tok = new Map(), df = new Map();
  for (const w of pool) { const t = new Set(distinctiveTokens(w.title || '')); tok.set(w.work, t); for (const x of t) df.set(x, (df.get(x) || 0) + 1); }
  const N = pool.length, idf = (t) => Math.log(N / (df.get(t) || 1));
  const byStem = new Map(), byRare = new Map();
  for (const w of pool) {
    for (const s of surnameStems(w.author || '')) { if (!byStem.has(s)) byStem.set(s, []); byStem.get(s).push(w.work); }
    for (const t of tok.get(w.work)) if ((df.get(t) || 0) <= RARE_DF) { if (!byRare.has(t)) byRare.set(t, []); byRare.get(t).push(w.work); }
  }

  // thesaurus
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  const docs = await c.db('bookstore').collection('authors').find({}, { projection: { variants: 1, aliases: 1, wikidata_id: 1 } }).toArray();
  await c.close();
  const thes = new Map();
  for (const d of docs) for (const v of [...(d.variants || []), ...(d.aliases || [])]) {
    if (/[;(]/.test(v)) continue;  // "Cicero (ed. Manutius family)", "Cicero; Boethius": unsafe match surface (author-identity.md)
    for (const k of nameKeys(v)) { if (!thes.has(k)) thes.set(k, new Set()); thes.get(k).add(d); }
  }

  let sampled = frame.works.slice(0, Number(arg('max-works', 1e9))).map((f) => ({ f, w: byWork.get(f.work) }));  // --max-works: a smoke test
  if (ISSUES) { const r = mulberry32(786); sampled = sampled.filter(({ w }) => isIssue(w)).map((x) => ({ x, r: r() })).sort((a, b) => a.r - b.r).slice(0, ISSUES).map(({ x }) => x); }
  const judgeable = (w) => ISSUES || !isIssue(w);
  const authorsToResolve = new Map(); // author string -> { keys, year }
  for (const { f, w } of sampled) if (judgeable(w) && f.author) {
    const a = authorsToResolve.get(f.author) || { year: 9999 };
    a.year = Math.min(a.year, f.print_year || 9999); authorsToResolve.set(f.author, a);
  }
  // resolve each author string: thesaurus docs, Wikidata QIDs
  const resolved = new Map();
  let nDone = 0;
  for (const [author, a] of authorsToResolve) {
    const keys = nameKeys(author);
    const tdocs = new Set(); for (const k of keys) for (const d of thes.get(k) || []) tdocs.add(d);
    const names = new Set(), qids = new Set(), via = new Set();
    for (const d of tdocs) { via.add('thesaurus'); for (const v of [...(d.variants || []), ...(d.aliases || [])]) if (!/[;(]/.test(v)) names.add(v); if (d.wikidata_id) qids.add(d.wikidata_id); }
    if (!qids.size) {  // Wikidata search on the forename-surname form, exact name match, human, born before the print year
      const q = keys[keys.length - 1];
      const s = await wdGet(`${API}?action=wbsearchentities&format=json&type=item&limit=7&language=${ISO}&uselang=${ISO}&search=${encodeURIComponent(q)}`);
      const ids = (s?.search || []).map((x) => x.id);
      if (ids.length) {
        const ents = await entities(ids);
        for (const id of ids) {
          const e = ents.get(id); if (!e || !isHuman(e)) continue;
          const born = yearOf(e.claims, 'P569'); if (born == null || born > a.year) continue;  // no birth year: a namesake net, not a person
          const eKeys = new Set(entNames(e).flatMap(nameKeys));
          if (!keys.some((k) => eKeys.has(k))) continue;
          qids.add(id); via.add('wikidata_search');
        }
      }
    }
    const qlist = [...qids].slice(0, 3);
    const ents = await entities(qlist);
    for (const e of ents.values()) for (const n of entNames(e)) names.add(n);
    if (ents.size) via.add('wikidata_aliases');
    // works by the author on Wikidata (P50), with labels in the frame languages, English and Latin
    const wdWorks = [];
    for (const qid of qlist) {
      const sparql = `SELECT ?w ?l WHERE { ?w wdt:P50 wd:${qid} . ?w rdfs:label|skos:altLabel ?l . FILTER(LANG(?l) IN (${LANGS.map((x) => `"${x}"`).join(',')})) } LIMIT 3000`;
      const j = await wdGet(`${WDQS}?format=json&query=${encodeURIComponent(sparql)}`);
      const m = new Map();
      for (const b of j?.results?.bindings || []) { const id = b.w.value.split('/').pop(); if (!m.has(id)) m.set(id, new Set()); m.get(id).add(b.l.value); }
      for (const [id, ls] of m) wdWorks.push({ qid: id, labels: [...ls] });
    }
    resolved.set(author, { thesaurus_docs: [...tdocs].map((d) => d._id), qids: qlist, names: [...names].filter(latinScript), via: [...via], wdWorks });
    if (++nDone % 50 === 0) console.log(`  authors resolved ${nDone}/${authorsToResolve.size} (retries ${nRetry}, given up ${nFail})`);
  }

  const out = path.join(OUT, `${LANG}-${PK}.jsonl`);
  fs.writeFileSync(out, '');
  let nPk = 0;
  for (const { f, w } of sampled) {
    const base = { key: f.key, work: f.work, author: f.author || '', n_editions: w.ustc_sns.length, print_year: f.print_year, periodical_issue: isIssue(w) };
    if (!judgeable(w)) { fs.appendFileSync(out, JSON.stringify({ ...base, skip: 'newspaper_issue' }) + '\n'); continue; }
    // members: distinct edition titles (sn-less members speak through the work's own title)
    const titles = new Map();
    for (const sn of w.ustc_sns) {
      const e = sn != null ? eds.get(sn) : null;
      const t = e ? e.title : w.title, k = deaccent(t || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
      const r = titles.get(k) || { title: clip(t, 220), n: 0, years: [] }; r.n++; if (e?.year) r.years.push(e.year); titles.set(k, r);
    }
    const members = [...titles.values()].sort((a, b) => b.n - a.n).slice(0, MAX_MEMBERS)
      .map((t) => ({ title: t.title, editions: t.n, years: t.years.length ? `${Math.min(...t.years)}–${Math.max(...t.years)}` : '' }));
    const myTok = new Set(members.flatMap((m) => distinctiveTokens(m.title)));
    const score = (o) => { let s = 0; for (const t of tok.get(o) || []) if (myTok.has(t)) s += idf(t); return s; };
    const myStems = new Set(surnameStems(w.author || ''));
    const seen = new Set([w.work]), cands = [];
    const take = (ids, channel, n, minScore = 0) => {
      const sc = [...new Set(ids)].filter((o) => !seen.has(o)).map((o) => ({ o, s: score(o) })).filter((x) => x.s > minScore).sort((a, b) => b.s - a.s).slice(0, n);
      for (const { o, s } of sc) { seen.add(o); cands.push({ work: o, channel, score: +s.toFixed(2) }); }
    };
    take([...myStems].flatMap((s) => byStem.get(s) || []), 'same_author', N_SAME);
    const res = f.author ? resolved.get(f.author) : null;
    const varStems = new Set();
    // a variant's SURNAME only: surnameStems() keeps the last two words of an uninverted name, so "Franz Ludolf" would
    // add the forenames (measured on the first Dutch packets: Fénelon -> franco, franz; Ceulen -> ludolf)
    const foreStems = new Set(deaccent(String(f.author || '').split(',').slice(1).join(' ')).toLowerCase().split(/[^a-z]+/).filter((x) => x.length >= 3).map(surnameStem));
    for (const n of res?.names || []) { const st = surnameStem(extractSurname(n)); if (st.length >= 3 && !myStems.has(st) && !foreStems.has(st)) varStems.add(st); }
    take([...varStems].flatMap((s) => byStem.get(s) || []), 'name_variant', N_VARIANT);
    const rare = [...myTok].filter((t) => (df.get(t) || 0) <= RARE_DF);
    // at least one token rarer than ~N/55; an anonymous work has no same-author channel, so it gets a wider one
    take(rare.flatMap((t) => byRare.get(t) || []), 'rare_title', f.author ? N_RARE : N_SAME, 4);
    const candidates = cands.map((x, i) => { const o = byWork.get(x.work); return { id: `C${i + 1}`, ...x, author: o.author || '', title: clip(o.title), editions: o.ustc_sns.length, year: o.year_min }; });

    // Wikidata work candidates: the author's P50 works ranked by title overlap, then a title search
    const wdTok = (ls) => new Set(ls.flatMap((l) => distinctiveTokens(l)));
    const wdScore = (ls) => { let s = 0; for (const t of wdTok(ls)) if (myTok.has(t)) s += idf(t) || Math.log(N); return s; };
    const wd = [];
    for (const x of (res?.wdWorks || []).map((x) => ({ ...x, s: wdScore(x.labels) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 6)) wd.push({ qid: x.qid, labels: x.labels.slice(0, 4), channel: 'author_p50' });
    const q = [...myTok].sort((a, b) => (df.get(a) || 0) - (df.get(b) || 0)).slice(0, 4).join(' ');
    if (q) {
      const s = await wdGet(`${API}?action=query&format=json&list=search&srlimit=5&srsearch=${encodeURIComponent(`${q} haswbstatement:P31=Q7725634|P31=Q47461344|P31=Q571`)}`);
      const ids = (s?.query?.search || []).map((x) => x.title).filter((id) => !wd.some((y) => y.qid === id));
      const ents = await entities(ids);
      for (const id of ids) { const e = ents.get(id); if (!e) continue; wd.push({ qid: id, labels: entNames(e).slice(0, 4), description: e.descriptions?.en?.value || Object.values(e.descriptions || {})[0]?.value || '', channel: 'title_search' }); }
    }
    const wikidata = wd.slice(0, N_WD).map((x, i) => ({ id: `W${i + 1}`, ...x }));
    fs.appendFileSync(out, JSON.stringify({ ...base, members, candidates, wikidata, author_resolution: res ? { thesaurus_docs: res.thesaurus_docs, qids: res.qids, via: res.via, n_names: res.names.length, variant_stems: [...varStems].slice(0, 20) } : null }) + '\n');
    if (++nPk % 100 === 0) console.log(`  packets ${nPk}`);
  }
  console.log(`wrote ${out}; Wikidata retries ${nRetry}, requests given up ${nFail}`);
}

// ---------- judge ----------
const LANG_NAME = LANG[0].toUpperCase() + LANG.slice(1);
const INTRO = `You are checking a bibliographic grouping of early-modern printed editions in ${LANG_NAME} (USTC, 1400–1700). Editions were grouped into "works" by author surname plus the first words of the title, which can wrongly MERGE different works and wrongly SPLIT one work (variant title pages, spelling, a different form of the author's name, or an edition catalogued without its author).`;
const RULES = `A "work" is one text: different editions, printings, title-page wordings, spellings, added prefaces/commentary or a corrected text of the same text are the SAME work. A translation of it into another language is the same work. A selection, an anthology containing it, a commentary ON it by someone else, a sequel or a different text by the same author is a DIFFERENT work. A periodical's separate issues, or separate ordinances, decrees, theses or occasional pieces that share a formula, are DIFFERENT works.
1. How many distinct works do the GROUP's members hold? List the members that are a different work from M1.
2. Which OTHER GROUPS are the same work as the group's main work (M1)? Only list ones you are confident about from the titles and authors (the author may be written in another form of the name).
3. Which WIKIDATA item, if any, is the group's main work (or the original text it translates)? Give one id, or null.`;
const SCHEMA = '{"member_works": <integer >= 1>, "other_work_members": ["M2", ...], "same_work_groups": ["C1", ...], "wikidata_work": "W1" or null, "confidence": "high|medium|low", "note": "<one sentence>"}';
const body = (p) => `AUTHOR: ${p.author || 'anonymous / not recorded'}

GROUP (its member editions; distinct titles with edition counts and years):
${p.members.map((m, i) => `M${i + 1}. [${m.editions} ed.${m.years ? ', ' + m.years : ''}] ${m.title}`).join('\n')}

OTHER GROUPS in the same catalogue (author as catalogued; one title each):
${p.candidates.length ? p.candidates.map((c) => `${c.id}. [${c.author || 'anonymous'}; ${c.editions} ed., from ${c.year}] ${c.title}`).join('\n') : '(none)'}

WIKIDATA WORK ITEMS (labels):
${p.wikidata.length ? p.wikidata.map((x) => `${x.id}. ${x.labels.join(' | ')}${x.description ? ` — ${x.description}` : ''}`).join('\n') : '(none)'}`;
// One work per call (Sonnet; the §5.10 shape) …
const prompt = (p) => `${INTRO}\n\n${body(p)}\n\nQuestions. ${RULES}\n\nReply with ONE JSON object and nothing else:\n${SCHEMA}`;
// … or several per call (agy, --batch): the box's 12 agy slots were full of other lanes on 2026-11-23, and one work per
// call waited up to the guard's 120 s each. Each work is judged on its own: ids M/C/W are local to its block.
const batchPrompt = (ps) => `${INTRO}\n\nThere are ${ps.length} separate cases below. Judge each one on its own: the ids M1, C1, W1 belong only to the case they appear in.\n\n${ps.map((p) => `===== CASE ${p.key} =====\n${body(p)}`).join('\n\n')}\n\n===== QUESTIONS (for each case) =====\n${RULES}\n\nReply with ONE JSON array and nothing else, one object per case in the order given, each with its case id:\n[{"case": "${ps[0].key}", ${SCHEMA.slice(1)}, ...]`;

function parse(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  for (const t of [text.slice(a, b + 1), text.slice(a, b) + '"}']) { try { const o = JSON.parse(t); if (o.member_works != null) return o; } catch { /* next */ } }
  return null;
}
function parseBatch(text) {
  const a = text.indexOf('['), b = text.lastIndexOf(']');
  if (a < 0 || b < a) return null;
  try { const v = JSON.parse(text.slice(a, b + 1)); return Array.isArray(v) ? v : null; } catch { return null; }
}
function finish(p, row, text, parsed) {
  const v = parsed !== undefined ? parsed : parse(String(text || ''));
  row.raw = text;
  if (!v) { row.fail = 'no JSON in reply'; return row; }
  const cid = new Map(p.candidates.map((c) => [c.id, c])), wid = new Map(p.wikidata.map((x) => [x.id, x]));
  row.member_works = Math.max(1, Number(v.member_works) || 1);
  row.other_work_members = (v.other_work_members || []).filter((m) => /^M\d+$/.test(m));
  row.same_work_groups = [...new Set(v.same_work_groups || [])].filter((id) => cid.has(id)).map((id) => { const c = cid.get(id); return { id, work: c.work, channel: c.channel, editions: c.editions }; });
  row.k = 1 + row.same_work_groups.length;
  const w = v.wikidata_work && wid.get(String(v.wikidata_work));
  row.wikidata_work = w ? { id: w.id, qid: w.qid, channel: w.channel } : null;
  row.confidence = v.confidence; row.note = v.note;
  return row;
}
const baseRow = (p, judge) => ({ key: p.key, work: p.work, judge, lang: LANG, n_editions: p.n_editions, n_members: p.members.length, n_candidates: p.candidates.length,
  n_by_channel: p.candidates.reduce((m, c) => ((m[c.channel] = (m[c.channel] || 0) + 1), m), {}), n_wikidata: p.wikidata.length, date: new Date().toISOString() });

async function judgeAgy(ps) {
  const { agyCall, installToolGate, installNarrowAgent, gateCalls, CLI_SAFE_ARGS } = await import('../lib/agy-cli.mjs');
  const t0 = Date.now(), rows = ps.map((p) => ({ ...baseRow(p, 'agy-gemini-3.8-flash-low'), batch: ps.map((x) => x.key) }));
  const text = ps.length === 1 ? prompt(ps[0]) : batchPrompt(ps);
  let fail = null, r = null, tools = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-split-'));
    const log = installToolGate(ws, { task: 'translate' });
    r = await agyCall(['-p', text, '--model', 'gemini-3.8-flash-low', ...installNarrowAgent(ws, 'translate'), ...CLI_SAFE_ARGS], ws);
    tools = gateCalls(log);
    fs.rmSync(ws, { recursive: true, force: true });
    if (r.cls) { fail = `${r.cls}: ${(r.err || r.text || '').slice(0, 200)}`; if (r.cls === 'quota') break; continue; }
    fail = null;
    if (ps.length === 1) { finish(ps[0], rows[0], r.text); if (!rows[0].fail) break; fail = rows[0].fail; delete rows[0].fail; continue; }
    const arr = parseBatch(String(r.text || ''));
    if (!arr) { fail = 'no JSON array in reply'; continue; }
    const byCase = new Map(arr.filter((o) => o && o.case != null).map((o) => [String(o.case), o]));
    ps.forEach((p, i) => { const o = byCase.get(p.key); if (o && o.member_works != null) finish(p, rows[i], r.text, o); else rows[i].fail = 'case missing from batch reply'; });
    break;
  }
  const wall = Math.round((Date.now() - t0) / 1000);
  for (const row of rows) {
    if (fail) row.fail = fail;
    row.tool_calls = tools; row.usage = r?.usage; row.wall_s = wall;
    if (ps.length > 1 && row.raw) row.raw = null;  // the whole batch reply is kept once, on the first row
  }
  if (ps.length > 1) rows[0].batch_raw = r?.text;
  return rows;
}
function judgeSonnet(p) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const cp = spawn('claude', ['-p', prompt(p), '--model', 'sonnet', '--strict-mcp-config', '--setting-sources', 'local',
      '--disable-slash-commands', '--no-session-persistence', '--tools', '', '--system-prompt', 'You are a careful bibliographer. Answer exactly in the requested JSON.',
      '--output-format', 'json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    cp.stdout.on('data', (d) => { out += d; }); cp.stderr.on('data', (d) => { err += d; });
    const kill = setTimeout(() => cp.kill('SIGTERM'), 5 * 60 * 1000);
    cp.on('close', (code) => {
      clearTimeout(kill);
      const row = { ...baseRow(p, 'claude-sonnet'), wall_s: Math.round((Date.now() - t0) / 1000) };
      try { const env = JSON.parse(out); row.usage = env.usage; if (env.is_error) row.fail = `error: ${String(env.result).slice(0, 200)}`; else finish(p, row, env.result); }
      catch { row.fail = `exit ${code}: ${(err || out).slice(0, 200)}`; }
      resolve(row);
    });
  });
}

async function judge() {
  const JUDGE = arg('judge');
  const CONC = Number(arg('concurrency', 4)), SUBSET = Number(arg('subset', 0)), LIMIT = Number(arg('limit', 1e9));
  const outF = path.join(OUT, `${LANG}-${ISSUES ? 'issue-' : ''}${JUDGE}.jsonl`);
  let packets = readJsonl(path.join(OUT, `${LANG}-${PK}.jsonl`)).filter((p) => !p.skip);
  if (SUBSET) { const r = mulberry32(786); packets = packets.map((p) => ({ p, r: r() })).sort((a, b) => a.r - b.r).slice(0, SUBSET).map(({ p }) => p); }
  const done = new Set();
  if (fs.existsSync(outF)) for (const r of readJsonl(outF)) if (!r.fail) done.add(r.key);
  const todo = packets.filter((p) => !done.has(p.key)).slice(0, LIMIT);
  console.log(`${LANG} ${JUDGE}: ${packets.length} packets; ${done.size} done; ${todo.length} to run; concurrency ${CONC}`);
  const BATCH = JUDGE === 'agy' ? Number(arg('batch', 5)) : 1;
  const groups = []; for (let j = 0; j < todo.length; j += BATCH) groups.push(todo.slice(j, j + BATCH));
  let i = 0, n = 0, stop = false;
  async function worker() {
    while (i < groups.length && !stop) {
      const g = groups[i++];
      const rows = JUDGE === 'sonnet' ? [await judgeSonnet(g[0])] : await judgeAgy(g);
      for (const r of rows) {
        fs.appendFileSync(outF, JSON.stringify(r) + '\n'); n++;
        console.log(`${new Date().toISOString().slice(11, 19)} ${n}/${todo.length} ${r.key} m=${r.member_works ?? '-'} k=${r.k ?? '-'}/${r.n_candidates + 1} wd=${r.wikidata_work?.qid ?? '-'} ${r.wall_s}s${r.fail ? ' FAIL ' + r.fail.slice(0, 120) : ''}`);
        if (r.fail && /quota|limit|rate|hit your/i.test(r.fail)) stop = true;
      }
      if (stop) console.log('usage limit reached; stopping (resume later, done rows are kept)');
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  if (stop) process.exit(3);
}

if (has('prep')) await prep();
else if (has('judge')) await judge();
else { console.error('--prep or --judge agy|sonnet'); process.exit(2); }
