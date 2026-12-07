#!/usr/bin/env node
// #1043 step 2: folded character error of the reads of the aligned TCP pages, against the typed page itself (body and notes), plus an
// invented-line count. One row per (page, arm) in the shape build.py cer_rows reads ({page_id, book_id, cell, route,
// cer_fold, invented_lines}).
//
// PRIOR ART: scripts/eval/route-judge-6740/results/typed-gt-845/bin/score.py (CER over letters against a span, the
//   invented-line rule) and scripts/eval/typed-edition-1028/score-zh.mjs (the #1028 letter-bag refinement) are CJK /
//   Persian scorers whose spans are found from the reads. Here the aligner (typed-refs-6012/align.mjs) already proved the
//   page breaks agree, so the span is the typed page itself (<pb> to <pb>: body, then notes; forme work out), the same for
//   every arm and chosen by no read. The fold is typed-refs-6012/lib.mjs foldLatin, the aligner's own. The read's text is
//   ground-truth-5935/lib.mjs bodyText with one change (readText below): footnote and margin blocks are KEPT, because the
//   typed span keeps the page's notes; forme work and metadata blocks are dropped as bodyText drops them.
//
// READ-ONLY on Mongo (pages.ocr). $0, no model call. The typed text is read from scratch and never written out: rows
// carry offsets and a sha256 of the span only.
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/typed-refs-1043/score.mjs --work=DIR --out=FILE [--arms=route:DIR,...] [--arm-skip=FILE]
// An arm DIR holds <page_id>.txt reads (scripts/batch/cli-ocr.mjs read --out=DIR); `stored` is the page's current OCR.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { argOf, foldLatin } from '../typed-refs-6012/lib.mjs';

const WORK = argOf('work'), OUT = argOf('out');
if (!WORK || !OUT) throw new Error('--work=DIR --out=FILE');
// --arm-skip=FILE: JSON list of page ids that `cli-ocr.mjs apply` (dry run) would not write; the route's output there is
// the page as it stands, so those reads are not the route's (counted in `arm_not_written`).
const ARM_SKIP = new Set(argOf('arm-skip') ? JSON.parse(fs.readFileSync(argOf('arm-skip'), 'utf8')) : []);
const ARMS = (argOf('arms', '') || '').split(',').filter(Boolean).map((a) => { const [route, dir] = a.split(':'); return { route, dir }; });
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const DIRS = { 'eebo-tcp': 'eebo', 'ecco-tcp': 'ecco', 'evans-tcp': 'evans' };

// ── the stored read's route name, per cell's menu (rules.json) ──────────────
// gemini-3-flash-preview is the `3flash` draft (latin-flash3); flash-lite is `lite`; older Flash and the Claude
// models are recorded under their own names, off every menu.
const routeOf = (model) => {
  const m = String(model || '').toLowerCase();
  if (/flash-lite/.test(m)) return 'lite';
  if (/gemini-3-flash/.test(m)) return '3flash';
  if (/gemini-3\.8-flash-low/.test(m)) return 'agy-flash-low-read';
  return `stored:${m || 'unknown'}`;
};

// ── the read's text ─────────────────────────────────────────────────────────
// bodyText's MARGIN_BLOCKS less margin/marginalia/footnote(s): TCP types notes (kept in the span), not forme work
// (<fw>: header, footer, page number, signature, catchword: dropped on both sides).
const META_BLOCKS = /<(vocab|warning|page-num|language|script|page-type|columns|header|footer|sig|signature|catchword|meta|image-desc|scan-quality|summary|keywords|detected-images|figure|caption)\b[^>]*>[\s\S]*?<\/\1>/gi;
const readText = (t) => String(t || '').replace(META_BLOCKS, '\n').replace(/<\/?[a-zA-Z][^<>]*>/g, ' ').replace(/^#+\s*/gm, '').replace(/&[a-z]{2,8};|&#\d+;/gi, ' ');

// ── Levenshtein (two rows) and the best fit of a line anywhere in a window ──
function lev(a, b) {
  const n = a.length, m = b.length; if (!n) return m; if (!m) return n;
  let prev = new Int32Array(m + 1), cur = new Int32Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= n; i++) {
    cur[0] = i; const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) { const d = prev[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1); const u = prev[j] + 1, l = cur[j - 1] + 1; cur[j] = d < u ? (d < l ? d : l) : (u < l ? u : l); }
    [prev, cur] = [cur, prev];
  }
  return prev[m];
}
/** Semi-global: the line may start and end anywhere in the window. Edits / line letters. */
function bestFit(line, win) {
  const n = line.length, m = win.length; if (!n) return 0;
  let prev = new Int32Array(m + 1), cur = new Int32Array(m + 1);   // row 0 is all zeros: free start
  for (let i = 1; i <= n; i++) {
    cur[0] = i; const ca = line.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) { const d = prev[j - 1] + (ca === win.charCodeAt(j - 1) ? 0 : 1); const u = prev[j] + 1, l = cur[j - 1] + 1; cur[j] = d < u ? (d < l ? d : l) : (u < l ? u : l); }
    [prev, cur] = [cur, prev];
  }
  let best = n; for (let j = 0; j <= m; j++) if (prev[j] < best) best = prev[j];
  return best / n;
}
// typed-gt-845: a read line of >= 6 letters whose best fit in the span +-200 letters has CER >= 0.5. #1028 adds a bag
// test (the line counts only when under half of it is in the span at all); for an alphabet a letter bag is always
// filled, so the bag here is WORDS: fewer than half of the line's words of 3+ letters occur in the window.
// Forme work: TCP drops running heads, page numbers, signatures and catchwords (<fw>), and a read keeps them, so a
// line of 40 folded letters or fewer among the first or last two lines of the read is not counted.
function inventedLines(readBody, win, winWords) {
  const out = [];
  const lines = readBody.split('\n').filter((l) => foldLatin(l).length > 0);
  lines.forEach((raw, k) => {
    const f = foldLatin(raw); if (f.length < 6) return;
    if (f.length <= 40 && (k < 2 || k >= lines.length - 2)) return;
    if (bestFit(f, win) < 0.5) return;
    const ws = raw.split(/\s+/).map(foldLatin).filter((w) => w.length >= 3);
    if (ws.length && ws.filter((w) => winWords.has(w)).length >= ws.length / 2) return;
    out.push(raw.trim().slice(0, 120));
  });
  return out;
}

// ── typed pages ─────────────────────────────────────────────────────────────
const refCache = new Map();
function refOf(dir, sid) {
  const key = `${dir}|${sid}`; if (refCache.has(key)) return refCache.get(key);
  const m = readJsonl(path.join(WORK, dir, 'manifest.jsonl')).find((r) => r.source_id === sid);
  const r = zlib.gunzipSync(fs.readFileSync(path.join(WORK, dir, 'derived', m.derived_shard))).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((x) => x.source_id === sid);
  // The aligner's stream, rebuilt the same way: per typed page fold(text) then fold(notes).
  const at = [], bodyEnd = [], parts = []; let off = 0;
  r.pages.forEach((p, i) => { at[i] = off; const t = foldLatin(p.text); bodyEnd[i] = off + t.length; parts.push(t + foldLatin(p.notes.join(' '))); off += parts[i].length; });
  const ref = { L: parts.join(''), at, bodyEnd, pages: r.pages, licence_key: m.licence_key || null, language: typedLanguage(r.pages) };
  refCache.set(key, ref); return ref;
}

// The language of the TYPED text, by function words over the whole text: English or Latin, else null. The cell takes it
// when it disagrees with books.language, which is the field's error and not the page's (#1043: Harrington's Oceana and
// Hume's Essays are English books labelled Latin; scoring them as Latin put two English books into latin-flash3).
const EN = new Set(['the', 'and', 'of', 'to', 'that', 'which', 'with', 'this', 'be', 'by']);
const LA = new Set(['et', 'est', 'ad', 'quod', 'cum', 'non', 'sed', 'qui', 'quae', 'ut', 'enim', 'atque']);
function typedLanguage(pages) {
  let en = 0, la = 0;
  for (const p of pages) for (const w of String(p.text || '').toLowerCase().split(/[^a-zæœſ]+/)) { if (EN.has(w)) en++; else if (LA.has(w)) la++; }
  if (en + la < 50) return null;
  return en > 3 * la ? 'english' : la > 3 * en ? 'latin' : null;
}

// ── run ─────────────────────────────────────────────────────────────────────
const books = new Map(readJsonl(path.join(WORK, 'books.jsonl')).map((b) => [b.id, b]));
const status = new Map(readJsonl(path.join(WORK, 'issue-1043-matches.jsonl')).map((m) => [m.book_id, m.status]));
const pairs = Object.values(DIRS).flatMap((d) => readJsonl(path.join(WORK, d, 'pairs.jsonl')));
const sameEd = new Set(pairs.filter((p) => p.kind === 'same-edition').map((p) => `${p.source_id}|${p.book_id}`));
const aligned = Object.values(DIRS).flatMap((d) => readJsonl(path.join(WORK, d, 'aligned-pages.jsonl')).map((r) => ({ ...r, dir: d })))
  .filter((r) => sameEd.has(`${r.source_id}|${r.book_id}`));
const skip = { not_congruent: 0, two_typed_pages: 0, typed_gaps: 0, short_span: 0, no_page: 0 };
const want = [];
for (const r of aligned) {
  if (!r.congruent) { skip.not_congruent++; continue; }
  if (r.ref_page_idx[0] !== r.ref_page_idx[1]) { skip.two_typed_pages++; continue; }
  const ref = refOf(r.dir, r.source_id), i = r.ref_page_idx[0];
  if (ref.pages[i].gaps > 0) { skip.typed_gaps++; continue; }     // TCP could not read part of the page: the read would be charged for it
  if (ref.bodyEnd[i] - ref.at[i] < 200) { skip.short_span++; continue; }
  want.push({ ...r, i });
}
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const P = c.db('bookstore').collection('pages');
const byBook = new Map(); for (const w of want) { if (!byBook.has(w.book_id)) byBook.set(w.book_id, []); byBook.get(w.book_id).push(w); }
const rows = [], pageIndex = [];
for (const [bookId, ws] of byBook) {
  const ps = new Map((await P.find({ book_id: bookId, page_number: { $in: ws.map((w) => w.page_number) } }, { projection: { id: 1, page_number: 1, 'ocr.data': 1, 'ocr.model': 1, 'ocr.content_hash': 1 } }).toArray()).map((p) => [p.page_number, p]));
  const b = books.get(bookId);
  for (const w of ws) {
    const p = ps.get(w.page_number); if (!p?.ocr?.data) { skip.no_page++; continue; }
    const pid = p.id || String(p._id), ref = refOf(w.dir, w.source_id), i = w.i;
    // The typed page whole: its body, then its notes (TCP keeps foot and margin notes apart; a read that prints a
    // footnote at the foot of the page then meets it in the same order).
    const end = ref.at[i + 1] ?? ref.L.length;
    const span = ref.L.slice(ref.at[i], end);
    const win = ref.L.slice(Math.max(0, ref.at[i] - 200), end + 200);
    // Window words come from the typed text of the page and its neighbours, folded the same way.
    const winWords = new Set([i - 1, i, i + 1].filter((k) => ref.pages[k]).flatMap((k) => (ref.pages[k].text + " " + ref.pages[k].notes.join(" ")).split(/\s+/).map(foldLatin).filter((x) => x.length >= 3)));
    const century = `${String(w.period || '').slice(0, 2)}00s`;
    const bookLang = String(b?.language || w.language || 'unknown').toLowerCase();
    const cell = `${ref.language && ref.language !== bookLang ? ref.language : bookLang}-${century}|print`;
    const arms = [{ route: routeOf(p.ocr.model), text: p.ocr.data, engine: p.ocr.model || null, arm: 'stored', hash: p.ocr.content_hash || null }];
    // An arm read counts only where cli-ocr's own write guard passed it (exit 0, write_guard ok): a read the route would
    // not write is not the route's output. Refused reads are counted in `arm_refused`.
    for (const a of ARMS) {
      const f = path.join(a.dir, `${pid}.txt`), mf = path.join(a.dir, `${pid}.meta.json`);
      if (!fs.existsSync(mf)) continue;
      if (ARM_SKIP.has(pid)) { skip.arm_not_written = (skip.arm_not_written || 0) + 1; continue; }
      const meta = JSON.parse(fs.readFileSync(mf, 'utf8'));
      if (meta.exit !== 0 || (meta.write_guard && meta.write_guard !== 'ok') || !fs.existsSync(f) || !fs.statSync(f).size) { skip.arm_refused = (skip.arm_refused || 0) + 1; continue; }
      arms.push({ route: a.route, text: fs.readFileSync(f, 'utf8'), engine: meta.model || a.route, arm: a.dir });
    }
    pageIndex.push({ page_id: pid, book_id: bookId, page_number: w.page_number, source: w.source, source_id: w.source_id, typed_pb: w.ref_pb[0], typed_facs: w.ref_facs, span: [ref.at[i], end], body_letters: ref.bodyEnd[i] - ref.at[i], span_letters: span.length,
      span_sha256: createHash('sha256').update(span).digest('hex').slice(0, 16), licence_key: ref.licence_key, cell, book_language: bookLang, typed_language: ref.language, status: status.get(bookId) || null, visible: !!b?.visible });
    for (const a of arms) {
      const body = readText(a.text), q = foldLatin(body);
      const inv = inventedLines(body, win, winWords);
      rows.push({ page_id: pid, book_id: bookId, cell, route: a.route, engine: a.engine, cer_fold: Math.round((lev(q, span) / span.length) * 10000) / 10000, read_letters: q.length, span_letters: span.length,
        invented_lines: inv.length, invented_examples: inv.slice(0, 3), status: status.get(bookId) || null, source: w.source, source_id: w.source_id });
    }
  }
}
await c.close();
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(rows));
fs.writeFileSync(OUT.replace(/\.json$/, '') + '.pages.json', JSON.stringify(pageIndex));
console.log(JSON.stringify({ aligned_same_edition: aligned.length, scored_pages: pageIndex.length, rows: rows.length, skipped: skip }));
