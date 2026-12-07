// PRIOR ART: the 2026-12-01 hand swap (v3 #1472, PR #1510: ~70 files edited by one session after 11 h of down lanes),
//   scripts/lib/agy-bulk-model.mjs (the one bulk-model constant #1510 introduced; its SWAP PIN lines are what this edits),
//   scripts/eval/model-prior.mjs (step 0 of the new-model test: list price x tokens, reused here, not copied),
//   scripts/eval/route-judge-6740/paired-arm.mjs withinMargin (the #1557 stop rule, reused unchanged),
//   scripts/eval/capacity-1380/score-ocr.mjs cerOf/FLOOR (the #1380/#1476 page-read scorer, reused unchanged),
//   scripts/lib/router-binding.mjs (current.json, boundRoute, WAIVER_MAX_DAYS: the waiver format #1510 and #1515 use).
//   Nothing here calls a model or writes a store: the pure half of scripts/maintenance/model-swap.mjs, so it can be tested.
/**
 * The automatic model swap (v3 #1599). When Google withdraws the agy bulk model, the lanes stop: on 2026-12-01 every
 * agy lane was down ~11 h until a session tested Gemini 4 and moved them by hand (#1472, #1476). This module holds the
 * decisions of the scripted swap:
 *
 *   detect    a model is WITHDRAWN when `agy models` answers on at least one logged-in home, lists Gemini models,
 *             and does not list it, on two reads at least CONFIRM_MS apart. A failed or empty list (quota, network,
 *             a lost login) is no read at all, so ordinary errors never fire it. agy's own logs are not a signal:
 *             every call logs "model X is not recognized as a known model" at start-up, before it has fetched the
 *             list (gex45, 2026-12-02: 1,592 such lines in December for gemini-4-hydrogen-low, which was serving).
 *   candidates the Gemini models agy lists at effort low or medium, minus every model that has been the bulk model,
 *             cheapest predicted price first (step 0: list price x the withdrawn model's tokens per page).
 *   test      each candidate reads the sealed page-read panel (scripts/eval/model-swap/panel-ocr.json); every page is
 *             paired with the withdrawn model's STORED read (CER against the typed reference, usable at the floor).
 *             A page counts as gained or lost only when usable flips AND the CER moved by NOISE_CER or more (the
 *             reference's own spread; #1476: on 8 of 57 pages every arm scored the same CER).
 *   decide    withinMargin (the #1557 rule): P(within 5 points of the withdrawn model) >= 0.80 passes. Nothing else
 *             passes: no guess, no "least bad". If no candidate passes, the lanes stay down and the page says so.
 *   swap      the SWAP PIN lines move to the winner, the old model joins the withdrawn lists, the translation table's
 *             agy rows name the new engine (the old one goes to engine_history), and every router cell an agy bulk
 *             stage serves gets a waiver that ends 14 days later (WAIVER_MAX_DAYS) unless a session decides the cell.
 */
import { withinMargin } from '../eval/route-judge-6740/paired-arm.mjs';
import { agyRouteStage, agyTranslateEngine, isBulkStage } from './agy-bulk-model.mjs';
import { boundRoute, WAIVER_MAX_DAYS } from './router-binding.mjs';
import { priceRecord, listCostOfRow } from '../eval/model-prior.mjs';

/** Two reads of the model list at least this far apart before a withdrawal fires. */
export const CONFIRM_MS = 8 * 60_000;
/** A usable flip counts only when the CER moved at least this much (#1476: the references' own spread). */
export const NOISE_CER = 0.02;
/** The #1557 margin: the candidate may be up to this many points of usable share below the withdrawn model. */
export const MARGIN_POINTS = 5;
/** P(within the margin) a candidate needs. */
export const PASS_P = 0.8;

/** `agy models` stdout ("id<TAB>Name" a line, after a "Fetching..." line) -> [{ id, name }]. */
export function parseAgyModels(stdout) {
  return String(stdout || '').split('\n').map((l) => l.trim()).filter((l) => /^[a-z0-9][\w.-]*\t/.test(l))
    .map((l) => { const [id, ...rest] = l.split('\t'); return { id, name: rest.join(' ').trim() }; });
}

/** A list read counts only if it names at least one Gemini model: an empty or failed fetch says nothing. */
export const usableList = (models) => Array.isArray(models) && models.some((m) => /^gemini-/.test(m.id));

/**
 * One detector step for one model. `reads` = [{ home, models: [{id}] | null }]. `state` = the stored state for the
 * model (or null). Returns { state, status, fire }: status is 'listed' | 'no-read' | 'missing-unconfirmed' |
 * 'missing-confirmed' | 'fired'. `fire` is true exactly once per withdrawal (state.fired_at is then kept until the
 * model is listed again).
 */
export function withdrawalStep(model, reads, state, now = new Date(), { confirmMs = CONFIRM_MS } = {}) {
  const good = reads.filter((r) => usableList(r.models));
  const at = now.toISOString();
  if (!good.length) return { state: state ?? null, status: 'no-read', fire: false };
  const listed = good.filter((r) => r.models.some((m) => m.id === model)).map((r) => r.home);
  if (listed.length) return { state: null, status: 'listed', fire: false, listed };
  const homes = good.map((r) => r.home);
  if (state?.fired_at) return { state: { ...state, last_missing_at: at, homes }, status: 'fired', fire: false };
  const first = state?.first_missing_at ?? at;
  const confirmed = Date.parse(at) - Date.parse(first) >= confirmMs;
  const next = { model, first_missing_at: first, last_missing_at: at, homes, reads: (state?.reads ?? 0) + 1 };
  if (!confirmed) return { state: next, status: 'missing-unconfirmed', fire: false };
  return { state: { ...next, fired_at: at }, status: 'missing-confirmed', fire: true };
}

/** Effort of an agy model id ('gemini-4-neon-low' -> 'low'), or null. */
export const effortOf = (id) => String(id).match(/-(minimal|low|medium|high|xhigh|max)$/)?.[1] ?? null;

/**
 * The candidates for a swap: Gemini models agy lists at effort low or medium, not an orchestrator, and never a model
 * that has been the bulk model (`history`, which includes the one just withdrawn). Higher efforts think longer for
 * the same page and were never cheaper per usable page (#218: Hydrogen medium bought nothing over low).
 */
export function candidateModels(models, history) {
  return models.map((m) => m.id).filter((id) => /^gemini-/.test(id) && !/orchestrator/.test(id)
    && ['low', 'medium'].includes(effortOf(id)) && !history.includes(id));
}

/**
 * Step 0 for every candidate: predicted list $ per page read, from its own stored tokens per call when a run has
 * them (tokensRows: #1476 tokens.jsonl rows with arm/task/input/output/thinking), else the withdrawn model's tokens
 * at the candidate's list price. Returns the candidates sorted cheapest first (no price record: last), each with
 * { model, usd_per_page, ratio (to the withdrawn model at its own price), tokens_from, priced }.
 */
export function priceCandidates(cands, { records, tokensRows = [], withdrawn }) {
  const perPage = (model, priceModel) => {
    const rec = priceRecord(records, priceModel);
    if (!rec) return null;
    const rows = tokensRows.filter((r) => (r.arm ?? r.model) === model && (r.task ?? 'ocr') === 'ocr');
    if (!rows.length) return null;
    const usd = rows.map((r) => listCostOfRow(r, rec.list_price)).filter(Number.isFinite);
    return usd.length ? usd.reduce((a, b) => a + b, 0) / usd.length : null;
  };
  const base = perPage(withdrawn, withdrawn);
  const out = cands.map((model) => {
    const own = perPage(model, model);
    const inherited = own == null ? perPage(withdrawn, model) : null;
    const usd = own ?? inherited;
    return { model, usd_per_page: usd, ratio: usd != null && base ? usd / base : null,
      tokens_from: own != null ? 'its own stored calls' : inherited != null ? `${withdrawn}'s calls at its list price` : null,
      priced: usd != null };
  });
  return out.sort((a, b) => (a.priced === b.priced ? (a.usd_per_page ?? 0) - (b.usd_per_page ?? 0) || effortRank(a.model) - effortRank(b.model) : a.priced ? -1 : 1));
}
const effortRank = (id) => ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].indexOf(effortOf(id));

/**
 * Pair a candidate's panel reads with the withdrawn model's stored reads. `pages` = panel pages, `base` = stored rows
 * of the withdrawn model by page_id ({cer, usable}), `cand` = Map/obj page_id -> {cer, usable, read}. Only pages both
 * have count. Returns { n, base_k, cand_k, gained, lost, ties_by_noise, verdict (withinMargin), pass }.
 */
export function pairedVerdict(pages, base, cand, { noiseCer = NOISE_CER, margin = MARGIN_POINTS } = {}) {
  const get = (m, id) => (m instanceof Map ? m.get(id) : m[id]);
  let n = 0, bk = 0, ck = 0, gained = 0, lost = 0, noise = 0;
  const rows = [];
  for (const p of pages) {
    const b = get(base, p.page_id), c = get(cand, p.page_id);
    if (!b || !c) continue;
    n++; bk += b.usable ? 1 : 0; ck += c.usable ? 1 : 0;
    const flip = Boolean(b.usable) !== Boolean(c.usable);
    const moved = Math.abs((c.cer ?? 1) - (b.cer ?? 1)) >= noiseCer;
    if (flip && moved) { if (c.usable) gained++; else lost++; }
    else if (flip) noise++;
    rows.push({ page_id: p.page_id, language: p.language, kind: p.kind, base_cer: b.cer, cand_cer: c.cer, base_usable: b.usable, cand_usable: c.usable });
  }
  const verdict = withinMargin({ gained, lost, n, margin, stages: [] });
  return { n, base_k: bk, cand_k: ck, gained, lost, ties_by_noise: noise, verdict, pass: Boolean(verdict && verdict.p_within >= PASS_P), rows };
}

/** One JSON object on one line in the repo's hand style: {"k": "v", "k2": 1} (pad ' ' gives { "k": "v" }). */
export const oneLine = (o, pad = '') => `{${pad}${Object.entries(o).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(', ')}${pad}}`;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Edit one file's SWAP PIN lines: `bulk model` lines swap `from` for `to`; `withdrawn bulk models` lines add `from`
 * (a JS array literal or a bash ^(a|b)$ regex); `free models` lines add `to` to a bash ^(...)$ regex. Throws when a
 * pin line does not hold what it should, so a swap never ships half-applied. Returns { text, edits }.
 */
export function applyPins(text, { from, to }) {
  let edits = 0;
  const lines = String(text).split('\n').map((line) => {
    const kind = line.match(/SWAP PIN: (bulk model|withdrawn bulk models|free models)\b/)?.[1];
    if (!kind) return line;
    if (kind === 'bulk model') {
      if (!line.includes(`'${from}'`) && !line.includes(`-${from}}`) && !line.includes(`:-${from}`)) throw new Error(`SWAP PIN (bulk model) does not name ${from}: ${line.trim()}`);
      edits++; return line.split(from).join(to);
    }
    if (kind === 'withdrawn bulk models') {
      if (line.includes(`'${from}'`) || line.includes(esc(from))) return line;
      const js = line.replace(/\[([^\]]*)\]/, (_, inner) => `[${inner.trim() ? `${inner.trim()}, ` : ''}'${from}']`);
      if (js !== line && /Object\.freeze\(\[|= \[/.test(line)) { edits++; return js; }
      const sh = line.replace(/'\^\(([^']*)\)\$'/, (_, inner) => `'^(${inner}|${esc(from)})$'`);
      if (sh === line) throw new Error(`SWAP PIN (withdrawn) has no list to add ${from} to: ${line.trim()}`);
      edits++; return sh;
    }
    // free models
    if (line.includes(esc(to))) return line;
    const sh = line.replace(/'\^\(([^']*)\)\$'/, (_, inner) => `'^(${inner}|${esc(to)})$'`);
    if (sh === line) throw new Error(`SWAP PIN (free models) has no regex to add ${to} to: ${line.trim()}`);
    edits++; return sh;
  });
  return { text: lines.join('\n'), edits };
}

/**
 * The translation table's agy rows: `"engine": "<old engine>"` becomes the new engine, and the old one is put first in
 * that row's engine_history with the date and why. Line-based, so every other byte of the file stays.
 */
export function swapTranslationTable(text, { from, to, today, why }) {
  const oldE = agyTranslateEngine(from), newE = agyTranslateEngine(to);
  const lines = String(text).split('\n');
  let rows = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith(`"engine": "${oldE}"`)) continue;   // the row's own engine, never a history entry
    lines[i] = lines[i].replace(`"engine": "${oldE}"`, `"engine": "${newE}"`);
    const entry = oneLine({ engine: oldE, until: today, why }, ' ');
    const h = lines[i + 1] ?? '';
    if (/"engine_history": \[/.test(h)) lines[i + 1] = h.replace('"engine_history": [', `"engine_history": [${entry}, `);
    else lines.splice(i + 1, 0, `${lines[i].match(/^\s*/)[0]}"engine_history": [${entry}],`);
    rows++;
  }
  return { text: lines.join('\n'), rows };
}

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * The router cells the swap moves: every cell of the current table whose bound route an agy bulk stage reads (any
 * stage: agy-flash-low, agy-h4-low, ...), so whatever the lanes run there now runs on the new model. Each gets one
 * waiver, for every lane of the cell, from today to today + WAIVER_MAX_DAYS. Returns [{ cell, route, waiver }].
 */
export function swapWaivers(table, { from, to, today, why }) {
  const out = [];
  for (const [cell, row] of table.rows) {
    const route = boundRoute(row);
    if (!route || !String(route).split('>').some((s) => isBulkStage(s.split(/[@+]/)[0]))) continue;
    out.push({ cell, route, waiver: { cell, set: today, until: addDays(today, WAIVER_MAX_DAYS),
      reason: `v3 #1599 automatic model swap: ${from} withdrawn; the agy lanes run ${to} (route stage ${agyRouteStage(to)}) on this cell's bound route ${route}, whose k/n is not ${to}'s. ${why} Ends unless a session decides the cell on ${to}'s own lane verdicts before it lapses.` } });
  }
  return out;
}

/** The withdrawn-model page text a swap PR and ntfy carry: plain words, numbers, what happens next. */
export function swapSummary(r) {
  const L = [];
  if (r.pretend) L.push(`DRY RUN: the detector watched ${r.pretend}, a model name agy does not list, standing in for ${r.withdrawn}; the swap below ran as if ${r.withdrawn} had been withdrawn.`);
  L.push(`${r.pretend ?? r.withdrawn} is no longer listed by agy (first missing ${r.detected?.first_missing_at ?? '?'}, confirmed ${r.detected?.fired_at ?? '?'} on ${r.detected?.homes?.join(', ') ?? '?'}).`);
  for (const c of r.tested ?? []) {
    const v = c.paired?.verdict;
    L.push(`- ${c.model}: ${c.paired ? `${c.paired.cand_k}/${c.paired.n} usable against ${r.withdrawn}'s stored ${c.paired.base_k}/${c.paired.n}; ${c.paired.gained} pages gained, ${c.paired.lost} lost (${c.paired.ties_by_noise} flips inside the CER noise); difference ${v?.diff_points} points [${v?.ci95_points?.join(', ')}], P(within ${MARGIN_POINTS} points) ${v?.p_within}: ${c.paired.pass ? 'PASS' : 'no pass'}` : `not read (${c.error ?? 'error'})`}; predicted ${c.price?.ratio != null ? `${c.price.ratio.toFixed(1)}x` : 'unknown'} the withdrawn model's list $ a page${c.price?.tokens_from ? ` (${c.price.tokens_from})` : ''}.`);
  }
  L.push(r.winner ? `Lanes move to ${r.winner}.` : `No candidate passed: the lanes stay down, and nothing guesses.`);
  return L.join('\n');
}

/**
 * The failing tests of a vitest --reporter=json report, as "file > full name" (a file that failed to load: "file").
 * Paths relative to `root`, so two runs of the same tree compare.
 */
export function failedTests(report, root = '') {
  const rel = (f) => (root && String(f).startsWith(root) ? String(f).slice(root.length).replace(/^\/+/, '') : String(f));
  const out = new Set();
  for (const f of report?.testResults ?? []) {
    const bad = (f.assertionResults ?? []).filter((a) => a.status === 'failed');
    for (const a of bad) out.add(`${rel(f.name)} > ${a.fullName}`);
    if (f.status === 'failed' && !bad.length) out.add(rel(f.name));
  }
  return out;
}

/**
 * What the swap broke: tests failing on the swapped tree that passed on the same tree before the edits. The swap runs
 * the whole unit suite twice in one worktree, so a test that fails on this box either way (a missing native module, a
 * path) is not blamed on the swap, and a test that pins the old model anywhere in tests/ is.
 */
export const newFailures = (before, after) => [...after].filter((t) => !before.has(t)).sort();
