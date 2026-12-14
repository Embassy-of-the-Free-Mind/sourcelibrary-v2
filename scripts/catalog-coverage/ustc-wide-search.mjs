/**
 * The wider USTC candidate search (v3 #1829), used by `ustc-edition-link.mjs propose --wide`.
 *
 * The linker's own search takes the USTC editions within one year of our stored year that share our
 * author's surname or rare words of our catalogue title. On the #1804 gate that missed the right record
 * for books whose author or title is in another form, whose year USTC gives in brackets, or whose
 * catalogue title is no use ("Opera"). #1829 measured four additions, ranked by what they gained
 * (scripts/eval/experiments/2026-12-04-ustc-candidate-recall-1829.md):
 *   1. the page's place and printer scored against the USTC imprint (+0.1 each);
 *   2. the page's own title words as a second query, scored against their own weight;
 *   3. the page year (±1) beside ours, and the years USTC gives in brackets ("1535 [=1635]", "1551 [1552]");
 *   4. author name stems (five letters) in either order, and an author match alone at an equal year.
 *
 * The page facts (`f`) come from STORED OCR, never from images (#1842 reads images):
 *   - `factsFromCheck`: the place, printer and year a #1804 judge already quoted off our page
 *     (`imprint_check`), with the title words taken from the title leaf's OCR; no model call.
 *   - `FACTS_PROMPT` / `parseFacts`: one model read of the OCR leaves `pickLeaves` chooses, for a book
 *     no judge has read.
 * A candidate found here is only a candidate: the judge reads the page against it, and the edition rule
 * for what readers see (year equal, printer quoted from our page) does not change.
 *
 * PRIOR ART: scripts/eval/ustc-recall-1829/lib.mjs proposeNew — the measured search, ported here with
 * its switches dropped and the place scored against the imprint as well as the modern place name (the
 * eval had a modern place name from an image read; an OCR quote is in the page's own Latin form);
 * scripts/catalog-coverage/ustc-edition-link.mjs propose — the narrow search, left as it is.
 */
import { sourceProse } from '../lib/block-drift.mjs';
import { proseOf } from '../lib/leaf-alignment.mjs';
import { pageYear } from './ustc-imprint-check.mjs';

// The linker's folds and stop words, kept identical so the catalogue half of a query is the same query.
export const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/ſ/g, 's').replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/v/g, 'u').replace(/j/g, 'i').replace(/[^a-z\s]/g, ' ');
const STOP = new Set('cum quae quod qui quibus atque etiam sive item nunc primum nova noua nouum libri liber libro tomus tome pars partes und oder der die das des dem den von vnd auff durch sampt ganz gantz eines einer einem neue neuw newe dans avec pour sont leur leurs plus della delle degli nella sopra libro libri como para nuevamente with from that this which their unto'.split(' ').map(fold));
export const toks = (s) => [...new Set(fold(s).split(/\s+/).filter((w) => w.length >= 4 && !STOP.has(w)))];
export const surname = (a) => { const s = fold(String(a ?? '').split(/[,(]/)[0]).trim().split(/\s+/); return s.length ? s[s.length - 1] : ''; };

/** Every year an edition can be found under: the year field and any year its imprint gives in brackets. */
export function yearsOf(e) {
  const ys = new Set([e.year]);
  const im = String(e.imprint ?? '');
  for (const m of im.matchAll(/\[\s*=?\s*(1[4-7]\d\d)\s*\??\]/g)) ys.add(+m[1]);
  for (const m of im.matchAll(/\b(1[4-7]\d\d)\s*\[\s*=?\s*(1[4-7]\d\d)/g)) { ys.add(+m[1]); ys.add(+m[2]); }
  return [...ys].filter((y) => y >= 1440 && y <= 1710);
}

const PARTICLE = new Set(['the', 'von', 'van', 'der', 'den', 'des', 'del', 'della', 'zum', 'and', 'und', 'dit', 'les']);
const NAME_STOP = new Set(['saint', 'sanct', 'sancto', 'great', 'magni', 'magnu', 'divi', 'diui', 'beati', 'domin', 'doctor', 'author', 'anony', 'unkno', 'various', 'uario', 'other', 'herau', 'trans', 'trad', 'compi', 'editor', 'hrsg']);
/** Name stems: every name word of 3+ letters cut to five, in any order ("Quintilian" = "Quintilianus" = "quint"). */
export const stems = (s) => [...new Set(fold(s).split(/\s+/).filter((w) => w.length >= 3 && !PARTICLE.has(w)).map((w) => w.slice(0, 5)).filter((w) => !NAME_STOP.has(w)))];
/** A USTC heading's SURNAME stems ("Basilius (Caesariensis)" → basil; "Quintilianus, Marcus Fabius" → quint). */
export const surStems = (a) => stems(String(a ?? '').split(/[,(]/)[0]);

/**
 * The index over `E` (rows of ustc_editions). Each edition is filed under every year `yearsOf` gives,
 * by catalogue-title token, surname and surname stem. `idf` is the rarity of a title word.
 */
export function buildWideIndex(E) {
  const byYear = new Map(), df = new Map();
  const slot = (y) => { let Y = byYear.get(y); if (!Y) byYear.set(y, Y = { sur: new Map(), tok: new Map(), stem: new Map() }); return Y; };
  const push = (m, k, i) => { const a = m.get(k); if (a) a.push(i); else m.set(k, [i]); };
  const meta = new Array(E.length);
  for (let i = 0; i < E.length; i++) {
    const e = E[i];
    const m = meta[i] = { t: toks(e.title), s: surname(e.author_1), st: surStems(e.author_1), imp: fold(`${e.imprint ?? ''} ${e.printer_1 ?? ''}`), place: fold(e.place).trim() };
    for (const w of m.t) df.set(w, (df.get(w) || 0) + 1);
    for (const y of yearsOf(e)) { const Y = slot(y); if (m.s) push(Y.sur, m.s, i); for (const w of m.t) push(Y.tok, w, i); for (const s of m.st) push(Y.stem, s, i); }
  }
  const idf = (w) => Math.log(E.length / (1 + (df.get(w) || 0)));
  return { E, meta, byYear, idf };
}

/**
 * Does a word of the page's place or printer stand in the USTC imprint? A five-letter prefix of each word
 * of 5+ letters, against the folded imprint and printer heading: "Venetiis" finds "Venetiis, apud …",
 * "HELMESTADI" finds "Helmestadii, Hammius", "Frobeniana" finds "Froben". Place words also match the
 * modern place field ("Lugduni" → "Lyon" does not; that is what place_modern is for).
 */
const imprintWords = (s) => toks(s).filter((w) => w.length >= 5).map((w) => w.slice(0, 5));
// Imprint formula words ("typis", "impensis", "sumptibus", "gedruckt"), which every imprint carries: never evidence.
const PLACE_NOISE = new Set(['typis', 'impen', 'sumpt', 'excud', 'excus', 'offic', 'typog', 'gedru', 'druck', 'impre', 'impri', 'stamp', 'press', 'haere', 'hered', 'bibli', 'verle']);

/**
 * The wide search. `b` = { title, original_title, author, year } (our record); `f` = page facts or null:
 * { title, author, author_heading, place, place_modern, printer, year }.
 * Score = best title share (catalogue words, or page words, each over its own weight)
 *       + 0.35 when a USTC surname stem is a stem of our author or the page's
 *       − 0.05 per year off + 0.1 place agrees + 0.1 printer word in the imprint.
 * Kept at ≥ 0.4, or an author match alone at an equal year. Top five.
 */
export function proposeWide(U, b, f = null) {
  const { E, meta, byYear, idf } = U;
  const years = new Set();
  if (b.year) years.add(b.year);
  const fy = f?.year != null ? +f.year : null;
  if (fy && fy >= 1440 && fy <= 1710) years.add(fy);
  if (!years.size) return [];
  const catT = toks([b.original_title, b.title].filter(Boolean).join(' ')).filter((w) => idf(w) > 4);
  const pageT = f?.title ? toks(f.title).filter((w) => idf(w) > 4) : [];
  const wCat = catT.reduce((a, w) => a + idf(w), 0) || 1, wPage = pageT.reduce((a, w) => a + idf(w), 0) || 1;
  const st = stems([b.author, f?.author, f?.author_heading].filter(Boolean).join(' '));
  const placeModern = f?.place_modern ? fold(f.place_modern).trim() : '';
  const placeW = f?.place ? imprintWords(f.place).filter((w) => !PLACE_NOISE.has(w)) : [];
  const printerW = f?.printer ? imprintWords(f.printer).filter((w) => !PLACE_NOISE.has(w)) : [];
  const score = new Map();
  const visit = (i, d) => {
    const m = meta[i];
    const tc = m.t.filter((w) => catT.includes(w)).reduce((a, w) => a + idf(w), 0) / wCat;
    const tp = pageT.length ? m.t.filter((w) => pageT.includes(w)).reduce((a, w) => a + idf(w), 0) / wPage : 0;
    const au = m.st.some((s) => st.includes(s)) ? 0.35 : 0;
    const pl = (placeModern && m.place === placeModern) || placeW.some((w) => m.imp.includes(w) || m.place.includes(w)) ? 0.1 : 0;
    const pr = printerW.some((w) => m.imp.includes(w)) ? 0.1 : 0;
    const s = Math.max(tc, tp) + au - 0.05 * d + pl + pr;
    if (s >= 0.4 || (au >= 0.35 && d === 0)) { if (!score.has(i) || score.get(i) < s) score.set(i, s); }
  };
  const words = [...new Set([...catT, ...pageT])];
  for (const y0 of years) for (let yy = y0 - 1; yy <= y0 + 1; yy++) {
    const X = byYear.get(yy); if (!X) continue;
    const d = Math.abs(yy - y0);
    const hit = new Set();
    for (const w of words) for (const i of X.tok.get(w) || []) hit.add(i);
    for (const s of st) for (const i of X.stem.get(s) || []) hit.add(i);
    for (const i of hit) visit(i, d);
  }
  return [...score.entries()].sort((a, b2) => b2[1] - a[1] || E[a[0]].sn - E[b2[0]].sn).slice(0, 5)
    .map(([i, s]) => ({ ...E[i], score: +s.toFixed(3) }));
}

/** The first `n` printed words of a leaf's OCR (markup, margins and image descriptions out). */
export function leafWords(text, n = 40) {
  return sourceProse(String(text ?? '')).replace(/\s+/g, ' ').trim().split(' ').slice(0, n).join(' ');
}

/**
 * The title leaf among the leaves `pickLeaves` chose (`[{ n, text }]`): the first one OCR tagged as a
 * title page, else the first with 40 printed letters. Null when none.
 */
export function titleLeaf(leaves) {
  const read = leaves.map((l) => ({ ...l, ...proseOf(l.text) }));
  return read.find((l) => /^title/.test(l.tag ?? '')) ?? read.find((l) => !l.blank && String(l.prose ?? '').replace(/\s+/g, '').length >= 40) ?? null;
}

/**
 * Facts from a judge's earlier reading (`j` = a judge row carrying imprint_check). The quotes are the
 * judge's own copy of our page; a quote the imprint check could not find on the leaf ('unconfirmed')
 * is left out. The modern place is the chosen candidate's when the judge said the place agrees.
 * `leaves` (optional) gives the title words. Null when the row carries nothing usable.
 */
export function factsFromCheck(j, leaves = []) {
  const c = j?.imprint_check;
  if (!c) return null;
  const chosen = (j.candidates || []).find((x) => x.sn === j.sn);
  const use = (state, q) => (q && state !== 'unconfirmed' ? q : null);
  const place = use(c.place, c.place_on_page), printer = use(c.printer, c.printer_on_page);
  const tl = titleLeaf(leaves);
  const f = { source: 'judge-check', place, printer, place_modern: c.place === 'agrees' && chosen?.place ? chosen.place : null,
    year: pageYear(c.year_on_page), title: tl ? leafWords(tl.text) : null, title_leaf: tl?.n ?? null, author: null, author_heading: null };
  return f.place || f.printer || f.year || f.title ? f : null;
}

/** One model read of the OCR leaves, for a book no judge has read. Copies only; a field not printed is null. */
export const FACTS_PROMPT = (shown) => `Below is the OCR text of leaves of one early printed book (the first leaves and the last ones). Find the TITLE PAGE, and a COLOPHON (an imprint at the end) if one is there. Copy what is printed there. Do not fill a gap from your own knowledge of the book: a field the OCR does not show is null.
Answer with ONE line of JSON and nothing else:
{"kind":"title_page|no_title_page|not_shown","title_leaf":<leaf number or null>,"author":"the author's name exactly as printed, or null","author_heading":"the same person as a library catalogue heads the name, surname first (for example 'Quintilianus, Marcus Fabius', 'Basilius (Caesariensis)', 'Luther, Martin'), or null when no author is printed","title":"the first 40 words of the title as printed, spelling kept","place":"the place of printing as printed (for example 'VENETIIS'), or null","place_modern":"that place as a modern city name in its own language (Venezia, Köln, Basel, Lyon, Leiden, Frankfurt am Main, Wittenberg, London, Paris, Strasbourg, Antwerpen), or null","printer":"printer or publisher as printed, or null","year_printed":"the year exactly as printed (for example 'M.D.XXI'), or null","year":<the printed year as a number, or null>}

${shown}`;

/** The model's reply → facts, or null. A year is kept only when it is a number from 1440 to 1710. */
export function parseFacts(text) {
  let f = null;
  try { f = JSON.parse(String(text ?? '').match(/\{[\s\S]*\}/)?.[0] ?? 'null'); } catch { return null; }
  if (!f || typeof f !== 'object') return null;
  const y = typeof f.year === 'number' ? f.year : +(String(f.year ?? '').match(/1[4-7]\d\d/)?.[0] ?? NaN);
  const s = (x) => (x == null || x === '' || x === 'null' ? null : String(x).slice(0, 300));
  return { source: 'model-ocr', kind: s(f.kind), title_leaf: Number.isFinite(+f.title_leaf) && f.title_leaf != null ? +f.title_leaf : null,
    author: s(f.author), author_heading: s(f.author_heading), title: s(f.title), place: s(f.place), place_modern: s(f.place_modern),
    printer: s(f.printer), year_printed: s(f.year_printed), year: y >= 1440 && y <= 1710 ? y : null };
}
