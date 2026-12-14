#!/usr/bin/env node
// PRIOR ART: scripts/lib/stage-coverage.mjs — measures how many BOOKS each pipeline phase has reached (a census in Mongo);
// it does not say which QA stages a ROUTE runs. scripts/eval/estimator/router-table/lookup.py — prints a route's evidence
// and cost, not its stages (it now calls this). v3 #2166's body — the hand survey this replaces with a generated table.
// Searched: git grep "stage table", "route stages", "which stages"; scripts/eval/INDEX.md; ls scripts/lib scripts/audit.
/**
 * route-stages (#2166): which QA stages each live route runs, GENERATED from the code and config that gate them.
 *
 * Every row is computed by calling the gate itself or reading the file that schedules it, never kept by hand:
 *   seam_pass          readerArgs() in cli-translate-lane.mjs, called with the row: does the reader get --seam-pass=1?
 *   notes_step         promptArmFor() in plain-translation.mjs, called with the lane's model: PLAIN (notes come from the
 *                      notes step at cli-translate apply) or the inline-notes prompt (no notes step)
 *   script_guard       translation: writePageTranslation's stray-script refusal (translate-core.mjs), every writer;
 *                      OCR: cli-ocr.mjs apply's foreignScriptReason, which every CLI read (agy or Opus) passes through
 *   boundary_detector  an active crontab line running scripts/audit/translation-page-boundaries.mjs
 *   seam_repair        an active crontab line running scripts/maintenance/seam-repair-6742/lean.mjs (most-read books;
 *                      drift-only joins skipped, lean.mjs DRIFT_ONLY)
 *   lane_judge         an active crontab line running lane-judge-sampler.mjs nightly|run (rebuild alone judges nothing)
 *   production_pairs   production-pairs.json enabled + challengerFor() (production-pairs.mjs) for the row / cell, not
 *                      withdrawn from it
 *   paired_fifths      an active crontab line running scripts/audit/paired-fifths-daily.sh day (a sample of served books)
 *   quality_score      an active crontab line running scripts/workers/enrich-worker.mjs phase 7.5 (book level); --batch
 *                      and --agy runs return before the phases
 *
 * Crontabs read: lanes.mjs CRONTAB_SNAPSHOTS + infrastructure/cloudlayer-crontab (the repo's snapshots of each box's
 * crontab; a hand edit on a box that never reached the repo is invisible here, and so is a STOP file a script checks).
 *
 * Each cell: { runs: 'yes' | 'partial' | 'no' | 'n/a' | 'unknown', why, where: 'file:line' }. 'unknown' means the route
 * names an engine or reader this module cannot evaluate: tests/unit/route-stages.test.ts fails on it, so a new route or model
 * cannot appear without its stage row.
 *
 *   node scripts/lib/route-stages.mjs                 the table, route x stage (yes / part / no / n/a)
 *   node scripts/lib/route-stages.mjs --json          every cell with its why and file:line
 *   node scripts/lib/route-stages.mjs --json --language=Latin [--provider=bph]   + the translation row a book of that
 *                                                     language takes (translateLaneForBook), as `book_row`
 *   node scripts/lib/route-stages.mjs --json --book-json='{"language":…,"title":…,"image_source":{"provider":…}}'
 *                                                     the same for one book's own fields (lookup.py --book)
 *   node scripts/lib/route-stages.mjs --markdown      the table as GitHub markdown (the #2166 comment)
 *
 * Each route also carries `engine_status` { available, unavailable: [engine ids] } from infrastructure/engines.json
 * (#2182 step 2): a route whose engine cannot run today is still listed with its stages, marked "(engine off)". Its
 * books still route there and wait; nothing here or in the routers picks another engine.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readerArgs } from '../batch/cli-translate-lane.mjs';
import { promptArmFor } from './plain-translation.mjs';
import { CLI_TRANSLATE_LANES, translateLaneForBook } from './translation-routing.mjs';
import { GUARD_EXEMPT_SCRIPTS } from './stray-script.mjs';
import { loadPairsConfig, challengerFor, loadPairsTable, cellOpen } from './production-pairs.mjs';
import { CRONTAB_SNAPSHOTS } from './lanes.mjs';
import { enginesOrNull, nameStatus, routeStatus } from './engines.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TR_TABLE = 'scripts/lib/translation-routing-table.json';
const OCR_TABLE = 'scripts/lib/ocr-routing-table.json';
// The boxes' crontab snapshots of record (lanes.mjs CRONTAB_SNAPSHOTS), and cloudlayer's (kept by hand since 2026-10-28;
// it carries the paired-fifths and production-pairs judge lines). infrastructure/hetzner-crontab is STALE (#8283): not read.
export const CRONTABS = [...CRONTAB_SNAPSHOTS.map((c) => c.file), 'infrastructure/cloudlayer-crontab'];

export const STAGES = Object.freeze([
  { id: 'seam_pass', label: 'seam pass', task: 'translation' },
  { id: 'notes_step', label: 'notes step', task: 'translation' },
  { id: 'script_guard', label: 'script guard', task: 'both' },
  { id: 'boundary_detector', label: 'boundary detector', task: 'translation' },
  { id: 'seam_repair', label: 'nightly seam repair', task: 'translation' },
  { id: 'lane_judge', label: 'lane judge', task: 'both' },
  { id: 'production_pairs', label: 'production pairs', task: 'both' },
  { id: 'paired_fifths', label: 'paired fifths', task: 'both' },
  { id: 'quality_score', label: 'quality score', task: 'both' },
]);

// A batch translation route's model (translation-routing-table.json router_cells name routes, not models).
const BATCH_TRANSLATION_MODEL = Object.freeze({ flash3: 'gemini-3-flash-preview', 'flash-lite': 'gemini-3.1-flash-lite', lite: 'gemini-3.1-flash-lite' });
// The OCR readers a router cell can name (ocr-routing.mjs READER_MODEL); null = no CLI read (the stored Batch draft stands).
const OCR_READERS = new Set(['agy', 'opus', null]);

const src = new Map();
const read = (rel) => { if (!src.has(rel)) src.set(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8')); return src.get(rel); };

/** `file:line` of the first line matching `re`; throws if none, so a moved or removed gate fails the test, not silently. */
export function at(rel, re) {
  const lines = read(rel).split('\n');
  const i = lines.findIndex((l) => re.test(l));
  if (i < 0) throw new Error(`route-stages: ${rel} has no line matching ${re} (the gate moved: update route-stages.mjs)`);
  return `${rel}:${i + 1}`;
}

/** `file:line` of a routing-table row, or the file alone for a row not in it (a table a caller passed in). Rows, not gates. */
const esc = (x) => String(x).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
/** The pattern of a JSON key/value line in a routing or pairs table, for at() / rowAt(). */
const keyLine = (key, value) => new RegExp(`"${key}": "${esc(value)}"`);
const rowAt = (rel, re) => { try { return at(rel, re); } catch { return rel; } };

/** Active (uncommented) crontab lines matching `re`, and commented ones, each as { where, line }. */
export function cronLines(re, files = CRONTABS) {
  const active = [], commented = [];
  for (const rel of files) {
    if (!fs.existsSync(path.join(ROOT, rel))) continue;
    read(rel).split('\n').forEach((l, i) => {
      if (!re.test(l)) return;
      const t = l.trim();
      const row = { where: `${rel}:${i + 1}`, line: t };
      if (/^#\s*([0-9*@]|RETIRED|STOPPED)/.test(t) && /\.(mjs|sh)\b/.test(t)) commented.push(row);
      else if (!t.startsWith('#')) active.push(row);
    });
  }
  return { active, commented };
}

const cell = (runs, why, where = null) => ({ runs, why, where });
const NA = cell('n/a', 'not a translation route');

// ---- scheduled stages (crontabs) ------------------------------------------------------------------------------------

function scheduled() {
  const bd = cronLines(/translation-page-boundaries\.mjs/);
  const sr = cronLines(/seam-repair-6742\/lean\.mjs/);
  const lj = cronLines(/lane-judge-sampler\.mjs.*\s(nightly|run)\s/);
  const ljRebuild = cronLines(/lane-judge-sampler\.mjs.*\srebuild\s/);
  const pf = cronLines(/paired-fifths-daily\.sh.*\sday\b/);
  // enrich-worker --batch and --agy return before the phases (enrich-worker.mjs `if (BATCH_MODE)` / `if (AGY_MODE)`), and
  // --phase= other than all / 7.5 skips it: only a plain run scores.
  const qsAll = cronLines(/enrich-worker\.mjs/);
  const qs = { active: qsAll.active.filter((r) => !/enrich-worker\.mjs[^"']*\s--(batch|agy)\b/.test(r.line) && !/--phase=(?!all\b|7\.5\b)/.test(r.line)) };
  const early = [at('scripts/workers/enrich-worker.mjs', /^  if \(BATCH_MODE\) \{/), at('scripts/workers/enrich-worker.mjs', /^  if \(AGY_MODE\) \{/)];
  const maxJoins = sr.active[0]?.line.match(/--max-joins=(\d+)/)?.[1];
  return {
    boundary_detector: bd.active.length
      ? cell('yes', 'scheduled', bd.active[0].where)
      : cell('no', 'no crontab line runs scripts/audit/translation-page-boundaries.mjs: hand-run only' + (bd.commented[0] ? ` (commented out at ${bd.commented[0].where})` : ''),
        at('scripts/audit/translation-page-boundaries.mjs', /./)),
    seam_repair: sr.active.length
      ? cell('partial', `nightly, most-read books first, at most ${maxJoins ?? '?'} joins a night; a join whose only defect is drift is skipped (${at('scripts/maintenance/seam-repair-6742/lean.mjs', /^export const DRIFT_ONLY/)})`, sr.active[0].where)
      : cell('no', 'no crontab line runs seam-repair-6742/lean.mjs', null),
    lane_judge: lj.active.length
      ? cell('partial', `a nightly sample of the lanes lane-judge-sampler.mjs LANES stamps (${at('scripts/eval/lane-judge-sampler.mjs', /^export const LANES/)}); Opus routes are never sampled`, lj.active[0].where)
      : cell('no', 'no crontab line judges (lane-judge-sampler.mjs nightly|run)' + (lj.commented[0] ? `; stopped at ${lj.commented[0].where}` : '')
        + (ljRebuild.active[0] ? `; ${ljRebuild.active[0].where} runs rebuild only (binds the table from stored verdicts, judges nothing)` : ''), lj.commented[0]?.where ?? null),
    paired_fifths: pf.active.length
      ? cell('partial', `a sample of served books by language x form, whatever route wrote them (scheduled at ${pf.active.map((r) => r.where).join(', ')}); a STOP file in the round's base dir on the box pauses it (${at('scripts/audit/paired-fifths-daily.sh', /if \[ -f "\$BASE\/STOP" \]/)}), and this table cannot see it`, pf.active[0].where)
      : cell('no', 'no crontab line runs paired-fifths-daily.sh day' + (pf.commented[0] ? ` (commented out at ${pf.commented[0].where})` : ''), null),
    quality_score: qs.active.length
      ? cell('yes', 'book level: enrich-worker phase 7.5 scores any book with a summary and no quality_score, whatever route wrote it', qs.active[0].where)
      : cell('no', `no crontab line runs enrich-worker.mjs phase 7.5 (the scheduled runs, ${qsAll.active.map((r) => r.where).join(', ') || 'none'}, are --batch / --agy, which return before the phases: ${early.join(', ')})`,
        at('scripts/workers/enrich-worker.mjs', /^  if \(RUN_PHASE_7_5\) \{/)),
  };
}

// ---- production pairs -----------------------------------------------------------------------------------------------

function pairsCell(cfg, table, fn, key) {
  const file = 'scripts/lib/production-pairs.json';
  if (!cfg.enabled) return cell('no', 'production-pairs.json enabled: false', at(file, /"enabled":/));
  const ch = challengerFor(cfg, fn, key);
  if (!ch) return cell('no', `no challenger names ${fn === 'ocr' ? 'cell' : 'row'} ${key} (production-pairs.json challengers)`, at('scripts/lib/production-pairs.mjs', /^export function challengerFor/));
  const w = ch.withdrawn_from?.[key];
  if (w) return cell('no', `challenger ${ch.id} withdrawn ${w.on} (#${w.issue})`, at(file, keyLine('id', ch.id)));
  const q = cellOpen(cfg, fn, key, table);
  if (q === 0) return cell('no', `challenger ${ch.id}, but q = 0 for this cell: no book is drawn`, at(file, keyLine('id', ch.id)));
  return cell('partial', `a seeded share of new books' pages also read by challenger ${ch.id} (${ch.route ?? ch.table_route}), judged daily`, at(file, keyLine('id', ch.id)));
}

// ---- translation routes ---------------------------------------------------------------------------------------------

/** A representative book for a routing row: its first language, else a language no earlier row takes. */
function bookOfRow(row) {
  const lang = row.match?.language_prefix?.[0] ?? 'spanish';
  return { language: lang[0].toUpperCase() + lang.slice(1), ...(row.match?.provider ? { provider: row.match.provider } : {}) };
}

function translationStages({ id, channel, engine, model, row, language }, sched, cfg, table) {
  const out = {};
  const book = { language };
  const lane = channel === 'cli' ? CLI_TRANSLATE_LANES[engine] : null;
  if (channel === 'cli' && !lane) {
    for (const s of STAGES) out[s.id] = cell('unknown', `engine ${engine} is not a CLI_TRANSLATE_LANES lane: route-stages cannot evaluate it`);
    return out;
  }
  if (channel === 'batch' && !model) {
    for (const s of STAGES) out[s.id] = cell('unknown', `batch route ${id}: no model known (route-stages.mjs BATCH_TRANSLATION_MODEL)`);
    return out;
  }
  const m = lane ? lane.model : model;
  // seam pass: the lane's own reader argv
  if (channel !== 'cli') out.seam_pass = cell('no', 'batch channel: the Batch collector writes pages one by one, no seam pass', at('scripts/batch/cli-translate-lane.mjs', /^export function readerArgs/));
  else {
    const argv = readerArgs({ engine, model: m, reader: lane.reader, row }, { ids: 'IDS', dir: 'DIR', job: 'JOB' });
    if (argv.includes('--seam-pass=1')) out.seam_pass = cell('yes', `after the reads, every turn between two calls${argv.includes('--seam-edit-before=1') ? ' (may edit the page before a run)' : ''}`, rowAt(TR_TABLE, keyLine('id', row.id)));
    else if (engine === 'claude-opus-5-5') out.seam_pass = cell('no', 'Opus reads go to claude-translate.mjs without --cli=agy, and the seam pass runs on agy text reads only', at('scripts/batch/claude-translate.mjs', /const SEAM_PASS = CLI === 'agy'/));
    else if (!row.per_call) out.seam_pass = cell('no', 'row has no per_call: its pages go to the one-page reader (cli-translate.mjs), which has no seam pass', at('scripts/batch/cli-translate-lane.mjs', /if \(lane\.row\?\.per_call\)/));
    else out.seam_pass = cell('no', 'row has no seam_pass', rowAt(TR_TABLE, keyLine('id', row.id)));
  }
  // notes step: the prompt arm the reader picks for this model and book
  const arm = promptArmFor({ model: m, book, env: {} });
  const where = at('scripts/lib/plain-translation.mjs', /^export function promptArmFor/);
  out.notes_step = channel !== 'cli'
    ? cell('no', 'batch channel: the Batch prompt keeps inline notes; the notes step runs only at cli-translate apply', where)
    : arm.arm === 'plain'
      ? cell('yes', `PLAIN prompt (${arm.why}); notes written by the notes step at cli-translate apply (${at('scripts/batch/cli-translate.mjs', /process\.env\.NOTES_STEP !== 'off'/)})`, where)
      : cell('no', `inline-notes prompt, no notes step: promptArmFor says "${arm.why}"`, where);
  out.script_guard = cell('yes', `writePageTranslation refuses stray non-Latin letters in the English (${[...GUARD_EXEMPT_SCRIPTS].join(' and ')} letters exempt)`,
    at('scripts/lib/translate-core.mjs', /const stray = strayScriptVerdict\(/));
  out.boundary_detector = sched.boundary_detector;
  out.seam_repair = sched.seam_repair;
  out.lane_judge = engine === 'claude-opus-5-5' && sched.lane_judge.runs !== 'no' ? cell('no', 'Opus routes are never sampled (Opus is the judge)', sched.lane_judge.where) : sched.lane_judge;
  out.production_pairs = channel === 'cli' ? pairsCell(cfg, table, 'translation', row.id) : cell('no', 'production pairs pair the CLI lanes only', at('scripts/lib/production-pairs.mjs', /^export function challengerFor/));
  out.paired_fifths = sched.paired_fifths;
  out.quality_score = sched.quality_score;
  return out;
}

// ---- OCR routes -----------------------------------------------------------------------------------------------------

function ocrStages(c, sched, cfg, table) {
  const out = {};
  const reader = c.reads?.reader ?? null;
  if (!OCR_READERS.has(reader)) {
    for (const s of STAGES) out[s.id] = cell('unknown', `reader ${reader} is not one route-stages knows (agy, opus, none)`);
    return out;
  }
  for (const s of STAGES) if (s.task === 'translation') out[s.id] = NA;
  out.script_guard = reader
    ? cell('yes', `cli-ocr.mjs apply refuses a read in a script foreign to the book (foreignScriptReason); every ${reader} read is written through it`, at('scripts/batch/cli-ocr.mjs', /const foreign = foreignScriptReason\(/))
    : cell('no', `route ${c.route} has no CLI read: the stored Batch draft stands, and the Batch collector has no foreign-script guard`, rowAt(OCR_TABLE, keyLine('cell', c.cell)));
  out.lane_judge = reader === 'opus' && sched.lane_judge.runs !== 'no' ? cell('no', 'Opus routes are never sampled (Opus is the judge)', sched.lane_judge.where) : sched.lane_judge;
  out.production_pairs = pairsCell(cfg, table, 'ocr', c.cell);
  out.paired_fifths = sched.paired_fifths;
  out.quality_score = sched.quality_score;
  return out;
}

// ---- the table ------------------------------------------------------------------------------------------------------

/**
 * Every live route with its stages: translation routing rows, translation router cells, OCR router cells.
 * `tr` / `ocr`: the two routing tables (default: the checkout's), injectable so a test can add a route.
 */
/** { available, unavailable: [engine ids] } for one route (engines.json, #2182); available when the file cannot be read. */
function engineStatusOf(engines, { name = null, route = null }) {
  if (!engines) return { available: true, unavailable: [], note: 'infrastructure/engines.json could not be read' };
  const st = route != null ? routeStatus(engines, route) : nameStatus(engines, name);
  return { available: st.available, unavailable: st.unavailable.map((e) => e.id) };
}

export function routeStageTable({ tr = JSON.parse(read(TR_TABLE)), ocr = JSON.parse(read(OCR_TABLE)), engines = enginesOrNull().table } = {}) {
  const sched = scheduled();
  const cfg = loadPairsConfig();
  const table = loadPairsTable(cfg);
  const routes = [];
  for (const row of tr.rows) {
    const channel = row.channel === 'cli' ? 'cli' : 'batch';
    const book = bookOfRow(row);
    routes.push({ task: 'translation', kind: 'routing row', id: row.id, engine: row.engine, channel, per_call: row.per_call ?? null,
      languages: row.match?.any ? ['any'] : row.match?.language_prefix ?? [], provider: row.match?.provider ?? null,
      engine_status: engineStatusOf(engines, { name: row.engine }),
      stages: translationStages({ id: row.id, channel, engine: row.engine, model: channel === 'batch' ? row.engine : null, row, language: book.language }, sched, cfg, table) });
  }
  // The default: the Batch engine of a book no row takes (today a Loeb-flagged book), and the reader-request fallback.
  if (tr.default?.engine) {
    routes.push({ task: 'translation', kind: 'default', id: 'default', engine: tr.default.engine, channel: 'batch', languages: ['any'],
      engine_status: engineStatusOf(engines, { name: tr.default.engine }),
      stages: translationStages({ id: 'default', channel: 'batch', engine: tr.default.engine, model: tr.default.engine, row: null, language: 'Spanish' }, sched, cfg, table) });
  }
  for (const c of tr.router_cells || []) {
    const lang = c.cell.split('-')[0];
    routes.push({ task: 'translation', kind: 'router cell', id: c.cell, engine: BATCH_TRANSLATION_MODEL[c.route] ?? c.route, channel: 'batch', route: c.route,
      languages: [lang], engine_status: engineStatusOf(engines, { route: c.route }), stages: translationStages({ id: c.cell, channel: 'batch', engine: c.route, model: BATCH_TRANSLATION_MODEL[c.route], row: null, language: lang }, sched, cfg, table) });
  }
  for (const c of ocr.router_cells || []) {
    routes.push({ task: 'ocr', kind: 'router cell', id: c.cell, route: c.route, reader: c.reads?.reader ?? null, draft: c.reads?.draft ?? null,
      languages: [c.cell.split('-')[0]], engine_status: engineStatusOf(engines, { route: c.route }), stages: ocrStages(c, sched, cfg, table) });
  }
  return { generated_by: 'scripts/lib/route-stages.mjs', stages: STAGES, routes };
}

/** The translation row this book takes, by the router itself (book: { language, title, publisher, image_source }). */
export function bookRow(book, tr = JSON.parse(read(TR_TABLE))) {
  const lane = translateLaneForBook(tr, book);
  return { channel: lane.channel, row: lane.row?.id ?? (lane.channel === 'batch' ? 'default' : null), engine: lane.engine };
}

const SHORT = { yes: 'yes', partial: 'part', no: 'NO', 'n/a': '·', unknown: '???' };

/** ' (engine off: <ids>)' for a route engines.json marks unavailable, else ''. */
export const engineOffMark = (r) => (r.engine_status && !r.engine_status.available ? ` (engine off: ${r.engine_status.unavailable.join(', ')})` : '');
const offNote = (t) => (t.routes.some((r) => engineOffMark(r)) ? 'engine off = its engine is unavailable in infrastructure/engines.json (#2182): its books wait, no other engine takes them' : null);

export function renderText(t) {
  const w = Math.max(...t.routes.map((r) => r.id.length)) + 2;
  const head = 'route'.padEnd(w) + 'task  ' + t.stages.map((s) => s.label.slice(0, 11).padEnd(12)).join('');
  const lines = [head];
  for (const r of t.routes) lines.push(r.id.padEnd(w) + (r.task === 'ocr' ? 'ocr   ' : 'tr    ') + t.stages.map((s) => SHORT[r.stages[s.id].runs].padEnd(12)).join('') + engineOffMark(r));
  if (offNote(t)) lines.push(offNote(t));
  return lines.join('\n');
}

export function renderMarkdown(t) {
  const md = ['| route | task | ' + t.stages.map((s) => s.label).join(' | ') + ' |', '|' + ' --- |'.repeat(t.stages.length + 2)];
  for (const r of t.routes) md.push(`| \`${r.id}\`${engineOffMark(r)} | ${r.task} | ` + t.stages.map((s) => SHORT[r.stages[s.id].runs]).join(' | ') + ' |');
  if (offNote(t)) md.push('', offNote(t));
  return md.join('\n');
}

async function main() {
  const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
  const t = routeStageTable();
  if (arg('book-json')) t.book_row = bookRow(JSON.parse(arg('book-json')));
  else if (arg('language')) t.book_row = bookRow({ language: arg('language'), ...(arg('provider') ? { image_source: { provider: arg('provider') } } : {}) });
  if (process.argv.includes('--json')) console.log(JSON.stringify(t));
  else if (process.argv.includes('--markdown')) console.log(renderMarkdown(t));
  else console.log(renderText(t));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
