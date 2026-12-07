/**
 * What a reader gets from a book: ONE definition of finished, readable and complete (v3#461).
 *
 * PRIOR ART: scripts/lib/page-counts.mjs (translation_state rungs, isReadableInEnglish) — the page ladder this builds
 * on, but it says nothing about the summary, chapters or a failed check, so "complete" there is a page count, not what
 * a reader meets. scripts/lib/pipeline-next-step.mjs (pipeline_next "done") — requires the picture stamp, which no
 * working lane writes, so it stops at 1,543 books. scripts/workers/daily-health-snapshot.mjs ("fully done" = canon
 * readable_books; "Fully complete" = pipeline_auto.status complete in 24 h, which the CLI lanes never set). Neither is a
 * reader-side definition; this replaces them as the one used by the mail (#460), /admin/pipeline and the queue.
 *
 * States, by what a reader sees on /book/<id>:
 *   no_pages        nothing to show (a record with no pages).
 *   scans           page images only; no text yet.
 *   original        images and a transcription of the original (some or all pages); English only in places.
 *   readable        English on >= 90% of the pages that carry text (translation_state readable_in_english).
 *   complete        English on EVERY page that carries text (rung complete, or an English original fully transcribed),
 *                   AND a summary AND a chapter list, AND the latest book check is not 'fix'.
 *
 * Pages that owe nothing (the rung already leaves them out): blank leaves, bookplates, ex-libris, digitizer sheets,
 * plates with no text, pages with no body. Pages that DO keep a book from complete (repair items, listed to the
 * reader as untranslated): OCR that loops or cannot be read, English the translator refused (translation.health_blocked).
 * Pictures are NOT required: no working lane extracts them yet; a book check is not required (2,667 books ever checked).
 * A hold does not change the state: it is what the pipeline does next, not what a reader sees. `held` is reported
 * beside the state.
 */
import { isReadableInEnglish, ENGLISH_ORIGINAL_READABLE_RUNGS } from './page-counts.mjs';

export const READER_STATES = Object.freeze(['no_pages', 'scans', 'original', 'readable', 'complete']);
export const READER_STATE_LABELS = Object.freeze({
  no_pages: 'No pages', scans: 'Scans only', original: 'Original text', readable: 'Readable in English', complete: 'Complete',
});

/** The book fields readerState reads (a Mongo projection). */
export const READER_STATE_PROJECTION = Object.freeze({
  id: 1, translation_state: 1, summary: 1, chapters: 1, 'pipeline_auto.status': 1,
});

const hasSummary = (s) => (typeof s === 'string' ? s.trim() !== '' : !!s && typeof s === 'object' && Object.keys(s).length > 0);

/**
 * The reader state of one book. `verdict`: the latest book_checks verdict for it (show | caveat | fix), if any.
 * Returns { state, held, missing }: `missing` lists what keeps a readable book from complete.
 */
export function readerState(book, { verdict = null } = {}) {
  const ts = book?.translation_state ?? {};
  const rung = ts.rung ?? null;
  const held = book?.pipeline_auto?.status === 'held';
  if (!rung || rung === 'no_pages') return { state: 'no_pages', held, missing: [] };
  if (!isReadableInEnglish(ts)) return { state: rung === 'no_text' ? 'scans' : 'original', held, missing: [] };
  const missing = [];
  const whole = rung === 'complete' || (ts.english_original === true && ENGLISH_ORIGINAL_READABLE_RUNGS.includes(rung));
  if (!whole) missing.push('pages');
  if (!hasSummary(book.summary)) missing.push('summary');
  if (!(Array.isArray(book.chapters) && book.chapters.length > 0)) missing.push('chapters');
  if (verdict === 'fix') missing.push('check');
  return { state: missing.length ? 'readable' : 'complete', held, missing };
}

/** Latest book_checks verdict per book id (Map). */
export async function latestVerdicts(db) {
  const rows = await db.collection('book_checks').aggregate(
    [{ $sort: { checked_at: 1 } }, { $group: { _id: '$book_id', v: { $last: '$verdict' } } }],
    { allowDiskUse: true, maxTimeMS: 300000 },
  ).toArray();
  return new Map(rows.map((r) => [r._id, r.v]));
}

/**
 * Counts of live books (visible, pages_count > 0) by reader state, split held/free, plus what readable books miss.
 * One scan of the live books (~71K); a minute or two. For the mail and reports, not a request path.
 */
export async function countReaderStates(db, { completeIds = false } = {}) {
  const verdicts = await latestVerdicts(db);
  const out = { states: {}, missing: {}, total: 0 };
  if (completeIds) out.completeIds = [];
  for (const s of READER_STATES) out.states[s] = { books: 0, held: 0, free: 0 };
  // chapters: only whether there is one, so the first is enough (a chapter list can run to hundreds of entries).
  const projection = { ...READER_STATE_PROJECTION, chapters: { $slice: 1 }, _id: 0 };
  const cur = db.collection('books').find({ visible: true, pages_count: { $gt: 0 } }, { projection }).batchSize(5000);
  for await (const b of cur) {
    const r = readerState(b, { verdict: verdicts.get(b.id) });
    const row = out.states[r.state];
    row.books++; row[r.held ? 'held' : 'free']++; out.total++;
    if (r.state === 'readable') for (const m of r.missing) out.missing[m] = (out.missing[m] ?? 0) + 1;
    if (completeIds && r.state === 'complete' && b.id) out.completeIds.push(String(b.id));
  }
  return out;
}

// ───────────────────────────────────────────── the daily count (the snapshot, the mail, /admin/pipeline, the brief)

/**
 * One count a UTC day, stored, so every surface shows the same figures and "complete today" is a difference of two
 * counts rather than a status that some lanes never set (the 0 "Fully complete" of 2026-11-17).
 *
 *   ops_reports reader-states:<day>        the day's counts (type reader_states_daily), with `change`: the books that
 *                                          entered and left Complete since the previous count
 *   ops_reports reader-states:latest       a copy of the newest day, for pages that read one document
 *   ops_reports reader-states:complete-ids the Complete book ids at the newest count, which the next count compares with
 *
 * Read by: daily-health-snapshot.mjs (08:00), pipeline-health-alert.mjs (07:00 mail), situation.mjs --brief,
 * src/lib/pipeline-line.ts (/admin/pipeline). Whichever runs first on a day counts (~30 s over 71K live books); the
 * others read its document. Nothing acts on these documents: they are reports.
 */
export const READER_STATES_DAILY = 'reader_states_daily';
export const readerStatesId = (day) => `reader-states:${day}`;

/** What changed in Complete between two id lists. */
export function completeChange(beforeIds, afterIds) {
  const before = new Set(beforeIds), after = new Set(afterIds);
  let entered = 0, left = 0;
  for (const id of after) if (!before.has(id)) entered++;
  for (const id of before) if (!after.has(id)) left++;
  return { entered, left, net: after.size - before.size };
}

/**
 * The day's reader-state document: read if a job already counted today, else count, compare with the last count and
 * store (unless `write` is false: a dry run counts and compares but stores nothing).
 */
export async function readerStatesToday(db, { now = new Date(), write = true } = {}) {
  const ops = db.collection('ops_reports');
  const day = now.toISOString().slice(0, 10);
  const have = await ops.findOne({ _id: readerStatesId(day) });
  if (have) return have;
  const counted = await countReaderStates(db, { completeIds: true });
  const prev = await ops.findOne({ _id: 'reader-states:complete-ids' });
  const change = prev?.day && prev.day < day && Array.isArray(prev.ids)
    ? { from_day: prev.day, ...completeChange(prev.ids, counted.completeIds) } : null;
  const doc = {
    _id: readerStatesId(day), type: READER_STATES_DAILY, day, generated_at: new Date(),
    total: counted.total, states: counted.states, missing: counted.missing, change,
  };
  if (!write) return doc;
  try {
    await ops.insertOne(doc);
  } catch (e) {
    // Another job counted the same day first: its document stands, so the ids it stored are not overwritten.
    if (e?.code === 11000) return (await ops.findOne({ _id: readerStatesId(day) })) ?? doc;
    throw e;
  }
  await ops.replaceOne({ _id: 'reader-states:latest' }, { ...doc, _id: 'reader-states:latest' }, { upsert: true });
  await ops.replaceOne({ _id: 'reader-states:complete-ids' }, { _id: 'reader-states:complete-ids', day, ids: counted.completeIds }, { upsert: true });
  return doc;
}

const addDay = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * Net change in Complete by the day the work was done: the count taken on day D minus the one taken on D-1 is put on
 * D-1 (the counts run early in the UTC morning). A change over a gap of days is left out, never spread.
 */
export function completeSeries(docs) {
  const out = {};
  for (const d of docs ?? []) {
    const c = d?.change;
    if (c && d.day && c.from_day === addDay(d.day, -1)) out[c.from_day] = { books: c.net, entered: c.entered, left: c.left };
  }
  return out;
}

const n0 = (v) => (v == null ? '?' : Number(v).toLocaleString('en-US'));
const signed = (v) => `${v >= 0 ? '+' : ''}${n0(v)}`;

/** "+12 (15 in, 3 out) since the 11-17 count", or why there is no change to give. */
export function changeText(doc) {
  const c = doc?.change;
  if (!c) return 'not known yet (no earlier count to compare)';
  return `${signed(c.net)} (${n0(c.entered)} in, ${n0(c.left)} out) since the ${c.from_day.slice(5)} count`;
}

/**
 * The four states (and the books with no pages) as plain lines for a phone, most finished first. `indent` prefixes
 * every line after the first; `change: false` leaves out the "Complete today" line, for a report that says it elsewhere.
 */
export function readerStateLines(doc, { indent = '  ', change = true } = {}) {
  if (!doc?.states) return ['Reader states: not counted'];
  const st = doc.states;
  const row = (k) => `${indent}${READER_STATE_LABELS[k]}: ${n0(st[k]?.books)}${st[k]?.held ? ` (${n0(st[k].held)} held)` : ''}`;
  const readable = (st.readable?.books ?? 0) + (st.complete?.books ?? 0);
  return [
    `Reader states, ${n0(doc.total)} live books (counted ${String(doc.day)}):`,
    row('complete'),
    ...(change ? [`${indent}Complete today: ${changeText(doc)}`] : []),
    row('readable'), row('original'), row('scans'), row('no_pages'),
    `${indent}Readable in English or complete: ${n0(readable)} (the homepage figure). Held: kept out of every lane by a hold.`,
  ];
}
