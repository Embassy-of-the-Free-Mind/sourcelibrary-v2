#!/usr/bin/env node
// PRIOR ART: scripts/eval/experiments/2026-10-26-translation-prompt-v19-cognates-4741.md (a broad cognate line in the
// prompt: fixed the terms it named, lost 4–28 on readability; its decision names this per-book glossary, v2#4741).
// src/data/concept-aliases.json is the library's concept thesaurus (#4695): its Latin variants and equivalents are the
// candidate terms here. No per-book glossary builder exists in scripts/ (searched: glossary, vocab, term list).
/**
 * Per-book glossary for #1846's translation arm. For each sampled book: the Latin text of its OTHER pages (never the
 * judged page: Hydrogen reads of up to 4 pages after it, plus stored OCR of up to 8 more), the concept-aliases terms
 * that occur in it, and one Hydrogen call (the agy bulk model) that returns at most 30 Latin terms with the English a
 * careful translator of this subject would keep. Writes DIR/<book_id>.json and the one-line instruction the
 * translation arm appends (instructions.json: {page_id: line}).
 *
 *   AGY_HOME=… node --env-file=… glossary.mjs <scratch> <out dir>
 */
import fs from 'node:fs';
import path from 'node:path';
import { gatedTextCall, TRANSLATE_SUFFIX } from '../../../../lib/agy-cli.mjs';
import { getScriptClient } from '../../../../lib/mongo.mjs';

const [S, OUT] = process.argv.slice(2);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../../..');
const MODEL = 'gemini-4-hydrogen-low';
const MAX_TERMS = 30;
fs.mkdirSync(OUT, { recursive: true });

const fold = (s) => String(s).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ſ/g, 's').replace(/j/g, 'i').replace(/v/g, 'u').replace(/æ/g, 'ae').replace(/œ/g, 'oe');
const strip = (t) => String(t).replace(/<(page-type|lang|language|script|scan-quality|meta|header|image-desc|detected-images)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ');

// Latin candidate terms: every ASCII variant/equivalent of a concept, mapped to the concept's English head.
const CA = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/concept-aliases.json'), 'utf8')).concepts;
const cand = [];
for (const c of CA) for (const v of [...(c.variants || []), ...(c.equivalents || [])]) {
  const t = String(v.term || '');
  if (/^[a-z][a-z ]{3,}$/i.test(t) && fold(t) !== fold(c.concept)) cand.push({ la: t, concept: c.concept });
}

export function glossaryPrompt(book, text, hits) {
  return `Below is the Latin text of several pages of one early printed book: ${book.title} (${book.author || 'author unknown'}, ${book.year}).

A translator will put this book into English page by page, and different pages must render the same Latin term the same way. Build the book's glossary: at most ${MAX_TERMS} Latin terms that occur in this text and matter for its meaning (philosophical, theological, medical, magical, alchemical, astrological or rhetorical terms, and pairs the author keeps apart, such as mens / animus / anima or intellectus / ratio), each with the one English rendering a careful modern scholarly translator of this subject would use throughout this book. Use the English cognate only where its modern meaning is the Latin's meaning. Give each term in its dictionary form. Leave out everyday words, people's names and place names. Fewer terms is better than doubtful ones.
${hits.length ? `\nTerms from the library's concept list that occur in this text (use any that matter, with your own English): ${hits.map((h) => `${h.la} (concept: ${h.concept})`).join('; ')}\n` : ''}
Answer with a JSON array only, most important first: [{"la": "intellectus", "en": "intellect"}, ...]

LATIN TEXT:
"""
${text}
"""`;
}

const sample = JSON.parse(fs.readFileSync(path.join(S, 'sample-final.json'), 'utf8'));
const nb = JSON.parse(fs.readFileSync(path.join(S, 'neighbours.json'), 'utf8'));
const { client, db } = await getScriptClient({ timeoutMs: 3_600_000 });
const instructions = {};
for (const p of sample.pages.filter((x) => !(sample.dropped_after_read || []).includes(x.page_id))) {
  const f = path.join(OUT, `${p.book_id}.json`);
  const n = nb[p.book_id];
  const reads = n.read_ids.map((id) => { try { return fs.readFileSync(path.join(S, 'gloss-reads', `${id}.txt`), 'utf8'); } catch { return ''; } }).filter(Boolean);
  const stored = n.stored_ids.length ? (await db.collection('pages').find({ id: { $in: n.stored_ids } }, { projection: { 'ocr.data': 1 } }).toArray()).map((x) => x.ocr.data) : [];
  const text = [...reads, ...stored].map(strip).join('\n\n').replace(/[ \t]+/g, ' ').slice(0, 60_000);
  const ft = ` ${fold(text).replace(/[^a-z ]+/g, ' ')} `;
  const hits = [...new Map(cand.filter((c) => ft.includes(` ${fold(c.la)} `)).map((c) => [fold(c.la), c])).values()].slice(0, 40);
  let g;
  if (fs.existsSync(f)) g = JSON.parse(fs.readFileSync(f, 'utf8'));
  else {
    const prompt = glossaryPrompt(p, text, hits);
    const r = await gatedTextCall(prompt + TRANSLATE_SUFFIX, { model: MODEL, task: 'translate' });
    if (r.cls === 'quota') { console.error('quota: stopping'); break; }
    let terms = [];
    try { terms = JSON.parse((r.answer || r.text).replace(/^[^[]*/, '').replace(/[^\]]*$/, '')); } catch { /* left empty */ }
    terms = terms.filter((t) => t?.la && t?.en).slice(0, MAX_TERMS).map((t) => ({ la: String(t.la).trim(), en: String(t.en).trim() }));
    g = { book_id: p.book_id, page_id: p.page_id, title: p.title, author: p.author, year: p.year, model: MODEL, built_from: { hydrogen_reads: reads.length, stored_pages: stored.length, chars: text.length, judged_page_excluded: true }, concept_alias_hits: hits, terms, raw: terms.length ? undefined : String(r.text).slice(0, 800), at: new Date().toISOString() };
    fs.writeFileSync(f, JSON.stringify(g, null, 1));
  }
  if (g.terms.length) instructions[p.page_id] = `Glossary for this book: prefer these renderings unless the context clearly means something else: ${g.terms.map((t) => `${t.la} = ${t.en}`).join('; ')}.`;
  console.log(p.book_id, `${g.terms.length} terms`, `(${g.built_from.hydrogen_reads} reads + ${g.built_from.stored_pages} stored; ${hits.length} alias hits)`);
}
fs.writeFileSync(path.join(OUT, 'instructions.json'), JSON.stringify(instructions, null, 1));
await client.close();
