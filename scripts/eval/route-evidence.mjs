#!/usr/bin/env node
// PRIOR ART: route-judge-6740/defect-rate.mjs inventory — the same counts and words(), but a one-off over packets in job
// scratch on the box that ran them, so it cannot be rerun and its rates stopped at 2026-10-30 (+ two hand-pooled sources).
// lane-judge-sampler.mjs export — live rows only, k/n only, and it is what the k/n floor already reads.
// backfill-test-verdicts.mjs — test verdict FILES into the store; this adds what it never read (QA verdicts that live
// only in book_checks) through the same testRow, and reads the whole store back out.
// maintenance/judge-verdicts-to-book-checks.mjs — the opposite direction (store to book_checks): its judged-pages rows
// are skipped here, because their verdicts are already in the store.
/**
 * route-evidence (#8283): every judged page, from a lane, a test or a QA draw, as defects per 1,000 words per router cell
 * and route, the one input of the router's decision (build.py decide_defects).
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/route-evidence.mjs ingest [--apply]
 *        book_checks QA verdicts that carry a severity per defect and the hash of the text read, as origin: 'test' rows
 *        of lane_judge_verdicts. Dry run by default. ADDITIVE ONLY: deterministic _id, insert, no update, no delete.
 *        A method that stores defects: [] on a page it calls serious has no severities and is skipped whole (a page
 *        break in page_findings is a defect, noteDefects; a `minor` page with none lacks only cosmetic ones).
 *        A check that read both stages gives two verdicts a page, the transcription's and the English's (qaVerdicts).
 *        A served page's OCR verdict (#1354) carries served_router: the router cell and the route that wrote the text
 *        the check read (servedCell), or why none. --pending-out FILE writes the rows --apply would insert.
 *   ... route-evidence.mjs export [--out=DIR] [--no-rates]
 *        the store to DIR/rows.jsonl.gz and DIR/coverage.json, then defect-rate.py --store-rows writes defect-rates.json.
 *        Served pages (basis served-sample) go to DIR/served-rows.jsonl.gz instead, rated by defect-rate.py --served-rows
 *        as defect-rates.json `served_sample`: shown by build.py, never decided on (eval-design.md §7, #1354).
 *        --pending=FILE reads ingest's --pending-out rows as if stored (a preview). Read-only on Mongo.
 *
 * A row counts when (reasons are counted in coverage.json, never silently dropped):
 *   - it is a judged item on the route judge's scale: accept, and defects with a severity (Step T's scale has no mapping);
 *   - selection is random (test rows) and it is not the sampler's flagged stratum;
 *   - it can be tied to the text judged (judgedHash);
 *   - routerKey finds its cell and route in rules.json.
 * The same text judged twice for a route is one page.
 *
 * Words come from the page's current text, so a row whose text was since rewritten is counted at the page's size now
 * (words_src: page); defect-rate.mjs made the same approximation for 168K of its 896K words.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testRow, verdictQuery, COLLECTION, SELECTIONS } from './lib/judge-rows.mjs';
import { SEVERITY_V2, isSureCritical, BREAK_KINDS } from '../lib/severity-rubric.mjs';
import { LANES } from './lane-judge-sampler.mjs';
import { REREAD_LANE, LITE_MODELS, firstReadLanguage } from '../batch/cli-ocr-lane.mjs';
import { GREEK_FIRST_READ_CELL, GREEK_PRE1600_CELL } from '../lib/router-binding.mjs';
import { PAIRS_EVIDENCE, pairedEvidence, loadPairsConfig } from '../lib/production-pairs.mjs';
import { TEXT_CHECK_FILTER } from '../lib/book-checks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RULES_PATH = 'scripts/eval/estimator/router-table/rules.json';
/** Production pairs as paired evidence (v3 #1381), written beside defect-rates.json; a rules.json cell `paired` entry can name it. */
export const PAIRS_SCORE = 'scripts/eval/estimator/router-table/production-pairs.json';
const SEV = ['cosmetic', 'misleads', 'wrong_text'];
const QA_INSTRUMENT = 'book_checks:';
const sha16 = (t) => crypto.createHash('sha256').update(String(t ?? '').trim()).digest('hex').slice(0, 16);
const cls = (d) => String(d.class || '').toUpperCase().match(/^[IOTDE]\d+/)?.[0] ?? 'E2';
/** The basis routerKey names for a served page (#1354). Its rows go to served-rows.jsonl.gz, never to rows.jsonl.gz. */
export const SERVED_BASIS = 'served-sample';

// ---- served pages (#1354) ------------------------------------------------------------------------------------------
// A book_checks page whose exposure was `served` at check time is credited to the route that WROTE the text the check
// read. Each such page was read under one route, on books the check queue chose (reads x risk, a 10% uniform stratum):
// UNPAIRED, so these rows never enter defect-rates.json `cells` (eval-design.md §7). defect-rate.py rates them in a
// separate `served_sample` block, and build.py shows that beside the decision (attach_served).

export const FLASH3_MODELS = Object.freeze(['gemini-3-flash-preview']);
/** books.language -> the router's cell prefix, for the frames named by stored text (`-lite`, `-flash3`). */
export const LANG_PREFIX = Object.freeze({
  Latin: 'latin', German: 'german', French: 'french', Greek: 'greek', Italian: 'italian', Spanish: 'spanish', Korean: 'korean',
  Russian: 'russian', Portuguese: 'portuguese', Danish: 'danish', Hindi: 'hindi', Tamil: 'tamil', Turkish: 'turkish',
  'Ottoman Turkish': 'ottoman', English: 'english', Hebrew: 'hebrew', Arabic: 'arabic', Sanskrit: 'sanskrit', Chinese: 'chinese',
  'Classical Chinese': 'chinese', Persian: 'persian', Japanese: 'japanese', Tibetan: 'tibetan', 'Middle English': 'middle-english',
  'Middle High German': 'mhg', 'Old French': 'old-french',
});
/** The Flash-Lite Chinese cell is `zh-lite` (#7568); every other frame keeps the language name. */
const litePrefix = (p) => (p === 'chinese' ? 'zh' : p);
/** Lanes lane-judge-sampler does not draw, whose cell and route rules.json names. years: the cell's frame by date. */
export const EXTRA_LANES = Object.freeze({
  reocr_bdrc_4523: { cell: 'tibetan-yigdzin', route: 'yigdzin' },
  'tib-correct-6560': { cell: 'tibetan-yigdzin', route: 'yigdzin>agy-flash-low' },
  'paddle-zh-guarded-2026-10': { cell: 'zh-frame-6871', route: 'paddle' },
  'ndl-koten-2026-09': { cell: 'japanese-manuscript-845', route: 'ndl-koten-v3', years: [1450, 1649] },
  'gpu-print-en-2026-10': { cell: 'english-blank-pre1800', route: 'lighton-written', years: [1400, 1799] },
});

export const yearOf = (b) => {
  for (const v of [b?.year, b?.published, b?.est_year]) { const m = /\b(\d{4})\b/.exec(String(v ?? '')); if (m) return +m[1]; }
  return null;
};

/**
 * The (cell base, route) that wrote a served page's text, or { unmapped: reason }. prov: the check's text_provenance
 * entry (check time); page: the page now ({ ocr: { pipeline, updated_at, engine } }); book: { language, year | published };
 * cells: the Set of rules.json cell ids. `ocr.pipeline` is read only while the OCR is still the text the check read
 * (ocr.updated_at unchanged); else only a model that never writes under a lane (Flash-Lite, 3 Flash) names a route.
 *   - a lane lane-judge-sampler knows (LANES): its cell and route; the re-read lane: `<lang>-lite`, agy-flash-low@N-read;
 *     Greek first reads: greek-print-1600on (router-binding GREEK_FIRST_READ_CELL); EXTRA_LANES;
 *   - no lane: Flash-Lite text -> `<lang>-lite` / lite; 3 Flash text -> `<lang>-flash3` / 3flash;
 *   - anything else (an Opus read with no lane stamp, an import, a lane with no router cell): unmapped, by reason.
 */
export function servedCell(prov, page, book, cells) {
  const lang = book?.language ?? null, model = prov?.ocr_model ?? null;
  // compared as instants (a Date from Mongo, a string from the check); a missing or unparseable time is never the same
  const ms = (t) => (t == null ? NaN : new Date(t).getTime());
  const same = !!page?.ocr && Number.isFinite(ms(prov?.ocr_updated_at)) && ms(page.ocr.updated_at) === ms(prov.ocr_updated_at);
  const pipeline = same ? page.ocr.pipeline ?? null : null;
  const prefix = LANG_PREFIX[lang] ?? null;
  const out = (cell, route, how) => (!cell || !route ? { unmapped: `${how}: no cell for ${lang ?? 'no language'}` }
    : cells.has(cell) ? { cell, route, how } : { unmapped: `no cell ${cell}` });
  if (pipeline) {
    const n = Number(page.ocr.engine?.run?.call_pages) || 1;
    if (pipeline === REREAD_LANE) return out(prefix && `${litePrefix(prefix)}-lite`, n > 1 ? `agy-flash-low@${n}-read` : 'agy-flash-low-read', pipeline);
    const L = LANES.find((l) => l.enabled && l.field === 'ocr' && l.stamp?.['ocr.pipeline'] === pipeline);
    if (L) {
      if (firstReadLanguage({ language: lang }) === 'grc' && /first-read/.test(pipeline)) {
        const y = yearOf(book);
        const [cell] = (y != null && y < 1600 ? GREEK_PRE1600_CELL : GREEK_FIRST_READ_CELL).split('/');
        return out(cell, n > 1 ? `agy-flash-low@${n}-read` : 'agy-flash-low-read', pipeline);
      }
      return out(L.cell(lang), typeof L.route === 'function' ? L.route(lang, page) : L.route, pipeline);
    }
    const X = EXTRA_LANES[pipeline];
    if (X) {
      const y = yearOf(book);
      if (X.years && !(y >= X.years[0] && y <= X.years[1])) return { unmapped: `${pipeline}: year ${y == null ? 'unknown' : y < X.years[0] ? 'before' : 'after'} the frame of ${X.cell}` };
      return out(X.cell, X.route, pipeline);
    }
    return { unmapped: `lane ${pipeline}` };
  }
  if (LITE_MODELS.includes(model)) return out(prefix && `${litePrefix(prefix)}-lite`, 'lite', 'model');
  if (FLASH3_MODELS.includes(model)) return out(prefix && `${prefix}-flash3`, '3flash', 'model');
  return { unmapped: same || !model ? `model ${model ?? 'none'}, no lane` : `model ${model}, text replaced since the check` };
}

/** A page-break finding (page_findings, no class) as the defect class it is (review-vocabulary CLASS_KIND). */
const BREAK_CLASS = Object.freeze({ wrong_leaf: 'I1', carry_over: 'I4', omission: 'O5' });
/** The stage a defect belongs to: its layer, else its class (O, I: the transcription; T: the English), else null. */
export const defectStage = (d) => (d.layer === 'english' ? 'translation' : d.layer ? 'ocr'
  : /^T/i.test(d.class || '') ? 'translation' : /^[OI]/i.test(d.class || '') ? 'ocr' : null);

/**
 * A note's defects with the method's page-break findings merged in. paired-fifths-check records a break (a dropped,
 * carried-over or wrong-leaf page edge) in page_findings, and in the note's defects only sometimes (#1354: about 660
 * OCR-stage breaks of 34,507 notes have no defect of their class). A break the defects lack is added as a wrong_text defect of its
 * class on its layer, so the hard floor's wrong-leaf classes see it.
 */
export function noteDefects(check, n) {
  const ds = Array.isArray(n.defects) ? n.defects : [];
  const f = (check.page_findings || []).find((x) => x.page_number === n.page_number);
  const out = [...ds];
  for (const e of f?.errors || []) {
    const c = !e.class && BREAK_KINDS.includes(e.kind) ? BREAK_CLASS[e.kind] : null;
    if (!c) continue;
    const layer = e.stage === 'translation' ? 'english' : 'transcription';
    if (out.some((d) => defectStage(d) === (layer === 'english' ? 'translation' : 'ocr') && cls(d) === c)) continue;
    out.push({ layer, class: c, severity: 'wrong_text', what: e.problem ?? e.kind, from: 'page_findings break' });
  }
  return out;
}

/**
 * What ties a verdict to the text it judged, or null. text_hash is the store's own. write.text_sha / write.text_hash
 * on an ITEM are the text the lane wrote and the judge read (#7866, judged-pages.md). A route judge id commits to the
 * text as a hash does, j + sha256(`cell:page:sha256(text.trim())`) (judge.mjs); so does a `<page>:<sha16>` id.
 */
export function judgedHash(r) {
  if (r.text_hash) return { hash: r.text_hash, by: 'text_hash' };
  if (r.kind === 'item' && (r.write?.text_sha || r.write?.text_hash)) return { hash: r.write.text_sha ?? r.write.text_hash, by: 'write' };
  const id = String(r.test?.verdict_id ?? '');
  if (/^j[0-9a-f]{10}$/.test(id)) return { hash: id, by: 'verdict_id' };
  const m = id.match(/:([0-9a-f]{16})(#|$)/);
  return m ? { hash: m[1], by: 'verdict_id' } : null;
}

/** Router cell ids and routes, with the evidence entries read backwards (as backfill-test-verdicts routerIndex). */
export function routerIndex(rules) {
  const cells = new Map(rules.cells.map((c) => [c.id, new Set(c.routes.map((r) => r.id))]));
  const ix = new Map();
  for (const c of rules.cells) for (const r of c.routes) {
    if (r.pilot && c.pilot) ix.set(`${rules.inputs.pilot}|${c.pilot}|${r.pilot}`, { cell: c.id, route: r.id });
    for (const e of r.evidence || []) ix.set(`${e.score}|${e.cell}|${e.route}`, { cell: c.id, route: r.id });
  }
  return { cells, ix, E: rules.route_evidence ?? {} };
}

/** The stored model of a Gemini-read Chinese page: its own row's, else another arm's on the same page. Map(page_id → model). */
export function zhStoredModels(rows) {
  const out = new Map();
  for (const r of rows) {
    const m = [r.settings?.model, r.settings?.draft_source, r.draft_model].find((x) => /flash/.test(x ?? ''));
    if (m && r.page_id) out.set(r.page_id, m);
  }
  return out;
}

/** A Gemini-read Chinese page's cell follows from its stored model (backfill-test-verdicts zhReocr). */
function geminiZh(r, I) {
  const m = I.zhStored?.get(r.page_id) ?? '';
  const base = /flash-lite/.test(m) ? { cell: 'zh-lite', d: 'lite' } : /3-flash/.test(m) ? { cell: 'chinese-flash3', d: '3flash' } : null;
  if (!base) return null;
  const route = String(r.route).replace(/^gemini-stored$/, base.d).replace(/^gemini>/, `${base.d}>`);
  return { cell: base.cell, route, basis: `stored model ${m}` };
}

/**
 * The (base cell, route) a row informs, or null. In order: the writer's hint; rules.json's own evidence entries; the row's
 * cell when it is a router cell; a served-text draw (#7866 study-7866/<cell>, #7263 study:<Language>/<script>), whose
 * route is the stored read; Gemini-read Chinese. Only a route rules.json lists, under rules.json route_evidence.aliases.
 */
export function routerKey(r, I) {
  const known = (cell, route, basis) => {
    const c = I.E.cell_aliases?.[cell] ?? cell, rt = I.E.aliases?.[route] ?? route, routes = I.cells.get(c);
    // a first-read cell's live routes are the `-written` ones: what the lane wrote, of the arm the test judged
    const id = routes?.has(`${rt}-written`) ? `${rt}-written` : rt;
    return routes?.has(id) ? { cell: c, route: id, basis } : null;
  };
  // a served page (#1354): its cell must be a router cell, its route need not be one the cell lists (a stored draft the
  // cell has since routed away from is still what readers get). Checked first: it never falls through to a deciding basis.
  if (r.served_router) return r.served_router.cell && I.cells.has(r.served_router.cell) ? { cell: r.served_router.cell, route: r.served_router.route, basis: SERVED_BASIS, listed: I.cells.get(r.served_router.cell).has(r.served_router.route) } : null;
  if (r.router && known(r.router.cell, r.router.route)) return known(r.router.cell, r.router.route, 'the writer');
  const qa = I.E.qa_lanes?.[`${r.route}|${r.lang}`];
  if (qa && String(r.cell).startsWith('qa:')) return known(qa.cell, qa.route, 'QA lane, rules.json qa_lanes');
  const viaRules = r.test?.evidence && I.ix.get(`${r.test.evidence}|${r.cell}|${r.route}`);
  if (viaRules) return { ...viaRules, basis: 'rules.json evidence entry' };
  const cell = String(r.cell ?? '');
  const own = known(cell.replace(/\/(print|manuscript|unknown)$/, ''), r.route, 'the row\'s cell');
  if (own) return own;
  const study = cell.match(/^study-7866\/(.+)$/);
  if (study) return known(study[1], r.route, '#7866 served draw');
  const lang = cell.match(/^study:([^/]+)\//);
  if (lang) {
    const name = I.E.study_language?.[lang[1]] ?? lang[1].toLowerCase();
    const engine = { lite: `${name}-lite`, '3flash': `${I.E.study_flash3?.[lang[1]] ?? name}-flash3`, yigdzin: 'tibetan-yigdzin' }[r.route];
    return engine ? known(engine, r.route, 'served draw, by language and stored read') : null;
  }
  if (r.cell_real === 'chinese-gemini/print' || /^chinese-gemini-(print|siku)/.test(cell)) {
    const g = geminiZh(r, I);
    return g && known(g.cell, g.route, g.basis);
  }
  return null;
}

/** Why a row does not count, or null. */
export function excludedBecause(r, I) {
  if (r.kind !== 'item') return 'not an item';
  // production pairs (v3 #1381) are rated as pairs in their own block, never pooled into a route's unpaired rows; and the
  // first month only measures (no route changes until they reproduce a decided cell's answer)
  if (r.test?.evidence === PAIRS_EVIDENCE) return 'production pair (rated as pairs)';
  const v = r.verdict;
  if (typeof v?.accept !== 'boolean' || !Array.isArray(v?.defects)) return 'not the route judge scale';
  if (v.defects.some((d) => !SEV.includes(d?.severity))) return 'a defect with no severity';
  if (r.origin === 'test' && r.selection !== 'random') return 'not a random draw';
  if ((r.test?.rep ?? 0) > 0) return 'a repeat';
  if (r.draw?.stratum === 'flagged') return 'flagged stratum';
  if (!judgedHash(r)) return 'no text hash';
  if (r.served_router && !routerKey(r, I)) return 'served page, no router cell';
  if (!routerKey(r, I)) return 'no router cell';
  return null;
}

/** One line of rows.jsonl.gz: what defect-rate.py reads. Pure. */
export function evidenceRow(r, I, { words = 0, words_src = null, script = 'unknown' } = {}) {
  const k = routerKey(r, I), { hash, by } = judgedHash(r), ds = r.verdict.defects;
  const count = (s) => ds.filter((d) => d.severity === s).length;
  const classes = {};
  for (const d of ds) { const c = `${cls(d)}:${SEV.includes(d.severity) ? d.severity : 'other'}`; classes[c] = (classes[c] ?? 0) + 1; }
  return { kind: 'item', run: r.lane ?? r.test?.id ?? 'store', source: r.lane ?? 'store', cell: `${k.cell}/${script}`, base: k.cell, script, route: k.route, basis: k.basis, book_id: r.book_id, page_id: r.page_id,
    verdict_id: r._id, text_hash: hash, hash_by: by, task: taskOf(r, k.cell), prompt: r.judge?.prompt_sha ?? null, accept: r.verdict.accept, fidelity: Number(r.verdict.fidelity) || null,
    n_cosmetic: count('cosmetic'), n_misleads: count('misleads'), n_wrong_text: count('wrong_text'), classes, words, words_src, stratum: r.draw?.stratum ?? null,
    ...(k.basis === SERVED_BASIS ? { served: { how: r.served_router.how, listed: k.listed } } : {}) };
}
const taskOf = (r, cell) => (/translat/.test(r.task ?? '') || /-tr(-|$)/.test(cell) ? 'translation' : 'ocr');

/**
 * Methods whose readers never recorded severities: a page they call `invented` or `sense-error` carries defects: [], so
 * their rows would read as zero defects. A whole method, because its clean pages alone would be a biased draw.
 */
export function methodsWithoutSeverity(checks) {
  const out = new Set();
  // a `minor` page with no defects lacks at most cosmetic ones, which no rate weighs (#1354: 8 of 34,507 paired-fifths
  // notes); a serious page whose only finding is a page break has that break as its defect (noteDefects)
  for (const k of checks) for (const n of k.page_notes || []) if (n.outcome && !['clean', 'minor'].includes(n.outcome) && !noteDefects(k, n).length) out.add(k.method_id);
  return out;
}

/**
 * The verdicts one book_checks row holds, as testRow inputs. judged-pages came FROM the store: never read back.
 * A check that read both stages (frame.stages [ocr, translation], as paired-fifths-check) holds two verdicts a page: the
 * transcription's (its defects on the transcription layer, the OCR hash, accept = no OCR-stage finding in page_findings,
 * test.arm 'ocr' so its _id is its own) and the English's (its English-layer defects, the translation hash). A page with a
 * defect of neither layer nor a classed stage is not split, and gives neither.
 * Each verdict carries `exposure` and `prov` (text_provenance) for ingest's served-page mapping; testRow drops them.
 */
export function qaVerdicts(check, language = null) {
  if (check.method_id === 'judged-pages' || check.frame?.source === 'lane_judge_verdicts') return [];
  const stages = check.frame?.stages ?? [];
  const both = stages.includes('ocr') && stages.includes('translation');
  const single = stages.includes('translation') ? 'translation' : 'ocr';
  const exposure = new Map((check.exposure || []).map((e) => [e.page_number, e.exposure]));
  const out = [];
  for (const n of check.page_notes || []) {
    const t = (check.text_provenance || []).find((x) => x.page_number === n.page_number);
    if (!Array.isArray(n.defects) || t?.hash_of !== 'judged text' || !t.page_id) continue;
    const all = noteDefects(check, n);
    // #656: a paired-fifths-check v3 defect carries only the rubric grade (severity_v2); its wrong_text is a sure critical.
    if (all.some((d) => !SEV.includes(d.severity) && !SEVERITY_V2.includes(d.severity_v2))) continue;
    if (both && all.some((d) => !defectStage(d))) continue;
    const f = (check.page_findings || []).find((x) => x.page_number === n.page_number);
    for (const stage of both ? ['ocr', 'translation'] : [single]) {
      const hash = stage === 'translation' ? t.translation_hash : t.ocr_hash;
      if (!hash) continue;
      const ds = both ? all.filter((d) => defectStage(d) === stage) : all;
      const v = String(n.verdict ?? '');
      const accept = both && stage === 'ocr' ? !f?.wrong_page && !(f?.errors || []).some((e) => e.stage === 'ocr')
        : v === 'accepted' || /English accepted/.test(v) ? true : v === 'not accepted' || /English not accepted/.test(v) ? false : n.outcome !== 'serious';
      const fidelity = both && stage === 'ocr' ? Number(v.match(/fidelity\s+(\d)/)?.[1]) || null : null;
      // A v3 defect has no old-scale severity; the judge-row tools count misleads / wrong_text. Map it, and say so: a sure
      // critical is wrong_text, a major or an unsure critical misleads, a minor cosmetic (#656).
      const legacy = ds.map((d) => (d.severity !== undefined ? d : { ...d, severity: isSureCritical(d) ? 'wrong_text' : d.severity_v2 === 'minor' ? 'cosmetic' : 'misleads', severity_from: 'severity_v2' }));
      const arm = both && stage === 'ocr' ? 'ocr' : check.frame?.lane ?? null;
      out.push({ kind: 'item', book_id: check.book_id, page_id: t.page_id, page_number: n.page_number, selection: SELECTIONS.includes(check.frame?.selection) ? check.frame.selection : 'unknown', cell: `qa:${check.frame?.lane ?? check.method_id}`,
        route: check.frame?.lane ?? check.method_id, lang: language, task: stage, test: { id: `qa:${check.method_id}:${check.run_id}`, record: check.evidence_path, arm, verdict_id: `${check._id}:${n.page_number}${arm === 'ocr' ? ':ocr' : ''}` },
        judge: { instrument: `${QA_INSTRUMENT}${check.method_id}@${check.method_version}`, model: check.reader?.model ?? null }, verdict: { accept, fidelity, defects: legacy, reader_note: n.note ?? null },
        outcome: { accept, wrong_text: legacy.some((d) => d.severity === 'wrong_text'), mapped_by: `book_checks page_notes (verdict ${n.verdict}, outcome ${n.outcome}${ds.some((d) => d.severity === undefined) ? '; wrong_text = a sure critical, #656' : ''}${both ? `; ${stage} layer` : ''})` },
        judged_at: check.checked_at, text_hash: hash, backfilled_at: new Date().toISOString(), exposure: exposure.get(n.page_number) ?? null, prov: t });
    }
  }
  return out;
}

/** The served_router of a served OCR verdict: { cell, route, how } or { unmapped }. null for anything else (#1354). */
export function servedRouter(f, { pages, books, cells }) {
  if (f.task !== 'ocr' || f.exposure !== 'served') return null;
  // one judge (#1354 comment 7258278661): Opus rows decide what is shown; another judge's sit beside, unmapped
  if (!/opus/i.test(f.judge?.model ?? '')) return { unmapped: `judge ${f.judge?.model ?? 'unknown'}, not Opus` };
  return servedCell(f.prov, pages.get(f.page_id), books.get(f.book_id), cells);
}

async function mongo() {
  const { MongoClient } = await import('mongodb');
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  return { c, db: c.db('bookstore') };
}

async function ingest() {
  const { c, db } = await mongo();
  try {
    const checks = await db.collection('book_checks').find({ 'page_notes.defects': { $exists: true }, method_id: { $ne: 'judged-pages' }, ...TEXT_CHECK_FILTER }).toArray();
    const unscored = methodsWithoutSeverity(checks);
    const scored = checks.filter((k) => !unscored.has(k.method_id));
    const books = new Map(), bids = [...new Set(scored.map((k) => k.book_id))];
    for (let i = 0; i < bids.length; i += 500) {
      const part = bids.slice(i, i + 500);
      // a book is looked up by id OR _id (book-deletion-and-identity.md: re-minted _ids)
      for (const b of await db.collection('books').find({ $or: [{ id: { $in: part } }, { _id: { $in: part } }] }, { projection: { id: 1, language: 1, published: 1, year: 1, est_year: 1 } }).toArray()) books.set(b.id || String(b._id), b);
    }
    const verdicts = scored.flatMap((k) => qaVerdicts(k, books.get(k.book_id)?.language ?? null));
    // the page now, for the writer of a served page's text (servedCell): only its OCR stamp
    const pages = new Map(), pids = [...new Set(verdicts.filter((f) => f.exposure === 'served' && f.task === 'ocr').map((f) => f.page_id))];
    for (let i = 0; i < pids.length; i += 1000)
      for (const p of await db.collection('pages').find({ id: { $in: pids.slice(i, i + 1000) } }, { projection: { _id: 0, id: 1, 'ocr.pipeline': 1, 'ocr.updated_at': 1, 'ocr.engine.run.call_pages': 1 } }).toArray()) pages.set(p.id, p);
    const cells = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, RULES_PATH), 'utf8')).cells.map((c) => c.id));
    const served = { mapped: 0, unmapped: {} };
    const rows = verdicts.map((f) => {
      const sr = servedRouter(f, { pages, books, cells });
      if (sr?.unmapped) served.unmapped[sr.unmapped] = (served.unmapped[sr.unmapped] ?? 0) + 1; else if (sr) served.mapped++;
      return sr ? { ...testRow(f), served_router: sr } : testRow(f);
    });
    // all origins: an _id dedupe before insert, not a read of evidence (as lane-judge-sampler)
    const have = new Set((await db.collection(COLLECTION).find(verdictQuery({ _id: { $in: rows.map((r) => r._id) } }, { tests: true }), { projection: { _id: 1 } }).toArray()).map((r) => r._id));
    const fresh = rows.filter((r) => !have.has(r._id));
    const by = {}; for (const r of fresh) by[r.test.id] = (by[r.test.id] ?? 0) + 1;
    console.log(`methods with no severities, skipped: ${[...unscored].join(', ') || 'none'}`);
    console.log(`book_checks rows with defects: ${scored.length}; verdicts with severity and hash: ${rows.length}; already in the store: ${have.size}; to insert: ${fresh.length}`);
    console.log(JSON.stringify(by, null, 1));
    const top = Object.entries(served.unmapped).sort((a, b) => b[1] - a[1]).slice(0, 25);
    console.log(`served OCR pages (#1354): ${served.mapped} credited to a router cell; unmapped ${Object.values(served.unmapped).reduce((a, b) => a + b, 0)}, largest: ${JSON.stringify(Object.fromEntries(top), null, 1)}`);
    if (process.argv.includes('--pending-out')) {
      // the rows --apply would insert, for `export --pending=FILE` to preview without writing the store
      const file = process.argv[process.argv.indexOf('--pending-out') + 1];
      fs.writeFileSync(file, zlib.gzipSync(fresh.map((x) => JSON.stringify(x)).join('\n') + '\n'));
      console.log(`pending rows -> ${file}`);
    }
    if (!process.argv.includes('--apply')) { console.log('dry run: --apply inserts'); return; }
    if (fresh.length) await db.collection(COLLECTION).insertMany(fresh, { ordered: false });
    console.log(`inserted ${fresh.length}`);
  } finally { await c.close(); }
}

/** Words of a page's text (defect-rate.mjs words), and whether that text is the one judged. */
async function pageTexts(db, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 500) {
    for (const p of await db.collection('pages').find({ id: { $in: ids.slice(i, i + 500) } }, { projection: { _id: 0, id: 1, 'ocr.data': 1, 'translation.data': 1 } }).toArray())
      out.set(p.id, { ocr: p.ocr?.data ?? '', translation: p.translation?.data ?? '' });
  }
  return out;
}

async function doExport() {
  const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
  const OUT = path.resolve(arg('out') || path.join(process.env.JOB_SCRATCH || os.tmpdir(), 'route-evidence'));
  fs.mkdirSync(OUT, { recursive: true });
  const { words } = await import('./route-judge-6740/defect-rate.mjs');
  const { classifyPages } = await import('./router-next-7263/script-type.mjs');
  const I = routerIndex(JSON.parse(fs.readFileSync(path.join(ROOT, RULES_PATH), 'utf8')));
  const { c, db } = await mongo();
  try {
    // tests: true — every origin is evidence for the route it judged; that is this file's purpose (judge-rows.mjs)
    const all = await db.collection(COLLECTION).find(verdictQuery({ kind: 'item' }, { tests: true }), { projection: { usage: 0 } }).toArray();
    if (arg('pending')) {
      // a preview: the rows `ingest --pending-out FILE` would insert, read as if they were stored. Writes nothing to Mongo.
      const have = new Set(all.map((r) => r._id));
      const extra = zlib.gunzipSync(fs.readFileSync(arg('pending'))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => !have.has(r._id) && r.kind === 'item');
      console.log(`--pending: ${extra.length} rows not in the store, read as if stored`);
      all.push(...extra);
    }
    I.zhStored = zhStoredModels(all);
    const reasons = {}, why = {}, kept = [];
    for (const r of all) {
      const e = excludedBecause(r, I);
      if (e) { reasons[e] = (reasons[e] ?? 0) + 1; (why[e] ??= {}); const k = `${r.lane}|${r.cell}|${r.route}`; why[e][k] = (why[e][k] ?? 0) + 1; } else kept.push(r);
    }
    const seen = new Map();
    for (const r of kept.sort((a, b) => String(a.judged_at ?? a.test?.judged_at).localeCompare(String(b.judged_at ?? b.test?.judged_at)))) {
      const k = routerKey(r, I);
      // served and deciding rows dedupe apart: a served page must never displace a deciding row of the same text
      seen.set(`${k.basis === SERVED_BASIS ? 'served' : 'decide'}|${r.page_id}|${k.cell}|${k.route}|${judgedHash(r).hash}`, r);
    }
    const rows = [...seen.values()];
    const ids = [...new Set(rows.map((r) => r.page_id).filter(Boolean))];
    const texts = await pageTexts(db, ids), scripts = await classifyPages(db, ids);
    const out = rows.map((r) => {
      const k = routerKey(r, I), field = taskOf(r, k.cell) === 'translation' ? 'translation' : 'ocr', t = texts.get(r.page_id)?.[field] ?? '';
      const raw = { printed: 'print', handwritten: 'manuscript', typescript: 'print', mixed: 'print' }[r.script_type] ?? r.script_type;
      const script = ['print', 'manuscript'].includes(raw) ? raw : scripts.get(r.page_id)?.cls ?? 'unknown';
      const own = sha16(t) === judgedHash(r).hash;
      return evidenceRow(r, I, { words: words(t), words_src: t ? (own ? 'candidate' : 'page') : null, script });
    });
    // served pages (#1354) are a file of their own: rows.jsonl.gz is what decides, and a served row must never reach it
    const decide = out.filter((x) => x.basis !== SERVED_BASIS), servedRows = out.filter((x) => x.basis === SERVED_BASIS);
    const gz = path.join(OUT, 'rows.jsonl.gz'), sgz = path.join(OUT, 'served-rows.jsonl.gz');
    fs.writeFileSync(gz, zlib.gzipSync(decide.map((x) => JSON.stringify(x)).join('\n') + '\n'));
    fs.writeFileSync(sgz, zlib.gzipSync(servedRows.map((x) => JSON.stringify(x)).join('\n') + '\n'));
    const tally = (xs, f) => xs.reduce((m, x) => { m[f(x)] = (m[f(x)] ?? 0) + 1; return m; }, {});
    const servedUnmapped = tally(all.filter((r) => r.served_router?.unmapped), (r) => r.served_router.unmapped);
    const coverage = { generated_at: new Date().toISOString(), store_items: all.length, counted_rows: kept.length, one_per_text: decide.length, excluded: reasons, by_lane: tally(decide, (x) => x.source), hash_by: tally(decide, (x) => x.hash_by), router_basis: tally(decide, (x) => x.basis), words_src: tally(decide, (x) => x.words_src), script: tally(decide, (x) => x.script),
      served: { _about: 'book_checks pages served at check time, credited to the route that wrote their text (#1354): served-rows.jsonl.gz, rated apart (defect-rates.json served_sample), never in cells', one_per_text: servedRows.length, by_method: tally(servedRows, (x) => x.run.replace(/^test:qa:/, '').split(':')[0]), how: tally(servedRows, (x) => x.served.how), route_not_listed: servedRows.filter((x) => !x.served.listed).length, unmapped: Object.fromEntries(Object.entries(servedUnmapped).sort((a, b) => b[1] - a[1])) } };
    // production pairs (v3 #1381): rated as pairs, in a score file of their own beside defect-rates.json
    // in the router table's terms (#1792): table cells and route ids from production-pairs.json; what it cannot name is `unmapped`
    const pp = pairedEvidence(all.filter((r) => r.test?.evidence === PAIRS_EVIDENCE), { cfg: loadPairsConfig() });
    coverage.production_pairs = { rows: all.filter((r) => r.test?.evidence === PAIRS_EVIDENCE).length, pages_one_armed: pp.pages_one_armed, unmapped: pp.unmapped, pairs: Object.fromEntries(Object.entries(pp.cells).flatMap(([cell, c]) => Object.entries(c.paired).map(([k, v]) => [`${cell} ${k}`, `n ${v.n} (${v.books} books)`]))) };
    fs.writeFileSync(path.join(OUT, 'production-pairs.json'), JSON.stringify(pp, null, 1) + '\n');
    if (!process.argv.includes('--no-rates')) fs.writeFileSync(path.join(process.env.ROUTE_EVIDENCE_CWD || ROOT, PAIRS_SCORE), JSON.stringify(pp, null, 1) + '\n');
    fs.writeFileSync(path.join(OUT, 'coverage.json'), JSON.stringify(coverage, null, 1));
    fs.writeFileSync(path.join(OUT, 'excluded-detail.json'), JSON.stringify(why, null, 1));
    console.log(JSON.stringify(coverage, null, 1));
    if (!process.argv.includes('--no-rates')) {
      const py = spawnSync('python3', ['scripts/eval/route-judge-6740/defect-rate.py', '--store-rows', gz, '--served-rows', sgz, '--coverage', path.join(OUT, 'coverage.json')], { cwd: process.env.ROUTE_EVIDENCE_CWD || ROOT, stdio: 'inherit' });
      if (py.status !== 0) throw new Error('defect-rate.py --store-rows failed');
    }
  } finally { await c.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  if (cmd === 'ingest') await ingest();
  else if (cmd === 'export') await doExport();
  else { console.error('usage: route-evidence.mjs ingest [--apply] [--pending-out FILE] | export [--out=DIR] [--no-rates] [--pending=FILE]'); process.exit(2); }
}
