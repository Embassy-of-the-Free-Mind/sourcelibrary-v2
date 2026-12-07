#!/usr/bin/env node
// PRIOR ART: scripts/enrichment/wikidata-align.mjs and wikidata-books.mjs align OUR authors/books TO Wikidata
// (they write ids); scripts/audit/edition-language-vs-ocr.mjs compares a book's language with its own OCR. None
// compares our author/year/language against the Wikidata EDITION item matched by IA id (P724) or USTC id (P11242)
// as an outside instrument, which is what this does. It reuses author-name-key.mjs and language-normalize.mjs.
/**
 * Catalogue vs Wikidata (#880). READ-ONLY detector.
 *
 * WHY: a Wikidata edition item matched to our book by the SAME scan id (IA identifier or USTC id) is an
 * independent record of what the title page says. Where author, year or language disagree, one side is wrong.
 * In the #794 spot check, 2 of 20 matched records were wrong on our side and 2 on Wikidata's. This turns that
 * into a measured rate per field.
 *
 * Input: a match file (the wd-match.mjs output: [{book:{id,...}, via:[], items:[{q,...}]}]). Only books with
 * exactly one matching item are compared (several items = ambiguous which edition). Our side is re-read from
 * Mongo (books, authors) so the comparison uses the live record, not the match file's snapshot. Wikidata's side
 * (P50 author + label, P2093 author string, P577 date, P407 language) is fetched from WDQS in batches.
 *
 * Output: JSONL of disagreements (--out, default stdout-less file) and a summary JSON: n compared, per-field
 * comparable n, disagreement n and rate, date. Not every field is comparable on every item (Wikidata often has
 * no P50 or P407), so rates are over items where BOTH sides state the field.
 *
 * Author rule: agree if our authors doc's wikidata_id is among the item's P50 ids; else agree if any
 * canonicalKey stem of our author string appears in a P50 label or P2093 string; else disagree.
 * Year rule: first 4-digit year of our `year`/`published` vs the earliest P577 year; reported at diff>=1 and diff>=2.
 * Language rule: language codes of our language + languages[] vs the codes of the item's P407 labels; disagree
 * when the sets share no code.
 *
 * Usage (on the box): node --env-file=.env.production.local scripts/audit/catalogue-vs-wikidata.mjs \
 *   --matches /root/jobs/wd-match/wd-matches.json --out /root/jobs/wd-match/disagreements.jsonl
 */
import fs from 'fs';
import { MongoClient } from 'mongodb';
import { canonicalKey } from '../lib/author-name-key.mjs';
import { languageCode } from '../lib/language-normalize.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const matchesPath = arg('matches');
const outPath = arg('out', 'catalogue-vs-wikidata.jsonl');
if (!matchesPath) { console.error('--matches <file> is required'); process.exit(1); }
if (!process.env.MONGODB_URI) { console.error('MONGODB_URI is not set.'); process.exit(1); }

const UA = 'SourceLibraryBot/0.1 (https://sourcelibrary.org)';
async function sparql(q) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch('https://query.wikidata.org/sparql', { method: 'POST', headers: { 'User-Agent': UA, Accept: 'application/sparql-results+json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'query=' + encodeURIComponent(q) });
    if (r.ok) return (await r.json()).results.bindings;
    await new Promise((s) => setTimeout(s, 5000 * (i + 1)));
  }
  throw new Error('sparql failed');
}

const matches = JSON.parse(fs.readFileSync(matchesPath, 'utf8'));
const single = matches.filter((m) => m.items?.length === 1);
const qids = [...new Set(single.map((m) => m.items[0].q))];

// ---- Wikidata side ----
const wd = new Map(qids.map((q) => [q, { authors: [], authorLabels: [], authorStrings: [], years: [], langs: [] }]));
const push = (arr, v) => { if (v && !arr.includes(v)) arr.push(v); };
for (let i = 0; i < qids.length; i += 100) {
  const vals = qids.slice(i, i + 100).map((q) => `wd:${q}`).join(' ');
  const rows = await sparql(`SELECT ?item ?a ?aLabel ?as ?d ?l ?lLabel WHERE { VALUES ?item { ${vals} }
    OPTIONAL { ?item wdt:P50 ?a } OPTIONAL { ?item wdt:P2093 ?as } OPTIONAL { ?item wdt:P577 ?d } OPTIONAL { ?item wdt:P407 ?l }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "en,la,de,fr,it,nl,es" } }`);
  for (const r of rows) {
    const e = wd.get(r.item.value.split('/').pop());
    if (r.a) { push(e.authors, r.a.value.split('/').pop()); push(e.authorLabels, r.aLabel?.value); }
    push(e.authorStrings, r.as?.value);
    // "unknown value" P50 statements come back as blank nodes (…/.well-known/genid/…); they state nothing.
    e.authors = e.authors.filter((x) => !x.startsWith('genid') && !/^[0-9a-f]{32}$/.test(x));
    e.authorLabels = e.authorLabels.filter((x) => !/genid/.test(x));
    if (r.d) push(e.years, parseInt(r.d.value.slice(0, 4), 10));
    if (r.l) push(e.langs, r.lLabel?.value);
  }
  console.error('wikidata', Math.min(i + 100, qids.length), '/', qids.length);
}

// ---- our side ----
const mc = new MongoClient(process.env.MONGODB_URI);
await mc.connect();
const db = mc.db('bookstore');
const ids = single.map((m) => m.book.id);
const books = new Map((await db.collection('books').find({ id: { $in: ids } }, { projection: { id: 1, title: 1, author: 1, author_id: 1, year: 1, published: 1, language: 1, languages: 1, ia_identifier: 1, ustc_id: 1 } }).toArray()).map((b) => [b.id, b]));
const aIds = [...new Set([...books.values()].map((b) => b.author_id).filter(Boolean))];
const authors = new Map((await db.collection('authors').find({ _id: { $in: aIds } }, { projection: { wikidata_id: 1, canonical_name: 1 } }).toArray()).map((a) => [a._id, a]));
await mc.close();

const ourYear = (b) => { const m = String(b.year ?? b.published ?? '').match(/\d{4}/); return m ? parseInt(m[0], 10) : null; };
const stems = (s) => (canonicalKey(s) || '').split(' ').filter(Boolean);

const dis = [];
const cmp = { author: 0, year: 0, language: 0 }, bad = { author: 0, year1: 0, year2: 0, language: 0 };
let compared = 0;
for (const m of single) {
  const b = books.get(m.book.id); if (!b) continue;
  compared++;
  const q = m.items[0].q, w = wd.get(q);
  const base = { book_id: b.id, q, title: b.title, ia: b.ia_identifier, ustc: b.ustc_id, via: m.via };
  // author
  const wdNames = [...w.authorLabels, ...w.authorStrings];
  if (b.author && (w.authors.length || w.authorStrings.length)) {
    cmp.author++;
    const adoc = b.author_id ? authors.get(b.author_id) : null;
    let agree = !!(adoc?.wikidata_id && w.authors.includes(adoc.wikidata_id));
    if (!agree) { const mine = stems(b.author); agree = wdNames.some((n) => stems(n).some((s) => mine.includes(s))); }
    if (!agree) { bad.author++; dis.push({ ...base, field: 'author', ours: b.author, ours_author_id: b.author_id, ours_wikidata_id: adoc?.wikidata_id ?? null, wikidata: wdNames, wikidata_ids: w.authors }); }
  }
  // year
  const oy = ourYear(b);
  if (oy && w.years.length) {
    cmp.year++;
    const diff = Math.min(...w.years.map((y) => Math.abs(y - oy)));
    if (diff >= 1) bad.year1++;
    if (diff >= 2) bad.year2++;
    if (diff >= 1) dis.push({ ...base, field: 'year', ours: oy, wikidata: w.years, diff });
  }
  // language
  if (b.language && w.langs.length) {
    const wc = new Set(w.langs.map((l) => languageCode(l)).filter(Boolean));
    const oc = new Set([b.language, ...(b.languages || [])].map((l) => languageCode(l)).filter(Boolean));
    if (wc.size && oc.size) {
      cmp.language++;
      if (![...oc].some((c) => wc.has(c))) { bad.language++; dis.push({ ...base, field: 'language', ours: [b.language, ...(b.languages || [])], wikidata: w.langs }); }
    }
  }
}
fs.writeFileSync(outPath, dis.map((d) => JSON.stringify(d)).join('\n') + (dis.length ? '\n' : ''));
const rate = (a, n) => (n ? +(a / n).toFixed(3) : null);
console.log(JSON.stringify({
  date: new Date().toISOString().slice(0, 10), matches_in_file: matches.length, single_item_matches: single.length, compared,
  author: { comparable: cmp.author, disagree: bad.author, rate: rate(bad.author, cmp.author) },
  year: { comparable: cmp.year, disagree_ge1: bad.year1, rate_ge1: rate(bad.year1, cmp.year), disagree_ge2: bad.year2, rate_ge2: rate(bad.year2, cmp.year) },
  language: { comparable: cmp.language, disagree: bad.language, rate: rate(bad.language, cmp.language) },
  disagreements_file: outPath, disagreement_rows: dis.length,
}, null, 1));
