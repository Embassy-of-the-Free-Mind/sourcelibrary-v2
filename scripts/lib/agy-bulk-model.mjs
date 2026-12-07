// PRIOR ART: scripts/lib/agy-cli.mjs (AGY_QUOTA_MODEL, HEAVY_MODEL) and scripts/lib/ocr-routing.mjs (OCR_MODEL_AGY) each
// named the bulk model as a literal, as did ~25 lanes; agy-cli.mjs cannot hold this because ocr-routing.mjs (bundled
// into Next routes) must not import its node-only chain. This module has no imports.
//
// THE agy bulk model (v3 #1472): the one Gemini model every agy bulk lane runs on (first reads, corrections, re-reads,
// translation, enrichment, pictures, catalogue). gemini-3.8-flash-low until Google withdrew it about 00:25Z 2026-12-01;
// gemini-4-hydrogen-low since (Derek, 2026-12-01 ~11:00Z, on #1476's page reads: 43/57 usable against flash-low's 40/57,
// paired 4 better / 1 worse, p = 0.38; median CER 0.082 against 0.099; ~5.3e-6 of a pool-week a page, flash-low's cost).
// AGY_BULK_MODEL in the environment overrides it for one run. Keep agy-guard.sh FREE_GEMINI and its no-model default
// in step.
//
// Provenance: a writer records the model that RAN, so rows written from 2026-12-01 say gemini-4-hydrogen-low. The old
// name is never an alias for the new model.

//
// The automatic model swap (v3 #1599, scripts/maintenance/model-swap.mjs) edits the two SWAP PIN lines below and
// nothing else in this file: the default and the withdrawn list. Everything else here derives from them. Keep each on
// one line; tests/unit/model-swap-1599.test.ts fails when the pins and agy-guard.sh's disagree.
export const AGY_BULK_DEFAULT = 'gemini-4-hydrogen-low'; // SWAP PIN: bulk model
/** Models that were the bulk model and that Google withdrew, oldest first. History only: never run, never aliased. */
export const AGY_WITHDRAWN_BULK = Object.freeze(['gemini-3.8-flash-low']); // SWAP PIN: withdrawn bulk models

export const AGY_BULK_MODEL = process.env.AGY_BULK_MODEL || AGY_BULK_DEFAULT;
/** Every model that has been the bulk model, the current one first. A verdict filed under any of them is a bulk read. */
export const AGY_BULK_HISTORY = Object.freeze([AGY_BULK_DEFAULT, ...[...AGY_WITHDRAWN_BULK].reverse()].filter((m, i, a) => a.indexOf(m) === i));

/** The withdrawn bulk model. Kept only to read and label history (rows, route ids, measured cells). */
export const AGY_FLASH_LOW = 'gemini-3.8-flash-low';

/**
 * The router's stage name for an agy model: the route-id vocabulary of scripts/eval/estimator/router-table
 * (`agy-flash-low@4-written`, `lite>agy-flash-low`). A route id is an EVIDENCE key: k/n measured on flash-low stays
 * under agy-flash-low, and what Hydrogen writes is filed under agy-h4-low, never relabelled. agy-h4-low is the name
 * #218 gave Hydrogen low when it rated it (rules.json stages agy-h4low / agy-read-h4low; routes lite>agy-h4-low,
 * agy-h4-low-read), so the lanes' verdicts land beside that evidence.
 */
const STAGE = Object.freeze({ 'gemini-3.8-flash-low': 'agy-flash-low', 'gemini-4-hydrogen-low': 'agy-h4-low', 'gemini-4-hydrogen-medium': 'agy-h4-medium' });
export function agyRouteStage(model = AGY_BULK_MODEL) {
  return STAGE[model] ?? `agy-${String(model).replace(/^gemini-(\d+(\.\d+)?-)?/, '')}`;
}

/** The live agy stage name: agy-h4-low. */
export const AGY_ROUTE = agyRouteStage();

/**
 * A route id with its agy stage(s) named for `model`: ('agy-flash-low@4>agy-flash-low-written', 'gemini-4-hydrogen-low')
 * → 'agy-h4-low@4>agy-h4-low-written'. For a lane saying what it RUNS, and for filing a verdict under the
 * model that wrote the text. Never to restate a measured row.
 */
export function routeForModel(route, model = AGY_BULK_MODEL) {
  if (route == null) return route;
  return String(route).replace(BULK_STAGE_RE, agyRouteStage(model));
}

/** The agy route stage of every bulk model so far (agy-flash-low, agy-h4-low, ...), longest first so none eats another. */
const BULK_STAGES = [...new Set([AGY_FLASH_LOW, ...AGY_BULK_HISTORY].map((m) => agyRouteStage(m)))].sort((a, b) => b.length - a.length);
const BULK_STAGE_RE = new RegExp(BULK_STAGES.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
const BULK_STAGE_HEAD = new RegExp(`^(${BULK_STAGE_RE.source})\\b`);
/** True for a route stage read by a bulk model: agy-flash-low, agy-h4-low-written, the swapped-in model's stages. */
export const isBulkStage = (stage) => BULK_STAGE_HEAD.test(String(stage));

/** The agy translation engine id for a model: gemini-3.8-flash+agy-cli for 3.8 Flash low (its historic id), else <model>+agy-cli. */
export const agyTranslateEngine = (model = AGY_BULK_DEFAULT) => (model === AGY_FLASH_LOW ? 'gemini-3.8-flash+agy-cli' : `${model}+agy-cli`);
