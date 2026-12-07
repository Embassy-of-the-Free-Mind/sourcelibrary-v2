/**
 * PRIOR ART: scripts/lib/stale-translation.mjs — a page's TRANSLATION is stale against its OCR (two page clocks); the
 * same shape one level up, but a page, not a book's enrichment. scripts/audit/doc-staleness.mjs and
 * locus-anchor-staleness.mjs — docs and locus anchors, not books. The archived cron route enrich-books read an
 * `enrichment_stale: true` flag that no live writer sets (v3#600). `books.last_translation_at` — the clock v3#600
 * first compared against; it moves only when a recount finds MORE translated pages (page-counts.mjs
 * lastTranslationStamp), so it misses a re-translation of pages that already had English and says nothing of how
 * much changed. None says whether a book's summary, index or chapters were written from the English it serves now.
 *
 * ── The rule, once (v3#600) ─────────────────────────────────────────────────
 *
 * A book's summary (or index, or chapter list) is OUT OF DATE when a MATERIAL share of its English was written after
 * it: pages translated for the first time or translated again after the step's own stamp. Each page's
 * `translation.updated_at` is the clock (every writer of `translation` sets it, translate-core writePageTranslation).
 * A seam edit is not material: the seam pass rewrites a sentence or two at the edge of a page turn and keeps the
 * page's translation (seam-repair-6742, engine.call_site seam-pass.mjs / engine.prompt.id seam-repair-6742), so a
 * page whose newest write is a seam repair counts as unchanged.
 *
 * MATERIAL: at least MATERIAL_MIN_PAGES pages and at least MATERIAL_MIN_SHARE of the book's translated pages were
 * written (not seam-repaired) after the stamp. The thresholds were set from the measured distribution on 2026-11-20
 * (scripts/eval/experiments/2026-11-20-enrichment-staleness-600.md).
 *
 * Everything above refreshStalenessReport is pure. refreshStalenessReport reads `books` and `pages` (per book, on the
 * {book_id} index, no text) and writes ops_reports `enrichment-staleness:latest`. Its callers: the CLI
 * (scripts/audit/enrichment-staleness.mjs, --full for the first pass), the nightly stage snapshot (stage-coverage.mjs
 * measureEnrichSteps) and the agy enrichment lane before it selects (enrich-agy-lane.mjs, on unless --no-stale), all
 * incremental.
 * ACTUATION: the lane enriches again the books the report calls material, behind the books with no summary yet.
 */

/** The enrichment steps whose output is written from the book's English, and the stamp each writer sets. */
export const ENRICH_STAMPS = Object.freeze({
  summary: 'summary.generated_at',
  index: 'index.generatedAt',
  chapters: 'chapters_extracted_at',
});
export const ENRICH_STEPS = Object.freeze(Object.keys(ENRICH_STAMPS));

export const MATERIAL_MIN_PAGES = 5;
export const MATERIAL_MIN_SHARE = 0.1;
/** A translation written this long after the stamp or less is the same run's (the agy lane writes summary last). */
export const SAME_RUN_MARGIN_MS = 10 * 60_000;

/** The page projection the rule reads (no text). */
export const STALENESS_PAGE_PROJECTION = Object.freeze({
  _id: 0, page_number: 1,
  'translation.updated_at': 1,
  'translation.engine.call_site': 1,
  'translation.engine.prompt.id': 1,
  'translation.engine.run.job_id': 1,
});

/** The book projection: the three stamps and the id. */
export const STALENESS_BOOK_PROJECTION = Object.freeze({
  _id: 1, id: 1, pages_translated: 1, last_translation_at: 1,
  'summary.generated_at': 1, 'index.generatedAt': 1, chapters_extracted_at: 1,
});

const get = (o, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), o);
const asDate = (v) => { if (v == null) return null; const d = v instanceof Date ? v : new Date(v); return Number.isNaN(d.getTime()) ? null : d; };

/** Is this stored translation a seam edit (the seam pass or seam-repair.mjs)? */
export function isSeamWrite(t) {
  const e = t?.engine;
  if (!e) return false;
  return /seam/i.test(e.call_site ?? '') || /^seam-repair/.test(e.prompt?.id ?? '') || /^seam-/.test(e.run?.job_id ?? '');
}

/** Pure: the stamp of each step on a book row, as a Date or null. */
export function stepStamps(book) {
  return Object.fromEntries(ENRICH_STEPS.map((s) => [s, asDate(get(book, ENRICH_STAMPS[s]))]));
}

/** Pure: is `changed` of `translated` pages material? */
export const isMaterial = (changed, translated) =>
  changed >= MATERIAL_MIN_PAGES && changed >= MATERIAL_MIN_SHARE * Math.max(1, translated);

/**
 * Pure: for each step the book has, the pages whose English was written after the step's stamp, split into seam
 * edits and the rest, and whether the rest is material. `pages` carry STALENESS_PAGE_PROJECTION; a page without a
 * translation date is not counted (no writer leaves one off; a page with no English has nothing to summarise).
 */
export function classifyBook(book, pages) {
  const stamps = stepStamps(book);
  const dated = [];
  for (const p of pages ?? []) {
    const at = asDate(p?.translation?.updated_at);
    if (at) dated.push({ at: at.getTime(), seam: isSeamWrite(p.translation), job: p.translation?.engine?.run?.job_id ?? null });
  }
  const translated = dated.length;
  const steps = {};
  for (const s of ENRICH_STEPS) {
    const at = stamps[s];
    if (!at) continue;
    const cut = at.getTime() + SAME_RUN_MARGIN_MS;
    let seam = 0, rewritten = 0;
    const jobs = new Map();
    for (const d of dated) {
      if (d.at <= cut) continue;
      if (d.seam) { seam++; continue; }
      rewritten++;
      const fam = d.job ? d.job.replace(/-\d{8,}.*$/, '') : 'unrecorded';
      jobs.set(fam, (jobs.get(fam) ?? 0) + 1);
    }
    steps[s] = {
      at: at.toISOString(), seam, rewritten, translated,
      material: isMaterial(rewritten, translated),
      by: [...jobs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([job, n]) => ({ job, n })),
    };
  }
  return { id: book.id ?? String(book._id), steps };
}

/**
 * Pure: the counts the line and the snapshot show, from classified books. `before` is the clock comparison v3#600
 * first used (stamp older than the newest translated page, seam edits included), kept beside `material` so the
 * over-count stays visible.
 */
export function stalenessCounts(classified) {
  const out = {};
  for (const s of ENRICH_STEPS) out[s] = { checked: 0, any_after: 0, seam_only: 0, material: 0 };
  for (const b of classified) {
    for (const [s, r] of Object.entries(b.steps)) {
      const c = out[s];
      c.checked++;
      if (r.seam + r.rewritten > 0) c.any_after++;
      if (r.rewritten === 0 && r.seam > 0) c.seam_only++;
      if (r.material) c.material++;
    }
  }
  return out;
}

// ── the report (impure) ─────────────────────────────────────────────────────

export const STALENESS_REPORT_ID = 'enrichment-staleness:latest';
const LIVE = { visible: true, pages_count: { $gt: 0 } };
const HAS_STAMP = { $or: [{ 'summary.generated_at': { $ne: null } }, { 'index.generatedAt': { $ne: null } }, { chapters_extracted_at: { $ne: null } }] };

/** Pure: the stored row for a classified book, or null when nothing was written after any stamp. */
export function compactRow(c) {
  const steps = Object.entries(c.steps).filter(([, r]) => r.seam + r.rewritten > 0);
  if (!steps.length) return null;
  const row = { id: c.id, translated: Object.values(c.steps)[0]?.translated ?? 0 };
  for (const [s, r] of steps) row[s] = { at: r.at, seam: r.seam, rewritten: r.rewritten, material: r.material, by: r.by };
  return row;
}

/** Pure: a stored row back into the shape stalenessCounts reads. */
export const rowAsClassified = (row) => ({ id: row.id, steps: Object.fromEntries(ENRICH_STEPS.filter((s) => row[s]).map((s) => [s, row[s]])) });

/** Pure: has any stamp of the book moved since its row was written (re-enriched, or a step written for the first time)? */
export function stampsMoved(row, book) {
  const now = stepStamps(book);
  return ENRICH_STEPS.some((s) => (row[s]?.at ?? null) !== (now[s] ? now[s].toISOString() : null) && !!(row[s] || now[s]));
}

/** Pure: the ids of the books whose `step` is materially out of date, from a report document. */
export const materialIds = (doc, step = 'summary') => (doc?.books ?? []).filter((r) => r[step]?.material).map((r) => r.id);

/**
 * Refresh the report. Incremental unless `full` or there is no document: the books whose pages got English since the
 * last document (an hour's overlap, on the translation.updated_at index), the listed books whose stamps moved, and the
 * rest carried over. `write: false` (or `limit`) computes and returns without writing.
 */
export async function refreshStalenessReport(db, { full = false, limit = 0, concurrency = 8, write = true, onClassified = null, log = () => {} } = {}) {
  const t0 = Date.now();
  const startedAt = new Date();
  const prev = full ? null : await db.collection('ops_reports').findOne({ _id: STALENESS_REPORT_ID });
  const isFull = full || !prev?.books;
  const rows = new Map();
  const toRead = [];
  if (isFull) {
    let cur = db.collection('books').find({ ...LIVE, pages_translated: { $gt: 0 }, ...HAS_STAMP }, { projection: STALENESS_BOOK_PROJECTION });
    if (limit) cur = cur.limit(limit);
    toRead.push(...await cur.toArray());
  } else {
    const since = new Date(new Date(prev.generated_at).getTime() - 3600_000);
    const touched = new Set((await db.collection('pages').distinct('book_id', { 'translation.updated_at': { $gte: since } }, { maxTimeMS: 600_000 })).map(String));
    const listed = new Map(prev.books.map((r) => [r.id, r]));
    const ids = [...new Set([...touched, ...listed.keys()])];
    for (let k = 0; k < ids.length; k += 1000) {
      const books = await db.collection('books').find({ id: { $in: ids.slice(k, k + 1000) }, ...LIVE, ...HAS_STAMP }, { projection: STALENESS_BOOK_PROJECTION }).toArray();
      for (const b of books) {
        const r = listed.get(b.id);
        if (touched.has(b.id) || !r || stampsMoved(r, b)) toRead.push(b);
        else rows.set(b.id, r);
      }
    }
  }
  log(`[enrichment-staleness] ${isFull ? 'full' : 'incremental'}: reading ${toRead.length} books, ${rows.size} carried over`);
  let i = 0, n = 0;
  const worker = async () => {
    for (;;) {
      const b = toRead[i++];
      if (!b) return;
      const pages = await db.collection('pages').find(
        { book_id: b.id, page_number: { $gt: 0 }, 'translation.updated_at': { $ne: null } },
        { projection: STALENESS_PAGE_PROJECTION, maxTimeMS: 120_000 },
      ).toArray();
      const c = classifyBook(b, pages);
      onClassified?.(c);
      const row = compactRow(c);
      if (row) rows.set(c.id, row); else rows.delete(c.id);
      if (++n % 2000 === 0) log(`  ${n}/${toRead.length} (${Math.round((Date.now() - t0) / 1000)} s)`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  const books = [...rows.values()];
  const doc = {
    _id: STALENESS_REPORT_ID, type: 'enrichment-staleness', generated_at: startedAt.toISOString(), mode: isFull ? 'full' : 'incremental',
    read: toRead.length, duration_ms: Date.now() - t0,
    rule: { min_pages: MATERIAL_MIN_PAGES, min_share: MATERIAL_MIN_SHARE, same_run_margin_min: SAME_RUN_MARGIN_MS / 60_000, issue: 'v3#600' },
    counts: stalenessCounts(books.map(rowAsClassified)), books,
  };
  if (write && !limit) await db.collection('ops_reports').replaceOne({ _id: STALENESS_REPORT_ID }, doc, { upsert: true });
  return doc;
}
