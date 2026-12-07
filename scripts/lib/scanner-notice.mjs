/**
 * Is this page a scanner's notice rather than a page of the book? (v3#492)
 *
 * PRIOR ART: scripts/maintenance/backfill-digitizer-pages.mjs and isDigitizerPage() in scripts/batch/collect-batch-results.mjs —
 * both trust the model's <page-type> tag and match one English phrase anywhere in the text, so a preface quoting Google would
 * be hidden and the German, French, Italian, Spanish, Portuguese and Dutch notices are missed. DIGITIZER_RE in
 * scripts/lib/cover-write.mjs — scoped to choosing a cover, where a false hit only costs a candidate; `funding from` alone
 * matches a real acknowledgement. This module answers the stricter question: may this page be taken out of a reader's book?
 *
 * The answer comes from the page's own transcribed words, never from what a model said about the page: <meta>, <warning>,
 * <image-desc> and <vocab> are removed first. A signature needs the notice's fixed wording AND a second fixed part of the
 * same notice, or a body with almost nothing else on it. "Digitized by Google", the watermark on every leaf of a Google scan,
 * is not a notice.
 */

import { isHeld } from './pipeline-hold.mjs';
import { recountBook } from './page-counts.mjs';
import { recordSweepAction } from './sweep-log.mjs';

/** Blocks that describe the page instead of transcribing it. */
const DESCRIBING_BLOCK = /<(meta|metadata|warning|image-desc|vocab|detected-images|scan-quality|language|script|page-type|page-num|columns|split-position)\b[^>]*>[\s\S]*?<\/\1>/gi;

/** A body longer than this is more than a notice (Google's longest, French, runs to about 4,700 characters). */
export const MAX_NOTICE_BODY = 6000;
/** What may remain on an Internet Archive or Cornell sheet once its own wording is taken away. */
export const MAX_SHEET_RESIDUE = 120;
/**
 * What may remain beside a sheet whose wording names nothing variable (Google's short form and headings, the Microsoft sheet
 * once its library is taken away): a stray rule or language label. A short title page runs past this (v3#1203).
 */
export const MAX_FIXED_RESIDUE = 40;

/** The transcribed words of a page, lower-cased and folded, with markup and description removed. */
export function noticeBody(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(DESCRIBING_BLOCK, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/->|<-/g, ' ')
    .replace(/[#*_`|]/g, ' ')
    .replace(/[‘’ʼ]/g, "'")
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Google's notice: the opening sentence and the heading of its usage rules, in each language Google prints it.
 * Text is folded by noticeBody first, so a Russian short i reads as a plain one. Russian scans commonly misread the printed
 * letter for "p" as the letter for "i" in this notice, so both are accepted in those words and nowhere else.
 */
const GOOGLE_NOTICES = Object.freeze([
  { lang: 'en', opening: /this is a digital copy of a book that was preserved for generations on library shelves/, rules: /usage guidelines/ },
  { lang: 'de', opening: /dies ist ein digitales exemplar eines buches, das seit generationen in den regalen der bibliotheken aufbewahrt wurde/, rules: /nutzungsrichtlinien/ },
  { lang: 'fr', opening: /ceci est une copie numerique d'un ouvrage conserve depuis des generations dans les rayonnages d'une bibliotheque/, rules: /consignes d'utilisation/ },
  { lang: 'it', opening: /si tratta della copia digitale di un libro che per generazioni e stato conservat[ao] negli scaffali di una biblioteca/, rules: /linee guida/ },
  { lang: 'es', opening: /esta es una copia digital de un libro que, durante generaciones, se ha conservado en las estanterias de una biblioteca/, rules: /normas de uso/ },
  { lang: 'pt', opening: /esta e uma copia digital de um livro que foi preservado por geracoes em prateleiras de bibliotecas/, rules: /diretrizes de uso/ },
  { lang: 'nl', opening: /dit is een digitale kopie van een boek dat al generaties lang op bibliotheekplanken heeft gestaan/, rules: /richtlijnen voor gebruik/ },
  { lang: 'da', opening: /dette er en digital kopi af en bog, der har været bevaret i generationer pa bibliotekshylder/, rules: /retningslinjer for (?:brug|anvendelse)/ },
  { lang: 'ru', opening: /это цифровая ко[пи]+ия книги, хранящеися для [пи]отомков на библиотечных [пи]олках/, rules: /[пи]равила ис[пи]ользования/ },
]);

/** Google's one-paragraph notice, printed instead of the full page on some scans. It names its own address. */
const GOOGLE_SHORT = /this is a reproduction of a library book that was digitized by google as part of an ongoing effort to preserve the information in books and make it universally accessible\.?/;

/**
 * The same notice reduced to its two headings, as some transcriptions give it (v3#1203). Only the headings and Google's
 * address may be on the page.
 */
const GOOGLE_HEADINGS = [/usage guidelines/, /about google book search/];
const GOOGLE_URL = /(?:https?:\/\/)?books\.google\.\S*/g;

/** JSTOR's sheet before each Early Journal Content article (v3#1203). Its full wording runs to about 1,200 characters. */
const JSTOR_OPENING = /early journal content on jstor,? free to anyone in the world/;
const JSTOR_SECOND = /this article is one of nearly 500,000 scholarly works digitized and made freely available/;
export const MAX_JSTOR_SHEET = 1800;

/** The Internet Archive's sheet for books Microsoft paid to scan, 2006 to 2008 (v3#1203). "Digitized by Microsoft" alone is a watermark. */
const MS_CREDIT = /digitized for microsoft corporation by the internet archive in (?:19|20)\d\d\.?/;
const MS_TERMS = /may be used for non-commercial, personal, research,? or educational purposes,? or any fair use\.? may not be indexed in a commercial service\.?/;

const IA_CREDIT = /digitized by the internet archive in (?:19|20)\d\d/;
const IA_FUNDING = /with funding from/;
const ARCHIVE_URL = /(?:https?:\/\/)?(?:www\.)?archive\.org\/details\/\S*/g;
const CORNELL_SHEET = /the original of this book is in the cornell university library\.? there are no known copyright restrictions in the united states on the use of the text\.?/;

/**
 * The notice a page's text is, or null.
 * @returns {{ kind: 'google'|'internet-archive'|'cornell'|'jstor', lang?: string } | null}
 */
export function matchScannerNotice(text) {
  const body = noticeBody(text);
  if (!body || body.length > MAX_NOTICE_BODY) return null;

  for (const n of GOOGLE_NOTICES) {
    if (n.opening.test(body) && (n.rules.test(body) || body.includes('books.google'))) return { kind: 'google', lang: n.lang };
  }
  // The sentence is fixed and long, so with nothing else on the page it is the notice even when the link was not read.
  if (GOOGLE_SHORT.test(body)) {
    const residue = body.replace(GOOGLE_SHORT, ' ').replace(GOOGLE_URL, ' ').replace(/google books/g, ' ').replace(/-{2,}/g, ' ').replace(/\s+/g, ' ').trim();
    if (residue.length <= MAX_FIXED_RESIDUE) return { kind: 'google', lang: 'en-short' };
  }
  if (GOOGLE_HEADINGS.every((re) => re.test(body))) {
    const residue = GOOGLE_HEADINGS.reduce((b, re) => b.replace(re, ' '), body).replace(GOOGLE_URL, ' ').replace(/\s+/g, ' ').trim();
    if (residue.length <= MAX_FIXED_RESIDUE) return { kind: 'google', lang: 'en-headings' };
  }

  if (JSTOR_OPENING.test(body) && JSTOR_SECOND.test(body) && body.length <= MAX_JSTOR_SHEET) return { kind: 'jstor' };

  if (MS_CREDIT.test(body) && MS_TERMS.test(body)) {
    // "From <library>." names the copy scanned, which is the sheet's own wording.
    const residue = body.replace(MS_CREDIT, ' ').replace(MS_TERMS, ' ').replace(/\bfrom [^.]{1,80}\./, ' ').replace(/\s+/g, ' ').trim();
    if (residue.length <= MAX_FIXED_RESIDUE) return { kind: 'internet-archive', lang: 'microsoft' };
    return null;
  }

  if (IA_CREDIT.test(body) && (IA_FUNDING.test(body) || body.search(ARCHIVE_URL) !== -1)) {
    // Everything after "with funding from" up to the link names the sponsor, which is the sheet's own wording.
    const residue = body
      .replace(/with funding from .*?(?=(?:https?:\/\/)?(?:www\.)?archive\.org\/details\/|$)/, ' ')
      .replace(IA_CREDIT, ' ')
      .replace(ARCHIVE_URL, ' ')
      .replace(/\s+/g, ' ').trim();
    if (residue.length <= MAX_SHEET_RESIDUE) return { kind: 'internet-archive' };
    return null;
  }

  if (CORNELL_SHEET.test(body)) {
    const residue = body.replace(CORNELL_SHEET, ' ').replace(ARCHIVE_URL, ' ').replace(/cornell university library/g, ' ').replace(/\s+/g, ' ').trim();
    if (residue.length <= MAX_SHEET_RESIDUE) return { kind: 'cornell' };
  }
  return null;
}

/** The sweep_log name of the check, and the provenance method on every page it marks. */
export const SCANNER_SWEEP = 'scanner-notice-check-492';
export const SCANNER_METHOD = 'scanner-notice-signature';
export const SCANNER_EVENT = 'scanner_notice_marked';
/** How many rows at each end of a book are looked at. */
export const EDGE_ROWS = 5;
/** A page with more stored text than this is not a notice, and its text is not fetched. */
const MAX_STORED_TEXT = 7000;
/** Server-side net: a page without one of these words cannot match, so its text never crosses the wire. */
const TEXT_NET = 'google|internet archive|original of this book|jstor';
const STEP_CONFIG_ID = 'scanner_notice_step';
const STEP_MAX_BOOKS = 3000;
const STEP_MAX_LOOKBACK_MS = 72 * 3600_000;

const edgeStages = (bookId, dir) => {
  const text = { $cond: [{ $eq: [{ $type: '$ocr.data' }, 'string'] }, '$ocr.data', ''] };
  return [
    { $match: { book_id: bookId, page_number: { $gte: 0 } } },
    { $sort: { page_number: dir } },
    { $limit: EDGE_ROWS },
    { $project: {
      _id: 0, id: 1, page_number: 1, page_type: 1, hidden: 1, ocr_at: '$ocr.updated_at',
      // strlen-safe: text is the $cond above, which yields a string or ''
      provenance: '$field_provenance.page_type', len: { $strLenCP: text },
      text: { $cond: [
        { $and: [{ $lte: [{ $strLenCP: text }, MAX_STORED_TEXT] }, { $regexMatch: { input: text, regex: TEXT_NET, options: 'i' } }] },
        text, null,
      ] },
    } },
  ];
};

/**
 * Holds that only say a book was published as scans and waits for funded reading. Every other hold may mean the stored text
 * does not belong to the leaf it sits on (wrong leaf, shifted pages, invented text), so a match there proves nothing about the page.
 */
export const MARKABLE_HOLDS = Object.freeze(['scans-only-publish-7176', 'scans-only-publish-7270']);

/** Pure: does this book's hold keep the check from marking its pages? */
export function holdBlocksMark(book) {
  return isHeld(book) && !MARKABLE_HOLDS.includes(book.pipeline_auto.hold.reason);
}

/** Pure: which of a book's edge rows should be marked, and why the others are not. */
export function planScannerMarks(rows, { byEyePageIds = null } = {}) {
  const marks = [];
  let alreadyHidden = 0;
  let manual = 0;
  for (const row of rows) {
    if (row.page_type === 'digitizer-insert') { alreadyHidden++; continue; }
    const source = row.provenance?.source;
    const notice = row.text ? matchScannerNotice(row.text) : null;
    const seen = !row.len && byEyePageIds?.has(row.id) ? { kind: 'google', lang: 'unread-by-eye' } : null;
    const hit = notice ?? seen;
    if (!hit) continue;
    if (source === 'manual' || source === 'human') { manual++; continue; }
    marks.push({ row, hit });
  }
  return { marks, alreadyHidden, manual };
}

/**
 * Check one book's first and last rows and hide the scanner notices among them. Text and English stay stored.
 * Each write is conditional on the page still being as it was read, so a lane writing the page at that moment wins.
 *
 * @param {import('mongodb').Db} db
 * @param {{ id: string, pipeline_auto?: object }} book
 * @param {{ apply?: boolean, runId: string, byEyePageIds?: Set<string>|null, now?: Date }} opts
 */
export async function markScannerNotices(db, book, { apply = false, runId, byEyePageIds = null, now = new Date() } = {}) {
  if (typeof runId !== 'string' || !runId) throw new Error('markScannerNotices: pass { runId }');

  const pages = db.collection('pages');
  const [first, last] = await Promise.all([1, -1].map((dir) => pages.aggregate(edgeStages(book.id, dir), { maxTimeMS: 60000 }).toArray()));
  const seen = new Set(first.map((r) => r.id));
  const rows = [...first, ...last.filter((r) => !seen.has(r.id))];
  const { marks, alreadyHidden, manual } = planScannerMarks(rows, { byEyePageIds });

  const found = marks.map(({ row, hit }) => ({
    id: row.id, page_number: row.page_number, kind: hit.kind, lang: hit.lang ?? null,
    prior: { page_type: row.page_type ?? null, hidden: row.hidden ?? null, provenance: row.provenance ?? null },
  }));
  if (holdBlocksMark(book)) return { book_id: book.id, held: true, hold_reason: book.pipeline_auto.hold.reason ?? null, found: [], heldFound: found, marked: 0, alreadyHidden, manual, lost: 0 };
  if (!apply) return { book_id: book.id, held: false, found, marked: 0, alreadyHidden, manual, lost: 0 };

  const written = [];
  for (const [i, { row, hit }] of marks.entries()) {
    const res = await pages.updateOne(
      { id: row.id, book_id: book.id, page_type: row.page_type ?? null, 'ocr.updated_at': row.ocr_at ?? null },
      { $set: {
        page_type: 'digitizer-insert', hidden: true, updated_at: now,
        'field_provenance.page_type': { source: 'pipeline', method: SCANNER_METHOD, confidence: 1, date: now, detail: hit.lang ? `${hit.kind}:${hit.lang}` : hit.kind },
      } },
    );
    if (res.modifiedCount === 1) written.push(found[i]);
  }

  await recordSweepAction(db, { sweep: SCANNER_SWEEP, book_id: book.id, action: 'checked', detail: { run: runId, hidden: alreadyHidden + written.length, marked: written.length } });
  if (written.length) {
    await recordSweepAction(db, { sweep: SCANNER_SWEEP, book_id: book.id, action: 'marked', detail: { run: runId, pages: written } });
    await db.collection('book_events').insertOne({ book_id: book.id, type: SCANNER_EVENT, at: now, source: 'scanner-notice', details: { run: runId, pages: written.map((p) => p.id), kinds: written.map((p) => p.kind) } });
    await recountBook(db, book.id, { reason: 'scanner-notice' });
  }
  return { book_id: book.id, held: false, found, marked: written.length, alreadyHidden, manual, lost: marks.length - written.length };
}

/**
 * Put back what one marking row changed, only on pages that still carry this check's mark.
 * @returns {Promise<number>} pages restored
 */
export async function undoScannerMarks(db, sweepRow, { now = new Date() } = {}) {
  let restored = 0;
  for (const p of sweepRow.detail?.pages ?? []) {
    const $set = { updated_at: now };
    const $unset = {};
    const put = (field, value) => { if (value === null || value === undefined) $unset[field] = ''; else $set[field] = value; };
    put('page_type', p.prior?.page_type);
    put('hidden', p.prior?.hidden);
    put('field_provenance.page_type', p.prior?.provenance);
    const res = await db.collection('pages').updateOne(
      { id: p.id, book_id: sweepRow.book_id, page_type: 'digitizer-insert', 'field_provenance.page_type.method': SCANNER_METHOD },
      { $set, ...(Object.keys($unset).length ? { $unset } : {}) },
    );
    restored += res.modifiedCount;
  }
  if (restored) await recountBook(db, sweepRow.book_id, { reason: 'scanner-notice-undo' });
  return restored;
}

/**
 * The pipeline step: check every book whose pages were read since the last run, whichever lane read them.
 * Walks the read-time index oldest first and keeps its place in system_config, so a long backlog is finished over several runs.
 */
export async function runScannerNoticeStep(db, { dryRun = false, now = new Date(), maxBooks = STEP_MAX_BOOKS } = {}) {
  const config = db.collection('system_config');
  const stored = await config.findOne({ _id: STEP_CONFIG_ID });
  const floor = new Date(now.getTime() - STEP_MAX_LOOKBACK_MS);
  const since = stored?.since instanceof Date && stored.since > floor ? stored.since : floor;

  const ids = new Set();
  let reached = now;
  const cursor = db.collection('pages')
    .find({ 'ocr.updated_at': { $gte: since, $lte: now } }, { projection: { _id: 0, book_id: 1, 'ocr.updated_at': 1 } })
    .sort({ 'ocr.updated_at': 1 }).batchSize(2000).maxTimeMS(300000);
  for await (const page of cursor) {
    if (!ids.has(page.book_id) && ids.size >= maxBooks) { reached = page.ocr.updated_at; break; }
    ids.add(page.book_id);
  }

  const runId = `step-${now.toISOString()}`;
  const result = { books: ids.size, marked: 0, held: 0, lost: 0, since, reached };
  const books = await db.collection('books').find({ id: { $in: [...ids] } }, { projection: { _id: 0, id: 1, pipeline_auto: 1 } }).toArray();
  for (const book of books) {
    const r = await markScannerNotices(db, book, { apply: !dryRun, runId, now });
    result.marked += dryRun ? r.found.length : r.marked;
    result.held += r.held ? 1 : 0;
    result.lost += r.lost;
  }
  if (!dryRun) await config.updateOne({ _id: STEP_CONFIG_ID }, { $set: { since: reached, updated_at: now, last: { books: result.books, marked: result.marked, held: result.held } } }, { upsert: true });
  return result;
}
