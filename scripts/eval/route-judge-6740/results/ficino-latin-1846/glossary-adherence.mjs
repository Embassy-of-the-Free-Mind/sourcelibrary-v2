#!/usr/bin/env node
// PRIOR ART: scripts/audit/loaded-term-renderings.mjs — renders of a fixed list of loaded terms across the corpus, not a
// per-book glossary against two arms' reads of the same page; glossary.mjs (beside this) builds the glossaries.
/**
 * #1846: how often each translation arm used the glossary's preferred English where the Latin term occurs on the page.
 * One page per book was translated, so this is adherence on that page, not consistency across a book's pages.
 *
 *   node glossary-adherence.mjs <scratch> <results dir>     reads <scratch>/tr-source.json, tr-live/, tr-gloss/,
 *                                                          <results dir>/glossaries/<book_id>.json; writes tr/glossary-adherence.json
 * Match rule: a Latin term occurs when every word's stem (folded: u/v, i/j, long s, ae/oe, no accents; the word less its
 * last two letters, at least 4 letters kept) starts a word of the page's Latin. The English counts as used when every
 * content word's stem (the word less a final s/es/y/ies, at least 4 letters kept) starts a word of the arm's English.
 */
import fs from 'node:fs';
import path from 'node:path';

const [S, R] = process.argv.slice(2);
const fold = (s) => String(s).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ſ/g, 's').replace(/j/g, 'i').replace(/v/g, 'u').replace(/æ/g, 'ae').replace(/œ/g, 'oe');
const strip = (t) => String(t).replace(/<[^>]+>/g, ' ');
const words = (t) => new Set(fold(strip(t)).split(/[^a-z]+/).filter(Boolean));
const laStem = (w) => (w.length > 5 ? w.slice(0, Math.max(4, w.length - 2)) : w);
const STOP = new Set(['the', 'of', 'and', 'a', 'an', 'to', 'in', 'or', 'by', 'as', 'for', 'with']);
const enStem = (w) => { const s = w.replace(/(ies|es|s|y)$/, ''); return s.length >= 4 ? s : w; };
const has = (ws, stem) => [...ws].some((w) => w.startsWith(stem));

const src = JSON.parse(fs.readFileSync(path.join(S, 'tr-source.json'), 'utf8'));
const sample = JSON.parse(fs.readFileSync(path.join(S, 'sample-final.json'), 'utf8')).pages;
const ARMS = { 'latin-cli-agy4': 'tr-live', 'latin-cli-agy4+glossary': 'tr-gloss' };
const out = { rule: 'see the header of glossary-adherence.mjs', pages: [], totals: {} };
for (const [arm] of Object.entries(ARMS)) out.totals[arm] = { occurrences: 0, used: 0, pages_with_terms: 0, books_all_used: 0 };
for (const p of sample) {
  if (!src[p.page_id]) continue;
  const g = path.join(R, 'glossaries', `${p.book_id}.json`);
  if (!fs.existsSync(g)) continue;
  const terms = JSON.parse(fs.readFileSync(g, 'utf8')).terms;
  const la = words(src[p.page_id]);
  const present = terms.filter((t) => fold(t.la).split(/[^a-z]+/).filter(Boolean).every((w) => has(la, laStem(w))));
  const row = { page_id: p.page_id, book_id: p.book_id, year: p.year, stratum: p.stratum, terms_present: present.length, arms: {} };
  for (const [arm, dir] of Object.entries(ARMS)) {
    const f = path.join(S, dir, `${p.page_id}.txt`);
    const en = words(fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
    const used = present.filter((t) => fold(t.en).split(/[^a-z]+/).filter((w) => w && !STOP.has(w)).every((w) => has(en, enStem(w))));
    const T = out.totals[arm];
    T.occurrences += present.length; T.used += used.length; if (present.length) { T.pages_with_terms++; if (used.length === present.length) T.books_all_used++; }
    row.arms[arm] = { used: used.length, missed: present.filter((t) => !used.includes(t)).map((t) => `${t.la} = ${t.en}`) };
  }
  out.pages.push(row);
}
for (const T of Object.values(out.totals)) T.share = T.occurrences ? +(T.used / T.occurrences).toFixed(3) : null;
fs.writeFileSync(path.join(R, 'tr', 'glossary-adherence.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out.totals));
