#!/usr/bin/env node
/**
 * Full WorldCat bibliographic records (/bibs/{oclc}) for records a brief-record search already returned (#954, #1217).
 * The brief record has a title, a heading and a date; the full record adds what says a book CONTAINS a work: uniform
 * titles ("Instruction et confession de foy. English"), analytic entries (a creator with includes[].title), contents
 * notes, general notes and subjects. Translations printed inside other books are the form a brief-record screen finds
 * least often (worldcat-recall-by-form.py: 15 of 31), and these fields are where a catalogue records them.
 *
 * PRIOR ART: scripts/analysis/translation-gap-paper-954/worldcat-check.mjs (the token and retry code; it calls
 * /brief-bibs search only, under scope wcapi:view_brief_bib, which /bibs refuses with 403 — measured 2026-11-27; the
 * key also grants wcapi:view_bib). This file fetches by OCLC number and keeps only the fields named below.
 *
 * Credentials from the environment only: OCLC_WSKEY, OCLC_SECRET (secret-lover; the TU Delft research key).
 * Usage: node worldcat-full-records.mjs --ids <file: JSON array of OCLC numbers> --out <full-records.jsonl> [--delay-ms 250] [--concurrency 2]
 * Resumable: an OCLC number with a 200 or 404 row is not fetched again.
 */
import fs from 'node:fs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const HOST = process.env.OCLC_SEARCH_HOST || 'https://americas.discovery.api.oclc.org/worldcat/search/v2';
const IDS = arg('ids'), OUT = arg('out');
const DELAY = Number(arg('delay-ms', 250)), CONC = Number(arg('concurrency', 2));
if (!IDS || !OUT) { console.error('usage: --ids <json array file> --out <jsonl>'); process.exit(2); }

let token = null, tokenExp = 0;
async function getToken() {
  if (token && Date.now() < tokenExp - 60_000) return token;
  const id = process.env.OCLC_WSKEY, secret = process.env.OCLC_SECRET;
  if (!id || !secret) throw new Error('OCLC_WSKEY and OCLC_SECRET must be set (secret-lover); refusing to run without them');
  // A network timeout on the token call stopped a 45K-record run at 31,932 (2026-11-27); retry it like any request.
  for (let attempt = 1; attempt <= 5; attempt++) {
    const r = await fetch('https://oauth.oclc.org/token', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'wcapi:view_bib' }),
      signal: AbortSignal.timeout(30_000),
    }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (r?.ok && j.access_token) { token = j.access_token; tokenExp = Date.now() + (j.expires_in || 1200) * 1000; return token; }
    if (r && (r.status === 401 || r.status === 403)) throw new Error(`token request refused: HTTP ${r.status}`);
    await new Promise((s) => setTimeout(s, 15_000 * attempt));
  }
  throw new Error('token request failed five times');
}

const txt = (x) => (x == null ? null : typeof x === 'string' ? x : x.text ?? null);
const person = (c) => [txt(c.secondName), txt(c.firstName), txt(c.nonPersonName)].filter(Boolean).join(', ');
// The fields a judge needs to see that a book contains a translation of a given work; the rest of the record is dropped.
function compact(j) {
  const creators = (j.contributor?.creators || []).map((c) => ({ name: person(c), primary: !!c.isPrimary,
    includes: (c.includes || []).map((i) => i.title).filter(Boolean), relators: (c.relators || []).map((r) => r.term).filter(Boolean) }));
  return {
    title: (j.title?.mainTitles || []).map(txt).filter(Boolean),
    uniform_titles: j.title?.uniformTitles || [],
    series: (j.title?.seriesTitles || []).map((s) => txt(s.seriesTitle) || txt(s)).filter(Boolean),
    creators,
    contents: (j.description?.contents || []).map((c) => txt(c.contentNote) || (c.titles || []).join(' -- ')).filter(Boolean),
    notes: (j.note?.generalNotes || []).map(txt).filter(Boolean),
    summaries: (j.description?.summaries || []).map(txt).filter(Boolean),
    subjects: (j.subjects || []).map((s) => txt(s.subjectName)).filter(Boolean),
    genres: j.description?.genres || [],
    language: j.language?.itemLanguage ?? null,
    original_language: j.language?.originalLanguage ?? null,
    date: j.date?.machineReadableDate ?? j.date?.publicationDate ?? null,
    format: [j.format?.generalFormat, j.format?.specificFormat].filter(Boolean).join('/'),
    publisher: (j.publishers || []).map((p) => [p.publicationPlace, txt(p.publisherName)].filter(Boolean).join(' ')).join('; '),
    work_id: j.work?.id ?? null,
  };
}

async function fetchBib(oclc) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const r = await fetch(`${HOST}/bibs/${oclc}`, { headers: { Authorization: `Bearer ${await getToken()}`, Accept: 'application/json' }, signal: AbortSignal.timeout(60_000) })
      .catch((e) => ({ status: e.name === 'TimeoutError' ? 504 : 0, err: String(e) }));
    if (r.status === 429 || r.status >= 500 || r.status === 0) { await new Promise((s) => setTimeout(s, 10_000 * attempt)); continue; }
    if (r.status !== 200) return { status: r.status };
    const j = await r.json().catch(() => null);
    return j ? { status: 200, ...compact(j) } : { status: 'bad_json' };
  }
  return { status: 'gave_up' };
}

const ids = [...new Set(JSON.parse(fs.readFileSync(IDS, 'utf8')).map(String))];
const done = new Set((fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  .filter((r) => r.status === 200 || r.status === 404).map((r) => r.oclc));
const todo = ids.filter((o) => !done.has(o));
console.log(`${ids.length} OCLC numbers, ${done.size} already fetched, ${todo.length} to fetch`);
let n = 0, bad = 0, i = 0;
const t0 = Date.now();
await Promise.all(Array.from({ length: CONC }, async () => {
  while (i < todo.length) {
    const oclc = todo[i++];
    const r = await fetchBib(oclc);
    fs.appendFileSync(OUT, JSON.stringify({ oclc, at: new Date().toISOString(), ...r }) + '\n');
    n++; if (r.status !== 200) bad++;
    if (n % 100 === 0) console.log(`${n}/${todo.length} fetched, ${bad} not 200, ${((Date.now() - t0) / n).toFixed(0)} ms each`);
    if (bad >= 20 && bad > n / 4) { console.error(`stopping: ${bad} of ${n} not 200 (last ${r.status})`); process.exit(1); }
    await new Promise((s) => setTimeout(s, DELAY));
  }
}));
console.log(`done: ${n} fetched, ${bad} not 200, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
