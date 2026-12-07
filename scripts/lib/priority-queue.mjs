// PRIOR ART: .claude/docs/pipeline-next-step.md "Queue rank: priority as data" — designed `scripts/lib/queue-rank.mjs`
// (tiers as predicates with a reason, top 50 on /admin/pipeline) and never built; this is that file under Derek's
// 2026-11-10/15 order instead of the translate-next-5467 order it proposed. scripts/batch/cli-ocr-lane.mjs
// byFinishFirst / isFinishBook — the finish lane's own sort (tier 1 only, share first); kept as the fallback order.
// FINISH_MIN_SHARE now lives here and FIRST_READ_HOLDS in hold-reasons.mjs, so this file imports no lane. scripts/lib/agy-pools.mjs FINISH FIRST — a reserve, not
// an order. pipeline-next-step.mjs — says WHAT a book needs next, not in which order. None is one ranked list.
/**
 * The priority queue (v3#461): one ranked list of the visible books that still owe a reader English, computed from
 * Derek's order, that the agy lanes take from and anyone can read.
 *
 * DEREK'S ORDER (v2#8482 2026-11-10, v3#380 2026-11-15, v3#383 2026-11-15, v3#406 2026-11-26):
 *   0 asked    — books a reader asked for (an OPEN translation request the reader-request lane can work: its own
 *                selector, judgeRequests over translation-request-eligibility.mjs), OCR and translation, oldest request
 *                first. Derek 2026-11-26: "First is actually completing translation requests from feedback".
 *                The requests that lane cannot work (refused, a person's, the Siku lane's) are not ranked: the report
 *                names each with its blocker (requestSummary).
 *   1 finish   — books already >= 80% translated (FINISH_MIN_SHARE) and not complete: their missing pages.
 *   2 first    — first reads of unread visible books, and translation of pages that have OCR but no English.
 *   3 re-read  — quality re-reads and re-translations of pages that already have text. Page cohorts, not books:
 *                no book is ranked here; the lanes that do it (latin-first, `stale`) yield to 1 and 2 by reserve.
 * Inside tier 1: processing_priority >= 90 first, then the fewest pages to complete, then the larger share in English,
 * then id: the most books finished per page spent.
 * Inside tier 2 (#1600, Derek's v2 score of 2026-10-27, v2#7502): the highest VALUE PER PAGE OF WORK first —
 * scripts/lib/priority-score.mjs, (0.5 demand + 0.5 importance + first-translation, completion and shelf bonuses) x
 * edition and scan penalties / sqrt(pages left / 50) — then the fewest pages to the readable bar, the larger share, id.
 * processing_priority >= 90 is NOT a lead key in tier 2: it is folded away, not kept. It is NOT an open request
 * (measured 2026-11-26: all 50 books at the head carried it, none had an open request; 1,231 visible books carry it,
 * 136 of them in tier 2, measured 2026-12-02). It is set by the acquisition scoring sum, commissioned collections and
 * topic harmony, and by board-reader-requests.mjs's `$max: 100`, which a request raises and nothing lowers once it is
 * answered. Each of those already has its place: an open request is tier 0, harmony is a named shelf, the acquisition
 * terms (subject, language, collection) are the score's importance. As a lead key it would put a flag nobody lowers
 * ahead of reader demand. Tier 1 keeps it (unchanged here).
 * LATIN FIRST inside tier 2 (#1684, Derek 2026-12-03 "I think we should now prioritize latin"): a LEAD book is the best
 * unread scan of a Latin work of 1400–1699 that no visible edition makes readable in English — (a) its `language` is
 * Latin (the EDITION's language, language-fields.md; first-listed language for a mixed tag), (b) its year (catalogYear:
 * `books.year`, else the first year in `published`) is 1400–1699, (c) no visible edition of its `work_id` is readable in
 * English (the score context's readableWork) and no edition of it is already in tier 0 or 1 (being asked for or
 * finished), (d) among the tier-2 books passing (a)–(c) with that `work_id`, it has the highest value per page of work,
 * then the fewest pages, then id. A Latin book with no year, or with no `work_id`, does NOT lead: its period or its
 * "one scan per work" cannot be checked from stored fields; it keeps the #1600 order.
 * ENGLISH ELSEWHERE (#1764, Derek 2026-12-03 "prioritize renaissance latin first translations"): (e) no scan of its
 * work has a COMPLETE English translation recorded in the first-translation attempts ledger (english-elsewhere.mjs,
 * read by the worker and passed in as `latinEvidence`, the way `requests` is). Such a work keeps its ordinary tier-2
 * place (reason `english-elsewhere`); a partial prior, "none found" and "never searched" all still lead, alike. This is
 * soft ordering, never a first-translation claim. Evidence not read (null): the lead is (a)–(d) and the report says so.
 * Two variants (latinLeadMode):
 *   strict    lead books first in tier 2, among themselves by value per page; everything else behind them as before.
 *   weighted  a lead book's value is multiplied by LATIN_LEAD_WEIGHT: ahead of most, with high-demand books of other
 *             languages still interleaved.
 *   off       the #1600 order.
 *
 * WHO IS IN IT. Visible books with pages (`visible && pages_count > 0`), stamped with translation_state, and either
 * unheld or held under a hold the agy lanes serve while it stays (FIRST_READ_HOLDS: "published as scans"). Every
 * other hold keeps a book out of the queue and out of every lane; those are listed by hold, with who owns the
 * release (heldSummary). English originals owe reads, never translation (translation-state.md english_original).
 *
 * The counters are translation_state's (page-counts.mjs, one denominator): `translatable` already leaves out blank,
 * plate, never-translated and health-blocked pages (#378), so "owed" here is what the reader is missing, not what a
 * lane could try.
 *
 * Pure. scripts/workers/priority-queue.mjs computes it and writes ops_reports; lanes read the ranks document through
 * queueRankOrder.
 */
import { FIRST_READ_HOLDS } from './hold-reasons.mjs';
import { scoreBook, workFromCounts, emptyContext, addToContext, SCORE_PROJECTION } from './priority-score.mjs';
import { catalogYear } from './catalogue-year.mjs';

/** A book at or over this share of its translatable pages translated is a FINISH book (tier 1; #8482). Read by
 * cli-ocr-lane.mjs isFinishBook too: one copy. */
export const FINISH_MIN_SHARE = 0.8;

export const QUEUE_VERSION = 1;
export const QUEUE_REPORT_ID = 'priority-queue:latest';
export const QUEUE_RANKS_ID = 'priority-queue:ranks';
export const QUEUE_TYPE = 'priority-queue';
/** A ranks document older than this is not used: the lane falls back to its own order and says so. */
export const QUEUE_MAX_AGE_H = 6;
/** The readable bar (translation-state.md: the only two bars are 90% and 100%). */
export const READABLE_BAR = 0.9;
export const REQUEST_PRIORITY = 90;

export const TIERS = Object.freeze([
  { tier: 0, key: 'asked', label: 'Asked for by a reader (OCR and translation)' },
  { tier: 1, key: 'finish', label: 'Finish books 80%+ in English' },
  { tier: 2, key: 'first', label: 'First reads and first translations' },
  { tier: 3, key: 'reread', label: 'Re-reads and re-translations' },
]);

/** The book projection the queue needs (stored fields only, no pages read), with the tier-2 score's fields. */
export const QUEUE_BOOK_PROJECTION = Object.freeze({
  ...SCORE_PROJECTION,
  _id: 0, id: 1, title: 1, language: 1, year: 1, published: 1, visible: 1, pages_count: 1, processing_priority: 1, translation_state: 1,
  'pipeline_auto.status': 1, 'pipeline_auto.held': 1, 'pipeline_auto.hold.reason': 1, 'pipeline_auto.hold.issue': 1, 'pipeline_auto.hold.release_when': 1,
});

/** The counters a book's place depends on, from translation_state; `adjust` takes back writes (for a past moment). */
export function bookCounts(book, adjust = null) {
  const s = book?.translation_state ?? {};
  const english = s.english_original === true;
  const translatable = Number(s.translatable) || 0, whole = Number(s.whole) || 0;
  const translated = Math.max(0, (Number(s.translated) || 0) - (adjust?.translated ?? 0));
  const ocr = Math.max(0, (Number(s.ocr) || 0) - (adjust?.ocr ?? 0));
  const owed = english ? 0 : Math.max(0, translatable - translated);
  const unread = Math.max(0, whole - ocr);
  const share = translatable > 0 ? Math.min(1, translated / translatable) : 0;
  // Page operations to the readable bar: reads to 90% coverage, translations to 90% of translatable.
  const toReadable = Math.max(0, Math.ceil(READABLE_BAR * whole) - ocr) + (english ? 0 : Math.max(0, Math.ceil(READABLE_BAR * translatable) - translated));
  // A book the window's own translations completed was not complete at the window's start.
  const rung = s.rung === 'complete' && (adjust?.translated ?? 0) > 0 && owed > 0 ? 'translating' : s.rung ?? null;
  return { english, translatable, translated, whole, ocr, owed, unread, share, toReadable, rung };
}

/** Does a hold keep this book out of the queue? Null when it is unheld or held under a hold the lanes serve. */
export function blockingHold(book, served = FIRST_READ_HOLDS) {
  const h = book?.pipeline_auto?.hold;
  if (!h && book?.pipeline_auto?.status !== 'held' && book?.pipeline_auto?.held !== true) return null;
  const reason = h?.reason ?? 'held-without-marker';
  return served.includes(reason) ? null : reason;
}

/**
 * A book's place: { tier, key, sort, reason, ...counts }, { held: reason } for a book a hold keeps out, or null for a
 * book that owes a reader nothing (or is not a visible text).
 */
export function placeBook(book, { adjust = null, served = FIRST_READ_HOLDS, requests = null, ctx = null } = {}) {
  if (!book?.visible || !(book.pages_count > 0)) return null;
  const c = bookCounts(book, adjust);
  // Tier 0: a reader is waiting on this book. Its hold does not keep it out: the reader-request lane serves the asked
  // pages under the holds it overrides, and the verdict that put it here already judged that hold.
  const req = requests?.get?.(book.id);
  if (req) {
    const h = Math.floor(req.oldest_hours ?? 0);
    return { tier: 0, key: 'asked', asked: true, sort: -(req.oldest_hours ?? 0), ...c, requests: req.count,
      reason: `asked for: ${req.count} open request${req.count === 1 ? '' : 's'} (p${req.pages.join(', p')}), oldest ${h} h${book.pipeline_auto?.hold?.reason ? `; held (${book.pipeline_auto.hold.reason}), the asked pages only` : ''}` };
  }
  if (!c.rung || c.rung === 'no_pages') return null;
  if (c.owed === 0 && c.unread === 0) return null;
  const held = blockingHold(book, served);
  if (held) return { held, ...c };
  const asked = (book.processing_priority ?? 0) >= REQUEST_PRIORITY;
  const pct = `${Math.floor(100 * c.share)}%`;
  const unreadNote = c.unread ? `, ${c.unread} not yet read` : '';
  if (!c.english && c.share >= FINISH_MIN_SHARE && c.rung !== 'complete' && c.owed > 0) {
    return { tier: 1, key: 'finish', asked, sort: c.owed, ...c,
      reason: `${asked ? 'priority 90+; ' : ''}finish: ${pct} of ${c.translatable} pages in English, ${c.owed} to go${unreadNote}` };
  }
  const what = c.ocr === 0 ? `no text yet, ${c.unread} pages to read` : c.english ? `English original, ${c.unread} pages to read`
    : `${pct} in English, ${c.toReadable} page steps to readable${unreadNote}`;
  const { raw, parts } = scoreBook(book, workFromCounts(c), ctx ?? emptyContext());
  const value = Math.round(1e4 * raw) / 1e4;
  const why = [parts.demand > 0 && `demand ${parts.demand}`, `importance ${parts.importance}`, parts.ft && 'first translation',
    parts.shelves.length && `shelf ${parts.shelves.join('+')}`, parts.dup < 1 && 'English edition exists', parts.poorScan < 1 && 'poor scan'].filter(Boolean).join(', ');
  return { tier: 2, key: 'first', asked, value, sort: c.toReadable || c.owed + c.unread, ...c,
    reason: `value ${value.toFixed(3)} per page of work (${why}); ${asked ? 'priority 90+ (not a lead key in tier 2); ' : ''}${book.pipeline_auto?.hold?.reason ? `held as scans (${book.pipeline_auto.hold.reason}, lanes read it); ` : ''}first: ${what}` };
}

/** Does processing_priority >= 90 lead inside this tier? Tier 1 only (tier 2 folds it away, #1600; tier 0 has none). */
const leads = (r) => r.tier === 1 && r.asked;
/** Strict Latin first: a lead book goes ahead of every other tier-2 book (#1684). */
const latinLeads = (r) => r.tier === 2 && r.lead === 'strict';
/** The value a tier-2 row is ranked by: its value, times LATIN_LEAD_WEIGHT for a weighted lead (#1684). */
const rankValue = (r) => r.rank_value ?? r.value ?? 0;
/**
 * Queue order: tier; then tier 0 oldest request, tier 1 priority 90+ and fewest pages, tier 2 Latin-first lead books
 * (strict variant, #1684), then highest value per page of work (#1600; times the lead weight in the weighted variant)
 * and fewest pages; then the larger share, id.
 */
export const byQueue = (a, b) => a.tier - b.tier || (leads(b) ? 1 : 0) - (leads(a) ? 1 : 0)
  || (latinLeads(b) ? 1 : 0) - (latinLeads(a) ? 1 : 0) || rankValue(b) - rankValue(a)
  || a.sort - b.sort || b.share - a.share || String(a.id).localeCompare(String(b.id));

/** Latin first (#1684): the period, the weighted variant's multiplier, and the variants. */
export const LATIN_FIRST_YEARS = Object.freeze({ from: 1400, to: 1699 });
/** x2: measured 2026-12-03 (#1684 dry run, x1.25–x4): 755 of tier 2's first 1,000 lead, 878 reader visits kept of 1,029,
 * the 1,000th non-Latin first read waits 8.6 days; at x3 and over the head is lead books only (293 visits). */
export const LATIN_LEAD_WEIGHT = 2;
export const LATIN_LEAD_MODES = Object.freeze(['strict', 'weighted', 'off']);
/** The variant the scheduled queue runs (#1684): weighted, because strict would hold every other language's first read
 * ~113 days at the 7-day pace (dry run 2026-12-03), over the 90-day line Derek's brief set. One word to change. */
export const LATIN_LEAD_DEFAULT = 'weighted';

/** The edition's language is Latin: the first-listed language of `language` (language-fields.md; "Latin; Greek" yes). */
export const isLatinEdition = (lang) => String(lang || '').split(/[,;/&]| and /)[0].trim().toLowerCase() === 'latin';

/**
 * Why a book can or cannot lead on its own fields, before the per-work pick: 'eligible', or the first condition it
 * fails — 'not-latin', 'no-year', 'out-of-period', 'no-work-id', 'english-readable' (a visible edition of its work is
 * readable in English). The ledger's 'english-elsewhere' (#1764) is checked in markLatinLeads, where the evidence is.
 */
export function latinLeadEligibility(book, ctx) {
  if (!isLatinEdition(book?.language)) return 'not-latin';
  const y = catalogYear(book);
  if (y == null) return 'no-year';
  if (y < LATIN_FIRST_YEARS.from || y > LATIN_FIRST_YEARS.to) return 'out-of-period';
  if (!book.work_id) return 'no-work-id';
  if (ctx?.readableWork?.has(book.work_id)) return 'english-readable';
  return 'eligible';
}

/**
 * Mark the Latin-first lead books among placed rows (in place). `rows`: [{ row, book }] for every ranked book. One lead
 * per work_id: the eligible tier-2 row with the highest value, then fewest pages (sort), then id; none when an edition of
 * the work is in tier 0 or 1, or when the ledger records a complete English translation of any scan of it (`evidence`:
 * { read: true, searched: Set of ids with any ledger row, elsewhere: Map id -> prior }, from readEnglishElsewhere; null
 * when not read). Returns the counts the report prints.
 */
export function markLatinLeads(rows, ctx, mode = LATIN_LEAD_DEFAULT, weight = LATIN_LEAD_WEIGHT, evidence = null) {
  const counts = { mode, ...(mode === 'weighted' && { weight }), lead_books: 0, lead_pages: 0, latin_tier2: 0, by_reason: {} };
  if (mode === 'off') return counts;
  if (!LATIN_LEAD_MODES.includes(mode)) throw new Error(`latin lead mode ${mode}: want ${LATIN_LEAD_MODES.join('|')}`);
  const busyWorks = new Set(rows.filter(({ row, book }) => row.tier < 2 && book.work_id).map(({ book }) => book.work_id));
  // A work is English elsewhere when the ledger records a complete English translation of any of its scans (#1764).
  const elsewhereWorks = new Map();
  if (evidence?.read) for (const { book } of rows) {
    const p = book.work_id && evidence.elsewhere?.get?.(book.id);
    if (p && !elsewhereWorks.has(book.work_id)) elsewhereWorks.set(book.work_id, p);
  }
  const best = new Map();
  const why = (k) => { counts.by_reason[k] = (counts.by_reason[k] ?? 0) + 1; };
  const better = (a, b) => (b.value ?? 0) - (a.value ?? 0) || a.sort - b.sort || String(a.id).localeCompare(String(b.id));
  const eligible = [];
  for (const e of rows) {
    if (e.row.tier !== 2 || !isLatinEdition(e.book.language)) continue;
    counts.latin_tier2++;
    let r = latinLeadEligibility(e.book, ctx);
    if (r === 'eligible' && busyWorks.has(e.book.work_id)) r = 'work-in-tier-0-or-1';
    if (r === 'eligible' && elsewhereWorks.has(e.book.work_id)) {
      r = 'english-elsewhere';
      const p = elsewhereWorks.get(e.book.work_id);
      e.row.english_elsewhere = p;
      e.row.reason = `no Latin-first lead: a complete English translation is recorded elsewhere (${[p.translator, p.pub_year].filter(Boolean).join(', ') || 'untitled prior'}; #1764); ${e.row.reason}`;
    }
    if (r !== 'eligible') { why(r); continue; }
    eligible.push(e);
    const cur = best.get(e.book.work_id);
    if (!cur || better(e.row, cur.row) < 0) best.set(e.book.work_id, e);
  }
  for (const e of eligible) {
    if (best.get(e.book.work_id) !== e) {
      why('another-scan-leads');
      e.row.reason = `another scan of this Latin work leads (Latin first, #1684); ${e.row.reason}`;
      continue;
    }
    counts.lead_books++; counts.lead_pages += e.row.owed + e.row.unread;
    e.row.lead = mode;
    if (mode === 'weighted') e.row.rank_value = Math.round(1e4 * (e.row.value ?? 0) * weight) / 1e4;
    e.row.reason = `Latin first${mode === 'weighted' ? ` (x${weight})` : ''}: best unread scan of a Latin work of ${LATIN_FIRST_YEARS.from}–${LATIN_FIRST_YEARS.to} not readable in English${!evidence?.read ? '' : evidence.searched?.has?.(e.book.id) ? ', searched: no complete English recorded elsewhere' : ', never searched for an English translation'}; ${e.row.reason}`;
    if (evidence?.read && evidence.searched?.has?.(e.book.id)) counts.lead_books_with_ledger_rows = (counts.lead_books_with_ledger_rows ?? 0) + 1;
  }
  // Say whether the ledger was read, and how many lead books it had any row for: an empty read must not look like
  // "every lead is a first translation" (#1764).
  counts.english_elsewhere_evidence = evidence?.read
    ? { read: true, lead_books_with_ledger_rows: counts.lead_books_with_ledger_rows ?? 0, lead_books_without_rows: counts.lead_books - (counts.lead_books_with_ledger_rows ?? 0), works_with_complete_prior: elsewhereWorks.size }
    : { read: false, note: 'attempts ledger not read: no lead was checked for a complete English translation elsewhere' };
  delete counts.lead_books_with_ledger_rows;
  return counts;
}

/**
 * The score's cross-book context from the books the queue reads: which works already have an edition readable in
 * English, and each author's reader visits. Visible books only: a hidden readable edition puts no English in front
 * of a reader, so it does not make a visible edition a second copy (priority-v2.mjs, a report, counts hidden too).
 */
export function queueScoreContext(books) {
  const ctx = emptyContext();
  for (const b of books) {
    if (!b?.visible || !(b.pages_count > 0)) continue;
    addToContext(ctx, b, workFromCounts(bookCounts(b)));
  }
  return ctx;
}

/** Who releases a hold, from its release_when (pipeline-hold.mjs RELEASE_WHEN_KINDS). `derek` marks a decision he owns. */
export function holdOwner(rw) {
  if (!rw?.kind) return { owner: 'no release condition', derek: false };
  if (rw.kind === 'decision') return { owner: `Derek (decision: ${rw.ref})`, derek: true };
  if (rw.kind === 'issue') return { owner: `#${rw.ref} closing`, derek: false };
  if (rw.kind === 'test') return { owner: `a passing check: ${rw.ref}`, derek: false };
  if (rw.kind === 'date') return { owner: `the date ${rw.ref}`, derek: false };
  return { owner: String(rw.kind), derek: false };
}

/**
 * Build the queue from book documents. Returns { ranked, held, tiers } where `ranked` is every queued book in order
 * (each with rank), `held` the blocking holds by reason (books, owed, unread, owner), `tiers` per-tier totals, `latin`
 * the Latin-first counts (markLatinLeads; `latinLead` picks the variant, `latinEvidence` the ledger's English-elsewhere
 * evidence, #1764, null when not read).
 */
export function buildQueue(books, { adjustFor = null, served = FIRST_READ_HOLDS, requests = null, ctx = queueScoreContext(books), latinLead = LATIN_LEAD_DEFAULT, latinWeight = LATIN_LEAD_WEIGHT, latinEvidence = null } = {}) {
  const ranked = [], heldBy = new Map(), pairs = [];
  for (const b of books) {
    const p = placeBook(b, { adjust: adjustFor?.get?.(b.id) ?? null, served, requests, ctx });
    if (!p) continue;
    if (p.held) {
      const r = heldBy.get(p.held) ?? { reason: p.held, books: 0, owed: 0, unread: 0, issue: b.pipeline_auto?.hold?.issue ?? null, release_when: b.pipeline_auto?.hold?.release_when ?? null };
      r.books++; r.owed += p.owed; r.unread += p.unread;
      heldBy.set(p.held, r);
      continue;
    }
    const row = { id: b.id, title: b.title ?? null, language: b.language ?? null, ...p };
    ranked.push(row);
    pairs.push({ row, book: b });
  }
  const latin = markLatinLeads(pairs, ctx, latinLead, latinWeight, latinEvidence);
  ranked.sort(byQueue);
  ranked.forEach((r, i) => { r.rank = i + 1; });
  const tiers = TIERS.filter((t) => t.tier < 3).map((t) => {
    const rows = ranked.filter((r) => r.tier === t.tier);
    return { ...t, books: rows.length, owed: rows.reduce((s, r) => s + r.owed, 0), unread: rows.reduce((s, r) => s + r.unread, 0) };
  });
  const held = [...heldBy.values()].map((h) => ({ ...h, ...holdOwner(h.release_when) })).sort((a, b) => b.books - a.books);
  return { ranked, held, tiers, latin };
}

/**
 * The open reader requests, from the reader-request lane's judged rows (judgeRequests: { row, at, book, page, verdict }).
 * Returns { books, summary }: `books` a Map book id -> { count, oldest_hours, pages } of the requests that lane can
 * work (`auto`), the tier-0 books; `summary` { open, oldest_wait_hours, workable, answered, blocked } where `answered`
 * counts pages with English the lane's next run mails, and `blocked` lists every other request with its blocker,
 * oldest first.
 */
export function requestSummary(reqs, { now = Date.now() } = {}) {
  const books = new Map(), blocked = [];
  let answered = 0, oldest = null;
  const hoursOf = (r) => (r.at ? Math.max(0, (now - new Date(r.at).getTime()) / 3600e3) : 0);
  for (const r of reqs) {
    const h = hoursOf(r);
    const v = r.verdict?.verdict;
    if (v === 'done') { answered++; continue; }
    oldest = Math.max(oldest ?? 0, h);
    if (v === 'auto' && r.book?.id) {
      const e = books.get(r.book.id) ?? { count: 0, oldest_hours: 0, pages: [] };
      e.count++; e.oldest_hours = Math.max(e.oldest_hours, h);
      if (r.page?.page_number != null && !e.pages.includes(r.page.page_number)) e.pages.push(r.page.page_number);
      books.set(r.book.id, e);
      continue;
    }
    blocked.push({ feedback_id: String(r.row?._id ?? ''), book_id: r.book?.id ?? null, title: r.book?.title ? String(r.book.title).slice(0, 80) : null,
      page: r.page?.page_number ?? null, hours: Math.floor(h), verdict: v ?? null, blocker: r.verdict?.reason ?? null });
  }
  blocked.sort((a, b) => b.hours - a.hours);
  for (const e of books.values()) e.pages.sort((a, b) => a - b);
  return { books, summary: { open: reqs.length, oldest_wait_hours: oldest == null ? null : Math.floor(oldest), workable: [...books.values()].reduce((s, e) => s + e.count, 0), answered, blocked } };
}

/** Page writes are counted by the agy lanes only: the pools the queue spends. */
export const AGY_OCR_LANE = 'agy-flash-ocr';
export const AGY_TRANSLATE_LANE = 'agy-flash-translate';
const REREAD_PIPELINE = /reread|correct/i;
const RETRANSLATE_CALL = /retranslat|stale/i;

/**
 * What one stored page write was, for the share: { stage: 'ocr'|'translation', kind: 'first'|'again' } or null when no
 * agy lane wrote it. `again` = a re-read (ocr.pipeline names a re-read or correction lane) or a re-translation (the
 * read call or job names the stale/re-translate lane): tier 3 whatever the book.
 */
export function classifyWrite(stage, page) {
  if (stage === 'ocr') {
    if (page?.ocr?.lane !== AGY_OCR_LANE) return null;
    return { stage, kind: REREAD_PIPELINE.test(page.ocr.pipeline ?? '') ? 'again' : 'first' };
  }
  if (page?.translation?.lane !== AGY_TRANSLATE_LANE) return null;
  const run = page.translation.engine?.run ?? {};
  return { stage, kind: RETRANSLATE_CALL.test(`${run.read_call ?? ''} ${run.job_id ?? ''}`) ? 'again' : 'first' };
}

/**
 * Share of agy page writes per priority. `writes`: [{ book_id, stage, kind }]; `placeOf(book_id)`: the book's place
 * at the start of the window (placeBook with the window's first writes taken back), or null. Buckets: finish, first,
 * reread (any `again` write), held (a hold keeps the book out), other (hidden, complete, or not in the queue).
 */
export function shareByPriority(writes, placeOf) {
  const out = {};
  const add = (bucket, stage) => {
    out[bucket] ??= { ocr: 0, translation: 0, total: 0 };
    out[bucket][stage]++; out[bucket].total++;
  };
  for (const w of writes) {
    if (w.kind === 'again') { add('reread', w.stage); continue; }
    const p = placeOf(w.book_id);
    add(p?.held ? 'held' : p?.key ?? 'other', w.stage);
  }
  const total = Object.values(out).reduce((s, r) => s + r.total, 0);
  for (const r of Object.values(out)) r.share = total ? r.total / total : 0;
  return { total, buckets: out };
}

/** Days to clear `owed` at `perDay`, or null when nothing was done. */
export const daysToClear = (owed, perDay) => (perDay > 0 ? owed / perDay : null);

/**
 * A lane's comparator from the ranks document: queued books by rank, then books the queue does not rank in `fallback`
 * order. Returns { order, note }: order null (and a note saying why) when the document is missing, stale or of another
 * version, so the lane keeps its own order and its log says so.
 */
export function queueRankOrder(doc, fallback, { now = Date.now(), maxAgeH = QUEUE_MAX_AGE_H } = {}) {
  if (!doc?.ids?.length) return { order: null, note: 'priority queue: no ranks document; own order' };
  if (doc.version !== QUEUE_VERSION) return { order: null, note: `priority queue: ranks version ${doc.version}, want ${QUEUE_VERSION}; own order` };
  const age = (now - Date.parse(doc.generated_at)) / 3600e3;
  if (!(age <= maxAgeH)) return { order: null, note: `priority queue: ranks ${Number.isFinite(age) ? `${age.toFixed(1)} h` : 'of unknown age'} old (max ${maxAgeH} h); own order` };
  const rank = new Map(doc.ids.map((id, i) => [id, i]));
  const order = (a, b) => {
    const ra = rank.get(a.id), rb = rank.get(b.id);
    if (ra != null && rb != null) return ra - rb;
    if (ra != null) return -1;
    if (rb != null) return 1;
    return fallback(a, b);
  };
  return { order, rank, note: `priority queue: ranks of ${doc.generated_at} (${age.toFixed(1)} h old, ${doc.ids.length} books)` };
}

/** The ranks document from ops_reports (or null). Lanes pass it to queueRankOrder. */
export async function readQueueRanks(db) {
  return db.collection('ops_reports').findOne({ _id: QUEUE_RANKS_ID }, { projection: { ids: 1, version: 1, generated_at: 1 } });
}
