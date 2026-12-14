// PRIOR ART: scripts/maintenance/pipeline-now-push.mjs perDay (--corpus: pages per day by lane x model on the indexed
// {ocr,translation}.updated_at; the query shape is reused here) — it keeps no prompt, does not tell a fresh read from
// an edit, and is one document overwritten hourly, so yesterday is gone by tomorrow. scripts/lib/stage-coverage.mjs
// measureSeams (book_events seam rows; reused for the seam pass) — it counts seam writes, not the other eight stages.
// scripts/lib/route-stages.mjs (#2175) — which stages each route DECLARES; this counts which FIRED. situation.mjs red
// lanes ("stamped 0 pages in 7 days") — per lane, not per engine or stage. router-board-push.mjs stale routes (#460) —
// evidence age, not output. Searched: git grep "per_day", "fired", "prompt_name", "edited_from"; ls scripts/lib.
/**
 * what-ran (#2182 step 1): what the pipeline did on the last full UTC day, counted from what it WROTE.
 *
 *   page work      pages written by task (OCR, translation), by the engine and prompt stamped on the page, split into
 *                  fresh reads and edits (a write whose engine.run carries `edited_from`: the seam repair, the seam
 *                  pass, a correction). A page written and then overwritten is still counted: its earlier version is
 *                  in page_revisions with its own stamps and its own `original_date`.
 *   stage firings  for each quality stage in route-stages.mjs STAGES, how many times it fired that day, from the
 *                  stage's own product (below). A stage with no countable product is `count: null` with the reason,
 *                  never 0: a 0 is a finding, a null is a missing instrument.
 *
 * The products, each the record the stage's own writer leaves:
 *   seam_pass          book_events translation_seam_repaired rows of a seam-pass-* run (stage-coverage.mjs SEAM_EVENT),
 *                      pages rewritten at a turn. Joins checked and left alone are not stored.
 *   notes_step         page_annotations docs with source notes-step/* (notes-step.mjs: one doc per page and run, written
 *                      even when the model gave no notes)
 *   script_guard       null: a refusal throws inside the writer and is logged on the box; nothing is stored
 *   boundary_detector  null: translation-page-boundaries.mjs writes a report file on the box that ran it
 *   seam_repair        page writes whose engine.call_site is seam-repair-6742 and which carry edited_from
 *   lane_judge         lane_judge_verdicts rows of a lane-judge-* run (lane-judge-sampler.mjs nightly), judged that day
 *   production_pairs   lane_judge_verdicts rows with test.evidence 'production-pairs' (production-pairs.mjs), judged that day
 *   paired_fifths      book_checks rows of a pf-daily-* run (paired-fifths-daily.sh day), one per book checked
 *   quality_score      null: books.quality_score carries no date, so nothing says when a score was written
 *
 * Query discipline (request-path-queries.md, measurement-instruments.md): `pages` only on the {translation,ocr}.updated_at
 * indexes with a one-day bound (hinted); page_revisions, page_annotations, book_events and book_checks bounded by _id
 * (an ObjectId carries its insert time); lane_judge_verdicts has string ids and only an _id index, so it is read whole
 * (84K rows, 0.25 s on 2026-12-11). Every query carries maxTimeMS.
 */
import { createRequire } from 'node:module';
import { NOTES_FREE_PROMPT_NAMES } from './notes-step.mjs';
import { SEAM_EVENT, runFamily, lastFullUtcDay, objectIdHexAt } from './stage-coverage.mjs';
// The printout lives apart so situation.mjs and the mail read it without loading the notes step's writers.
export { byEngine, formatWhatRan } from './what-ran-format.mjs';

const require = createRequire(import.meta.url);
const MAX_MS = 10 * 60_000;
const SEAM_REPAIR_SITE = 'seam-repair-6742';

// ── pure ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The prompt arm a stamped prompt belongs to: 'plain' (a prompt that writes no notes: the notes step owes the page its
 * notes), 'inline' (a translation or modernization prompt that writes its own notes; a legacy stamp with a version and
 * no name is one), or 'other' (a correction, a corrector, a seam repair: not a translation read).
 */
export function armOfPrompt(name, version = null) {
  const n = String(name ?? '').trim();
  if (NOTES_FREE_PROMPT_NAMES.has(n)) return 'plain';
  if (!n) return version != null && String(version).trim() !== '' ? 'inline' : 'unstamped';
  if (/\b(correct|corrector|seam|repair|hand)\b/i.test(n)) return 'other';
  if (/translation|modernization/i.test(n)) return 'inline';
  return 'other';
}

/** A short prompt label: "Plain Translation 22", "Standard Translation 21", "(no prompt stamp) v10". */
export function promptLabel(name, version) {
  const v = version == null || version === '' ? '' : String(version);
  const n = String(name ?? '').trim();
  if (!n) return v ? `(no prompt name) ${v.startsWith('v') ? v : 'v' + v}` : '(no prompt stamp)';
  return v ? `${n} ${v}` : n;
}

/** The book's first language, as promptArmFor reads it (lower case, before ; , / or a bracket). */
export const firstLanguage = (lang) => String(lang || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[;,/(]/)[0].trim() || 'unknown';

/**
 * Pure: roll the grouped write rows (one per model x prompt x lane x edit-site x book) up into page-work rows.
 * `groups`: [{ model, prompt, version, lane, edit_site, book_id, n }]; `langOf`: Map book_id -> book language.
 * Returns rows { model, prompt, arm, kind: 'read'|'edit', site, lane, language, pages, books } sorted by pages.
 */
export function rollUpWrites(groups, langOf = new Map(), { withLanguage = true } = {}) {
  const rows = new Map();
  for (const g of groups) {
    const kind = g.edit_site ? 'edit' : 'read';
    const prompt = promptLabel(g.prompt, g.version);
    const arm = armOfPrompt(g.prompt, g.version);
    const language = withLanguage ? firstLanguage(langOf.get(String(g.book_id))) : null;
    const key = [g.model ?? '', prompt, kind, g.edit_site ?? '', g.lane ?? '', language ?? ''].join('|');
    const r = rows.get(key) ?? { model: g.model ?? 'unknown', prompt, arm, kind, site: g.edit_site ?? null, lane: g.lane ?? null, ...(withLanguage ? { language } : {}), pages: 0, book_ids: new Set() };
    r.pages += g.n;
    if (g.book_id != null) r.book_ids.add(String(g.book_id));
    rows.set(key, r);
  }
  return [...rows.values()].map(({ book_ids, ...r }) => ({ ...r, books: book_ids.size })).sort((a, b) => b.pages - a.pages);
}

/** Pure: the stages' firing counts from the day's products (each null where no product is stored). */
export function stageFirings({ seamRows = [], notesDocs = null, translationRows = [], verdicts = null, checks = null }, stages) {
  const seamPass = seamRows.filter((r) => runFamily(r.run).startsWith('seam-pass'));
  const sum = (a, f) => a.reduce((s, r) => s + f(r), 0);
  const repair = translationRows.filter((r) => r.kind === 'edit' && r.site === SEAM_REPAIR_SITE);
  const by = (rows, key) => { const m = new Map(); for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1); return [...m].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n); };
  const out = {
    seam_pass: { count: sum(seamPass, (r) => Number(r.pages) || 0), unit: 'pages rewritten at a turn', parts: [{ label: 'book_events rows', n: seamPass.length }] },
    notes_step: notesDocs == null ? { count: null, why: 'the page_annotations read failed' } : { count: notesDocs.length, unit: 'notes documents (one per page)', parts: by(notesDocs, (d) => String(d.source)) },
    script_guard: { count: null, why: 'a refusal throws inside the writer and is logged on the box that ran it; nothing is stored to count' },
    boundary_detector: { count: null, why: 'translation-page-boundaries.mjs writes its report to a file on the box that ran it; nothing is stored to count' },
    seam_repair: { count: sum(repair, (r) => r.pages), unit: 'pages edited', parts: [{ label: 'books', n: sum(repair, (r) => r.books) }] },
    lane_judge: verdicts == null ? { count: null, why: 'the lane_judge_verdicts read failed' } : { count: verdicts.filter((v) => v.lane_judge).length, unit: 'verdicts' },
    production_pairs: verdicts == null ? { count: null, why: 'the lane_judge_verdicts read failed' } : { count: verdicts.filter((v) => v.pairs).length, unit: 'verdicts' },
    paired_fifths: checks == null ? { count: null, why: 'the book_checks read failed' } : { count: checks.filter((c) => /^pf-daily-/.test(c.run_id ?? '')).length, unit: 'books checked', parts: by(checks, (c) => runFamily(String(c.run_id ?? '')).replace(/-\d{4}-\d{2}-\d{2}.*$/, '')).slice(0, 4) },
    quality_score: { count: null, why: 'books.quality_score carries no date: nothing says when a score was written' },
  };
  // route-stages.mjs STAGES in its order; a stage this module has no product rule for is null, never 0.
  return stages.map((s) => ({ stage: s.id, label: s.label, ...(out[s.id] ?? { count: null, why: 'what-ran.mjs has no product rule for this stage yet' }) }));
}

/** Pure: per stage, how many live routes declare it yes / partial / no (route-stages.mjs routeStageTable()). */
export function declaredCounts(table) {
  const out = {};
  for (const s of table.stages) {
    const d = { yes: 0, partial: 0, no: 0, yes_routes: [] };
    for (const r of table.routes) {
      const c = r.stages[s.id];
      if (!c || c.runs === 'n/a') continue;
      if (c.runs === 'yes') { d.yes++; d.yes_routes.push(r.id); } else if (c.runs === 'partial') d.partial++; else d.no++;
    }
    out[s.id] = d;
  }
  return out;
}

// ── Mongo ────────────────────────────────────────────────────────────────────────────────────────────────────────

const oid = (date) => { const { ObjectId } = require('mongodb'); return new ObjectId(objectIdHexAt(date)); };
/** `prefix`: 'translation.' / 'ocr.' on a page, '' on a revision (its engine block is top level). */
const editSite = (prefix) => ({ $cond: [{ $ifNull: [`$${prefix}engine.run.edited_from`, false] }, { $ifNull: [`$${prefix}engine.call_site`, 'edit'] }, null] });

/** One field's writes on the day: current page stamps plus the overwritten versions kept in page_revisions. */
async function writesOf(db, field, { start, end }, timings) {
  let t = Date.now();
  const cur = await db.collection('pages').aggregate([
    { $match: { [`${field}.updated_at`]: { $gte: start, $lt: end } } },
    { $group: { _id: { model: `$${field}.model`, prompt: `$${field}.prompt_name`, version: `$${field}.prompt_version`, lane: { $ifNull: [`$${field}.lane`, `$${field}.source`] }, edit_site: editSite(`${field}.`), book_id: '$book_id' }, n: { $sum: 1 } } },
  ], { hint: { [`${field}.updated_at`]: -1 }, maxTimeMS: MAX_MS, allowDiskUse: true }).toArray();
  timings[`pages_${field}_ms`] = Date.now() - t;
  t = Date.now();
  const rev = await db.collection('page_revisions').aggregate([
    { $match: { _id: { $gte: oid(start) }, field, original_date: { $gte: start, $lt: end } } },
    { $group: { _id: { model: '$model', prompt: { $ifNull: ['$prompt_name', '$engine.prompt.name'] }, version: '$prompt_version', lane: { $ifNull: ['$lane', '$source'] }, edit_site: editSite(''), book_id: '$book_id' }, n: { $sum: 1 } } },
  ], { maxTimeMS: MAX_MS, allowDiskUse: true }).toArray();
  timings[`revisions_${field}_ms`] = Date.now() - t;
  return [...cur, ...rev].map((g) => ({ ...g._id, n: g.n }));
}

async function bookLanguages(db, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 1000) {
    const batch = ids.slice(i, i + 1000);
    const rows = await db.collection('books').find({ $or: [{ id: { $in: batch } }, { _id: { $in: batch } }] }, { projection: { id: 1, language: 1 }, maxTimeMS: MAX_MS }).toArray();
    for (const b of rows) { out.set(String(b.id ?? b._id), b.language); out.set(String(b._id), b.language); }
  }
  return out;
}

/**
 * What ran on the last full UTC day before `now`: { day, translation, ocr, stages, declared, timings_ms }.
 * `table`: route-stages routeStageTable() (passed in so the caller decides whether to read the crontabs).
 */
export async function measureWhatRan(db, { now = new Date(), table = null } = {}) {
  const day = lastFullUtcDay(now);
  const { start, end } = day;
  const timings = {};
  const trGroups = await writesOf(db, 'translation', day, timings);
  const ocrGroups = await writesOf(db, 'ocr', day, timings);
  let t = Date.now();
  const langOf = await bookLanguages(db, [...new Set(trGroups.filter((g) => !g.edit_site).map((g) => String(g.book_id)))]);
  timings.books_ms = Date.now() - t;
  const translation = rollUpWrites(trGroups, langOf);
  const ocr = rollUpWrites(ocrGroups, new Map(), { withLanguage: false });

  const slack = 3600_000;
  const idRange = { $gte: oid(new Date(start.getTime() - slack)), $lt: oid(new Date(end.getTime() + slack)) };
  const isoIn = (path) => ({ $or: [{ [path]: { $gte: start.toISOString(), $lt: end.toISOString() } }, { [path]: { $gte: start, $lt: end } }] });
  const safe = async (label, fn) => { const t0 = Date.now(); try { return await fn(); } catch (e) { console.error(`[what-ran] ${label}: ${e.message}`); return null; } finally { timings[`${label}_ms`] = Date.now() - t0; } };
  const [seamRows, notesDocs, verdicts, checks] = await Promise.all([
    safe('book_events', () => db.collection('book_events').find({ _id: idRange, type: SEAM_EVENT, at: { $gte: start, $lt: end } }, { projection: { _id: 0, run: '$details.run', pages: '$details.pages' }, maxTimeMS: MAX_MS }).toArray()),
    safe('page_annotations', () => db.collection('page_annotations').find({ _id: { $gte: oid(start), $lt: oid(end) }, source: /^notes-step\// }, { projection: { _id: 0, source: 1 }, maxTimeMS: MAX_MS }).toArray()),
    safe('lane_judge_verdicts', async () => {
      const [lj, pp] = await Promise.all([
        // all origins: this counts firings, not verdicts for a router; the filter names the origin (not 'test').
        db.collection('lane_judge_verdicts').countDocuments({ origin: { $ne: 'test' }, run_id: /^lane-judge-/, ...isoIn('judged_at') }, { maxTimeMS: MAX_MS }),
        // all origins: the production-pairs rows are test rows by design; this counts the judge's firings.
        db.collection('lane_judge_verdicts').countDocuments({ 'test.evidence': 'production-pairs', ...isoIn('test.judged_at') }, { maxTimeMS: MAX_MS }),
      ]);
      return [...Array(lj).fill({ lane_judge: true }), ...Array(pp).fill({ pairs: true })];
    }),
    safe('book_checks', () => db.collection('book_checks').find({ _id: idRange, ...isoIn('checked_at') }, { projection: { _id: 0, run_id: 1 }, maxTimeMS: MAX_MS }).toArray()),
  ]);
  // Imported here, not at the top: situation.mjs reads this module for formatWhatRan and must not load the lanes.
  const { STAGES } = await import('./route-stages.mjs');
  const stages = stageFirings({ seamRows: seamRows ?? [], notesDocs, translationRows: translation, verdicts, checks }, STAGES);
  if (seamRows == null) Object.assign(stages.find((s) => s.stage === 'seam_pass'), { count: null, why: 'the book_events read failed' });
  return { day: day.day, translation, ocr, stages, ...(table ? { declared: declaredCounts(table) } : {}), timings_ms: timings };
}
