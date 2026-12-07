// Rebuild: node scripts/eval/build-ocr-pareto.mjs   (this module is read by it and writes `usable_charts` into src/data/ocr-pareto.json)
// PRIOR ART: scripts/eval/build-ocr-pareto.mjs HARD_ARMS / the "hard-hands" source (an external eval's cells put on the
// charts) and build-translation-pareto.mjs. Both score an engine by MEAN accuracy against a reference (1 - CER, or 1-5
// fidelity); #1380 and #1476 score the SHARE of items that clear a bar ("usable"), at $ per 1,000 usable on one pool-week
// conversion. A different measure, so it is its own panel family on the same page and the same data file, never pooled
// into the per-script accuracy panels.
/**
 * v3#1476 / v3#1380: usable share against $ per 1,000 usable, one chart per task, for /quality/pareto.
 *
 * Reads, from committed files only:
 *   scripts/eval/gemini4-1476/results/scores.json   tasks.<task>.arms: flash-low (the #1380 stored arm) and the Gemini 4
 *                                                   arms, each {k, n, wilson, usd_per_1000_usable (number or {lo,hi}), ...}
 *   scripts/eval/capacity-1380/results/capacity.json `table`: the #1380 Haiku, Sonnet and Opus rows for the same task
 * A chart is emitted for each task present in scores.json (ocr, translation, picture), so re-running the builder after
 * the translation and picture scores land adds their charts with no code change. A #1380 Claude row joins a chart only
 * if it was scored on the same number of items as the Gemini arms.
 *
 * Cost basis: every arm is a CLI on a subscription ($0 billed), placed at a dollar price by #1380's conversion
 * (the plan fee for a pool-week x the share of a pool-week one item uses / usable share). The x value of an arm the
 * meter gave a range for (flash-low) is the geometric middle of the range, the range is in the point's detail.
 */
import fs from 'node:fs';
import path from 'node:path';
import { r3, markFrontier } from './pareto-stats.mjs';

const SCORES = 'scripts/eval/gemini4-1476/results/scores.json';
const CAPACITY = 'scripts/eval/capacity-1380/results/capacity.json';
// v3#1514: the same engine priced from PRODUCTION traffic (live lanes over the file's from..to window, per-task share of an account-week),
// scored on the same items. Optional; a task joins a chart only if its n_items matches the bench's.
const PRODUCTION_SCORES = 'scripts/eval/hydrogen-pf-1514/results/scores.json';

const ENGINE = {
  'flash-low': ['gemini-3.8-flash-low+antigravity-cli', 'Gemini 3.8 Flash low (CLI)'],
  'gemini-4-neon-low': ['gemini-4-neon-low+antigravity-cli', 'Gemini 4 Neon low (CLI)'],
  'gemini-4-neon-medium': ['gemini-4-neon-medium+antigravity-cli', 'Gemini 4 Neon medium (CLI)'],
  'gemini-4-carbon-low': ['gemini-4-carbon-low+antigravity-cli', 'Gemini 4 Carbon low (CLI)'],
  'gemini-4-hydrogen-low': ['gemini-4-hydrogen-low+antigravity-cli', 'Gemini 4 Hydrogen low (CLI)'],
  'gemini-4-hydrogen-low-production': ['gemini-4-hydrogen-low+antigravity-cli+production', 'Gemini 4 Hydrogen low — production (#1514)'],
  haiku: ['claude-haiku-5-5+claude-cli', 'Claude Haiku 5.5 (Claude CLI)'],
  sonnet: ['claude-sonnet-5-5+claude-cli', 'Claude Sonnet 5.5 (Claude CLI)'],
  opus: ['claude-opus-5-5+claude-cli', 'Claude Opus 5.5 (Claude CLI)'],
};
// flash-low is the engine #1380 measured, withdrawn 2026-12-01 (#1472): drawn as the BASELINE the Gemini 4 arms replace.
// Production since then is Gemini 4 Hydrogen low; its production-priced point (#1514) is the in-use point when present.
const BASELINE = 'flash-low';
const PRODUCTION_ARMS = ['gemini-4-hydrogen-low-production', 'gemini-4-hydrogen-low'];
// v3#1397 measured Haiku on 2026-11-30: $8.19 of list-price calls per weekly point, against $20.80 for Sonnet and Opus,
// so #1380's conversion (which assumed Sonnet's ratio for Haiku) under-prices it by this factor.
const HAIKU_MEASURED = 20.80 / 8.19;
const TASKS = {
  ocr: {
    title: 'Page read', unit: 'pages',
    reference: 'typed transcriptions of 57 pages, one per book (sealed frame test-set-264); usable is a character error rate at or under the quality bar (0.15 print, 0.25 manuscript), an empty or failed read counts as unusable',
  },
  translation: {
    title: 'Translation from stored text', unit: 'pages',
    reference: 'a blind Opus judge, with the page image and the source open, accepts the English; Opus judged every task except page reads and wrote one of the arms it judged (#1380), so read the Opus point with that in mind',
  },
  picture: {
    title: 'Picture record', unit: 'pictures',
    reference: 'the #1353 record from the crop and its context passes the quote check and a blind Opus judge finds its meaning supported and about this picture, or a null meaning the judge calls right; Opus wrote one of the arms it judged (#1380)',
  },
};
const CLAUDE_NOTE = `The Claude figures are #1380 rows. Haiku is priced at the rate #1397 measured on 2026-11-30 ($8.19 of list-price calls per weekly point, against $20.80 for Sonnet and Opus), ${HAIKU_MEASURED.toFixed(2)} times #1380's assumed rate.`;

const read = (repo, f) => { const p = path.join(repo, f); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null; };
const mid = v => (typeof v === 'number' ? v : Math.sqrt(v.lo * v.hi));
const money = v => `$${v < 0.1 ? v.toFixed(3) : v.toFixed(2)}`;
const rangeText = v => (typeof v === 'number' ? money(v) : `${money(v.lo)} to ${money(v.hi)}`);
const pct = x => `${Math.round(x * 100)}%`;
const listOf = xs => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

const tokOf = (a) => (a.tokens_per_call ? (a.tokens_per_call.input || 0) + (a.tokens_per_call.output || 0) + (a.tokens_per_call.thinking || 0) : null);

/** v3#1514 (#1514 comment 2026-12-02 07:16Z): ONE share-of-a-week per token per model, pooled over that model's clean
 *  #1476 meter blocks (sum of the blocks' weekly drops / sum of their calls x tokens a call). A single block is a drop of
 *  0.03-0.3 of a point on a lagging meter, good to a factor of two to four, so per-block prices made one model look
 *  three times cheaper on one task than another with calls of the same size. */
function pooledRates(sc) {
  const acc = {};
  for (const T of Object.values(sc.tasks || {})) for (const [arm, a] of Object.entries(T.arms || {})) {
    const tok = tokOf(a);
    if (a.pool_busy || !a.meter || typeof a.meter.weekly !== 'number' || !tok || !a.calls) continue;
    const r = (acc[arm] ||= { drop: 0, tokens: 0, blocks: 0 });
    r.drop += a.meter.weekly; r.tokens += a.calls * tok; r.blocks += 1;
  }
  for (const r of Object.values(acc)) r.per_token = r.drop / r.tokens;
  return acc;
}

function prodHours(repo) {
  const p = read(repo, PRODUCTION_SCORES);
  return p?.from && p?.to ? Math.round((Date.parse(p.to) - Date.parse(p.from)) / 36e5) : '?';
}

export function buildUsableCharts(repo) {
  const sc = read(repo, SCORES), cap = read(repo, CAPACITY);
  if (!sc || !cap) return [];
  const rates = pooledRates(sc);
  const feeNote = `$${cap.fee_week} a pool-week (one $200 plan)`;
  const charts = [];
  for (const [task, T] of Object.entries(sc.tasks || {})) {
    const def = TASKS[task];
    if (!def || !T.arms?.[BASELINE]) continue;
    const rows = [];   // {key, k, n, ci, x, xRange, source, how, extra}
    for (const [arm, a] of Object.entries(T.arms)) {
      if (!ENGINE[arm] || a.k == null) continue;
      const rate = rates[arm], tok = tokOf(a);
      if (arm !== BASELINE && rate && tok && a.calls && a.k > 0) {
        const perItem = rate.per_token * tok * a.calls / a.n;               // share of a week per item
        const usd = sc.fee_week * perItem / (a.k / a.n) * 1000;
        rows.push({ key: arm, k: a.k, n: a.n, ci: a.wilson, xRange: usd, x: usd, source: SCORES,
          how: `one pooled rate for this model, ${(rate.per_token * 1e8).toFixed(3)}% of a week per 1M tokens over its ${rate.blocks} clean #1476 meter block${rate.blocks > 1 ? 's' : ''}, x this task's ${(tok / 1000).toFixed(1)}K tokens a call`,
          cer: a.median_cer ?? null, paired: a.paired_vs_flash ?? null, failed: a.failed ?? null });
        continue;
      }
      // v3#1476: a block whose pool had other callers (pool_busy) has no cost; the arm is drawn without a price, not dropped
      if (!a.usd_per_1000_usable) {
        if (a.pool_busy) rows.push({ key: arm, k: a.k, n: a.n, ci: a.wilson, xRange: null, x: null, source: SCORES, how: null, noPrice: 'no price: its meter block was withheld (other jobs were calling the same pool)', cer: a.median_cer ?? null, paired: a.paired_vs_flash ?? null, failed: a.failed ?? null });
        continue;
      }
      rows.push({
        key: arm, k: a.k, n: a.n, ci: a.wilson, xRange: a.usd_per_1000_usable, x: mid(a.usd_per_1000_usable), source: SCORES,
        how: arm === BASELINE ? `#1380's stored flash-low run (the engine in use when #1380 was measured), priced with the meter's range per request`
          : `this run's own meter read around its ${a.calls ?? a.n} calls`,
        cer: a.median_cer ?? null, paired: a.paired_vs_flash ?? null, failed: a.failed ?? null,
      });
    }
    const prodT = read(repo, PRODUCTION_SCORES)?.tasks?.[task];
    if (prodT && prodT.n_items === T.n_items) {
      for (const [arm, a] of Object.entries(prodT.arms || {})) {
        if (!ENGINE[arm] || a.k == null || !a.usd_per_1000_usable) continue;
        rows.push({ key: arm, k: a.k, n: a.n, ci: a.wilson, xRange: a.usd_per_1000_usable, x: mid(a.usd_per_1000_usable), source: PRODUCTION_SCORES,
          how: a.how, cer: a.median_cer ?? null, paired: a.paired_vs_flash ?? null, failed: a.failed ?? null });
      }
    }
    const missing = [];
    for (const arm of ['haiku', 'sonnet', 'opus']) {
      const r = cap.table.find(x => x.task === task && x.engine === arm);
      if (!r) { missing.push(arm); continue; }
      if (r.n !== T.n_items) { missing.push(`${arm} (${r.n} items, not ${T.n_items})`); continue; }
      const f = arm === 'haiku' ? HAIKU_MEASURED : 1;
      rows.push({ key: arm, k: r.usable, n: r.n, ci: r.usable_ci, xRange: r.usd_per_1k_range ? { lo: r.usd_per_1k_range[0] * f, hi: r.usd_per_1k_range[1] * f } : r.usd_per_1k_usable * f,
        x: r.usd_per_1k_usable * f, source: CAPACITY, cer: null, paired: null, failed: null,
        how: `#1380 (${r.basis}), range from the conversion's low and high${f !== 1 ? `, x${f.toFixed(2)} for the rate #1397 measured for Haiku` : ''}` });
    }
    if (rows.length < 3) continue;

    const flash = rows.find(r => r.key === BASELINE);
    const prodKey = PRODUCTION_ARMS.find(k => rows.some(r => r.key === k));
    const points = rows.map(r => {
      const [engine, label] = ENGINE[r.key];
      return {
        engine, label, production: r.key === prodKey,
        usable: { k: r.k, n: r.n }, accuracy: r3(r.k / r.n), accuracy_ci95: r.ci.map(r3),
        median_cer: r.cer, failed: r.failed, paired_vs_flash: r.paired,
        usd_per_1k_range: r.xRange == null || typeof r.xRange === 'number' ? null : { lo: r3(r.xRange.lo), hi: r3(r.xRange.hi) },
        ...(r.noPrice ? { no_price: r.noPrice } : {}),
        cost: r.x == null ? null : {
          usd_per_1k: r3(r.x), basis: 'quota',
          detail: `$ per 1,000 usable items, ${rangeText(r.xRange)}${typeof r.xRange === 'number' ? '' : ' (drawn at the geometric middle)'}: a CLI on a subscription, $0 billed, placed at a dollar price by #1380's conversion `
            + `(${feeNote} x the share of a pool-week one item uses / usable share); ${r.how}`,
          source: r.source,
        },
        route: 'subscription',
      };
    });
    const noCost = points.filter(p => !p.cost);
    const placedPts = points.filter(p => p.cost);
    markFrontier(placedPts, p => p.accuracy, placedPts.length >= 3);
    placedPts.sort((a, b) => b.accuracy - a.accuracy || a.engine.localeCompare(b.engine));

    // the sentence above the chart: facts and the interval rule, no "better" word (a share against a bar is directional)
    const byCost = [...placedPts].sort((a, b) => a.cost.usd_per_1k - b.cost.usd_per_1k);
    const differs = points.filter(p => p.engine !== ENGINE[BASELINE][0]).filter(p => {
      const r = rows.find(x => ENGINE[x.key][0] === p.engine);
      return r.paired ? r.paired.p < 0.05 : (p.accuracy_ci95[0] > flash.ci[1] || p.accuracy_ci95[1] < flash.ci[0]);
    });
    const verdict = `${def.title}: ${listOf(placedPts.filter(p => p.on_frontier).sort((a, b) => a.cost.usd_per_1k - b.cost.usd_per_1k).map(p => `${p.label} at ${pct(p.accuracy)} usable and ${money(p.cost.usd_per_1k)} per 1,000 usable`))} sit on the price frontier (listed from cheapest). `
      + `Cheapest: ${byCost[0].label}; dearest: ${byCost.at(-1).label}. `
      + (differs.length
        ? `Usable share differs from Gemini 3.8 Flash low's (${pct(flash.k / flash.n)}) for ${listOf(differs.map(p => p.label))} (paired sign test or non-overlapping 95% intervals).`
        : `No arm's usable share is shown to differ from Gemini 3.8 Flash low's (${pct(flash.k / flash.n)}): the paired sign test is above 0.05 for each Gemini 4 arm and the 95% intervals overlap for the Claude arms.`);

    charts.push({
      id: `usable-${task}`, title: def.title, production_engine: ENGINE[prodKey][0], production_label: ENGINE[prodKey][1],
      caption: `${CLAUDE_NOTE} Gemini 4 Hydrogen low is the production engine since 2026-12-01 (#1472). Gemini 3.8 Flash low is the engine #1380 measured; Google withdrew it on 2026-12-01 and it is drawn as the baseline the Gemini 4 arms replace. The bench Gemini 4 costs are provisional (#1476): one rate per model pooled over its clean meter blocks on one pool, times each task's tokens${rows.some(r => r.source === PRODUCTION_SCORES) ? `; the production point is priced from live lanes over ${prodHours(repo)} h (#1514)` : ''}.`,
      stored_now: null,
      mentions: missing.length ? [`Not on this chart: ${listOf(missing)}.`] : [],
      panels: [{
        kind: 'primary', role: 'primary', heading: null, n_pages: T.n_items, n_works: T.n_items,
        sample: `${T.n_items} ${def.unit} · ${def.reference}`,
        reference: def.reference,
        grade: { level: 'directional', why: `one measure (the share of items that clear the bar) and every engine on the same ${T.n_items} ${def.unit}, but the 95% intervals are wide: about ${Math.round(points.reduce((t, p) => t + (p.accuracy_ci95[1] - p.accuracy_ci95[0]) / 2, 0) / points.length * 100)} points either side` },
        to_decide: null, frontier: placedPts.length >= 3, noise: null,
        date: String(sc.generated).slice(0, 10),
        verdict, notes: [`Cost per 1,000 usable items is on one basis for every point: ${feeNote} x share of a pool-week per item / usable share, from #1380's conversion (scripts/eval/capacity-1380/results/capacity.json). Nothing is billed.`, ...(task === 'ocr' ? [] : [`Judge drift: the Claude points were judged on 2026-11-30 (#1380); Gemini 3.8 Flash low's stored outputs were re-judged blind on 2026-12-01 in the same batches as the Gemini 4 arms (${task === 'translation' ? '55/70 usable against 49/70 on 11-30' : '53/80 usable against 50/80 on 11-30'}), so compare the Claude points with that drift in mind.`]), 'Gemini 4 bench costs: one rate per model, pooled over its clean #1476 meter blocks (each block alone is good only to a factor of two to four), times each task\'s tokens a call; measured on one pool (root). #1514 measures Hydrogen\'s production cost from live lanes.', ...(noCost.length ? [`Drawn without a price: ${listOf(noCost.map(p => p.label))} (meter block withheld, the pool had other callers).`] : [])],
        placed: placedPts, no_cost: noCost,
      }],
    });
  }
  return charts;
}
