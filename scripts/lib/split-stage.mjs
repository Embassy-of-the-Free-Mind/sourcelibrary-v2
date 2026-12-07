// PRIOR ART: scripts/split-book.mjs — the split writer; it archives the spreads and makes the leaves live in ONE step,
// so a book's text and English leave the reader until the leaves are read again (#7605 gate, 2026-10-30).
// scripts/split-pecha.mjs and scripts/maintenance/atisha-leaf-order-6142.mjs soft-hide a parent and write split_into,
// also in one step. Nothing builds the leaves first and swaps them in later; this module holds the pure rules for that.
/**
 * BUILD, THEN SWAP (#7605, Derek 2026-10-30): readers never see a split book without its text or its English.
 *
 *   1. STAGE  split-book.mjs --stage writes the leaves HIDDEN while the spreads stay live. A staged leaf sits at
 *             page_number = n - STAGE_BASE (n = its leaf number after the swap): negative, so no reader list, counter,
 *             search or sitemap sees it (every one of them filters page_number > 0 or >= 0), and in leaf order, so a lane's
 *             "page before / page after" lookup (page_number ± 1) finds the neighbouring LEAF, never a live spread.
 *             `staged_split` on the page says where it came from: { run, leaf: n, frame_id, side, at, by, mode }.
 *   2. READ   the CLI lanes read and translate the staged leaves by page id (cli-ocr.mjs, claude-ocr.mjs,
 *             cli-translate.mjs). isStagedLeaf() is the one exception to the soft-hidden rule they apply.
 *   3. SWAP   scripts/maintenance/split-swap.mjs, only when swapRefusal() is null: archive the spreads (archived-spread,
 *             split_into → their leaves), give each leaf its number, recount.
 */

import { contentHash } from './write-provenance.mjs';
import { MIN_LEAF_BODY_CHARS, leafRole } from './facing-translation.mjs';
import { englishFraction } from './english-source-detect.mjs';

/** Staged leaf n is stored at page_number n - STAGE_BASE. Archived spreads use -(n+1), far above this range. */
export const STAGE_BASE = 1_000_000;

export const stagedPageNumber = (leafNumber) => leafNumber - STAGE_BASE;

/** A leaf built by split-book.mjs --stage and not yet swapped in (a swapped leaf has a positive page_number). */
export function isStagedLeaf(page) {
  return !!page?.staged_split && typeof page.page_number === 'number' && page.page_number < 0 && page.page_number > -STAGE_BASE;
}

/** The number a staged leaf takes at the swap (and the number a prompt should show for it). */
export function leafNumberOf(page) {
  if (!isStagedLeaf(page)) return page?.page_number;
  return page.staged_split.leaf ?? page.page_number + STAGE_BASE;
}

/** The spread's OCR as it was cut, so the swap can tell it has not been re-read since (null: no OCR). */
export const frameOcrHash = (frame) => (frame?.ocr?.data ? contentHash(frame.ocr.data) : null);

/** Mongo selector for a book's staged leaves. */
export const stagedLeavesQuery = (bookId) => ({ book_id: bookId, 'staged_split.run': { $exists: true }, page_number: { $lt: 0, $gt: -STAGE_BASE } });

const SPLIT_POS = /<split-position>[^<]*<\/split-position>\s*/g;
const PAGE_BREAK = '<page-break/>';

/**
 * A spread's stored OCR, cut at its own <page-break/> (the spread prompt writes the LEFT page, the break, then the RIGHT
 * page). Returns { kind: 'none' } (no text), { kind: 'whole', text } (no break), { kind: 'cut', left, right } (exactly
 * one break), or { kind: 'ambiguous', text } (two or more breaks: which part is which leaf cannot be told, #7605).
 * A side with nothing on it is null: that leaf gets a fresh read rather than an empty page.
 */
export function cutSpreadText(ocr) {
  if (typeof ocr !== 'string' || !ocr.trim()) return { kind: 'none' };
  const text = ocr.replace(SPLIT_POS, '').trim();
  const parts = text.split(PAGE_BREAK);
  if (parts.length === 1) return { kind: 'whole', text };
  if (parts.length > 2) return { kind: 'ambiguous', text: parts.map((p) => p.trim()).filter(Boolean).join('\n\n') };
  const [left, right] = parts.map((p) => p.trim() || null);
  return { kind: 'cut', left, right };
}

const COLUMN_BREAK = '<column-break/>';
/** The tags a page read opens with: they describe the frame, so each leaf of a cut frame gets its own copy. */
const LEAD_TAG = /^\s*<(scan-quality|language|script|page-type|columns|page-num|header)>([^<]*)<\/\1>[ \t]*\n?/;
const ENGLISH_PART = /^(?:english|eng|en|modern english)$/i;
/** The tags the right column of a per-column Loeb frame opens with (its own running head and page number). */
const COLUMN_TAG = /^\s*<(page-num|header)>([^<]*)<\/\1>[ \t]*\n?/;

/**
 * THE LOEB CUT (#1256, opt-in: split-book.mjs --cut-at-column-break). 49 two-page Loebs were read as ONE page with two
 * columns: `<columns>2</columns>`, no <page-break/>, one <column-break/>, `<page-num>70, 71</page-num>`; on 79% of their
 * frames the column-break is the fold (original before it, English after). This cuts such a frame there, and only such
 * a frame. Returns { kind: 'cut', left, right } (left = the text before the break), { kind: 'none' } (no text), or
 * { kind: 'shape', why } for any other frame, whose leaves are then read fresh. A frame is cut only when:
 *  - it says two columns, has no <page-break/> and exactly one <column-break/>, with text on both sides;
 *  - its <page-num> holds two numbers in sequence (n, n+1): two printed pages, read left to right;
 *  - the text before the break reads as the original and the text after it as English (sideRole, on the text alone,
 *    tags left out). The other order is NOT cut: on the 20 unheld Loebs every such frame (Friends III pp. 41, 178,
 *    189, 216) was a misread of the sides, not the English of one opening beside the original of the next.
 * Each leaf gets the frame's opening tags: <columns> becomes 1, <page-num> its own number, <language> the English parts
 * on the English side and the rest on the other, and a <header> of two parts ("A / B", "A | B") its own part.
 * A right column that opens with its own <page-num> and/or <header> (the per-column shape: `<page-num>24</page-num>` at
 * the head, `<column-break/>`, `<page-num>25</page-num><header>…</header>`) gives them to the right leaf, and the
 * frame's own go to the left leaf; the two numbers must still run n, n+1.
 */
export function cutAtColumnBreak(ocr) {
  if (typeof ocr !== 'string' || !ocr.trim()) return { kind: 'none' };
  const text = ocr.replace(SPLIT_POS, '').trim();
  if (text.includes(PAGE_BREAK)) return { kind: 'shape', why: 'has a <page-break/>' };
  const parts = text.split(COLUMN_BREAK);
  if (parts.length !== 2) return { kind: 'shape', why: `${parts.length - 1} column-breaks` };
  let head = parts[0];
  const tags = [];
  for (let m = head.match(LEAD_TAG); m; m = head.match(LEAD_TAG)) { tags.push([m[1], m[2].trim()]); head = head.slice(m[0].length); }
  const tag = (name) => tags.find(([n]) => n === name)?.[1];
  if (!/^2$/.test(tag('columns') ?? '')) return { kind: 'shape', why: 'not <columns>2</columns>' };
  // The per-column shape (Moralia 2, Lives 4): the right column opens with its own <page-num> and/or <header>. Those
  // are the right leaf's; the frame's opening ones are then the left leaf's alone.
  let tail = parts[1];
  const own = [];
  // One of each: a second <header> after the first is body text of the leaf, not dropped.
  for (let m = tail.match(COLUMN_TAG); m && !own.some(([n]) => n === m[1]); m = tail.match(COLUMN_TAG)) { own.push([m[1], m[2].trim()]); tail = tail.slice(m[0].length); }
  const ownTag = (name) => own.find(([n]) => n === name)?.[1];
  const bodies = [head.trim(), tail.trim()];
  if (!bodies[0] || !bodies[1]) return { kind: 'shape', why: 'one side of the break is empty' };
  const pageNum = ownTag('page-num') == null ? tag('page-num') ?? '' : `${tag('page-num') ?? ''}, ${ownTag('page-num')}`;
  const nums = pageNum.split(/\s*[,;|/–-]\s*/).filter(Boolean);
  if (nums.length !== 2 || !nums.every((n) => /^\d+$/.test(n)) || Number(nums[1]) !== Number(nums[0]) + 1) return { kind: 'shape', why: `page-num "${pageNum}" is not two numbers in sequence` };
  const roles = bodies.map(sideRole);
  if (roles[0] !== 'original' || roles[1] !== 'translation') return { kind: 'shape', why: `sides read ${roles.join(' + ')}, not original then English` };
  // The original leaf must say what it is: without a <language> tag the leaf-role test falls back to counting English
  // words, and a Latin page scores 0.15–0.3 there, so it would pass for English in the census and the reader.
  const original = (tag('language') ?? '').split(/\s*[,;/]\s*|\s+and\s+/).filter((p) => p && !ENGLISH_PART.test(p));
  if (!original.length) return { kind: 'shape', why: `<language> "${tag('language') ?? ''}" names no original language` };
  const langOf = (i) => (i === 0 ? original.join(', ') : 'English');
  const headers = (tag('header') ?? '').split(/\s+[/|]\s+/);
  const leaf = (i) => {
    const lead = tags.map(([n, v]) => {
      if (n === 'columns') return `<columns>1</columns>`;
      if (n === 'page-num') return `<page-num>${nums[i]}</page-num>`;
      if (n === 'language') return `<language>${langOf(i)}</language>`;
      if (n === 'header') {
        // A two-part head ("A / B") is split as before. A one-part head on a frame whose right column has its own
        // tags is the left page's: it goes on the left leaf only.
        if (headers.length === 2 && ownTag('header') == null) return `<header>${headers[i]}</header>`;
        if (i === 1) return own.length ? null : `<header>${v}</header>`;
        return `<header>${headers.length === 2 ? headers[0] : v}</header>`;
      }
      return `<${n}>${v}</${n}>`;
    }).filter(Boolean);
    // A tag the right column carried and the frame did not open with goes on the right leaf too.
    if (i === 1 && ownTag('header') != null) lead.push(`<header>${ownTag('header')}</header>`);
    return `${lead.join('\n')}\n\n${bodies[i]}`;
  };
  return { kind: 'cut', left: leaf(0), right: leaf(1), roles };
}

/**
 * What one side of a Loeb frame is: 'original', 'translation' (English), 'unclear' or 'short'. Measured on the 20
 * unheld Loebs (2026-11-27), tags left out: English sides score ≥ 0.4 on englishFraction, Latin sides < 0.3 (Latin's
 * "in", "a", "is" put many at 0.15–0.3, so leafRole's 0.15 line called 281 Latin sides English). A Greek page carries
 * English footnotes and the word test counts only Latin-script words (Josephus II: 122 Greek sides read as English),
 * so a side whose letters are mostly Greek is the original whatever its notes say.
 */
function sideRole(body) {
  // Real tags only: a centred line is written ->text<-, and a bare /<[^>]*>/ ate whole English paragraphs from its <-.
  const text = body.replace(/<\/?[a-zA-Z][^<>]*>/g, ' ');
  if (text.replace(/\s+/g, ' ').trim().length < MIN_LEAF_BODY_CHARS) return 'short';
  const letters = text.match(/\p{L}/gu) || [];
  const greek = letters.filter((ch) => /[\u0370-\u03FF\u1F00-\u1FFF]/.test(ch)).length;
  if (greek / letters.length >= 0.3) return 'original';
  const f = englishFraction(text);
  if (f == null) return 'short';
  return f >= 0.4 ? 'translation' : f < 0.3 ? 'original' : 'unclear';
}

/** The cut a stage makes on a frame: at its <page-break/> (the default), or at its column-break (the Loeb cut). */
export const cutFrameText = (ocr, cutAt) => (cutAt === 'column-break' ? cutAtColumnBreak(ocr) : cutSpreadText(ocr));

/**
 * The leaves one frame becomes under a REVIEWED fold, with the text the spread's OCR gives each.
 * `fold`: a number (cut there) or null (keep the frame whole). `sideOrder`: ['left','right'] or ['right','left'].
 * `sides`: which leaf the text BEFORE the break is on, as checked against the leaf images (split-text-sides.mjs):
 * 'lr' (the left leaf, what the spread prompt asks for), 'rl' (the right leaf), or null (unsure: both read fresh).
 * The prompt's order is not to be trusted: on the #7605 gate book (Arabic script) frame 7 put the right page first.
 * `cutAt`: 'page-break' (the default) or 'column-break' (the Loeb cut, cutAtColumnBreak; split-book.mjs --cut-at-column-break).
 * Each leaf: { side, ocr: string|null, text_from: 'page-break'|'column-break'|'whole-frame'|null }. A null ocr means a fresh read.
 *  - A whole frame keeps all of its text (a pasted slip or plate across the fold is one page, whatever the OCR said).
 *  - A cut frame takes the two sides of a single <page-break/>; with none, or with several, both leaves are read fresh:
 *    a reviewed fold must not be paired with text cut somewhere else.
 */
export function leavesForFrame({ fold, ocr, sides = 'lr', cutAt = 'page-break' }, sideOrder = ['left', 'right']) {
  if (fold == null) {
    // A frame kept whole keeps its text as stored, whichever cut the run makes elsewhere.
    const t = cutSpreadText(ocr);
    const whole = t.kind === 'cut' ? [t.left, t.right].filter(Boolean).join('\n\n') : t.text ?? null;
    return [{ side: 'single', ocr: whole || null, text_from: whole ? 'whole-frame' : null }];
  }
  const t = cutFrameText(ocr, cutAt);
  const bySide = t.kind !== 'cut' || !sides ? {} : sides === 'rl' ? { right: t.left, left: t.right } : { left: t.left, right: t.right };
  return sideOrder.map((side) => {
    const ocrText = bySide[side] ?? null;
    return { side, ocr: ocrText, text_from: ocrText ? cutAt : null };
  });
}

/**
 * A frame kept WHOLE becomes one leaf with the frame's own text (leavesForFrame), so the English already made from that
 * text is still its English: the swap carries it over rather than paying for a read, which on a cover of English
 * description the printed-English guard refuses anyway (#7605 gate book, leaves 1 and 28). Only for a single leaf whose
 * OCR is exactly the frame's text (less the split tags), and only when the leaf has no English of its own.
 * Returns the translation to write, or null.
 */
export function carriedTranslation(leaf, frame) {
  if (leaf?.staged_split?.side !== 'single' && leaf?.split_side !== 'single') return null;
  if (leaf?.translation?.data || !frame?.translation?.data) return null;
  const [whole] = leavesForFrame({ fold: null, ocr: frame?.ocr?.data });
  if (!whole.ocr || whole.ocr !== leaf?.ocr?.data) return null;
  return { ...frame.translation, carried_from: { page_id: frame.id, reason: 'whole frame, same text', issue: 7605 } };
}

/**
 * The timestamps a leaf takes when the swap makes it live. The keyword and embedding deltas key on
 * translation.updated_at / ocr.updated_at and skipped the leaf while it sat below zero, so one of them must move
 * now: the English's when there is English (the stale sweep then sees English newer than the OCR under it, as it
 * is), else the OCR's — an English book's leaf has no English, and without this it never reached keyword search
 * (#7605: 6a1b91a0…, 6a1dc12b…, 6a1b7d89… returned nothing). Never both: OCR newer than English reads as stale.
 */
export function swapStamps(leaf, now) {
  if (typeof leaf?.translation?.data === 'string' && leaf.translation.data.trim()) return { 'translation.updated_at': now };
  if (typeof leaf?.ocr?.data === 'string' && leaf.ocr.data.trim()) return { 'ocr.updated_at': now };
  return {};
}

/**
 * The `translatable` test the swap passes to leafNeeds/swapRefusal, built from translate-core's own two rules (passed
 * in, as above): a leaf is judged as the page it will be (its swapped-in number), and a leaf the lanes never translate
 * (#5154: an English book, whose reading text is its transcription, or an English page) needs no English. Without
 * the second rule an English book's swap waited for English the lanes will never write (#7605, 6a1b91a0…).
 */
export function swapTranslatable({ book, isTranslatablePage, sameLanguageReason, facing = false }) {
  return (leaf) => {
    const page = { ...leaf, page_number: leafNumberOf(leaf) };
    const same = sameLanguageReason({ book, page });
    if (same) return { ok: false, reason: same };
    // A FACING EDITION (#1256; books.facing_translation, #8321): an original leaf's English is the printed English on
    // the leaf beside it, and an English leaf serves its own transcription (servesTranscriptionInsteadOfTranslation),
    // so neither waits for a stored English. Only when the caller says the book is one (split-swap.mjs: flagged, or
    // --facing-edition with the census passing on the staged leaves); a leaf too short to say still needs English.
    if (facing && leafRole(page.ocr?.data)) return { ok: false, reason: 'facing-edition' };
    return isTranslatablePage(page);
  };
}

/**
 * What a staged leaf still needs before the swap: 'ocr', 'translation', or null (ready).
 * `translatable(page)` is translate-core's isTranslatablePage, passed in so this module stays free of it.
 * A leaf whose OCR says there is nothing to translate (blank, a plate) is ready with its OCR alone.
 */
export function leafNeeds(leaf, translatable) {
  const hasOcr = typeof leaf?.ocr?.data === 'string' && leaf.ocr.data.trim().length > 0;
  if (!hasOcr && leaf?.ocr?.unreadable !== true) return 'ocr';
  const tr = translatable(leaf);
  if (!tr.ok) return null;
  const hasEnglish = typeof leaf?.translation?.data === 'string' && leaf.translation.data.trim().length > 0;
  return hasEnglish ? null : 'translation';
}

/**
 * Why a book's staged leaves may not be swapped in, or null.
 *  frames: the book's live pages now ({ id, page_number, ocr? }); leaves: its staged leaves.
 *  Refuses unless the staged run covers exactly the live pages, each frame's leaves are numbered without a gap,
 *  no frame's text changed since the stage, and every leaf has what leafNeeds() asks for.
 */
export function swapRefusal({ frames, leaves, translatable }) {
  if (!leaves.length) return 'no staged leaves';
  const runs = new Set(leaves.map((l) => l.staged_split?.run));
  if (runs.size !== 1) return `staged leaves from ${runs.size} runs: ${[...runs].join(', ')}`;
  const byFrame = new Map();
  for (const l of leaves) byFrame.set(l.staged_split.frame_id, [...(byFrame.get(l.staged_split.frame_id) || []), l]);
  const live = new Set(frames.map((f) => f.id));
  for (const id of byFrame.keys()) if (!live.has(id)) return `staged leaves name frame ${id}, which is not a live page now`;
  for (const f of frames) {
    if (!byFrame.has(f.id)) return `live page p.${f.page_number} (${f.id}) has no staged leaves`;
    if (byFrame.get(f.id)[0].staged_split.frame_ocr_hash !== frameOcrHash(f)) return `p.${f.page_number}: the spread's OCR changed since the stage`;
  }
  const nums = leaves.map(leafNumberOf).sort((a, b) => a - b);
  for (let i = 0; i < nums.length; i++) if (nums[i] !== i + 1) return `staged leaf numbers are not 1..${nums.length} (at ${i + 1}: ${nums[i]})`;
  // Leaves must follow their frames' order: frame k's leaves come before frame k+1's.
  const frameOrder = new Map([...frames].sort((a, b) => a.page_number - b.page_number).map((f, i) => [f.id, i]));
  const sorted = [...leaves].sort((a, b) => leafNumberOf(a) - leafNumberOf(b));
  for (let i = 1; i < sorted.length; i++) {
    if (frameOrder.get(sorted[i].staged_split.frame_id) < frameOrder.get(sorted[i - 1].staged_split.frame_id)) return `leaf ${i + 1} comes from an earlier frame than leaf ${i}`;
  }
  const missing = { ocr: [], translation: [] };
  for (const l of sorted) { const need = leafNeeds(l, translatable); if (need) missing[need].push(leafNumberOf(l)); }
  if (missing.ocr.length) return `${missing.ocr.length} leaf/leaves have no OCR: ${missing.ocr.slice(0, 12).join(', ')}`;
  if (missing.translation.length) return `${missing.translation.length} leaf/leaves have no English: ${missing.translation.slice(0, 12).join(', ')}`;
  return null;
}

/** Frame id → its leaves' ids in reading order: the archived spread's split_into (#5842). */
export function splitIntoByFrame(leaves) {
  const out = new Map();
  for (const l of [...leaves].sort((a, b) => leafNumberOf(a) - leafNumberOf(b))) {
    out.set(l.staged_split.frame_id, [...(out.get(l.staged_split.frame_id) || []), l.id]);
  }
  return out;
}

/**
 * Old page number → the id of the leaf a citation of it should now open: the first leaf of that frame.
 * For the shortlink redirects written at the swap (codes seen in analytics_events for this book).
 */
export function firstLeafByOldNumber(frames, leaves) {
  const into = splitIntoByFrame(leaves);
  return new Map(frames.map((f) => [f.page_number, into.get(f.id)?.[0] ?? null]));
}
