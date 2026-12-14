#!/usr/bin/env node
// PRIOR ART: scripts/lib/model-pricing.mjs (MODEL_PRICING: CASH prices for the paid API, read by cost reports; no
//   subscription model belongs there, so the list price used as a prior lives in route-costs.json `price_records`);
//   scripts/audit/spend-reconcile.mjs (googleToken / fetchSkus / resolvePrice: the Cloud Billing catalogue reader,
//   reused here unchanged, with its contributor and caching SKUs dropped first); scripts/eval/estimator/ocr/
//   meter_quota_share.py (share of a quota per call from a call log: a meter reading, not a prior from list price);
//   scripts/eval/gemini4-1476/score.mjs and capacity-1380/capacity.mjs (each priced its own blocks one by one, which is
//   the practice #1557 replaces: one list-dollar constant per plan, tokens times list price for the rest).
/**
 * model-prior — step 0 of the new-model test (#1557, skill `new-model-test`): a price estimate for a model from its
 * LIST price and the tokens of a few real calls, before any quota is spent. Nothing is called; nothing is written.
 *
 *   node scripts/eval/model-prior.mjs --model gemini-4-neon-low --tokens scripts/eval/gemini4-1476/results/tokens.jsonl
 *   node scripts/eval/model-prior.mjs --model claude-haiku-5-5 --arm haiku --tokens scripts/eval/capacity-1380/results/cost-rows.jsonl
 *
 * The prediction is: list $ of the model's calls / list $ one account-week of its plan buys = share of an account-week,
 * then x the plan fee per week. The one stored constant is the list $ an account-week buys (route-costs.json
 * price_records.plans, per model where it differs: Haiku). It prints a RANGE (the constant's range), beside the live
 * route priced the same way, and labels each number measured or predicted.
 *
 * --blocks <file>  also derive the model's own list $ per account-week from meter blocks (a #1476 scores.json, or a
 *                  #1397 part-a.json window), as a check on the stored constant. Refuses (exit 3) from ONE block under
 *                  one point of a week: a single small block was good to a factor of two to four (#1514, 2026-12-02).
 * --tasks a,b      only these tasks (default all in the tokens file).
 * --live <model>   the comparison route (default the agy bulk model, scripts/lib/agy-bulk-model.mjs).
 * --fee-week <usd> plan fee per account-week (default 46.15 = $200 a month / 4.33, the figure capacity-1380 uses
 *                  for both a Claude Max and an agy plan).
 * --catalogue      re-read Google's price catalogue (needs a Google token; see spend-reconcile.mjs) and compare.
 *
 * Pricing convention (the one the constants were fitted with, so prediction and constant agree): Gemini rows are agy's
 * own usage, whose `output` ALREADY INCLUDES thinking (billed at the output rate, once; `thinking` is kept only to show
 * how much of the output it was), cached input at the FULL input rate; Claude rows priced from their own usage (cache
 * write 2x input, cache read 0.1x input, output includes thinking) or taken from a stored `list_usd`.
 * Until #1924 a Gemini row was priced on output + thinking, which counted thinking twice: on the same 57 #1476 page
 * reads Carbon Low (no thinking) writes a mean of 785 tokens and every other arm's output - thinking is 708 to 716.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const COSTS_FILE = path.join(HERE, 'estimator/ocr/route-costs.json');
// A price needs a meter drop of 5+ whole points (#1557 plan, 2026-12-02: read to about half a point at each end,
// 2 points give the price to about +-35%, 5 points to +-14%). Below that, blocks are a check on the stored constant.
export const PRICE_FLOOR_POINTS = 5;
const TASK_ALIAS = { tr: 'translation', pic: 'picture', read: 'ocr' };
/** Plan fee per account-week: $200 a month / 4.33, the figure capacity-1380 uses for both a Claude Max and an agy plan. */
export const FEE_WEEK_USD = 46.15;

/** "gemini-4-neon-low" -> "gemini-4-neon"; the thinking level is not a price. */
export const baseModel = (id) => String(id).replace(/\+.*$/, '').replace(/-(minimal|low|medium|high)$/, '');

export function priceRecord(records, model) {
  const rec = records.models[model] ?? records.models[baseModel(model)];
  if (!rec) return null;
  return { ...rec, key: records.models[model] ? model : baseModel(model) };
}

/** List $ of one tokens-file row at `price` (USD per 1M). Returns null when the row cannot be priced. */
export function listCostOfRow(row, price) {
  if (row.list_usd != null) return Number(row.list_usd);
  if (row.input != null) { // Gemini rows (agy usage, #1476 tokens.jsonl): `output` already includes thinking (#1924)
    return (row.input * price.input + (row.output ?? 0) * price.output) / 1e6;
  }
  if (row.in != null || row.cw != null) { // claude -p usage rows: output already includes thinking
    const i = price.input;
    return ((row.in ?? 0) * i + (row.cw ?? 0) * 2 * i + (row.cr ?? 0) * 0.1 * i + (row.out ?? 0) * price.output) / 1e6;
  }
  return null;
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const mean = (a) => (a.length ? a.reduce((t, x) => t + x, 0) / a.length : null);

export function readRows(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

const rowArm = (r) => r.arm ?? r.engine ?? r.model;
const rowTask = (r) => TASK_ALIAS[r.task] ?? r.task ?? 'call';

/** Per task: calls, items, median tokens, median and mean list $ a call, list $ per item. */
export function summarize(rows, arm, price, tasks = null) {
  const out = {};
  for (const r of rows) {
    if (rowArm(r) !== arm) continue;
    const t = rowTask(r);
    if (tasks && !tasks.includes(t)) continue;
    const usd = listCostOfRow(r, price);
    if (usd == null || !Number.isFinite(usd)) continue;
    (out[t] ??= { calls: 0, items: 0, usd: [], tok: { input: [], output: [], thinking: [] }, priced_from: r.list_usd != null ? 'stored list_usd' : 'tokens' });
    const o = out[t];
    o.calls++; o.items += Number(r.items ?? 1); o.usd.push(usd);
    if (r.input != null) { o.tok.input.push(r.input); o.tok.output.push(r.output ?? 0); o.tok.thinking.push(r.thinking ?? 0); }
    else if (r.out != null) { o.tok.input.push((r.in ?? 0) + (r.cw ?? 0) + (r.cr ?? 0)); o.tok.output.push(r.out); o.tok.thinking.push(r.thinking ?? 0); }
  }
  for (const o of Object.values(out)) {
    o.total_usd = o.usd.reduce((a, b) => a + b, 0);
    o.median_usd = median(o.usd); o.mean_usd = mean(o.usd);
    o.usd_per_item = o.total_usd / o.items;
    const mr = (a) => Math.round(median(a));
    o.median_tokens = o.tok.input.length ? { input: mr(o.tok.input), output: mr(o.tok.output), thinking: mr(o.tok.thinking) } : null;
    delete o.usd; delete o.tok;
  }
  return out;
}

/**
 * Meter blocks -> list $ one account-week buys. Each block: { label, task, points (drop in points of a week), list_usd }.
 * Throws a plain-language Error (the CLI exits 3) for one block under one point.
 */
export function calibrate(blocks) {
  if (!blocks.length) throw new Error('no meter blocks to calibrate from');
  const points = blocks.reduce((t, b) => t + b.points, 0);
  const usd = blocks.reduce((t, b) => t + b.list_usd, 0);
  if (blocks.length === 1 && points < 1) {
    throw new Error(`refusing to derive a price from one meter block of ${points.toFixed(2)} of a point (${blocks[0].label}): `
      + 'a block under one point of a week was good to a factor of two to four (#1514, 2026-12-02). Pool several blocks, '
      + 'or run step 3 (a day of real work) until the meter moves by whole points.');
  }
  return {
    usd_per_week: (usd / points) * 100, points, list_usd: usd, blocks: blocks.length,
    per_block: blocks.map((b) => ({ ...b, usd_per_week: (b.list_usd / b.points) * 100 })),
    under_price_floor: points < PRICE_FLOOR_POINTS,
  };
}

/** Blocks from a #1476 scores.json (meter_blocks; busy pools skipped) or a #1397 part-a.json window. */
export function blocksFrom(file, arm, rows, price, tasks = null) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (j.meter_blocks) {
    const sums = summarize(rows, arm, price, tasks);
    const blocks = [];
    for (const [key, m] of Object.entries(j.meter_blocks)) {
      const [k, a] = key.split('|');
      const task = TASK_ALIAS[k] ?? k;
      if (a !== arm || (tasks && !tasks.includes(task))) continue;
      if (j.tasks?.[task]?.arms?.[a]?.pool_busy) continue;
      if (!sums[task]) continue;
      blocks.push({ label: `${task} block ${m.start}..${m.end}`, task, points: m.weekly * 100, list_usd: sums[task].total_usd });
    }
    return blocks;
  }
  if (j.window && j.haiku_list_usd_in_window) { // #1397 part A: one Haiku-only window, the job's own session subtracted
    const pts = j.window.points - (j.session_points_at_20_80 ?? 0);
    return [{ label: `#1397 window ${j.window.meter} less ${j.session_points_at_20_80} pt of the job's own session`, task: 'all', points: pts, list_usd: j.haiku_list_usd_in_window.mid }];
  }
  throw new Error(`${file}: neither a #1476 scores.json (meter_blocks) nor a #1397 part-a.json window`);
}

/** The stored list $ per account-week for a model: its own where it differs from the plan, else the plan's. */
export function weekConstant(records, model) {
  const rec = priceRecord(records, model);
  if (!rec) return null;
  const own = rec.list_usd_per_account_week;
  if (own) return { ...own, whose: `${rec.key}'s own` };
  const plan = records.plans[rec.plan]?.list_usd_per_account_week;
  return plan ? { ...plan, whose: `the ${rec.plan} plan's (measured on other models)` } : null;
}

/** Share of an account-week per 1,000 items, as {lo, mid, hi}: list $ per item over the constant (hi $/week = lo share). */
export function predictShare(usdPerItem, w) {
  const s = (usd) => (usdPerItem * 1000) / usd;
  return { lo: s(w.hi), mid: s(w.mid), hi: s(w.lo) };
}

/** List $ per item of `arm` on `task` from the record's stored mean tokens per call (for the live route). */
export function recordUsdPerItem(rec, arm, task) {
  const t = rec?.tokens_per_call?.[arm]?.[task];
  if (!t) return null;
  return listCostOfRow(t, rec.list_price) / (t.items_per_call ?? 1);
}

/**
 * Tokens per page of `arm` on `task` when it sends `perCall` pages a call (price_records tokens_per_page, #1572), with
 * the list $ per page at the record's list price; null when no calls of that size are stored. Never falls back to
 * another call size: the caller says so in its note.
 */
export function perPageAt(rec, arm, task, perCall) {
  const t = rec?.tokens_per_page?.[arm]?.[`${task}@${perCall}`];
  if (!t) return null;
  return { ...t, usd_per_item: listCostOfRow(t, rec.list_price) };
}

async function readCatalogue(model) {
  const { googleToken, fetchSkus, resolvePrice } = await import('../audit/spend-reconcile.mjs');
  const token = await googleToken();
  if (!token) return { error: 'no Google token (set GOOGLE_OAUTH_ACCESS_TOKEN or GOOGLE_SERVICE_ACCOUNT_JSON); using the stored record' };
  // contributor and context-caching SKUs are not the standard rate (#1557 brief); resolvePrice's own filter misses "caching"
  const skus = (await fetchSkus(token)).filter((s) => !/contributor|caching/i.test(s.description));
  return resolvePrice(skus, baseModel(model));
}

// ───────────────────────────── CLI

const fmtUsd = (x, d = 3) => (x == null ? '—' : `$${x.toFixed(d)}`);
const pct = (x) => `${(x * 100).toFixed(2)}%`;
const big = (x) => `$${Math.round(x).toLocaleString('en-US')}`;

async function main(argv) {
  const arg = (k, d = null) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : (argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d); };
  const model = arg('model');
  const tokensFile = arg('tokens');
  if (!model || !tokensFile) {
    console.error('usage: model-prior.mjs --model <id> --tokens <file.jsonl> [--arm <name in file>] [--tasks a,b] [--blocks <file>] [--live <model>] [--fee-week 46.15] [--catalogue]');
    return 1;
  }
  const arm = arg('arm', model);
  const tasks = arg('tasks')?.split(',') ?? null;
  const feeWeek = Number(arg('fee-week', FEE_WEEK_USD));
  const { AGY_BULK_MODEL } = await import('../lib/agy-bulk-model.mjs');
  const live = arg('live', AGY_BULK_MODEL);
  const records = JSON.parse(fs.readFileSync(COSTS_FILE, 'utf8')).price_records;

  const rec = priceRecord(records, model);
  if (!rec) { console.error(`no price record for ${model} in ${path.relative(process.cwd(), COSTS_FILE)} price_records.models: add one (list price, plan, source, date) first`); return 1; }
  let price = rec.list_price;
  const L = (s = '') => console.log(s);
  L(`model-prior: step 0 of the new-model test (#1557). Nothing called, no quota spent.`);
  L(`candidate ${model} on the ${rec.plan} plan. List price $${price.input} in / $${price.output} out per 1M tokens [measured: ${price.source}, read ${price.read}]`);
  if (argv.includes('--catalogue') && rec.plan === 'agy') {
    const c = await readCatalogue(model);
    if (c.error) L(`  catalogue: ${c.error}`);
    else if (c.input == null || c.output == null) L(`  catalogue: no single standard text SKU for ${baseModel(model)} (${c.ambiguous.join(', ') || 'none found'}); using the stored record`);
    else {
      const same = c.input === price.input && c.output === price.output;
      L(`  catalogue today: $${c.input} in / $${c.output} out${same ? ' (same as the record)' : ` — DIFFERS from the record; using today's. Update price_records.models.${rec.key}`}`);
      if (!same) price = { ...price, input: c.input, output: c.output };
    }
  }

  const rows = readRows(tokensFile);
  const cand = summarize(rows, arm, price, tasks);
  if (!Object.keys(cand).length) { console.error(`no rows for arm "${arm}" in ${tokensFile} (rows carry arm, engine or model)`); return 1; }
  L(`tokens: ${tokensFile}, arm ${arm} [measured]`);
  L('');
  L('task          calls  items  median tokens in / out / thinking   list $ a call: median   mean    list $ per item');
  for (const [t, o] of Object.entries(cand)) {
    const tok = o.median_tokens ? `${o.median_tokens.input} / ${o.median_tokens.output} / ${o.median_tokens.thinking}` : `(${o.priced_from})`;
    L(`${t.padEnd(13)} ${String(o.calls).padStart(5)}  ${String(o.items).padStart(5)}  ${tok.padEnd(34)}  ${fmtUsd(o.median_usd, 4).padStart(20)}  ${fmtUsd(o.mean_usd, 4)}  ${fmtUsd(o.usd_per_item, 5)}`);
  }

  if (arg('blocks')) {
    let cal;
    try { cal = calibrate(blocksFrom(arg('blocks'), arm, rows, price, tasks)); } catch (e) { console.error(`\n${e.message}`); return 3; }
    L('');
    L(`own meter blocks (${arg('blocks')}) [measured]: ${big(cal.list_usd * 100 / cal.points)} of list calls per account-week, `
      + `${cal.blocks} block(s), ${cal.points.toFixed(2)} points, ${fmtUsd(cal.list_usd, 2)} of list calls`);
    for (const b of cal.per_block) L(`  ${b.label}: ${b.points.toFixed(3)} points, ${fmtUsd(b.list_usd, 2)} -> ${big(b.usd_per_week)} a week`);
    if (cal.under_price_floor) L(`  under ${PRICE_FLOOR_POINTS} whole points in total: a check on the stored constant, not a price. Step 3 (a day of real work) measures the price.`);
  }

  const w = weekConstant(records, model);
  const wl = weekConstant(records, live);
  L('');
  L(`list $ one account-week buys: ${big(w.lo)}–${big(w.hi)} (mid ${big(w.mid)}), ${w.whose} [${w.status}: ${w.source}]`);
  const lrec = priceRecord(records, live);
  // no record for the live model = no live column (never price it at the candidate's list price)
  const liveTok = lrec ? summarize(rows, live, lrec.list_price, tasks) : {};
  const liveFrom = !lrec ? 'nothing: it has no price record, so no comparison' : Object.keys(liveTok).length ? 'the same tokens file' : 'its price record';
  L(`live route ${live} (${lrec?.plan ?? '?'} plan), priced from ${liveFrom}; fee $${feeWeek} per account-week (--fee-week)`);
  L('');
  L('PREDICTED share of an account-week, and plan fee, per 1,000 items (range from the constant above):');
  L('task          candidate share       fee              live share            fee              candidate / live');
  for (const [t, o] of Object.entries(cand)) {
    const s = predictShare(o.usd_per_item, w);
    const liveUsd = liveTok[t]?.usd_per_item ?? recordUsdPerItem(lrec, live, t);
    const sl = liveUsd != null && wl ? predictShare(liveUsd, wl) : null;
    const share = (x) => `${pct(x.lo)}–${pct(x.hi)}`;
    const fee = (x) => `$${(x.lo * feeWeek).toFixed(2)}–$${(x.hi * feeWeek).toFixed(2)}`;
    L(`${t.padEnd(13)} ${share(s).padEnd(21)} ${fee(s).padEnd(16)} ${sl ? share(sl).padEnd(21) : '—'.padEnd(21)} ${sl ? fee(sl).padEnd(16) : '—'.padEnd(16)} ${sl ? `${(s.mid / sl.mid).toFixed(1)}x` : '—'}`);
  }
  L('');
  L('measured: list price, tokens, list $ a call. predicted: share and fee (list $ / the stored constant). '
    + 'The list price has predicted the meter to within about 1.4 times on agy (#1557); Claude Haiku needed its own constant. '
    + 'Stop here if the candidate is dearer and nobody claims it reads better; otherwise step 1 (skill new-model-test).');
  return 0;
}

const invokedDirectly = process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href;
if (invokedDirectly) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`model-prior failed: ${e.message}`); process.exit(1); });
