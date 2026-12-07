#!/usr/bin/env node
// PRIOR ART: scripts/analytics/spend-vs-output.mjs (#1330) is the per-box token meter this reads: its daily
// `spend-vs-output:<box>:<day>` rows (calls and tokens per stage x lane x model, measured or estimated) and its
// readUnits() (pages written per stage, model and box, from Mongo). This script adds no meter of its own; it prices
// those rows and divides. scripts/eval/hydrogen-pf-1514/usage-bins.mjs (branch job-hydrogen-pf-1514, not on main) is
// the one-off 6 h production read whose flat per-token rate is used below; it bins one window by hand on each box and
// writes nothing a weekly job can read. scripts/eval/model-prior.mjs holds the one price record per model (Claude's
// list $ per account-week, the $46.15 fee); scripts/audit/pipeline-next-step-audit.mjs writes the daily
// `pipeline_next_daily` row that is the backlog count here. src/lib/pipeline-unit-prices / the private spend-dashboard
// document price the backlog from API list rates, not from subscription shares, and are not recomputed weekly.
/**
 * Pipeline cost per book and runway (v3 #1577). One `ops_reports` row a week, read by the "Cost per book and runway"
 * section of /admin/spend:
 *
 *   node --env-file=.env.production.local scripts/maintenance/pipeline-runway.mjs [--until=YYYY-MM-DD] [--days=7] [--apply]
 *
 * WINDOW: the last 7 whole UTC days (until = yesterday by default).
 * TOKENS: `spend-vs-output:<box>:<day>` rows for every box in BOXES. Each box writes its own rows (weekly cron line on
 *   each box, `spend-vs-output.mjs --days=8 --apply`); a box-day with no row is reported under `coverage`, and the
 *   stages it would have carried are then undercounted, never zero-filled.
 * PAGES: readUnits() from spend-vs-output (pages.ocr / pages.translation updated_at in the window, every box).
 * PRICE: subscription work is priced as fee x share of an account-week ($46.15 an account-week, #1380):
 *   - agy (Gemini 4 / 3.8 on the agy CLI): AGY_RATE, #1514's 6 h production read, flat per token. Labelled interim
 *     until the 24 h read is posted; pass --agy-rate=<share of a week per 1M tokens> and --agy-rate-source to replace.
 *   - Claude: list $ of the tokens (model-prior.mjs listCostOfRow) over the claude plan's measured list $ per
 *     account-week (route-costs.json price_records, #1380).
 *   - Anything else (paid Gemini API, GPU, IA OCR, unknown models): no price here, shown as "not counted" with why.
 * BACKLOG: the newest `pipeline_next_daily` row (pages still to OCR and to translate, live and all, held apart).
 * RUNWAY: backlog $ / $46.15 = account-weeks; weeks to finish = account-weeks / agy pools (the freshest
 *   `pipeline-now:<box>` agy_pools), and at this week's page pace.
 *
 * WRITES (--apply only) ops_reports `pipeline-runway:<until>`, type `pipeline-runway`. Nothing acts on it: only the
 * admin page reads it. Read-only otherwise, no model call, $0.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readUnits } from '../analytics/spend-vs-output.mjs';
import { priceRecord, listCostOfRow, weekConstant, FEE_WEEK_USD, COSTS_FILE } from '../eval/model-prior.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

export const REPORT_TYPE = 'pipeline-runway';
/** Boxes that run pipeline lanes and write their own spend-vs-output rows. */
export const BOXES = ['main', 'gex45', 'l7a', 'cloudlayer'];

/** agy price per token: #1514's 6 h production read. Share of ONE account-week per 1M tokens (input+cache+output). */
export const AGY_RATE = Object.freeze({
  share_per_mtok: 0.000744,
  status: 'interim 6 h read',
  window: '2026-12-01 14:05–20:00Z',
  n: '~34K Hydrogen calls, 601.8M tokens, three pools',
  source: '#1514 comment 2026-12-01 20:26Z: 7.56% of an account-week an hour over three pools x 5.92 h / 601.8M tokens, flat across token kinds (the four-rate fit was not identified). Replace with the 24 h read when posted (#1404).',
});

/** Which plan pays for a model's calls. */
export function planOf(model) {
  const m = String(model || '').toLowerCase();
  if (/^claude-/.test(m)) return 'claude';
  if (/^gemini-(4|3\.8)-/.test(m) || /agy/.test(m)) return 'agy';
  if (/^gemini|flash-lite/.test(m)) return 'api';
  if (/paddle|lighton|vllm|gpu/.test(m)) return 'gpu';
  if (/^ia-ocr|ia_djvu/.test(m)) return 'ia';
  return 'other';
}

/**
 * The lines of the per-book figure. `from` = spend-vs-output stages; `side` = what the line is divided by:
 * ocr (every book page), translation (pages translated), book (every book page: overhead a book carries),
 * outside (weekly $ shown, not put on a book). `stage` = the pipeline-line.ts LINE_STAGES key it belongs to.
 */
export const LINES = [
  { key: 'ocr:first', stage: 'ocr', side: 'ocr', label: 'OCR first read', units: 'pages transcribed' },
  { key: 'ocr:reread', stage: 'ocr', side: 'ocr', label: 'OCR correction (re-read)', units: 'pages transcribed' },
  { key: 'ocr:lane', stage: 'ocr', side: 'ocr', label: 'OCR routed lane and finish', units: 'pages transcribed' },
  { key: 'ocr:other', stage: 'ocr', side: 'ocr', label: 'OCR, other lanes', units: 'pages transcribed' },
  { key: 'ocr:split', stage: 'split', side: 'book', label: 'Split detection and orchestrator', units: null },
  { key: 'translate', stage: 'translate', side: 'translation', label: 'Translation', units: 'pages translated' },
  { key: 'seam', stage: 'seams', side: 'translation', label: 'Page joins (seam pass)', units: 'pages translated' },
  { key: 'pictures', stage: 'pictures', side: 'book', label: 'Picture extraction', units: null },
  { key: 'enrich', stage: 'enrich', side: 'book', label: 'Summary, chapters, index', units: 'books enriched' },
  { key: 'acquire', stage: 'import', side: 'book', label: 'Import and archive jobs', units: null },
  { key: 'qa', stage: 'qa', side: 'book', label: 'Quality checks (judges, spot checks)', units: 'pages judged' },
  { key: 'repair', stage: null, side: 'book', label: 'Repair', units: null },
  { key: 'claude:preflight', stage: null, side: 'outside', label: 'Claude job preflight', units: null },
  { key: 'other', stage: null, side: 'outside', label: 'Other jobs (evals, one-off reads, ops)', units: null },
];

/** Lines that have no model meter at all; the page shows them as not counted with the reason. */
export const NOT_COUNTED = [
  { what: 'GPU lanes (gex45: PaddleOCR-VL, LightOn)', why: 'pages are counted under OCR, but the box rent is not split by lane; it is in fixed costs below' },
  { what: 'Internet Archive OCR', why: 'no fee; its pages are counted in the OCR base' },
  { what: 'Paid Gemini API calls (flash-lite and other metered models)', why: 'cash, not subscription share: see Paid vs got and the vendor tables on this page' },
  { what: 'Non-model steps: reader images, marks, embeddings and search copy, covers, quality score, deep-zoom', why: 'no model call; box time only, inside fixed costs' },
  { what: 'Vercel, MongoDB, Supabase, R2 storage', why: 'monthly vendor bills, not per book: see By vendor on this page' },
  { what: 'agy calls refused before they ran (quota, guard)', why: 'they carry no usage; counted as calls only where the ledger is the source' },
];

const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
const day0 = (s) => new Date(`${s}T00:00:00Z`);
const addDays = (s, n) => new Date(day0(s).getTime() + n * 864e5).toISOString().slice(0, 10);

/** Price one spend-vs-output row. Returns {plan, usd, aw, basis} with usd null when the plan is not priced here. */
export function priceRow(row, { records, agyRate = AGY_RATE, fee = FEE_WEEK_USD }) {
  const plan = planOf(row.model);
  if (plan === 'agy') {
    const aw = ((row.tokens || 0) / 1e6) * agyRate.share_per_mtok;
    return { plan, aw, usd: aw * fee, basis: 'agy flat rate' };
  }
  if (plan === 'claude') {
    const rec = priceRecord(records, row.model);
    const w = weekConstant(records, row.model);
    if (!rec?.list_price || !w?.mid) return { plan, aw: null, usd: null, basis: `no price record for ${row.model}` };
    const list = listCostOfRow({ in: row.input || 0, cw: row.cache_write || 0, cr: row.cache_read || 0, out: row.output || 0 }, rec.list_price);
    const aw = list / w.mid;
    return { plan, aw, usd: aw * fee, basis: 'claude list $ / measured list $ per account-week' };
  }
  return { plan, aw: null, usd: null, basis: `${plan}: not priced as a subscription share` };
}

/**
 * The report from plain inputs (no I/O), so a test can pin the arithmetic.
 * tokenDocs: spend-vs-output:<box>:<day> documents; units: readUnits rows; next: pipeline_next_daily row;
 * pools: agy pool names; boxesWeekUsd: fixed box rent per week.
 */
export function buildReport({ since, until, tokenDocs, units, next, pools, records, agyRate = AGY_RATE, fee = FEE_WEEK_USD, fixed = null, waste = null, boxes = BOXES }) {
  const days = [];
  for (let d = since; d <= until; d = addDays(d, 1)) days.push(d);
  const coverage = boxes.map((box) => {
    const docs = tokenDocs.filter((x) => x.box === box && days.includes(x.day));
    const have = new Set(docs.map((x) => x.day));
    return { box, days_with_rows: have.size, days_missing: days.filter((d) => !have.has(d)), newest_run: docs.map((x) => String(x.generated_at instanceof Date ? x.generated_at.toISOString() : x.generated_at || '')).sort().at(-1) || null };
  });

  const lineOf = (stage) => LINES.find((l) => l.key === stage) ?? LINES.find((l) => l.key === 'other');
  const acc = new Map(LINES.map((l) => [l.key, { ...l, plans: {}, unpriced_tokens: 0, measured_tokens: 0, tokens: 0, units: {} }]));
  const plansOf = (a, plan) => (a.plans[plan] ??= { calls: 0, tokens: 0, usd: 0, aw: 0, rows: 0, units: 0 });
  for (const doc of tokenDocs) {
    if (!days.includes(doc.day) || !boxes.includes(doc.box)) continue;
    for (const row of doc.rows || []) {
      const a = acc.get(lineOf(row.stage).key);
      const p = priceRow(row, { records, agyRate, fee });
      const b = plansOf(a, p.plan);
      b.calls += row.calls || 0; b.tokens += row.tokens || 0; b.rows++;
      a.tokens += row.tokens || 0;
      if (row.tokens_basis === 'measured') a.measured_tokens += row.tokens || 0;
      else if (row.tokens_basis === 'measured+estimated' && row.calls) a.measured_tokens += (row.tokens || 0) * (row.measured_requests / row.calls);
      if (p.usd == null) { a.unpriced_tokens += row.tokens || 0; b.priced = false; }
      else { b.usd += p.usd; b.aw += p.aw; b.priced = true; }
    }
  }
  for (const u of units) {
    const l = LINES.find((x) => x.key === u.stage);
    if (!l || !days.includes(u.day)) continue;
    const a = acc.get(l.key);
    a.units[u.unit] = (a.units[u.unit] || 0) + u.n;
    if (u.unit === l.units) plansOf(a, planOf(u.model)).units += u.n;
  }

  const firstPages = acc.get('ocr:first').units['pages transcribed'] || 0;
  const transPages = acc.get('translate').units['pages translated'] || 0;
  const usdOf = (a) => Object.values(a.plans).reduce((t, p) => t + (p.priced ? p.usd : 0), 0);
  const awOf = (a) => Object.values(a.plans).reduce((t, p) => t + (p.priced ? p.aw : 0), 0);
  const per1k = (usd, base) => (base > 0 ? (usd / base) * 1000 : null);

  const lines = [...acc.values()].map((a) => {
    const usd = usdOf(a), aw = awOf(a);
    const counted = Object.values(a.plans).some((p) => p.priced && p.calls > 0);
    const base = a.side === 'translation' ? transPages : a.side === 'outside' ? null : firstPages;
    return {
      key: a.key, stage: a.stage, side: a.side, label: a.label,
      counted,
      calls: Object.values(a.plans).reduce((t, p) => t + p.calls, 0),
      tokens: a.tokens,
      measured_share: a.tokens ? r4(a.measured_tokens / a.tokens) : null,
      usd_week: counted ? r2(usd) : null,
      account_weeks: counted ? r4(aw) : null,
      per_1k_base_usd: counted && base ? r4(per1k(usd, base)) : null,
      base: a.side === 'translation' ? 'pages translated' : a.side === 'outside' ? null : 'pages first read',
      units: a.units,
      by_plan: Object.fromEntries(Object.entries(a.plans).map(([k, p]) => [k, {
        calls: p.calls, tokens: p.tokens, rows: p.rows, units: p.units,
        usd_week: p.priced ? r2(p.usd) : null,
        pages_per_call: a.units && p.calls && p.units ? r2(p.units / p.calls) : null,
        per_1k_units_usd: p.priced && p.units ? r4(per1k(p.usd, p.units)) : null,
      }])),
      unpriced_tokens: a.unpriced_tokens,
      not_counted_why: counted ? null : (a.tokens || Object.keys(a.plans).length ? 'calls seen, but none on a plan priced here' : 'no metered calls in the window on any box with rows'),
    };
  });

  const sum = (pred, f) => lines.filter(pred).reduce((t, l) => t + (f(l) || 0), 0);
  const ocrPer1k = sum((l) => l.side === 'ocr', (l) => l.per_1k_base_usd);
  const bookPer1k = sum((l) => l.side === 'book', (l) => l.per_1k_base_usd);
  const trPer1k = sum((l) => l.side === 'translation', (l) => l.per_1k_base_usd);

  // Backlog from pipeline_next_daily: pages still to OCR and to translate, live and all, held (step `blocked`) apart.
  const add = (a, w) => ({ books: a.books + (w?.books || 0), pages: a.pages + (w?.pages || 0), ocr_pages: a.ocr_pages + (w?.ocr_pages || 0), translate_pages: a.translate_pages + (w?.translate_pages || 0) });
  const z = () => ({ books: 0, pages: 0, ocr_pages: 0, translate_pages: 0 });
  const bl = { live: { ready: z(), held: z() }, all: { ready: z(), held: z() } };
  let livePages = 0, liveBooks = 0;
  for (const s of next?.steps || []) {
    const part = s.step === 'blocked' ? 'held' : 'ready';
    bl.live[part] = add(bl.live[part], s.live); bl.all[part] = add(bl.all[part], s.all);
    livePages += s.live?.pages || 0; liveBooks += s.live?.books || 0;
  }
  const ocrRate = ocrPer1k + bookPer1k; // every book page carries OCR and the per-book overhead
  const costOf = (w) => {
    const usd = (w.ocr_pages * ocrRate + w.translate_pages * trPer1k) / 1000;
    return { ...w, usd: r2(usd), account_weeks: r2(usd / fee) };
  };
  const backlog = [];
  for (const scope of ['live', 'all']) for (const part of ['ready', 'held']) backlog.push({ scope, part, ...costOf(bl[scope][part]) });
  const nPools = pools?.length || 0;
  const pace = (w) => ({
    weeks_at_pools: nPools ? r2((costOf(w).usd / fee) / nPools) : null,
    weeks_at_page_pace_ocr: firstPages ? r2(w.ocr_pages / firstPages) : null,
    weeks_at_page_pace_translation: transPages ? r2(w.translate_pages / transPages) : null,
  });
  const liveAll = add(bl.live.ready, bl.live.held);
  const avgPages = liveBooks ? livePages / liveBooks : null;

  const weekUsd = sum((l) => l.counted, (l) => l.usd_week);
  const weekAw = sum((l) => l.counted, (l) => l.account_weeks);
  return {
    _id: `${REPORT_TYPE}:${until}`, type: REPORT_TYPE, issue: 1577,
    window: { since, until, days: days.length },
    // A box-day with no token row leaves its stages undercounted while the page base (every box) is whole, so every
    // per-1,000 figure is then a floor. The page says so above the figures.
    complete: coverage.every((c) => c.days_with_rows === days.length),
    missing_boxes: coverage.filter((c) => c.days_with_rows < days.length).map((c) => c.box),
    prices: {
      fee_week_usd: fee, fee_source: 'plan fee $200 a month / 4.33 (#1380; model-prior.mjs FEE_WEEK_USD)',
      agy: { ...agyRate, usd_per_mtok: r4(agyRate.share_per_mtok * fee) },
      claude: { list_usd_per_account_week: records?.plans?.claude?.list_usd_per_account_week ?? null, source: 'route-costs.json price_records.plans.claude' },
    },
    coverage,
    base: {
      first_read_pages: firstPages, translated_pages: transPages,
      source: 'readUnits (spend-vs-output.mjs): pages whose ocr / translation updated_at falls in the window, every engine and box',
    },
    lines,
    headline: {
      ocr_per_1k_usd: r4(ocrPer1k), book_overhead_per_1k_usd: r4(bookPer1k), translation_per_1k_usd: r4(trPer1k),
      one_pass_per_1k_non_english_usd: r4(ocrPer1k + bookPer1k + trPer1k),
      one_pass_per_1k_english_usd: r4(ocrPer1k + bookPer1k),
      avg_live_book_pages: avgPages ? Math.round(avgPages) : null,
      per_avg_book_non_english_usd: avgPages ? r4(((ocrPer1k + bookPer1k + trPer1k) * avgPages) / 1000) : null,
      per_avg_book_english_usd: avgPages ? r4(((ocrPer1k + bookPer1k) * avgPages) / 1000) : null,
      week_usd: r2(weekUsd), week_account_weeks: r2(weekAw),
      note: 'One pass of every stage, at this week\'s mix of routes and re-reads. Not the finished-book cost: books that need a second read or a Claude route cost more, and fixed costs are apart.',
    },
    backlog: {
      source: next ? `ops_reports ${next._id} (pipeline-next-step-audit.mjs, ${next.day})` : 'no pipeline_next_daily row',
      rows: backlog,
      live: { ...costOf(liveAll), ...pace(liveAll) },
      live_ready: { ...costOf(bl.live.ready), ...pace(bl.live.ready) },
      priced_at: 'ocr pages x (OCR + per-book overhead) + translate pages x translation, per 1,000 pages above',
    },
    pools: { n: nPools, names: pools || [], source: 'freshest agy_pools of the pipeline-now:<box> reports; each pool = one account-week a week' },
    fixed,
    waste,
    not_counted: NOT_COUNTED,
  };
}

// ── I/O ─────────────────────────────────────────────────────────────────────────────────────────────────────────
async function main() {
  const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
  const flag = (n) => process.argv.includes(`--${n}`);
  const days = Number(arg('days', 7));
  const until = arg('until', addDays(new Date().toISOString().slice(0, 10), -1));
  const since = addDays(until, -(days - 1));
  const agyRate = arg('agy-rate') ? { share_per_mtok: Number(arg('agy-rate')), status: 'given', window: arg('agy-rate-window', '?'), n: arg('agy-rate-n', '?'), source: arg('agy-rate-source', 'passed with --agy-rate') } : AGY_RATE;
  const machines = JSON.parse(fs.readFileSync(path.join(ROOT, 'infrastructure/machines.json'), 'utf8')).machines;
  const records = JSON.parse(fs.readFileSync(COSTS_FILE, 'utf8')).price_records;
  const sl = machines.filter((m) => m.project === 'sourcelibrary' && m.cost?.currency === 'USD' && m.cost?.monthly);
  const monthly = sl.reduce((t, m) => t + m.cost.monthly, 0);
  const fixed = { boxes_week_usd: r2((monthly * 12) / 52), boxes: sl.length, source: `infrastructure/machines.json cost.monthly, Source Library boxes (${sl.map((m) => m.name).join(', ')}) x 12 / 52` };

  const t0 = Date.now();
  const { withMongo } = await import('../lib/mongo.mjs');
  await withMongo(async (db) => {
    const ops = db.collection('ops_reports');
    const ids = [];
    for (const b of BOXES) for (let d = since; d <= until; d = addDays(d, 1)) ids.push(`spend-vs-output:${b}:${d}`);
    const tokenDocs = await ops.find({ _id: { $in: ids } }).toArray();
    const units = await readUnits(db, since, until, machines);
    const next = await ops.find({ type: 'pipeline_next_daily', scope: 'corpus' }).sort({ day: -1 }).limit(1).next();
    const pn = await ops.find({ _id: { $in: BOXES.map((b) => `pipeline-now:${b}`) } }, { projection: { agy_pools: 1, generated_at: 1 } }).toArray();
    const pools = [...new Set(pn.flatMap((x) => (x.agy_pools || []).map((p) => p.pool)).filter(Boolean))].sort();
    const sw = await ops.findOne({ _id: 'subscription-waste:latest' });
    const waste = sw ? { source: 'ops_reports subscription-waste:latest (#1488)', week: sw.week, unused_usd: r2((sw.totals?.claude?.unused_usd || 0) + (sw.totals?.agy_gemini?.unused_usd || 0) + (sw.totals?.agy_gemini?.idle_usd || 0)), line: sw.line } : null;

    const rep = buildReport({ since, until, tokenDocs, units, next, pools, records, agyRate, fixed, waste });
    rep.generated_at = new Date();
    rep.generated_by = 'scripts/maintenance/pipeline-runway.mjs';
    rep.read_ms = Date.now() - t0;

    const h = rep.headline;
    console.log(`[pipeline-runway] ${since}..${until}: ${tokenDocs.length} box-day token rows, ${units.length} unit rows, ${pools.length} pools`);
    for (const c of rep.coverage) console.log(`  coverage ${c.box}: ${c.days_with_rows}/${days} days${c.days_missing.length ? ` (missing ${c.days_missing.join(', ')})` : ''}`);
    console.log(`  base: ${rep.base.first_read_pages} pages first read, ${rep.base.translated_pages} translated`);
    for (const l of rep.lines) console.log(`  ${l.label.padEnd(40)} ${l.counted ? `$${l.usd_week} a week · $${l.per_1k_base_usd ?? '?'}/1K ${l.base || ''}` : `not counted (${l.not_counted_why})`} · ${l.calls} calls${l.unpriced_tokens ? ` · ${Math.round(l.unpriced_tokens / 1e6)}M tokens unpriced` : ''}`);
    console.log(`  per 1,000 pages: OCR $${h.ocr_per_1k_usd} + per-book $${h.book_overhead_per_1k_usd} + translation $${h.translation_per_1k_usd} = $${h.one_pass_per_1k_non_english_usd} (non-English)`);
    console.log(`  average live book ${h.avg_live_book_pages} pages: $${h.per_avg_book_non_english_usd} non-English, $${h.per_avg_book_english_usd} English`);
    const L = rep.backlog.live;
    console.log(`  live backlog: ${L.ocr_pages} OCR + ${L.translate_pages} translation pages = $${L.usd}, ${L.account_weeks} account-weeks, ${L.weeks_at_pools} weeks at ${pools.length} pools; page pace ${L.weeks_at_page_pace_ocr} wk OCR / ${L.weeks_at_page_pace_translation} wk translation`);
    if (flag('json')) console.log(JSON.stringify(rep, null, 1));
    if (flag('apply')) {
      await ops.replaceOne({ _id: rep._id }, rep, { upsert: true });
      const back = await ops.findOne({ _id: rep._id }, { projection: { lines: 1 } });
      console.log(`[pipeline-runway] wrote ops_reports ${rep._id} (${back?.lines?.length} lines)`);
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
