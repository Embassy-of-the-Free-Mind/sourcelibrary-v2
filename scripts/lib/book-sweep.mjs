/**
 * book-sweep — level 2 of v3#930 (Derek, 2026-11-25): a page fix that is SYSTEMIC is looked for on the rest of its book.
 *
 * PRIOR ART: scripts/lib/page-integrity.mjs — truncationRatio() is reused here for `en-truncated`; its dominantScript()
 * folds Hangul, kana and Han into one bucket, so it cannot see a Korean gloss slip read as Chinese (Muil chŏngsabon,
 * v3#930 pilot), which is why scriptCounts() below keeps them apart. scripts/audit/ocr-script-fidelity.mjs asks whether a
 * BOOK's OCR carries its language's script at all, not which pages of a book lost a second script. scripts/audit/
 * page-integrity.mjs measures over the mirror and writes no repair list. None of them classifies a fix as local/systemic.
 *
 * Pure: no store, no model. classifyFix() reads one repaired page (before/after text and the QA findings that flagged it)
 * and names the error type when it is the kind that recurs in a book; DETECTORS[type] then reads every page of that book
 * and returns the pages showing the same error. The hits go to wrong-leaf-repair.mjs --source=sweep, which repairs them on
 * the book's route with the blind second read, the wave audit and the run's undo.
 */
import { truncationRatio, readingLength, sourceProse } from './page-integrity.mjs';
import { getTranslationText } from './translation-text.mjs';
import { hiddenTranslation } from './hidden-translation.mjs';

export const SWEEP_VERSION = 1;

/** Scripts kept apart (Hangul is NOT Han here: that is the point). */
export const SCRIPTS = {
  hangul: /[\p{Script=Hangul}]/u, han: /\p{Script=Han}/u, kana: /[\p{Script=Hiragana}\p{Script=Katakana}]/u,
  hebrew: /\p{Script=Hebrew}/u, arabic: /\p{Script=Arabic}/u, greek: /\p{Script=Greek}/u, latin: /\p{Script=Latin}/u,
  cyrillic: /\p{Script=Cyrillic}/u, syriac: /\p{Script=Syriac}/u, devanagari: /\p{Script=Devanagari}/u, tibetan: /\p{Script=Tibetan}/u,
};

/** Housekeeping blocks whose words are not the page's. Margins, inserts, notes and footnotes are kept: a pasted gloss slip
 *  (the Korean eonmun in Muil chŏngsabon) is transcribed as one, and sourceProse() drops them. */
const HOUSEKEEPING = 'meta|language|lang|page-type|page-num|sig|scan-quality|script|columns|image-desc|folio|detected-images|warning|header|catchword';
export function inkText(ocr) {
  return String(ocr || '').replace(new RegExp(`<(${HOUSEKEEPING})\\b[^>]*>[\\s\\S]*?</\\1>`, 'gi'), ' ').replace(/<\/?[a-zA-Z][^>]*>/g, ' ');
}

/** Characters of each script on the page, margins and slips included (housekeeping tags stripped). */
export function scriptCounts(ocr) {
  const out = {};
  for (const ch of inkText(ocr)) {
    for (const [k, re] of Object.entries(SCRIPTS)) if (re.test(ch)) { out[k] = (out[k] || 0) + 1; break; }
  }
  return out;
}

export const SCRIPT_GAINED_MIN = 10;   // the fix added at least this many characters of a script …
export const SCRIPT_ABSENT_MAX = 4;    // … that the stored read had at most this many of
export const EN_GAIN_MIN = 1.4;        // the re-translation's reading length over the old English's
export const OCR_GAIN_MIN = 1.3;       // the corrected transcription's reading length over the old one's
const EN_OMISSION = new Set(['T1', 'T9']);  // page-error-taxonomy: English stops / leaves source untranslated

/**
 * One repaired page → { type, systemic, why }. Types: `script-missing:<script>` (a second script the read dropped),
 * `en-truncated` (the English stops or skips), `ocr-dropped` (the read dropped a block). Anything else is local.
 */
export function classifyFix({ ocrBefore = '', ocrAfter = '', enBefore = '', enAfter = '', findings = [] }) {
  const b = scriptCounts(ocrBefore), a = scriptCounts(ocrAfter);
  for (const [s, n] of Object.entries(a)) {
    if (s === 'latin') continue;  // Latin letters come and go with tags, sigla and editorial notes
    if (n >= SCRIPT_GAINED_MIN && (b[s] || 0) <= SCRIPT_ABSENT_MAX) return { type: `script-missing:${s}`, systemic: true, why: `the fix added ${n} ${s} characters the stored read had ${b[s] || 0} of` };
  }
  const classes = new Set(findings.map((f) => f.class));
  const enGain = readingLength(enBefore) ? readingLength(enAfter) / readingLength(enBefore) : 0;
  if (enGain >= EN_GAIN_MIN && [...classes].some((c) => EN_OMISSION.has(c))) return { type: 'en-truncated', systemic: true, why: `English ${enGain.toFixed(2)}× longer after; findings ${[...classes].filter((c) => EN_OMISSION.has(c)).join(',')}` };
  const ocrGain = readingLength(ocrBefore) ? readingLength(ocrAfter) / readingLength(ocrBefore) : 0;
  if (ocrGain >= OCR_GAIN_MIN && classes.has('O5')) return { type: 'ocr-dropped', systemic: true, why: `transcription ${ocrGain.toFixed(2)}× longer after; findings O5` };
  return { type: 'local', systemic: false, why: 'no recurring kind measured on this fix' };
}

const median = (xs) => { const s = [...xs].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
export const MIN_BOOK_PAGES = 10;      // a book median needs this many judged pages
export const TRUNC_SHARE = 0.6;        // English under this share of the book's median ratio is a hit
export const DROPPED_SHARE = 0.6;      // a transcription under this share of the book's median length is a hit
export const SCRIPT_BOOK_MIN_PAGES = 3; // the script must be present (≥ SCRIPT_GAINED_MIN) on this many pages of the book
export const SCRIPT_HOST_MIN = 100;    // and the page must carry this many characters of the book's main script

const textPage = (p) => p.ocr?.data && !p.translation_withheld;

/** Detectors: (pages of one book, { script }) → { hits: [{ page_id, page_number, measure }], basis }. */
export const DETECTORS = {
  'en-truncated'(pages) {
    const judged = pages.filter(textPage).map((p) => ({ p, r: truncationRatio({ ocr: p.ocr.data, tr: getTranslationText(p), type: p.page_type }) })).filter((x) => x.r.judged);
    if (judged.length < MIN_BOOK_PAGES) return { hits: [], basis: { judged: judged.length, why: `fewer than ${MIN_BOOK_PAGES} judged pages` } };
    const med = median(judged.map((x) => x.r.ratio));
    const hits = judged.filter((x) => x.r.ratio < TRUNC_SHARE * med).map((x) => ({ page_id: x.p.id, page_number: x.p.page_number, layer: 'english', measure: { ratio: x.r.ratio, book_median: med } }));
    return { hits, basis: { judged: judged.length, median: med, line: +(TRUNC_SHARE * med).toFixed(3) } };
  },
  'ocr-dropped'(pages) {
    const lens = pages.filter(textPage).map((p) => ({ p, n: readingLength(sourceProse(p.ocr.data)) })).filter((x) => x.n >= 50);
    if (lens.length < MIN_BOOK_PAGES) return { hits: [], basis: { pages: lens.length, why: `fewer than ${MIN_BOOK_PAGES} text pages` } };
    const med = median(lens.map((x) => x.n));
    const hits = lens.filter((x) => x.n < DROPPED_SHARE * med).map((x) => ({ page_id: x.p.id, page_number: x.p.page_number, layer: 'ocr', measure: { chars: x.n, book_median: med } }));
    return { hits, basis: { pages: lens.length, median: med } };
  },
  'script-missing'(pages, { script }) {
    const counted = pages.filter(textPage).map((p) => ({ p, c: scriptCounts(p.ocr.data) }));
    const carrying = counted.filter((x) => (x.c[script] || 0) >= SCRIPT_GAINED_MIN).length;
    if (carrying < SCRIPT_BOOK_MIN_PAGES) return { hits: [], basis: { carrying, why: `${script} on fewer than ${SCRIPT_BOOK_MIN_PAGES} pages of the book` } };
    const host = (c) => Math.max(0, ...Object.entries(c).filter(([k]) => k !== script && k !== 'latin').map(([, v]) => v));
    const hits = counted.filter((x) => (x.c[script] || 0) <= SCRIPT_ABSENT_MAX && host(x.c) >= SCRIPT_HOST_MIN)
      .map((x) => ({ page_id: x.p.id, page_number: x.p.page_number, layer: 'ocr', measure: { [script]: x.c[script] || 0, host: host(x.c) } }));
    return { hits, basis: { carrying, text_pages: counted.length } };
  },
};

/**
 * What each detector has earned (v3#930 stage 2, 2026-11-25). Only `measured` detectors drive a sweep unattended;
 * book-sweep.mjs run refuses the others without --force.
 *  - en-truncated: Meqor ḥayim (Hebrew 1646), 8 hits, all 8 English restored to the book's ratio (0–0.82 → 1.90–2.20 vs
 *    median 1.91); blind audit 3 better / 5 same / 0 worse.
 *  - script-missing: Muil chŏngsabon (Korean), 20 hits, 0 of them had lost a slip: Opus added no Hangul to any page it
 *    corrected. A page without a pasted slip and a page whose slip was read as Chinese look the same in the text (the
 *    repeated-block tell does not separate them either); it needs an image screen first.
 *  - ocr-dropped: not run yet.
 */
export const DETECTOR_STATUS = {
  'en-truncated': { status: 'measured', n: 8, fixed: 8, at: '2026-11-25' },
  'script-missing': { status: 'held', n: 20, fixed: 0, at: '2026-11-25', why: 'text cannot tell a lost slip from no slip: needs an image screen' },
  'ocr-dropped': { status: 'untested' },
};

/** `script-missing:hangul` → ['script-missing', { script: 'hangul' }]. */
export function detectorFor(type) {
  const [name, script] = String(type).split(':');
  if (!DETECTORS[name]) throw new Error(`no detector for ${type}`);
  return [name, script ? { script } : {}];
}

/** Run a type's detector over a book's pages, leaving out pages listed in `skip` (already repaired, or the fix itself). */
export function sweepBook(pages, type, { skip = new Set() } = {}) {
  const [name, opts] = detectorFor(type);
  const r = DETECTORS[name](pages, opts);
  return { ...r, detector: `book-sweep/${name}@${SWEEP_VERSION}`, hits: r.hits.filter((h) => !skip.has(h.page_id)) };
}

// ── the census (v2#5055 stored backlog): the en-truncated detector over every book, its hits split by class ──

/** The tag whose blocks hold the most words of the English (an unclosed tag counts to the end): where the words went. */
export function biggestWrapper(data) {
  const lens = {};
  for (const m of String(data || '').matchAll(/<([a-zA-Z][\w-]*)\b[^>]*>([\s\S]*?)(?:<\/\1>|$)/g)) lens[m[1].toLowerCase()] = (lens[m[1].toLowerCase()] || 0) + readingLength(m[2].replace(/<\/?[a-zA-Z][^>]*>/g, ' '));
  const top = Object.entries(lens).sort((a, b) => b[1] - a[1])[0];
  return top?.[1] ? top[0] : null;
}

/** The model's own commentary about the page (a summary, a vocabulary list, a page description): not the page's words. */
const COMMENTARY = 'meta|summary|keywords|vocab|warning|image-desc';
/** Every word of the stored English that renders the page, wrappers' contents included (the tags go, and the model's
 *  commentary blocks with their contents: a <summary> lifted 5 of the hand read's 10 real truncations over the line). */
const allEnglish = (data) => String(data || '').replace(new RegExp(`<(${COMMENTARY})\\b[^>]*>[\\s\\S]*?</\\1>`, 'gi'), ' ').replace(/<\/?[a-zA-Z][^>]*>/g, ' ');

/**
 * One en-truncated hit → its class. `hidden-text`: the English is there but filed inside a wrapper the reading text drops
 * (<note>, <margin>, <meta>: hidden-translation.mjs's T3, or any wrapper whose words would lift the page back over the
 * book's line); the repair is a re-tag, never a re-translation. `truncated`: the English itself is short. The v2#5055 walk
 * read 7 of its 10 real hits as the first class.
 */
export function truncClass(page, hit, line) {
  const data = page.translation?.data ?? '';
  const h = hiddenTranslation({ ocr: page.ocr?.data ?? '', tr: data, type: page.page_type });
  const src = readingLength(sourceProse(page.ocr?.data ?? ''));
  const ratioAll = src ? +(readingLength(allEnglish(data)) / src).toFixed(3) : 0;
  const hidden = !!h.hidden || ratioAll >= line;
  return { class: hidden ? 'hidden-text' : 'truncated', ratio_all: ratioAll, ...(h.hidden && { t3: h.buried ? 'buried' : 'hidden' }), ...(hidden && { wrapper: h.wrapper ?? biggestWrapper(data) }) };
}

/** The census of one book: the en-truncated detector, every hit classed, human-edited pages marked (not dropped). */
export function censusBook(pages) {
  const r = DETECTORS['en-truncated'](pages);
  const byId = new Map(pages.map((p) => [p.id, p]));
  const line = r.basis?.line ?? 0;
  const hits = r.hits.map((h) => {
    const p = byId.get(h.page_id);
    const human = (p.ocr?.source === 'manual' || !!p.ocr?.edited_by) || (p.translation?.source === 'manual' || !!p.translation?.edited_by);
    return { page_id: h.page_id, page_number: h.page_number, ratio: h.measure.ratio, ...truncClass(p, h, line), ...(human && { human_edited: true }) };
  });
  return { basis: r.basis, hits };
}

/** Census rows (one per book) → hits by language and class, and the books with most truncated hits first. */
export function censusSummary(rows, { top = 50 } = {}) {
  const by_lang = {}, by_class = {};
  let books_judged = 0, books_with_hits = 0, pages_judged = 0;
  for (const r of rows) {
    if (!r.basis?.median) continue;
    books_judged++; pages_judged += r.basis.judged;
    if (r.hits.length) books_with_hits++;
    const L = (by_lang[r.lang ?? 'unknown'] ??= { books: 0, pages_judged: 0, truncated: 0, 'hidden-text': 0 });
    L.books++; L.pages_judged += r.basis.judged;
    for (const h of r.hits) { L[h.class]++; by_class[h.class] = (by_class[h.class] || 0) + 1; }
  }
  const worst = rows.map((r) => ({ book_id: r.book_id, lang: r.lang, judged: r.basis?.judged ?? 0, truncated: r.hits.filter((h) => h.class === 'truncated' && !h.human_edited).length }))
    .filter((r) => r.truncated).sort((a, b) => b.truncated - a.truncated || a.book_id.localeCompare(b.book_id)).slice(0, top);
  return { books_judged, books_with_hits, pages_judged, by_class, by_lang, worst };
}

/** The census repair queue: books with truncated hits, most first (ties by id), less the books already swept. */
export function censusQueue(rows, swept = new Set()) {
  return rows.filter((r) => r.truncated > 0 && !swept.has(r.book_id)).sort((a, b) => b.truncated - a.truncated || String(a.book_id).localeCompare(String(b.book_id)))
    .map((r) => ({ book_id: r.book_id, truncated: r.truncated }));
}

/**
 * One book's live hits (book-sweep.mjs detect items) → the census round's pages: only those still classed `truncated`
 * (a hidden-text hit is a re-tag, never a re-translation), worst ratio first, at most `cap`. `rest`: truncated hits left.
 */
export function pickCensusPages(hits, pagesById, line, cap) {
  const trunc = hits.map((h) => ({ h, p: pagesById.get(h.page_id) })).filter((x) => x.p && truncClass(x.p, x.h, line).class === 'truncated')
    .sort((a, b) => a.h.sweep.measure.ratio - b.h.sweep.measure.ratio || a.h.page_number - b.h.page_number);
  const take = trunc.slice(0, Math.max(0, cap)).map((x) => ({ ...x.h, sweep: { ...x.h.sweep, source: 'census', class: 'truncated' } }));
  return { take, rest: trunc.length - take.length };
}
