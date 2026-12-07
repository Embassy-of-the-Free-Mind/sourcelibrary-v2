#!/usr/bin/env node
// PRIOR ART: scripts/eval/benchmark-refs.mjs (the #4925 Greek branch: phrase vote (ripgrep there, grep here) over the flattened
// First1KGreek + Perseus corpus, wordWindow cut, alignTrimWindow trim) — its phrase vote, window cut and trim are copied
// here (they are not exported; the CLI runs at import). It locates from one probe read and writes one ref per sealed
// benchmark slug; this locates from TWO route outputs (the #1026 brief: "anchors from two route outputs") for pages of
// any frame, and keeps the #4925 window where one exists. lib/edition-window.mjs is imported unchanged.
/**
 * locate.mjs — the edition span each Greek page prints (#1026 step 1).
 *
 *   node scripts/eval/greek-cer-1026/locate.mjs --arms=FILE[,FILE] --corpus=DIR --out=FILE
 *
 * Window. A #4925 page keeps its committed reference window (scripts/eval/benchmark/refs/<slug>.txt and .json: work,
 * edition, url). Any other page: each of two anchor reads (the stored 3 Flash read and the fresh agy read@4) votes
 * folded word trigrams over the corpus (build-greek-corpus.mjs output); the work is identified only where both anchors'
 * top file is the same WORK (tlgNNNN.tlgNNN), one with >= 3 distinct phrase hits and the other >= 2, and no other work
 * tied with either. The
 * window is the wordWindow cut of that file around the longer anchor.
 * Span. The window is trimmed to the union of the arms' aligned spans (alignTrimWindow: Greek letters, each arm that
 * aligns at < 0.5 CER over >= 80 letters), so no arm is charged for text another arm read and none for text no arm
 * read. The span's first and last 60 characters are written beside the anchors' first and last lines for the by-eye
 * start/end check (eye.mjs). Writes one JSON line a page: {page_id, work, edition, url, overlap, span, note, ...}.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { wordWindow, alignTrimWindow } from '../lib/edition-window.mjs';
import { stripTags } from './lib.mjs';
// build-greek-corpus.mjs foldGreekWord, copied: that file is a CLI whose top level runs (and mkdirs --out) on import.
const foldGreekWord = (w) => w.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ').replace(/[^\p{Script=Greek}]/gu, '');

const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const DIR = arg('corpus'), OUT = arg('out');
const REFS = 'scripts/eval/benchmark/refs';
const index = JSON.parse(fs.readFileSync(path.join(DIR, 'index.json'), 'utf8'));
const GREEK_RE = /\p{Script=Greek}/u;
const TRIM = { isLetter: (c) => GREEK_RE.test(c), refFold: (c) => c.toLowerCase(), hypLetters: (t) => [...t.normalize('NFC').toLowerCase().replace(/[^\p{Script=Greek}]+/gu, '')], minLetters: 80 };

function greekWords(text) {
  const words = [], offs = [];
  for (const m of text.matchAll(/[\p{L}\p{M}]+/gu)) { const f = foldGreekWord(m[0]); if (f.length >= 2) { words.push(f); offs.push([m.index, m.index + m[0].length]); } }
  return { words, offs };
}
function phrases(words, max = 40) {
  const tri = [];
  for (let i = 0; i + 2 < words.length; i++) if (words[i].length >= 4 && words[i + 1].length >= 3 && words[i + 2].length >= 4) tri.push(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
  const u = [...new Set(tri)]; if (u.length <= max) return u;
  const step = u.length / max; return Array.from({ length: max }, (_, k) => u[Math.floor(k * step)]);
}
function rgVote(ph) {
  if (!ph.length) return [];
  const pf = path.join(process.env.TMPDIR || os.tmpdir(), `greek-pats-${process.pid}.txt`); fs.writeFileSync(pf, ph.join('\n') + '\n');
  let out = '';
  try { out = execFileSync('grep', ['-rFoH', '-f', pf, '--include=*.fold.txt', DIR], { maxBuffer: 512e6 }).toString(); }   // ripgrep is not on every box; grep (ugrep or GNU) gives the same path:match lines
  catch (e) { out = e.stdout ? e.stdout.toString() : ''; }
  const by = new Map();
  for (const line of out.split('\n')) { const i = line.indexOf(':'); if (i < 0) continue; const id = path.basename(line.slice(0, i), '.fold.txt'); if (!by.has(id)) by.set(id, new Set()); by.get(id).add(line.slice(i + 1)); }
  return [...by.entries()].map(([id, s]) => ({ id, hits: s.size })).sort((a, b) => b.hits - a.hits);
}
const workOf = (id) => id.split('.').slice(0, 2).join('.');
function identify(text) {
  const w = greekWords(stripTags(text)).words, ph = phrases(w), votes = rgVote(ph);
  const top = votes[0], rival = votes.find((v) => workOf(v.id) !== workOf(top?.id || ''));
  const ok = top && top.hits >= 3 && !(rival && rival.hits >= top.hits);
  return { ok, top: top?.id, hits: top?.hits ?? 0, phrases: ph.length, votes: votes.slice(0, 3), words: w };
}
const firstLast = (t) => { const ls = stripTags(t).split('\n').map((x) => x.trim()).filter((x) => (x.match(/\p{Script=Greek}/gu) || []).length >= 6); return [ls[0]?.slice(0, 80) ?? '', ls.at(-1)?.slice(-80) ?? '']; };

const pages = arg('arms').split(',').flatMap((f) => fs.readFileSync(f, 'utf8').trim().split('\n').map(JSON.parse));
const out = [];
for (const p of pages) {
  const reads = Object.fromEntries(Object.entries(p.arms).map(([k, v]) => [k, stripTags(v)]));
  let win = null, meta = {};
  if (p.slug && fs.existsSync(path.join(REFS, `${p.slug}.txt`))) {
    const j = JSON.parse(fs.readFileSync(path.join(REFS, `${p.slug}.json`), 'utf8'));
    win = fs.readFileSync(path.join(REFS, `${p.slug}.txt`), 'utf8');
    meta = { window_from: `${REFS}/${p.slug}.txt`, source: j.source, work: j.work, work_title: j.work_title, edition: j.edition, url: j.url, overlap: j.overlap };
  } else {
    const anchors = ['3flash', 'agy-flash-low@4'].filter((k) => reads[k]);
    const ids = anchors.map((k) => ({ k, ...identify(reads[k]) }));
    meta = { anchors: ids.map(({ k, ok, top, hits, phrases: n, votes }) => ({ route: k, ok, top, hits, phrases: n, votes })) };
    // Both anchors name the same work, neither tied with another work, one with >= 3 phrases and the other >= 2 (a
    // 3 Flash read with run-together words can hit fewer trigrams on the same page).
    const agree = ids.length === 2 && ids[0].top && workOf(ids[0].top) === workOf(ids[1].top || '') && Math.max(ids[0].hits, ids[1].hits) >= 3 && Math.min(ids[0].hits, ids[1].hits) >= 2
      && ids.every((x) => { const r = x.votes.find((v) => workOf(v.id) !== workOf(x.top)); return !(r && r.hits >= x.hits); });
    if (!agree) { out.push({ page_id: p.page_id, book_id: p.book_id, frame: p.frame, period: p.period, status: 'no_reference', why: ids.length < 2 ? 'fewer than two anchors' : 'anchors do not agree on one work (>= 3 phrases, no tie)', ...meta }); console.log(`${p.page_id} no ref`, JSON.stringify(meta.anchors.map((a) => [a.top, a.hits]))); continue; }
    const id = ids[0].hits >= ids[1].hits ? ids[0].top : ids[1].top, probe = ids[0].words.length >= ids[1].words.length ? ids[0].words : ids[1].words;
    const raw = fs.readFileSync(path.join(DIR, `${id}.txt`), 'utf8'), { words, offs } = greekWords(raw);
    const w = wordWindow(words, probe, 4);
    win = raw.slice(offs[Math.max(0, w.from - 8)][0], offs[Math.min(words.length, w.to + 8) - 1][1]);
    const m = index[id] || {};
    meta = { ...meta, source: m.source, work: id, work_title: [m.author, m.title].filter(Boolean).join(' — '), edition: m.edition ?? null, url: m.url ?? null, overlap: +w.overlap.toFixed(3) };
  }
  const t = alignTrimWindow(win, reads, TRIM);
  const span = t.window, sl = [...span.normalize('NFC')].filter((c) => GREEK_RE.test(c)).length;
  const anchorsFL = Object.fromEntries(['3flash', 'agy-flash-low@4', 'agy-flash-low'].filter((k) => reads[k]).map((k) => [k, firstLast(reads[k])]));
  out.push({ page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, frame: p.frame, period: p.period, year: p.year, title: p.title, status: t.trimmed ? 'located' : 'untrimmed', ...meta, span_letters: sl, trim: t.note, span, span_start: span.slice(0, 60), span_end: span.slice(-60), anchors_first_last: anchorsFL });
  console.log(`${p.page_id} ${p.frame} ${p.period} ${meta.work} trimmed=${t.trimmed} letters=${sl} used=${t.note.reads_used.join(',')}`);
}
fs.writeFileSync(OUT, out.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(`${out.length} pages: ${out.filter((r) => r.status === 'located').length} located, ${out.filter((r) => r.status === 'untrimmed').length} untrimmed, ${out.filter((r) => r.status === 'no_reference').length} no reference`);
