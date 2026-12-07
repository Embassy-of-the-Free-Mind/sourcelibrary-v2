// PRIOR ART: scripts/workers/priority-queue.mjs — ranks books for the agy lanes by Derek's order; it does not count every
// stage (enrichment, re-translation, re-read) in one table. scripts/maintenance/router-board-push.mjs — per router cell
// only. scope-progress.mjs — per scope. The brief (#1374) says extend enrichment-snapshot.mjs, so this is its pure half.
/**
 * THE WORK LEDGER (#1374): all the work left, one row per stage, in the same columns, so quota is decided on the whole.
 *
 * Stages, in pipeline order: OCR first read, OCR re-read (the router's decided cells, #1359), translation, re-translation,
 * enrichment gap, enrichment redo. Per stage: books, pages left, 90-day human reads of those books, the pool it draws on,
 * and a unit cost ONLY where one was measured (with its source and date); otherwise the string 'unmeasured'.
 *
 * Pure: enrichment-snapshot.mjs does the reads and passes them in. Every count is over LIVE books
 * (visible, pages_count > 0), except the re-read, which is the router board's page frame (see REREAD_NOTE).
 */

/**
 * Measured unit costs. Each names what was counted, over what window, and where. Add one only from a measurement.
 * agy calls per page: the agy job ledgers (/root/agy-quota/jobs/*.csv, one row per call, tagged by job) for 2026-11-22..28,
 * divided by the pages the agy model (gemini-3.8-flash-low) wrote in the same window (pages.ocr.updated_at /
 * translation.updated_at). OCR: cli-ocr-first-read-7701 43,870 + cli-ocr 10,584 + cli-ocr-lane-7089 47 = 54,501 calls,
 * 276,358 pages. Translation: cli-translate-finish-8482 76,845 + cli-retranslate-7263 28,021 + cli-translate 28 =
 * 104,894 calls, 250,725 pages. The lanes batch pages per call, so first read and re-read share one figure, as do
 * translation and re-translation.
 */
export const UNIT_COSTS = Object.freeze({
  agy_ocr: { value: 0.197, unit: 'agy calls / page', source: 'agy job ledgers ÷ agy OCR pages written, all OCR lanes (#1374)', date: '2026-11-22..28' },
  agy_translation: { value: 0.418, unit: 'agy calls / page', source: 'agy job ledgers ÷ agy pages translated, all translation lanes (#1374)', date: '2026-11-22..28', also: '2,701 tokens / page at 4 pages per call (#1320 audit)' },
  agy_enrichment: { value: 6.8, unit: 'agy requests / book', source: '#1320 audit: 15,687 requests over 2,307 books, 205K input tokens / book', date: 'week of 2026-11-22' },
});
export const UNMEASURED = 'unmeasured';

export const REREAD_NOTE = 'Pages are the router board\'s frame per cell (pages in scope of the decided route), not a live count of pages still to re-read; books per cell are not measured.';

const LIVE = (b) => b.visible !== false && (b.pages_count || 0) > 0;
const pos = (v) => (v > 0 ? v : 0);

/**
 * Router cells that carry OCR re-read work: an OCR cell (not '-tr-') whose decided route is not running yet
 * (`unshipped`: no lane runs it; `mismatch`: a lane runs another route). Served cells are running; undecided have no route.
 */
export function rereadCells(board) {
  if (!board?.cells) return [];
  return board.cells
    .filter((c) => !c.cell.includes('-tr-') && (c.status === 'unshipped' || c.status === 'mismatch') && c.pages_waiting > 0)
    .map((c) => {
      const route = (c.routes || []).find((r) => r.id === c.route);
      const cost = route?.cost?.mid != null
        ? { value: route.cost.mid, unit: `${route.cost.unit} / accepted page`, source: `router board, table ${board.table}`, date: board.as_of }
        : UNMEASURED;
      return { cell: c.cell, status: c.status, route: c.route, pages: c.pages_waiting, unit_cost: cost };
    })
    .sort((a, b) => b.pages - a.pages);
}

/**
 * @param {object} o
 * @param {Array<{id:string,pages_count:number,pages_ocr?:number,pages_translated?:number,pages_blank?:number,english_original?:boolean}>} o.books  live books
 * @param {Map<string,number>} o.reads         book id → human book/page reads in the last 90 days
 * @param {Map<string,number>} o.stale         book id → pages carrying translation_stale
 * @param {Set<string>} o.gap                  book ids the enrichment gap pass would select (gapFilter, allowHeld)
 * @param {Set<string>} o.redo                 book ids with a material summary / index / chapters change (enrichment-staleness)
 * @param {object|null} o.board                ops_reports router-board:latest
 * @param {string|null} o.redoAsOf             when the staleness report ran
 */
export function buildWorkLedger({ books, reads, stale, gap, redo, board = null, redoAsOf = null }) {
  const live = books.filter(LIVE);
  const liveIds = new Set(live.map((b) => b.id));
  const readsOf = (ids) => { let s = 0; for (const id of ids) s += reads.get(id) || 0; return s; };
  const row = (key, label, ids, pages, pool, unit_cost, note = null) => ({
    key, label, books: ids == null ? null : ids.length, pages_left: pages, reads_90d: ids == null ? null : readsOf(ids), pool, unit_cost, note,
  });

  const ocrIds = []; let ocrPages = 0; let noOcr = 0;
  const trIds = []; let trPages = 0;
  for (const b of live) {
    const left = pos((b.pages_count || 0) - (b.pages_ocr || 0));
    if (left > 0) { ocrIds.push(b.id); ocrPages += left; if (!(b.pages_ocr > 0)) noOcr++; }
    if (b.english_original) continue; // read as English: nothing to translate
    const tl = pos((b.pages_ocr || 0) - (b.pages_translated || 0) - (b.pages_blank || 0));
    if (tl > 0) { trIds.push(b.id); trPages += tl; }
  }

  const staleIds = []; let stalePages = 0;
  for (const [id, n] of stale) if (liveIds.has(id) && n > 0) { staleIds.push(id); stalePages += n; }

  const gapIds = [...gap].filter((id) => liveIds.has(id));
  const gapWaiting = gapIds.filter((id) => (stale.get(id) || 0) > 0);
  const redoIds = [...redo].filter((id) => liveIds.has(id));
  const redoWaiting = redoIds.filter((id) => (stale.get(id) || 0) > 0);

  const cells = rereadCells(board);
  const rereadPages = cells.reduce((s, c) => s + c.pages, 0);
  const opusCells = cells.filter((c) => /opus/.test(c.route));

  const rows = [
    row('ocr_first', 'OCR first read', ocrIds, ocrPages, 'agy', UNIT_COSTS.agy_ocr, `${noOcr.toLocaleString('en-US')} of them with no page read yet`),
    row('ocr_reread', 'OCR re-read (decided router cells)', null, board ? rereadPages : null, opusCells.length ? 'agy read, then Opus correction' : 'agy',
      cells.length === 1 ? cells[0].unit_cost : 'per cell', board ? `${cells.length} cells; ${REREAD_NOTE} Board as of ${board.as_of}.` : 'No router board report.'),
    row('translation', 'Translation', trIds, trPages, 'agy', UNIT_COSTS.agy_translation, 'English originals excluded'),
    row('retranslation', 'Re-translation', staleIds, stalePages, 'agy', UNIT_COSTS.agy_translation, 'pages whose OCR changed after the English was made (translation_stale)'),
    row('enrichment_gap', 'Enrichment gap', gapIds, null, 'agy', UNIT_COSTS.agy_enrichment,
      `${gapWaiting.length.toLocaleString('en-US')} of them wait for re-translation first (#1374)`),
    row('enrichment_redo', 'Enrichment redo', redoIds, null, 'agy', UNIT_COSTS.agy_enrichment,
      `summary, index or chapters written before a material change to the English${redoAsOf ? ` (staleness report ${redoAsOf.slice(0, 10)})` : ''}; ${redoWaiting.length.toLocaleString('en-US')} wait for re-translation`),
  ];
  return { stages: rows, reread_cells: cells, live_books: live.length, reads_window_days: 90 };
}
