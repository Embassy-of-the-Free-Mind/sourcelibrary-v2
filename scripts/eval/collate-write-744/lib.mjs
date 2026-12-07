// PRIOR ART: the #734 pilot's scripts (on cloudlayer /root/jobs/collate-734/scripts: editions.py cut one edition window
// per page by hand-placed phrases; arms.mjs sent one collate call per page). Neither walks a whole book: this lib builds
// a whole work's Sefaria text as one word stream with refs, places a page's read in it (word 3-gram votes), and cuts
// the next page's window from where the last page ended. scripts/batch/claude-ocr.mjs is the reader whose read-dir
// format (one .txt + .meta.json per page) cli-ocr.mjs apply writes from; run.mjs writes that format.
//
// Sefaria: one call a second at most, every answer cached under $JOB_SCRATCH/sefaria (no bulk download: one call per
// work section the books need).
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

export const S = process.env.JOB_SCRATCH || '/data/scratch/sl/jobs/collate-write-734';
const CACHE = path.join(S, 'sefaria');
let lastCall = 0;
export async function sefaria(ref, version = 'hebrew') {
  fs.mkdirSync(CACHE, { recursive: true });
  const fn = path.join(CACHE, ref.replace(/[^\w.-]+/g, '_') + `.${version.replace(/[^\w]+/g, '_')}.json`);
  if (fs.existsSync(fn)) return JSON.parse(fs.readFileSync(fn, 'utf8'));
  const url = `https://www.sefaria.org/api/v3/texts/${encodeURIComponent(ref)}?version=${encodeURIComponent(version)}`;
  let res;
  for (let attempt = 0; attempt < 5; attempt++) {
    // 1.5 s between calls; after a 429 a full minute, after a 5xx 8 s.
    const wait = lastCall + (!attempt ? 1500 : res?.status === 429 ? 60000 * attempt : 8000) - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    res = await fetch(url);
    fs.appendFileSync(path.join(CACHE, 'calls.log'), `${new Date().toISOString()} ${res.status} ${url}\n`);
    if (res.status < 500 && res.status !== 429) break;
  }
  if (res.status >= 400 && res.status < 500 && res.status !== 429) return { error: `HTTP ${res.status}` };   // past the end of a section
  if (!res.ok) throw new Error(`sefaria ${ref}: HTTP ${res.status}`);
  const d = await res.json();
  fs.writeFileSync(fn, JSON.stringify(d));
  return d;
}

/** Sefaria HTML segment -> plain unpointed text (the pilot's editions.py clean()). Vilna page overlays are returned. */
export function clean(s) {
  const marks = [];
  s = String(s).replace(/<i data-overlay="Vilna Pages" data-value="([^"]+)"><\/i>/g, (_, v) => { marks.push(v); return ' '; });
  s = s.replace(/<(small|sup)[^>]*>[\s\S]*?<\/\1>/g, ' ').replace(/<i class="footnote">[\s\S]*?<\/i>/g, ' ');
  s = s.replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ');
  s = s.replace(/[֑-ׇ]/g, (c) => (c === '־' ? ' ' : c === '׃' ? c : ''));
  s = s.replace(/\{[^}]*\}/g, ' ').replace(/\([^()]{0,40}[׳״:][^()]{0,40}\)/g, ' ');
  return { text: s.replace(/\s+/g, ' ').trim(), marks };
}
const FIN = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
/** Skeleton of a word: final forms folded, matres (ו, י) dropped, letters only. Spelling variants then match. */
export const sk = (w) => String(w).replace(/[ךםןףץ]/g, (c) => FIN[c]).replace(/[^א-ת]/g, '').replace(/[וי]/g, '');

/**
 * A work as one stream: tokens [{w, k, seg}] and segs [{ref, vilna, verse}] (seg = one Sefaria segment or verse line).
 * spec.kind 'prose': spec.parts = [{ref, label}] each fetched whole, walked depth-first (chapter:paragraph).
 * spec.kind 'verse': spec.books = [name]; each fetched whole with its targum (spec.targum(name)), interleaved by verse.
 */
export async function buildStream(spec) {
  const tokens = [], segs = [], versions = new Map();
  const addSeg = (ref, html, extra = {}) => {
    const { text, marks } = clean(html);
    if (!text) return;
    const seg = segs.length;
    segs.push({ ref, vilna: marks[0] ?? null, ...extra });
    for (const w of text.split(' ')) tokens.push({ w, k: sk(w), seg });
  };
  if (spec.kind === 'prose') {
    for (const part of spec.parts) {
      const walk = (x, p) => { if (Array.isArray(x)) x.forEach((y, i) => walk(y, [...p, i + 1])); else if (typeof x === 'string' && x.trim()) addSeg(`${part.ref} ${p.join(':')}`, x, { work: part.ref }); };
      let d = null;
      try { d = await sefaria(part.ref); } catch (e) { if (!/HTTP 50\d/.test(e.message)) throw e; console.log(`  ${e.message}: by chapter`); }
      if (d && !d.error) {
        const v = (d.versions || [])[0] || {};
        versions.set(part.ref, { version: v.versionTitle, license: v.license, source: v.versionSource });
        walk(v.text, []);
        continue;
      }
      // Too big for one answer (Sefaria 504s on Zohar, Bereshit): chapter by chapter until the section runs out.
      for (let c = 1; c < 400; c++) {
        const dc = await sefaria(`${part.ref} ${c}`);   // a failed call throws: a stream with a hole is never built
        const v = (dc.versions || [])[0] || {};
        if (dc.error || !v.text || (Array.isArray(v.text) && !v.text.length)) break;
        versions.set(part.ref, { version: v.versionTitle, license: v.license, source: v.versionSource });
        (v.text || []).forEach((y, i) => walk(y, [c, i + 1]));
      }
    }
  } else {
    for (const book of spec.books) {
      const d = await sefaria(book), t = await sefaria(spec.targum(book));
      const v = (d.versions || [])[0] || {}, tv = (t.versions || [])[0] || {};
      versions.set(book, { version: v.versionTitle, license: v.license, source: v.versionSource });
      versions.set(spec.targum(book), { version: tv.versionTitle, license: tv.license, source: tv.versionSource });
      (v.text || []).forEach((ch, ci) => (ch || []).forEach((verse, vi) => {
        const cv = `${ci + 1}:${vi + 1}`;
        if (verse) addSeg(`${book} ${cv}`, verse, { work: book, verse: cv });
        const tg = tv.text?.[ci]?.[vi];
        if (tg) addSeg(`${spec.targum(book)} ${cv}`, tg, { work: spec.targum(book), verse: cv });
      }));
    }
  }
  // The 3-gram index over tokens with a skeleton of 2+ letters.
  const idx = new Map();
  const keyed = []; for (let i = 0; i < tokens.length; i++) if (tokens[i].k.length >= 2) keyed.push(i);
  for (let j = 0; j + 2 < keyed.length; j++) {
    const g = tokens[keyed[j]].k + '|' + tokens[keyed[j + 1]].k + '|' + tokens[keyed[j + 2]].k;
    let a = idx.get(g); if (!a) idx.set(g, a = []); if (a.length < 64) a.push(keyed[j]);
  }
  return { tokens, segs, idx, versions, kind: spec.kind };
}

/** The words of a read: tags, markup and bracketed notes out. */
export function readWords(text) {
  const t = String(text).split(/=====\s*VARIANTS\s*=====/)[0]
    .replace(/<(page-type|language|script|scan-quality|columns|page-num|warning|image-desc|header|sig|catchword)\b[^>]*>[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/\[[^\]]*\]/g, ' ');
  return t.split(/\s+/).map(sk).filter((k) => k.length >= 2);
}

/**
 * Place a read in the stream. Returns {score, hits, grams, start, end} or null. `lo`/`hi` restrict the positions
 * (a local placement); without them the whole work is searched. Votes on the diagonal (stream pos - read index).
 */
export function locate(st, text, { lo = 0, hi = Infinity } = {}) {
  const ks = readWords(text);
  if (ks.length < 6) return null;
  const hits = [];
  for (let i = 0; i + 2 < ks.length; i++) {
    const a = st.idx.get(ks[i] + '|' + ks[i + 1] + '|' + ks[i + 2]);
    if (!a || a.length > 40) continue;
    for (const p of a) if (p >= lo && p <= hi) hits.push({ i, p, d: p - i * 1.15 });
  }
  const grams = ks.length - 2;
  if (!hits.length) return { score: 0, hits: 0, grams, start: null, end: null };
  const bins = new Map();
  for (const h of hits) { const b = Math.floor(h.d / 60); bins.set(b, (bins.get(b) || 0) + 1); }
  let best = null, bestN = 0;
  for (const [b] of bins) { const n = (bins.get(b - 1) || 0) + bins.get(b) + (bins.get(b + 1) || 0); if (n > bestN) { bestN = n; best = b; } }
  const d0 = best * 60 + 30;
  const band = hits.filter((h) => Math.abs(h.d - d0) < 90 + 0.25 * h.i);
  const reads = new Set(band.map((h) => h.i));
  // The runner-up, away from the best band: a placement it nearly ties is ambiguous.
  let second = 0; for (const [b, n] of bins) if (Math.abs(b - best) > 3) second = Math.max(second, (bins.get(b - 1) || 0) + n + (bins.get(b + 1) || 0));
  const ps = band.map((h) => h.p).sort((x, y) => x - y);
  // Trim stray outliers at both ends (5%).
  const cut = Math.floor(ps.length * 0.05);
  return { score: reads.size / grams, hits: reads.size, grams, start: ps[cut], end: ps[ps.length - 1 - cut] + 3, second, best: bestN };
}

/** Render stream positions [a, b) as edition text: one line per segment, verses prefixed "(ch:v)". */
export function windowText(st, a, b) {
  a = Math.max(0, Math.floor(a)); b = Math.min(st.tokens.length, Math.ceil(b));
  const lines = []; let cur = null, buf = [];
  for (let i = a; i < b; i++) {
    const t = st.tokens[i];
    if (t.seg !== cur) { if (buf.length) lines.push(buf.join(' ')); cur = t.seg; buf = st.segs[t.seg].verse ? [`(${st.segs[t.seg].verse})`] : []; }
    buf.push(t.w);
  }
  if (buf.length) lines.push(buf.join(' '));
  return lines.join('\n');
}
/** The refs a window spans, as a label: "Zohar, Noach 3:4 – Zohar, Noach 5:2", per work, with the Sefaria version. */
export function windowMeta(st, a, b) {
  a = Math.max(0, Math.floor(a)); b = Math.min(st.tokens.length, Math.ceil(b)) - 1;
  const works = new Map();
  for (let i = a; i <= b; i++) { const s = st.segs[st.tokens[i].seg]; const w = works.get(s.work) || { first: s.ref, last: s.ref }; w.last = s.ref; works.set(s.work, w); }
  return [...works.entries()].map(([work, w]) => {
    const tail = w.last.slice(work.length + 1);
    return { work, ref: w.first === w.last ? w.first : `${w.first}–${tail}`, vilna: st.segs[st.tokens[a].seg].vilna, ...st.versions.get(work) };
  });
}

/** page.jpg (long side <= 2200) and crop1..3.jpg (overlapping horizontal bands, enlarged): the pilot's prepImages. */
export async function prepImages(buf, ws) {
  const m = await sharp(buf, { limitInputPixels: false }).metadata();
  await sharp(buf, { limitInputPixels: false }).rotate().resize({ width: 2200, height: 2200, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 88 }).toFile(path.join(ws, 'page.jpg'));
  const W = m.width, H = m.height, band = Math.round(H * 0.4);
  for (const [i, top] of [[1, 0], [2, Math.round(H * 0.3)], [3, H - band]]) {
    await sharp(buf, { limitInputPixels: false }).extract({ left: 0, top, width: W, height: band }).resize({ width: Math.max(1800, Math.min(W, 2400)) }).jpeg({ quality: 88 }).toFile(path.join(ws, `crop${i}.jpg`));
  }
}
export const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
export const SPLIT = /^[ \t]*=====\s*VARIANTS\s*=====[ \t]*$/m;
export const transcriptionOf = (t) => String(t).split(SPLIT)[0].trim();
export const variantsOf = (t) => { const p = String(t).split(SPLIT); return p.length > 1 ? p.slice(1).join('\n').trim() : null; };
export const NO_MATCH = /EDITION DOES NOT MATCH THIS LEAF/;
