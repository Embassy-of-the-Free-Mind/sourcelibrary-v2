// PRIOR ART: scripts/maintenance/priority-v2.mjs — the v2 score (#7502) lived inside that report script; it is moved
// here unchanged so the report and the priority queue (scripts/lib/priority-queue.mjs, tier 2, #1600) share one copy
// of the weights. src/lib/processing-priority.ts (scoreBookPriority) — the v1 import-time scorer, TypeScript the
// scripts cannot import; its subject tiers and language weights are copied below so v1 and v2 agree where they overlap.
/**
 * Queue priority v2 (v2#7502, Derek 2026-10-27): one value-per-cost score for a book with work left. Pure, except that
 * the named shelves are read from priority-shelves.json at load.
 *
 *   value = 0.5 x demand + 0.5 x importance + first-translation bonus + completion bonus + shelf bonus
 *           (Derek 2026-10-27: demand and importance weigh the same, plus a bonus for first translations)
 *   demand      log-scaled human_read_count (#5048, PR #6809), 30 reading visits = 1 (an author's visits spill over to
 *               the author's other books at half weight)
 *   importance  subject tier (v1's tiers, widened), collection membership, language weight (v1's table)
 *   first-translation bonus  0.15 when the book's first-translation status says no English exists
 *   completion bonus         up to 0.2 for books whose remaining work is a small share of the whole
 *   shelf bonus scripts/lib/priority-shelves.json: authors and subjects Derek named (Steiner, Goethe, harmony, the
 *               esoteric shelves); one scan per work, none once the work is readable (ctx.shelfPick)
 *   x penalties  0.3 when another edition of the same work_id is already readable in English (only the best edition
 *                goes first); 0.6 for a poor scan (scan_quality.score < 50)
 *   / cost       sqrt(pages of work left / 50), floor 1: a 2,000-page book is not ruled out by forty pamphlets
 *                (books on a named shelf skip this: a shelf goes whole)
 *
 * Work left = pages still to read + (for a non-English edition) pages still to translate. Two callers, one shape:
 * priority-v2.mjs reads the stored page counters (workLeft); the priority queue reads translation_state's counters
 * (workFromCounts), the same denominators the queue's tiers use.
 */
import fs from 'node:fs';

// v1's tiers named 7 + 7 + 7 slugs; the library's own categories carry many more esoteric ones (2026-10-27 count of
// visible books: hermeticism 1,468, paracelsian 605, theosophy 568, ritual-magic 401, natural-magic 389, ...), which
// v1 scored as "no tier". The additions are those categories, sorted by the same rule v1 used.
export const TIER1 = new Set(['alchemy', 'hermetica', 'kabbalah', 'magic', 'natural-philosophy', 'renaissance-philosophy', 'rosicrucianism',
  'hermeticism', 'paracelsian', 'theosophy', 'anthroposophy', 'christian-theosophy', 'ritual-magic', 'natural-magic', 'jewish-kabbalah',
  'christian-cabala', 'spiritual-alchemy', 'occult-philosophy', 'prisca-theologia', 'theurgy', 'gnosticism', 'esoteric', 'esoterica',
  'occult', 'occultism', 'ars-notoria', 'initiation', 'lullism', 'florentine-platonism']);
export const TIER2 = new Set(['astrology', 'mysticism', 'secret-societies', 'demonology', 'classical-philosophy', 'sacred-texts', 'shwep',
  'christian-mysticism', 'divination', 'neoplatonism', 'pythagoreanism', 'freemasonry', 'sufism', 'daoism', 'witchcraft',
  'psychical-research', 'mystery-religions', 'graeco-arabic-transmission', 'cosmology', 'metaphysics']);
export const TIER3 = new Set(['herbalism', 'medicine', 'theology', 'literature', 'art-illustrated', 'music-harmony', 'leonardo-da-vinci',
  'astronomy', 'mathematics', 'botany', 'chemistry', 'music', 'music-theory', 'natural-history', 'philosophy', 'early-science',
  'history-of-medicine', 'islamic-science', 'islamic-sciences', 'encyclopedism']);
export const LANGUAGE = Object.freeze({ Latin: 20, Greek: 17, Hebrew: 17, Arabic: 16, Aramaic: 15, German: 14, French: 13, Italian: 12, Spanish: 11, Dutch: 10, Portuguese: 9, English: 2, Tibetan: 4, Syriac: 5, "Ge'ez": 5, Geez: 5, Georgian: 5, Javanese: 4, Avestan: 4, Armenian: 6, Sanskrit: 6, Pali: 6 });
/** First-translation statuses that say no English translation exists (first-translation-claims.md vocabulary). */
export const FT_NONE = new Set(['first_no_prior', 'confirmed_first_legacy', 'likely_first', 'first_modern', 'first_complete']);

export const SHELVES = JSON.parse(fs.readFileSync(new URL('./priority-shelves.json', import.meta.url), 'utf8'));
const shelfMatchers = SHELVES.shelves.map((s) => ({
  id: s.id,
  authorIds: new Set(s.author_ids || []),
  authorRe: s.author_pattern ? new RegExp(s.author_pattern, 'i') : null,
  cats: new Set(s.categories || []),
  cols: new Set(s.collections || []),
  bookIds: new Set(s.book_ids || []),
}));

/** The book fields the score reads (besides the page counters each caller brings). */
export const SCORE_PROJECTION = Object.freeze({
  id: 1, author: 1, author_id: 1, human_read_count: 1, categories: 1, collections: 1, collection_slugs: 1,
  first_translation_status: 1, is_first_translation: 1, work_id: 1, 'scan_quality.score': 1,
});

export function shelvesOf(b) {
  const cats = (b.categories || []).map((c) => String(c).toLowerCase());
  return shelfMatchers.filter((m) => m.authorIds.has(b.author_id)
    || (m.authorRe && m.authorRe.test(String(b.author || '')))
    || cats.some((c) => m.cats.has(c))
    || (b.collections || []).some((c) => m.cols.has(c))
    || m.bookIds.has(String(b.id ?? b._id ?? ''))).map((m) => m.id);
}

export const subjectOf = (raw = []) => {
  const cats = (raw || []).map((c) => String(c).toLowerCase());
  if (cats.some((c) => TIER1.has(c))) return 1;
  if (cats.some((c) => TIER2.has(c))) return 0.7;
  if (cats.some((c) => TIER3.has(c))) return 0.4;
  return cats.length ? 0.2 : 0.3;
};
export const languageOf = (lang) => {
  const first = String(lang || '').split(/[,;/&]| and /)[0].trim();
  const key = first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
  return (LANGUAGE[key] ?? 12) / 20;
};
export const isEnglish = (lang) => /^english\b/i.test(String(lang || '').trim());

/** Work left from the stored page counters (whole = pages_count - pages_blank; translatable = pages_translatable, else whole). */
export function workLeft(b) {
  const whole = Math.max(0, (b.pages_count || 0) - (b.pages_blank || 0));
  const ocrLeft = Math.max(0, whole - (b.pages_ocr || 0));
  const english = isEnglish(b.language);
  const translatable = b.pages_translatable ?? whole;
  const trLeft = english ? 0 : Math.max(0, translatable - (b.pages_translated || 0));
  const total = whole + (english ? 0 : translatable);
  return { whole, translatable, ocrLeft, trLeft, left: ocrLeft + trLeft, total, english };
}

/** Work left from the priority queue's counters (priority-queue.mjs bookCounts: translation_state, one denominator). */
export function workFromCounts(c) {
  const total = c.whole + (c.english ? 0 : c.translatable);
  return { whole: c.whole, translatable: c.translatable, ocrLeft: c.unread, trLeft: c.owed, left: c.unread + c.owed, total, english: c.english };
}

/** Readable in English: an English edition 90% read, or a translation at the ladder's 90% bar. */
export const isReadable = (w) => w.ocrLeft <= 0.1 * w.whole && (w.english || w.trLeft <= 0.1 * w.translatable);

/** The cross-book inputs: which works already have a readable edition, and each author's reader visits. */
export const emptyContext = () => ({ readableWork: new Map(), authorReads: new Map(), shelfPick: new Map() });
export function addToContext(ctx, b, w) {
  if (b.author_id && b.human_read_count) ctx.authorReads.set(b.author_id, (ctx.authorReads.get(b.author_id) || 0) + b.human_read_count);
  if (b.work_id && isReadable(w)) ctx.readableWork.set(b.work_id, String(b.id || b._id));
  // One scan per work carries a shelf (Derek 2026-12-04, "and avoid dupes"): among a work's unread shelf scans, the one
  // with the least work left, then the lower id. The others keep their ordinary score.
  if (b.work_id && !isReadable(w) && shelvesOf(b).length) {
    const id = String(b.id || b._id), cur = ctx.shelfPick?.get(b.work_id);
    if (ctx.shelfPick && (!cur || w.left < cur.left || (w.left === cur.left && id < cur.id))) ctx.shelfPick.set(b.work_id, { id, left: w.left });
  }
  return ctx;
}

/** { raw, parts }: raw is value per unit of cost, higher first. */
export function scoreBook(b, w, ctx = emptyContext()) {
  const { readableWork, authorReads } = ctx;
  // An author's readers spill over to the author's other books at half weight.
  const reads = Math.max(b.human_read_count || 0, 0.5 * (authorReads.get(b.author_id) || 0));
  const demand = Math.min(1, Math.log1p(reads) / Math.log1p(30));
  const id = String(b.id || b._id);
  // A shelf boosts one scan of a work, and none once the work is readable in English (Derek 2026-12-04, "and avoid
  // dupes"): a second copy would otherwise skip the size penalty and outrank first reads (measured 2026-12-04: 346 of
  // 859 shelf books owing work, 199K pages, were editions of a work already readable).
  const otherReadable = b.work_id && readableWork.has(b.work_id) && readableWork.get(b.work_id) !== id;
  const pick = b.work_id ? ctx.shelfPick?.get(b.work_id) : null;
  const shelfDup = otherReadable || (pick && pick.id !== id);
  const shelves = shelfDup ? [] : shelvesOf(b);
  const shelf = shelves.length ? SHELVES.bonus : 0;
  const subject = subjectOf(b.categories);
  const inCollection = (b.collections?.length || b.collection_slugs?.length) ? 1 : 0;
  const language = languageOf(b.language);
  const importance = 0.45 * subject + 0.3 * inCollection + 0.25 * language;
  const ft = !w.english && (FT_NONE.has(b.first_translation_status) || b.is_first_translation === true) ? 0.15 : 0;
  const done = w.total ? 1 - w.left / w.total : 0;
  const completion = 0.2 * done;
  let value = 0.5 * demand + 0.5 * importance + ft + completion + shelf;
  const dup = otherReadable ? 0.3 : 1;
  const poorScan = typeof b.scan_quality?.score === 'number' && b.scan_quality.score < 50 ? 0.6 : 1;
  value *= dup * poorScan;
  // A named shelf goes whole: its books skip the size penalty (Derek 2026-10-27 wanted Steiner and Goethe high; with
  // the penalty, the Divan's 1,095 pages put it behind ~2.1M pages of smaller books).
  const cost = shelf ? 1 : Math.sqrt(Math.max(1, w.left / 50));
  const raw = value / cost;
  return { raw, parts: { demand: +demand.toFixed(3), importance: +importance.toFixed(3), subject, inCollection, language: +language.toFixed(2), ft, completion: +completion.toFixed(3), shelves, shelfDup: !!shelfDup, dup, poorScan, cost: +cost.toFixed(2), left: w.left, ocrLeft: w.ocrLeft, trLeft: w.trLeft } };
}
