// PRIOR ART: scripts/lib/erara-recut-plan.mjs — plans the opposite repair (re-cut each row's image from its own canvas)
//   and admits only UNREAD books: on a book with text a re-cut puts every page's text beside the next leaf.
// scripts/maintenance/repair-bulk-jp2-offset.mjs --source erara_pdf — re-cuts images on books whose text was read from
//   the source BEFORE the images were stored; on the 2,042 books read only from the stored images it would strand
//   every page (#5309).
// scripts/maintenance/repair-text-offset-segments.mjs — moves text between rows; here no text needs to move.
/**
 * Relabel, don't re-cut: the e-rara books whose text was read from the shifted images (v3#484).
 *
 * The e-rara PDF archiver (#5803) stored PDF page N on row N, and PDF page 1 is e-rara's cover sheet: row 1 shows the
 * sheet, row N shows leaf N-1, the last leaf has no row. On a book whose every page was read from those stored images,
 * the text on each row is the text of the image on that row: what a reader sees agrees. What is wrong is the row's
 * LABEL: its source link (`photo`, `photo_original`, `thumbnail`) names the next leaf, page 1 is a scanner sheet shown
 * as the title page, and the last leaf is missing.
 *
 * So the rows keep their page ids, numbers, images, text, translation and everything derived from them (shortlinks,
 * highlights, chapters, the index, entities, gallery crops, embeddings all keep pointing at the same picture), and:
 *   row 1        becomes the digitizer's sheet: page_type `digitizer-insert`, hidden (the reader skips it), its source
 *                link names the PDF it came from.
 *   row N >= 2   takes row N-1's source link: the canvas it actually shows.
 *   row n+1      is new: the last leaf, archived from its own canvas, unread (the first-read lane reads it).
 *   the book     carries the stamp the image-set gate trusts, so the gate answers `aligned` and the lane reads it.
 *
 * This file decides WHETHER a book is in that state and what the rows become. It is pure: no I/O.
 */
import crypto from 'node:crypto';

export const RELABEL_ISSUE = 484;
export const RELABEL_EVENT = 'erara_relabel';
export const RELABEL_UNDO_EVENT = 'erara_relabel_undo';
export const RELABEL_METHOD = 'erara-relabel-484';
/** Source label of the one row the repair archives (the last leaf, from its own IIIF canvas). */
export const RELABEL_NEW_ROW_SOURCE = 'erara_iiif';

export const ERARA_CANVAS_ID_RE = /e-rara\.ch\/i3f\/v21\/(\d+)\//;
/** The fields that name the leaf a row shows. They are what moves; nothing else on a row does. */
export const LABEL_FIELDS = Object.freeze(['photo', 'photo_original', 'thumbnail']);
/**
 * Holds a book may carry and still be relabelled: holds about money or a decision, not about the text being wrong. A
 * wrong-leaf, shift or containment hold (contain-erara-483 holds 169 of these books) means someone found text beside
 * the wrong image, which is the state this repair must NOT assume.
 */
export const RELABEL_OK_HOLDS = Object.freeze([/^scans-only-publish-\d+$/, /^warehouse-promotion-\d+$/, /^same-edition-copy-unread$/]);
/** One archive run writes a book in minutes; two runs hours or days apart may be two mappings (v3#484: Apodeixis). */
export const MAX_ARCHIVE_SPAN_MS = 6 * 3600_000;
/** Earlier moves of text or images on record: the text may follow either side, read the book by eye instead. */
/** Statuses of an erara_relabel event that wrote nothing that stays: the rows are as they were before it. */
export const RELABEL_INERT_STATUSES = Object.freeze(['rolled_back', 'abandoned']);
export const BLOCKING_EVENTS = Object.freeze(['text_shift_repair', 'text_shift_repair_undo', 'image_set_recut', RELABEL_EVENT]);

export const canvasId = (u) => String(u ?? '').match(ERARA_CANVAS_ID_RE)?.[1] ?? null;
const bare = (u) => String(u ?? '').split('?')[0];
const ms = (d) => (d == null ? NaN : new Date(d).getTime());
const hasText = (x) => typeof x?.data === 'string' && x.data.trim() !== '';
/** The e-rara canvas at full size (what the last leaf is archived from). Same form as repair-bulk-jp2-offset.mjs. */
export const fullCanvasUrl = (u) => String(u).replace(/\/full\/[^/]+\/0\//, '/full/full/0/');

/**
 * Pure: the canvas ids of an e-rara IIIF manifest, in order (Presentation 2 or 3): the id of each canvas's image service,
 * which is the id in a row's `photo`. Not the canvas's own @id: that is `…/v21/<record>/canvas/<id>` and starts with the
 * book's record id (the first version of this read the record id for every canvas).
 */
export function manifestCanvasIds(manifest) {
  const canvases = manifest?.sequences?.[0]?.canvases ?? manifest?.items ?? [];
  return canvases.map((c) => {
    const svc = c?.images?.[0]?.resource?.service ?? c?.items?.[0]?.items?.[0]?.body?.service;
    const s = Array.isArray(svc) ? svc[0] : svc;
    return String(s?.['@id'] ?? s?.id ?? '').match(/e-rara\.ch\/i3f\/v21\/(\d+)\/?$/)?.[1] ?? null;
  });
}

/** Pure: a fingerprint of everything the plan depends on. A dry run records it; --apply refuses a book whose state moved. */
export function relabelFingerprint(book, pages) {
  const rows = [...pages].sort((a, b) => a.page_number - b.page_number).map((p) => [
    String(p._id), p.page_number, p.photo_original ?? null, p.photo ?? null, p.thumbnail ?? null, p.hidden ?? null, p.page_type ?? null,
    p.archive_metadata?.archived_at ? new Date(p.archive_metadata.archived_at).toISOString() : null,
    p.ocr?.updated_at ? new Date(p.ocr.updated_at).toISOString() : null,
    p.translation?.updated_at ? new Date(p.translation.updated_at).toISOString() : null,
  ]);
  const b = [book?.id, book?.thumbnail ?? null, book?.archive_metadata?.jp2_offset_repaired ?? null, book?.pipeline_auto?.hold?.reason ?? null];
  return crypto.createHash('sha1').update(JSON.stringify([b, rows])).digest('hex').slice(0, 16);
}

/**
 * Why this book may not be relabelled (a sentence), or null.
 * @param {object} o
 * @param {object} o.book    id, archive_metadata, pipeline_auto.hold, thumbnail
 * @param {object[]} o.pages every page of the book: page_number, photo, photo_original, thumbnail, hidden, page_type,
 *                           split_side, archived_photo, display_photo, archive_metadata, text_shift_repaired_at,
 *                           ocr {data, updated_at, created_at, engine.input.image_url}, translation {data, updated_at}
 * @param {object[]} [o.events] the book's book_events rows of the types in BLOCKING_EVENTS
 */
export function relabelRefusal({ book, pages, events = [] }) {
  if (!book) return 'book not found';
  const am = book.archive_metadata ?? {};
  if (am.jp2_offset_repaired === true) return `already repaired (${am.jp2_offset_method ?? 'images re-cut'})`;
  const hold = book.pipeline_auto?.hold?.reason;
  if (hold && !RELABEL_OK_HOLDS.some((re) => re.test(hold))) return `held as ${hold}: someone found text off its leaf here; leave it to that hold`;
  // A relabel that rolled back, or was abandoned before any row was written, left the rows as they were: it does not
  // block. One that started (state unknown) or applied does.
  const blocking = events.filter((e) => BLOCKING_EVENTS.includes(e.type) && !(e.type === RELABEL_EVENT && RELABEL_INERT_STATUSES.includes(e.status)));
  if (blocking.length) return `${blocking.map((e) => `${e.type}${e.source ? ` by ${e.source}` : ''}`).join(', ')} on record: the text may follow either side, read it by eye`;
  if (!pages?.length || pages.length < 3) return 'fewer than 3 pages';
  const sorted = [...pages].sort((a, b) => a.page_number - b.page_number);
  if (sorted.some((p, i) => p.page_number !== i + 1)) return `page numbers are not 1..${pages.length} without gaps`;
  const pdf = sorted[0].archive_metadata?.source_url;
  const seen = new Map();
  for (const p of sorted) {
    const n = p.page_number;
    if (p.split_side) return `page ${n} is a split half`;
    if (p.hidden && !(n === 1 && p.page_type === 'digitizer-insert')) return `page ${n} is hidden (${p.page_type ?? 'no type'})`;
    const a = p.archive_metadata ?? {};
    if (a.source !== 'erara_pdf') return `page ${n} was not archived from the e-rara PDF (${a.source ?? 'no archive record'})`;
    if (Number.isInteger(a.pdf_leaf_offset)) return `page ${n} carries the archiver's corrected mapping (pdf_leaf_offset)`;
    if (a.source_url !== pdf) return `page ${n} was cut from another PDF (${a.source_url})`;
    if (!p.archived_photo) return `page ${n} has no stored image`;
    // e-rara's canvas ids are not in leaf order (a leaf added later gets a later id: 273 of 2,680 books), so the order
    // is the manifest's (manifestRefusal); here only that no two rows name one canvas.
    const c = canvasId(p.photo_original || p.photo);
    if (!c) return `page ${n} names no e-rara canvas`;
    if (seen.has(c)) return `pages ${seen.get(c)} and ${n} name the same canvas ${c}`;
    seen.set(c, n);
    if (p.text_shift_repaired_at) return `page ${n} has had its text moved (text_shift_repaired_at)`;
  }
  const at = sorted.map((p) => ms(p.archive_metadata.archived_at));
  if (at.some((t) => !Number.isFinite(t))) return 'a page has no archived_at';
  const span = Math.max(...at) - Math.min(...at);
  if (span > MAX_ARCHIVE_SPAN_MS) return `the images were stored over ${Math.round(span / 3600_000)} h: more than one archive run, maybe two mappings`;
  // The text must have been read from the image on its own row. The read records the image it was sent, when it does;
  // otherwise the read must postdate the stored image (a read before it was made from the source leaf: the mixed case).
  const before = [];
  for (const p of sorted) {
    const n = p.page_number;
    const archivedAt = ms(p.archive_metadata.archived_at);
    if (hasText(p.ocr)) {
      const sent = p.ocr.engine?.input?.image_url;
      if (sent && ![p.archived_photo, p.display_photo].some((u) => u && bare(u) === bare(sent))) return `page ${n}'s text was read from ${bare(sent)}, not its stored image`;
      const readAt = ms(p.ocr.updated_at ?? p.ocr.created_at);
      if (!Number.isFinite(readAt)) return `page ${n} has text with no read date`;
      if (readAt < archivedAt) before.push(n);
    }
    if (hasText(p.translation) && ms(p.translation.updated_at) < archivedAt) before.push(n);
  }
  if (before.length) {
    const u = [...new Set(before)];
    return `${u.length} page(s) read before their image was stored (${u.slice(0, 6).join(', ')}${u.length > 6 ? ', …' : ''}): their text may be the next leaf's (mixed)`;
  }
  return null;
}

/**
 * Pure: what each row becomes. Call only on a book `relabelRefusal` passed.
 * @returns {{ fingerprint, rows: {_id, page_number, before, after}[], newRow, cover, book: {before, after}, counts }}
 */
export function relabelPlan({ book, pages }) {
  const sorted = [...pages].sort((a, b) => a.page_number - b.page_number);
  const n = sorted.length;
  const pick = (p) => Object.fromEntries([...LABEL_FIELDS, 'page_type', 'hidden'].map((k) => [k, p[k] ?? null]));
  const rows = sorted.map((p, i) => {
    const before = pick(p);
    // e-rara PDF leaves are never split (relabelRefusal refuses split rows), so the archived master IS the page.
    const after = i === 0 // image-pick-ok: unsplit e-rara PDF leaf, see above
      ? { photo: p.archived_photo, photo_original: p.archive_metadata.source_url, thumbnail: p.thumbnail_blob || p.archived_photo, page_type: 'digitizer-insert', hidden: true }
      : { ...before, photo: sorted[i - 1].photo, photo_original: sorted[i - 1].photo_original, thumbnail: sorted[i - 1].thumbnail };
    return { _id: p._id, page_number: p.page_number, before, after };
  });
  const last = sorted[n - 1];
  const newRow = {
    book_id: book.id, page_number: n + 1,
    photo: last.photo, photo_original: last.photo_original, thumbnail: last.thumbnail,
    canvas: canvasId(last.photo_original || last.photo), source_full: fullCanvasUrl(last.photo_original || last.photo),
  };
  // The cover: a cover that is row 1's image is e-rara's sheet; the book's first leaf (row 2) replaces it. A cover that is
  // any other row's image keeps showing the same picture: nothing to do.
  const r1 = sorted[0];
  const coverIsSheet = typeof book.thumbnail === 'string' && [r1.archived_photo, r1.display_photo, r1.thumbnail_blob, r1.image_thumb].some((u) => u && bare(u) === bare(book.thumbnail));
  const textPages = sorted.filter((p) => hasText(p.ocr)).length;
  return {
    fingerprint: relabelFingerprint(book, pages),
    rows,
    newRow,
    cover: coverIsSheet ? { from: 1, to: 2 } : null,
    book: {
      before: { pages_count: book.pages_count ?? null, jp2_offset_repaired: book.archive_metadata?.jp2_offset_repaired ?? null, jp2_offset_post_verdict: book.archive_metadata?.jp2_offset_post_verdict ?? null, jp2_offset_method: book.archive_metadata?.jp2_offset_method ?? null },
      after: { pages_count: n + 1, jp2_offset_repaired: true, jp2_offset_post_verdict: 'aligned', jp2_offset_method: RELABEL_METHOD },
    },
    counts: { rows_relabelled: n, text_pages: textPages, text_moved: 0, images_rewritten: 0, images_added: 1, rows_to_read: 1, sheet_text_hidden: hasText(r1.ocr) ? 1 : 0 },
  };
}

/**
 * Pure: the source links the rows must carry after the repair, checked against the manifest. Row N (N >= 2) names canvas
 * N-1, the new row n+1 names canvas n, and the manifest has exactly n canvases (so the PDF was n + 1 pages and the new
 * row is the last leaf). Returns a sentence, or null.
 */
export function manifestRefusal(plan, canvasIds) {
  const n = plan.rows.length;
  if (canvasIds.length !== n) return `the manifest has ${canvasIds.length} canvases, the book ${n} rows`;
  for (const r of plan.rows) {
    const want = canvasIds[r.page_number - 1];
    if (canvasId(r.before.photo_original || r.before.photo) !== want) return `row ${r.page_number} names canvas ${canvasId(r.before.photo_original)}, the manifest's ${r.page_number}th is ${want}`;
  }
  if (plan.newRow.canvas !== canvasIds[n - 1]) return 'the new row would not be the last canvas';
  return null;
}

/**
 * Pure: why the latest relabel of a book may not be undone (a sentence), or null. `pages`: the book's rows now.
 */
export function undoRefusal(event, pages) {
  if (!event || event.type !== RELABEL_EVENT) return 'no relabel on record';
  if (event.status !== 'applied') return `the latest relabel is ${event.status ?? 'unmarked'}, not applied: read the book first`;
  const byId = new Map(pages.map((p) => [String(p._id), p]));
  for (const r of event.details.rows) {
    const p = byId.get(String(r._id));
    if (!p) return `row ${r.page_number} is gone`;
    if (p.page_number !== r.page_number) return `row ${r.page_number} is now page ${p.page_number}`;
    for (const k of LABEL_FIELDS) if ((p[k] ?? null) !== r.after[k]) return `row ${r.page_number}'s ${k} changed since the relabel`;
  }
  const added = byId.get(String(event.details.new_row._id));
  if (added && (hasText(added.ocr) || hasText(added.translation))) return `the added row ${added.page_number} has been read since: undoing would delete its text`;
  if (pages.length !== event.details.rows.length + (added ? 1 : 0)) return 'the book has rows the relabel did not make';
  return null;
}

/**
 * A canvas that answers 200 to a box e-rara has not blocked: the control request after a 403 (v3#484 inbox
 * 2026-11-20). 69b635a01c1c21a373828b01 row 67, checked by eye on 2026-11-20, at the gate's sample size.
 */
export const ERARA_CONTROL_URL = 'https://www.e-rara.ch/i3f/v21/13058182/full/400,/0/default.jpg';

/**
 * The relabel's fetch through the e-rara door (scripts/lib/erara-fetch.mjs, v3#466). `doorFetch(url, init)` is the
 * door's `eraraFetch` (pacing box-wide, named user agent, no retry, the latched stop). Nothing is retried.
 *   - a latched stop (thrown by the door before any network call), or a 429: `StopError`, and the driver ends the run.
 *   - a 403: ONE control request to `controlUrl`, at once, before any other request of this run. A 403 can be one
 *     restricted book rather than e-rara refusing the box (gex45, 2026-11-20: two 403s on one book latched a 24 h stop
 *     while l7a had 44,834 answers of 200 that day). Control 200: `RestrictedError`, the book is skipped as
 *     restricted_403, and every later request for this book throws it again WITHOUT a network call (the gate's sampler
 *     swallows a failed sample and asks for the next one; a second 403 in a row would latch the door). Control 403 or
 *     429, a control that does not answer, or the door's stop latching on it: `StopError`. Without `controlUrl` or
 *     `RestrictedError` a 403 stops the run, as before.
 *   - any other non-OK answer: a plain error.
 * `resetBook()` clears the restricted mark between books; `restricted()` reads it.
 * @returns {((url: string, opts?: { timeout?: number }) => Promise<Response>) & { resetBook: () => void, restricted: () => string|null }}
 */
export function relabelEraraFetch({ doorFetch, isStopped, StopError, RestrictedError = null, controlUrl = null, onRequest = () => {} }) {
  let restricted = null;
  const send = async (url, timeout) => {
    try { return await doorFetch(url, { signal: AbortSignal.timeout(timeout) }); }
    catch (e) { if (isStopped(e)) throw new StopError(`e-rara stop is latched: ${e.message}`); throw e; }
  };
  const f = async (url, { timeout = 60_000 } = {}) => {
    if (restricted) throw new RestrictedError(restricted);
    const r = await send(url, timeout);
    onRequest(r.status);
    if (r.status === 429) throw new StopError(`e-rara answered 429 (${url}): the run stops, nothing is retried`);
    if (r.status === 403) {
      if (!controlUrl || !RestrictedError) throw new StopError(`e-rara answered 403 (${url}): the run stops, nothing is retried`);
      let c;
      try { c = await send(controlUrl, 30_000); }
      catch (e) { if (e instanceof StopError) throw e; throw new StopError(`e-rara answered 403 (${url}) and the control request did not answer (${e.message}): the run stops`); }
      onRequest(c.status);
      try { await c.body?.cancel?.(); } catch { /* the control's bytes are not needed */ }
      if (c.status === 200) {
        restricted = `e-rara answered 403 for this book (${url}) and 200 for the control canvas: one restricted book, not a block`;
        throw new RestrictedError(restricted);
      }
      throw new StopError(`e-rara answered 403 (${url}) and ${c.status} for the control canvas: the run stops, nothing is retried`);
    }
    if (!r.ok) throw new Error(`http ${r.status}`);
    return r;
  };
  f.resetBook = () => { restricted = null; };
  f.restricted = () => restricted;
  return f;
}

/**
 * Pure: the book-level write an undo makes, from the applied event's details. `cleanup` is a second update that drops
 * an `archive_metadata` the undo emptied (the relabel created it on a book that had none; trial gap 2), matched only
 * while it is exactly `{}`.
 */
export function undoBookUpdate(details, { coverFields, now = new Date() }) {
  const set = { updated_at: now }, unset = {};
  const b = details.book_before;
  for (const k of ['jp2_offset_repaired', 'jp2_offset_post_verdict', 'jp2_offset_method']) (b[k] == null ? (unset[`archive_metadata.${k}`] = '') : (set[`archive_metadata.${k}`] = b[k]));
  if (details.cover) {
    for (const k of coverFields) (details.cover_before[k] == null ? (unset[k] = '') : (set[k] = details.cover_before[k]));
    (details.cover_before.field_provenance_thumbnail == null ? (unset['field_provenance.thumbnail'] = '') : (set['field_provenance.thumbnail'] = details.cover_before.field_provenance_thumbnail));
  }
  return {
    update: { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
    cleanup: { filter: { archive_metadata: {} }, update: { $unset: { archive_metadata: '' } } },
  };
}

/**
 * Pure: the post-write check's sentence about row 1, or null. The relabel makes row 1 e-rara's sheet: hidden, type
 * `digitizer-insert`. What a reader is owed is that the sheet stays HIDDEN. Its type is not the relabel's to keep: the
 * first-read lane reads every row of a book it takes, the sheet included, and writes the type it sees (`text`) over
 * `digitizer-insert`, while the row stays hidden (v3#484: 69b631e21c1c21a37380b83b, 69b6323f1c1c21a37380f21f, read at
 * 17:39Z and 18:34Z on 2026-11-18, after their relabel had verified).
 */
export function row1Problem(row1) {
  if (row1?.hidden === true) return null;
  return `row 1 (e-rara's sheet) is not hidden (page_type ${row1?.page_type ?? 'none'})`;
}

/**
 * Pure: whether a post-write image-set check decided nothing because no sample could be fetched (`unknown`, 0
 * checked), and so is worth one more try before it counts against the book. Not `stopped`: a stop ends the run.
 * (v3#484: 69b6359e1c1c21a373828ac1 said unknown {0,0,0} on 2026-11-18 22:13Z and aligned 5 of 5 on 11-20.)
 */
export function checkDecidedNothing(v) {
  const votes = v?.writers?.erara_pdf?.votes;
  return v?.verdict === 'unknown' && (!votes || votes.checked === 0);
}

/**
 * Pure: the apply's failure ceiling from its flags (v3#484). `window` "K/N": stop once K of the last N books the run
 * tried to write failed. `rate` "P%@M": stop once P% or more of the books it tried to write failed, counted from the
 * M-th on. Defaults 3/50 and 3%@100. Throws on a malformed flag.
 */
export function parseFailCeiling({ window = '3/50', rate = '3%@100' } = {}) {
  const w = /^(\d+)\/(\d+)$/.exec(String(window));
  const r = /^(\d+(?:\.\d+)?)%@(\d+)$/.exec(String(rate));
  if (!w || +w[1] < 1 || +w[2] < +w[1]) throw new Error(`--fail-window wants K/N with 1 <= K <= N, got ${window}`);
  if (!r || +r[2] < 1) throw new Error(`--fail-rate wants P%@M with M >= 1, got ${rate}`);
  return { k: +w[1], n: +w[2], pct: +r[1], after: +r[2] };
}

/**
 * Pure: the sentence that ends the run, or null. `tried`: one boolean a book the run tried to write, in order, true
 * when it failed. Checked after each book, so the run ends at the book that crosses either line.
 */
export function failCeilingReached(tried, { k, n, pct, after }) {
  const recent = tried.slice(-n).filter(Boolean).length;
  if (recent >= k) return `${recent} of the last ${Math.min(n, tried.length)} books failed (ceiling ${k} in ${n})`;
  const bad = tried.filter(Boolean).length;
  if (bad > 0 && tried.length >= after && bad * 100 >= pct * tried.length) return `${bad} of ${tried.length} books failed, ${(bad * 100 / tried.length).toFixed(1)}% (ceiling ${pct}% once ${after} are done)`;
  return null;
}

/**
 * Pure: what the apply does with a book whose check after the write failed, once it has tried to undo it. `undo` is
 * undoBook's result. Undone: the row says NOT_VERIFIED_UNDONE and the run goes on (the ceiling counts it). Refused: the
 * book stays relabelled and unverified, a state the run cannot settle, so it stops.
 */
export function afterFailedCheck(problems, undo) {
  const why = problems.join('; ');
  if (undo?.refused) return { outcome: 'NOT_VERIFIED_UNDO_REFUSED', why: `${why}; undo refused: ${undo.refused}`, stop: true };
  return { outcome: 'NOT_VERIFIED_UNDONE', why, stop: false };
}
