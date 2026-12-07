#!/usr/bin/env node
/**
 * Translation network (#889), step 2: agy (Gemini on the subscription CLI) reads the cases the rules cannot settle.
 *
 * PRIOR ART: scripts/analysis/gap-validation-cli-adjudicate.mjs (#783/#784) — agy per work with grounded search, one work
 * a call; here the questions are about catalogue records (same work? which language first?), so the calls are text-only
 * batches through scripts/lib/agy-cli.mjs gatedTextCall (empty gated workspace, no tools), 20–40 items a call.
 *
 * Modes (--mode):
 *   match      borderline.jsonl → agy-match.jsonl: are two editions by one author the same work in two languages?
 *   author     author-queue.jsonl → agy-author.jsonl: the composition language of a pre-print / classical author
 *   titles     works.jsonl.gz → agy-titles.jsonl: for an author with a small oeuvre (≤ 8 works) in ≥ 2 languages, which
 *              of the works are the same work in two languages (the translated-title check: "Essayes" / "Sermones fideles")
 *   direction  review-queue.jsonl → agy-direction.jsonl: the original language of a multilingual work, each version's source
 *   langcheck  langcheck-queue.jsonl → agy-langcheck.jsonl (#937): the language of an edition's main text, for editions
 *              whose title the title-language check (title-lang.mjs) reads as another language than the USTC label
 *   era        era-queue.jsonl → agy-era.jsonl (#937): an author's death year and composition language, for author
 *              groups with no Wikidata death year in the thesaurus (the ancient-original rule needs "died before 1450")
 * Resumable: items already in the output are skipped. --conc 4 (the box cap), --batch N, --limit N, --model.
 * Usage: node scripts/analysis/translation-network-889/adjudicate.mjs --mode match --dir $JOB_SCRATCH
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { gatedTextCall, firstJson } from '../../lib/agy-cli.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = arg('dir', process.env.JOB_SCRATCH || '.');
const MODE = arg('mode', 'match');
const CONC = Math.min(4, Number(arg('conc', 4)));
const MODEL = arg('model', 'gemini-3.8-flash-low'); // low: 50 pairs in 138 s vs medium 25 in 169 s; on 25 shared pairs they split 20/25, and the 5 splits (Spangenberg's Postilla in Czech/Danish) low had right
const LIMIT = Number(arg('limit', 1e9));
const BATCH = Number(arg('batch', { match: 50, author: 40, direction: 12, titles: 15, langcheck: 50, era: 50 }[MODE]));
const TMP = process.env.TMPDIR || '/tmp';
const rd = (f) => fs.existsSync(path.join(DIR, f)) ? fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const OUTF = path.join(DIR, `agy-${MODE}.jsonl`);
const done = new Set(rd(`agy-${MODE}.jsonl`).filter((r) => !r.fail).map((r) => r.key));

let items;
if (MODE === 'match') {
  const works = new Map(zlib.gunzipSync(fs.readFileSync(path.join(DIR, 'works.jsonl.gz'))).toString().split('\n').filter(Boolean).map((l) => { const w = JSON.parse(l); return [w.i, w]; }));
  const side = (w) => ({ lang: w.L, first_year: w.y, editions: w.n, titles: [...new Set(w.eds.map((e) => clip(e.t, 200)))].slice(0, 2) });
  items = rd('borderline.jsonl').map((e) => ({ key: `${e.a}-${e.b}`, a: e.a, b: e.b, author: works.get(e.a).eds[0].a, A: side(works.get(e.a)), B: side(works.get(e.b)) }));
} else if (MODE === 'titles') {
  const G = new Map();
  for (const l of zlib.gunzipSync(fs.readFileSync(path.join(DIR, 'works.jsonl.gz'))).toString().split('\n')) {
    if (!l) continue; const w = JSON.parse(l); if (!w.g || w.ll) continue;
    if (!G.has(w.g)) G.set(w.g, []); G.get(w.g).push(w);
  }
  items = [...G].filter(([, ws]) => ws.length <= 8 && new Set(ws.map((w) => w.L)).size >= 2)
    .map(([g, ws]) => ({ key: g, g, author: ws[0].eds[0].a, works: ws.map((w) => ({ id: w.i, lang: w.L, year: w.y, title: clip(w.eds[0].t, 160) })) }));
} else if (MODE === 'langcheck') {
  items = rd(arg('queue', 'langcheck-queue.jsonl')).map((r) => ({ key: String(r.sn), sn: r.sn, author: r.author, label: r.L, others: r.others, title: r.title, year: r.year, place: r.place }));
} else if (MODE === 'era') {
  items = rd('era-queue.jsonl').map((r) => ({ key: r.g, g: r.g, author: r.author, langs: r.langs, first: r.first }));
} else if (MODE === 'author') {
  items = rd('author-queue.jsonl').map((r) => ({ key: r.g, g: r.g, author: r.author, death: r.death, langs: r.langs }));
} else {
  items = rd('review-queue.jsonl').map((r) => ({ key: r.cid, cid: r.cid, author: r.author, death: r.death, versions: r.versions }));
}
items = items.filter((x) => !done.has(x.key));
const pending = items.length;
items = items.slice(0, LIMIT);
console.log(`${MODE}: ${items.length} to read of ${pending} pending (${done.size} done), batches of ${BATCH}, ${CONC} at a time, ${MODEL}`);

const HEAD = 'You are a bibliographer of early-modern European print (1450–1700). The records below come from the USTC catalogue.';
function prompt(batch) {
  if (MODE === 'match') return `${HEAD} Each item pairs two works by the same author in two languages (A and B), with the first title(s) of each and the year of its first edition in the catalogue.
For each item decide: is B the same work as A in another language — a translation of it, or the original it was translated from? Count abridged, partial and adapted translations as the same work. Two translations of the same ancient or medieval text count as the same work. Say false when they are different works by this author, when the titles only share a topic or a name, or when one is a commentary on, a reply to, or a collection that merely contains the other.
Answer from the titles and what you know of the author's works. Reply with ONE JSON array and nothing else: [{"id": <id>, "same": true|false, "conf": "high"|"low"}], one object per item.

${batch.map((x, i) => JSON.stringify({ id: i + 1, author: x.author, A: x.A, B: x.B })).join('\n')}`;
  if (MODE === 'titles') return `${HEAD} Each item lists the printed works of one author, in several languages, with the year of each work's first edition in the catalogue and its first title.
For each item, list every pair of works IN DIFFERENT LANGUAGES that are the same work — one a translation of the other, or both translations of one text (abridged, partial and adapted translations count). Titles of a translation often share no words with the original ("Essayes" and "Sermones fideles"), so judge by what the titles describe and what you know of the author. Do not pair different works that only share a topic, and do not pair works in the same language.
Reply with ONE JSON array and nothing else: [{"id": <item id>, "pairs": [[<work id>, <work id>], …]}], one object per item (an empty "pairs" when there are none).

${batch.map((x, i) => JSON.stringify({ id: i + 1, author: x.author, works: x.works })).join('\n')}`;
  if (MODE === 'langcheck') return `${HEAD} Each item is one edition: its author, title, year and place, and the language the catalogue gives it ("label", with any other languages it lists). Catalogue language fields are sometimes wrong.
For each edition decide the language of its MAIN TEXT, from the title, the author, the place and what you know of the work. A Greek or Hebrew text often has a Latin title page: then the text is Greek or Hebrew. Say "bilingual": true when the edition prints the text in two languages (a parallel or interlinear edition).
Reply with ONE JSON array and nothing else: [{"id": <id>, "lang": "<language>", "bilingual": true|false, "conf": "high"|"low"}], one object per item.

${batch.map((x, i) => JSON.stringify({ id: i + 1, author: x.author || null, title: x.title, year: x.year, place: x.place, label: x.label, other_labels: x.others?.length ? x.others : undefined })).join('\n')}`;
  if (MODE === 'era') return `${HEAD} Each item is an author heading, with the languages their works were printed in and the year of the earliest edition in the catalogue.
For each, give "died": the author's year of death (approximate is fine; negative for BC), or null if you do not know or the heading is not a person (an institution, a council, a collective); and "composed_in": the language the author wrote the originals in — one language name, or "mixed" when the author wrote substantial works in more than one language, or "unknown".
Reply with ONE JSON array and nothing else: [{"id": <id>, "died": <year|null>, "composed_in": "<language|mixed|unknown>", "conf": "high"|"low"}].

${batch.map((x, i) => JSON.stringify({ id: i + 1, author: x.author, printed_in: x.langs, earliest_edition: x.first })).join('\n')}`;
  if (MODE === 'author') return `${HEAD} Each item is an author whose works were printed in several languages, with the languages of the printed editions and the Wikidata death year when known.
For each, give the language the author COMPOSED in (the language of the originals): one of Latin, Greek, Hebrew, Arabic, Aramaic, Syriac, Italian, French, Spanish, German, Dutch, English, Portuguese, Catalan, Czech, Polish, or another single language name. If the author composed substantial works in more than one language, answer "mixed". If the name is not a person (a council, an institution, a collective) or you do not know, answer "unknown".
Reply with ONE JSON array and nothing else: [{"id": <id>, "lang": "<language|mixed|unknown>", "conf": "high"|"low"}].

${batch.map((x, i) => JSON.stringify({ id: i + 1, author: x.author, died: x.death, printed_in: x.langs })).join('\n')}`;
  return `${HEAD} Each item is one work by one author, printed in several languages; for each language version you get the year and place of its first edition in the catalogue, its first title, and any translation statement found on a title page. The catalogue may lack the true first edition (a lost or unrecorded printing, or a manuscript original).
For each item answer:
- "original": the language the work was first written in (it may be a language not in the list);
- "sources": for each listed version that is a translation, the language it was translated FROM, when the title or your knowledge shows it (e.g. a German version made from the Latin translation of a Dutch original), else the original;
- "not_translation": the languages whose version is NOT this work (a different work, a mismatch);
- "conf": "high" or "low".
Answer from the records and what you know of the work. Reply with ONE JSON array and nothing else: [{"id": <id>, "original": "<language>", "sources": {"<version language>": "<source language>"}, "not_translation": [], "conf": "high"|"low"}].

${batch.map((x, i) => JSON.stringify({ id: i + 1, author: x.author, died: x.death, versions: x.versions.map((v) => ({ lang: v.L, first_year: v.y, place: v.place, editions: v.n, title: v.title, statement: v.stmt || undefined })) })).join('\n')}`;
}

function parse(text, n) {
  const j = firstJson(text, '[');
  if (!Array.isArray(j)) return null;
  const by = new Map(j.filter((o) => o && Number.isInteger(o.id)).map((o) => [o.id, o]));
  return Array.from({ length: n }, (_, i) => by.get(i + 1) || null);
}

const batches = []; for (let i = 0; i < items.length; i += BATCH) batches.push(items.slice(i, i + BATCH));
let next = 0, nOk = 0, nFail = 0, quota = false;
async function worker() {
  while (next < batches.length && !quota) {
    const b = batches[next++];
    const r = await gatedTextCall(prompt(b), { model: MODEL, task: 'translate', attempts: 2, tmp: TMP });
    if (r.cls === 'quota') { quota = true; console.log('quota:', r.err || r.locked_until); break; }
    const ans = r.text ? parse(r.text, b.length) : null;
    const date = new Date().toISOString();
    const rows = b.map((x, i) => {
      const a = ans?.[i];
      const base = { key: x.key, model: `agy-${MODEL}`, date };
      if (!a) return { ...base, fail: r.cls || 'no answer for item' };
      if (MODE === 'match') return { ...base, a: x.a, b: x.b, same: a.same === true ? true : a.same === false ? false : null, conf: a.conf || null };
      if (MODE === 'titles') { const ids = new Map(x.works.map((w) => [w.id, w])); return { ...base, g: x.g, pairs: (Array.isArray(a.pairs) ? a.pairs : []).filter((p) => Array.isArray(p) && ids.has(p[0]) && ids.has(p[1]) && ids.get(p[0]).lang !== ids.get(p[1]).lang) }; }
      if (MODE === 'langcheck') return { ...base, sn: x.sn, label: x.label, lang: typeof a.lang === 'string' && a.lang ? a.lang : null, bilingual: a.bilingual === true, conf: a.conf || null };
      if (MODE === 'era') return { ...base, g: x.g, died: Number.isFinite(a.died) ? a.died : null, composed_in: typeof a.composed_in === 'string' ? a.composed_in : null, conf: a.conf || null };
      if (MODE === 'author') return { ...base, g: x.g, lang: a.lang && a.lang !== 'unknown' ? a.lang : null, raw: a.lang, conf: a.conf || null };
      return { ...base, cid: x.cid, original: a.original || null, sources: a.sources || {}, not_translation: a.not_translation || [], conf: a.conf || null };
    });
    for (const row of rows) row.fail ? nFail++ : nOk++;
    fs.appendFileSync(OUTF, rows.map((x) => JSON.stringify(x)).join('\n') + '\n');
    if ((nOk + nFail) % (BATCH * 8) < BATCH) console.log(`${new Date().toISOString().slice(11, 19)} ok ${nOk} fail ${nFail} / ${items.length}`);
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
console.log(`done ok ${nOk} fail ${nFail}${quota ? ' (stopped on quota)' : ''}`);
