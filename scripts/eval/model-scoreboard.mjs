#!/usr/bin/env node
// PRIOR ART: scripts/eval/model-prior.mjs (the one price path: priceRecord / summarize / weekConstant / predictShare over
//   route-costs.json price_records; imported, not re-derived); the router-table builds (build.py output: k/n, defects,
//   paired counts and the gate's P(within 5 points) per cell and route; read, not recomputed); src/app/admin/router
//   (per cell, every route the router holds, priced in plan units and not by model); /quality/pareto (the public
//   benchmark view, CER against references, another dataset); /platform/admin/ocr-evidence (retired by #1354). None
//   puts one model's price beside its quality per kind of page, so this table does (#1568).
/**
 * Model scoreboard (#1568): one row per model x task x router cell, with the price of a page from price_records, the
 * quality the router table holds for the routes that model wrote, the paired comparison with the live route where one
 * exists, the state of the route, and the pages waiting in the cell. Reads committed files only; same inputs, same bytes.
 *
 *   node scripts/eval/model-scoreboard.mjs           write scripts/eval/model-scoreboard.json and MODEL-SCOREBOARD.md
 *   node scripts/eval/model-scoreboard.mjs --check   exit 1 when either committed file differs from a fresh build
 *
 * Inputs:
 *   price   scripts/eval/estimator/ocr/route-costs.json price_records, through model-prior.mjs, with the tokens of real
 *           calls (#1476 tokens.jsonl for the Gemini 4 models, #1380 cost-rows.jsonl for the Claude models). Always
 *           `predicted` (list price x tokens / list dollars an account-week buys x plan fee): a price is `measured` only
 *           when step 3 of the new-model test writes a whole-point meter price into the model's record (#1557).
 *   quality the NEWEST dated router-table build (scripts/eval/estimator/router-table/YYYY-MM-DD*.json): accepted k/n,
 *           wrong-text pages, defects per 1,000 words, the gate's P(acceptance >= the live route's - 5 points), and the
 *           paired counts. Evidence added to rules.json after that build shows up when the router table is next built.
 *   state   current.json (the pointer, per-cell overrides) resolved as build.py resolves LIVE; agy stages run on
 *           scripts/lib/agy-bulk-model.mjs's model, so a live agy route is credited to that model under its own route id.
 *   pages   the build row's pages_waiting (no Mongo count).
 *
 * Credit: a route belongs to the model that wrote its text (the last stage). A chain (a first read, then a correction)
 * is its own row named by both models, and its quality is not split between them. Missing values print "not measured".
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NM, usd, priceLine, qualityLine, vsLine } from './model-scoreboard-format.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const RT = 'scripts/eval/estimator/router-table';
export const JSON_OUT = 'scripts/eval/model-scoreboard.json';
export const MD_OUT = 'scripts/eval/MODEL-SCOREBOARD.md';
const rel = (p) => path.join(ROOT, p);
const readJson = (p) => JSON.parse(fs.readFileSync(rel(p), 'utf8'));

/** The six models of #1568, with the stored calls their price is read from. */
export const MODELS = [
  { key: 'hydrogen', name: 'Hydrogen', model: 'gemini-4-hydrogen-low', tokens: 'scripts/eval/gemini4-1476/results/tokens.jsonl', arm: 'gemini-4-hydrogen-low', calls: '#1476' },
  { key: 'neon', name: 'Neon', model: 'gemini-4-neon-low', tokens: 'scripts/eval/gemini4-1476/results/tokens.jsonl', arm: 'gemini-4-neon-low', calls: '#1476' },
  { key: 'carbon', name: 'Carbon', model: 'gemini-4-carbon-low', tokens: 'scripts/eval/gemini4-1476/results/tokens.jsonl', arm: 'gemini-4-carbon-low', calls: '#1476' },
  { key: 'haiku', name: 'Haiku', model: 'claude-haiku-5-5', tokens: 'scripts/eval/capacity-1380/results/cost-rows.jsonl', arm: 'haiku', calls: '#1380' },
  { key: 'sonnet', name: 'Sonnet', model: 'claude-sonnet-5-5', tokens: 'scripts/eval/capacity-1380/results/cost-rows.jsonl', arm: 'sonnet', calls: '#1380' },
  { key: 'opus', name: 'Opus', model: 'claude-opus-5-5', tokens: 'scripts/eval/capacity-1380/results/cost-rows.jsonl', arm: 'opus', calls: '#1380' },
];
const TASKS = [['ocr', 'page read'], ['translation', 'translation'], ['picture', 'picture record']];
/** The price-table task of a route sending n pages a call: 'page read, 4 pages a call'. */
const atSize = (label, n) => `${label}, ${n} pages a call`;
/**
 * What the live lane measured for a sized route (#1572, #1514): the share of an account-week one page WRITTEN used over
 * a production window, times the plan fee. Shown beside the predicted price of a full call, never in its place: the
 * lane writes fewer pages a call than the route's size. null when the scores file or the arm is missing.
 */
function productionLine(prod, task) {
  if (!prod?.scores || !fs.existsSync(rel(prod.scores))) return null;
  const doc = readJson(prod.scores);
  const pct = doc.tasks?.[task]?.arms?.[prod.arm]?.pct_week_per_page;
  if (!(pct > 0) || !(doc.fee_week > 0) || !doc.from || !doc.to || !prod.pages_written_per_call) return null;
  const day = (x) => String(x).slice(0, 10);
  const u = doc.tasks[task].arms[prod.arm].usd_per_1000_usable;
  return `the ${prod.lane} lane in production cost ${usd(pct / 100 * doc.fee_week * 1000)} per 1,000 pages written`
    + `${u?.lo > 0 && u?.hi > 0 ? `, ${usd(u.lo)}–${usd(u.hi)} per 1,000 usable` : ''}`
    + ` (measured, ${day(doc.from)} to ${day(doc.to)}, ${prod.issue ?? 'live lanes'}); it writes ${prod.pages_written_per_call} pages a call`;
}
const MIN_PAGES = 10_000; // a cell with fewer pages waiting is shown only when one of the six was judged there
const MIN_N = 20;         // ... on at least this many pages

/** One route token -> the engine that ran it. Gemini 4 stage names follow agy-bulk-model.mjs agyRouteStage. */
export function engineOf(token) {
  const t = String(token);
  const g = t.match(/^agy-(h4|hydrogen|neon|carbon)-(low|medium|high)/);
  if (g) {
    const key = g[1] === 'h4' ? 'hydrogen' : g[1];
    const name = MODELS.find((m) => m.key === key).name;
    return { key, label: `${name} ${g[2][0].toUpperCase()}${g[2].slice(1)}`, level: g[2] };
  }
  if (/^(agy-opus|opus|two-read|strips)/.test(t)) return { key: 'opus', label: 'Opus' };
  if (/^sonnet/.test(t)) return { key: 'sonnet', label: 'Sonnet' };
  if (/^haiku/.test(t)) return { key: 'haiku', label: 'Haiku' };
  if (/^agy-flash-high/.test(t)) return { key: null, label: 'Flash 3.8 High' };
  if (/^agy-(flash|image|text)/.test(t)) return { key: null, label: 'Flash 3.8 Low' };
  if (/^(lite|flash-lite)/.test(t)) return { key: null, label: 'Flash-Lite' };
  if (/^(3flash|flash3)/.test(t)) return { key: null, label: '3 Flash' };
  return { key: null, label: t.replace(/[-@+].*$/, '').toUpperCase() };
}

/** Engines of a route id, consecutive repeats merged: 'lite>opus' -> Flash-Lite, Opus. */
export function routeEngines(route) {
  const out = [];
  for (const e of String(route).split('>').map(engineOf)) if (out.at(-1)?.label !== e.label) out.push(e);
  return out;
}

const DATE = /20\d\d-\d\d-\d\d/g;
const newest = (strs) => strs.flatMap((s) => String(s ?? '').match(DATE) ?? []).sort().at(-1) ?? null;
const r3 = (x) => (x == null || !Number.isFinite(x) ? null : Number(x.toFixed(3)));
const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Number(x.toFixed(2)));
const fmtInt = (n) => Number(n ?? 0).toLocaleString('en-US');

export async function buildScoreboard() {
  delete process.env.AGY_BULK_MODEL; // the committed default, never one run's override
  const mp = await import('./model-prior.mjs');
  const { AGY_BULK_MODEL, routeForModel } = await import('../lib/agy-bulk-model.mjs');
  const records = JSON.parse(fs.readFileSync(mp.COSTS_FILE, 'utf8')).price_records;

  // ---------- price: model x task, from model-prior's functions
  const rowsCache = {};
  const prices = [];
  for (const m of MODELS) {
    const rec = mp.priceRecord(records, m.model);
    const w = mp.weekConstant(records, m.model);
    const sums = mp.summarize((rowsCache[m.tokens] ??= mp.readRows(rel(m.tokens))), m.arm, rec.list_price);
    for (const [task, label] of TASKS) {
      const s = sums[task];
      if (!s || !w) { prices.push({ model: m.key, task: label, measured: false, why: !w ? 'no list dollars per account-week for its plan' : `no ${label} calls in ${m.tokens}` }); continue; }
      const sh = mp.predictShare(s.usd_per_item, w);
      prices.push({
        model: m.key, task: label, label: 'predicted', from: `${s.calls} one-item calls (${m.calls})`,
        per_1000: { lo: r3(sh.lo * mp.FEE_WEEK_USD), mid: r3(sh.mid * mp.FEE_WEEK_USD), hi: r3(sh.hi * mp.FEE_WEEK_USD) },
        date: [rec.list_price.read, w.date].sort().at(-1),
        source: `list $${rec.list_price.input} in / $${rec.list_price.output} out per 1M tokens (read ${rec.list_price.read})`
          + ` x the ${s.priced_from === 'tokens' ? 'tokens' : 'list $'} of ${s.calls} real one-item calls (${m.calls})`
          + ` / $${fmtInt(w.lo)}-$${fmtInt(w.hi)} of list calls an account-week (${rec.list_usd_per_account_week ? `${m.name}'s own rate` : `the ${rec.plan} plan's rate`},`
          + ` ${String(w.status).split(/[:(]/)[0].trim()}, ${w.date}) x $${mp.FEE_WEEK_USD} plan fee a week`,
      });
    }
    // a route that sends N pages a call: priced from stored calls of that size (price_records tokens_per_page, #1572)
    for (const key of Object.keys(rec.tokens_per_page?.[m.model] ?? {}).sort()) {
      const [task, n] = key.split('@');
      const label = TASKS.find(([t]) => t === task)?.[1];
      const t = w && label && mp.perPageAt(rec, m.model, task, Number(n));
      if (!t) continue;
      const sh = mp.predictShare(t.usd_per_item, w);
      prices.push({
        model: m.key, task: atSize(label, n), label: 'predicted', pages_per_call: Number(n),
        from: `${t.n_calls} calls of ${n} pages (${String(t.source).match(/#\d+/)?.[0] ?? 'stored calls'})`,
        per_1000: { lo: r3(sh.lo * mp.FEE_WEEK_USD), mid: r3(sh.mid * mp.FEE_WEEK_USD), hi: r3(sh.hi * mp.FEE_WEEK_USD) },
        ...(productionLine(t.production, task) ? { production: productionLine(t.production, task) } : {}),
        date: [rec.list_price.read, w.date, t.date].sort().at(-1),
        source: `list $${rec.list_price.input} in / $${rec.list_price.output} out per 1M tokens (read ${rec.list_price.read})`
          + ` x the tokens of ${t.n_calls} real calls of ${n} pages, ${fmtInt(t.n_pages)} pages (${String(t.source).match(/#\d+/)?.[0] ?? 'stored calls'}, ${t.date})`
          + ` / $${fmtInt(w.lo)}-$${fmtInt(w.hi)} of list calls an account-week (${rec.list_usd_per_account_week ? `${m.name}'s own rate` : `the ${rec.plan} plan's rate`},`
          + ` ${String(w.status).split(/[:(]/)[0].trim()}, ${w.date}) x $${mp.FEE_WEEK_USD} plan fee a week`,
      });
    }
  }
  const priceOf = (key, task) => prices.find((p) => p.model === key && p.task === task && p.per_1000) ?? null;

  // ---------- the newest router build, and the live route per cell (build.py's LIVE)
  const builds = fs.readdirSync(rel(RT)).filter((f) => /^\d{4}-\d{2}-\d{2}.*\.json$/.test(f))
    .filter((f) => Array.isArray(readJson(`${RT}/${f}`).rows)).sort();
  const buildName = builds.at(-1).replace(/\.json$/, '');
  const build = readJson(`${RT}/${buildName}.json`);
  const cur = readJson(`${RT}/current.json`);
  const liveRows = new Map(readJson(`${RT}/${cur.table}.json`).rows.map((r) => [r.id, r]));
  for (const [cid, c] of Object.entries(cur.cells ?? {})) {
    if (!c.table) { liveRows.delete(cid); continue; }
    const row = readJson(`${RT}/${c.table}.json`).rows.find((r) => r.id === cid);
    if (row) liveRows.set(cid, row);
  }
  const liveOf = (id, fallback) => {
    const r = liveRows.get(id);
    if (!r) return fallback;
    return r.bound_route || (String(r.decision).startsWith('switch') ? r.route : r.current);
  };
  const rules = readJson(`${RT}/rules.json`);
  const offMenu = new Set(rules.menu?.off_menu_stages ?? []);
  const planned = rules.script_split?.planned ?? {};
  const baseCells = new Map(rules.cells.map((c) => [c.id, c]));
  const scoreGen = {};
  const generatedBy = (f) => {
    // a score file's own top-level strings (generated_by, generated_at, as_of, source) name the day it was judged
    if (!(f in scoreGen)) { try { scoreGen[f] = Object.values(readJson(f)).filter((v) => typeof v === 'string').join(' '); } catch { scoreGen[f] = null; } }
    return scoreGen[f];
  };
  /** Newest date named by a route's evidence: rules.json entries, their score files' generated_by, the defect sources. */
  const evidenceDate = (row, r) => {
    const rc = baseCells.get(row.base)?.routes?.find((x) => x.id === r.id);
    const strs = [];
    for (const e of rc?.evidence ?? []) strs.push(e.score, e.cell, e._note, generatedBy(e.score));
    if (rc?.pilot) strs.push(rules.inputs.pilot);
    strs.push(rc?._note, ...Object.keys(r.defects?.sources ?? {}));
    return newest(strs);
  };
  /** The paired counts of route r against the live route (as decided, or as it runs on the bulk model), from the build. */
  const pairedWithLive = (row, r, lives) => {
    const pe = (baseCells.get(row.base)?.paired ?? []).find((p) => p.routes.includes(r.id) && lives.some((l) => p.routes.includes(l)));
    const s = pe && r.paired?.[pe.routes.find((x) => x !== r.id)];
    if (!pe || !s) return null;
    const m = String(s).match(/(\d+) vs (\d+) of (\d+)/);
    if (!m) return null;
    const [a, b, n] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const mine = pe.routes[0] === r.id ? a : b; const theirs = pe.routes[0] === r.id ? b : a;
    return { n, route_only: mine, live_only: theirs, difference_points: r2(((mine - theirs) / n) * 100) };
  };

  // ---------- rows
  const isTr = (row) => /-tr(-|\/|$)/.test(row.base ?? row.id);
  const rows = [];
  const cells = [];
  for (const row of build.rows) {
    const live = liveOf(row.id, row.live ?? row.current);
    const liveNow = routeForModel(live, AGY_BULK_MODEL);
    const ids = new Set(row.routes.map((r) => r.id));
    const ours = row.routes.filter((r) => routeEngines(r.id).some((e) => e.key));
    const extra = liveNow !== live && !ids.has(liveNow) && routeEngines(liveNow).some((e) => e.key) ? [{ id: liveNow, synthetic: true }] : [];
    // a cell is shown when pages wait in it, or when one of the six has a route judged on enough pages to read
    const tested = ours.some((r) => (r.n ?? 0) >= MIN_N);
    if (!((row.pages_waiting ?? 0) >= MIN_PAGES) && !tested) continue;
    const bar = String(row.defects_rule?.bar ?? '').split(' ')[0];
    const cellRows = [];
    for (const r of [...ours, ...extra]) {
      const eng = routeEngines(r.id);
      const writer = eng.at(-1);
      const task = isTr(row) ? 'translation' : eng.length > 1 || r.id.includes('>') ? 'correction' : 'page read';
      const state = r.id === liveNow ? 'live'
        : planned[row.id]?.route === r.id ? 'decided, not running'
          : r.n ? 'tested and rejected' : 'untested';
      const notes = [];
      if (r.id === liveNow && liveNow !== live) notes.push(`decided as ${live}; its agy stage runs on ${writer.label} since 2026-12-01, so the Flash 3.8 evidence for ${live} is not credited here`);
      if (state === 'tested and rejected' && offMenu.has(r.stage)) notes.push('off the menu: rated, never picked (rules.json menu)');
      if (r.hard_floor_block) notes.push('blocked by the hard floor (invented or wrong-leaf text)');
      const perCall = Number(String(rules.stages[r.stage]?.label ?? '').match(/(\d+) pages a call/)?.[1] ?? r.id.match(/@(\d+)/)?.[1] ?? 1);
      // price: a single stage by one of the six; a chain's correction has no stored calls to price from
      let price = { measured: false, why: NM };
      if (eng.length === 1 && writer.key && (!writer.level || writer.level === 'low')) {
        const base = task === 'translation' ? 'translation' : 'page read';
        // a route's own call size where stored calls of that size exist; else the one-item price, and the note says so
        const sized = perCall > 1 ? priceOf(writer.key, atSize(base, perCall)) : null;
        const p = sized ?? priceOf(writer.key, base);
        if (p) {
          const acc = r.n ? r.k / r.n : null;
          price = { label: p.label, per_1000_items: p.per_1000, per_1000_usable: acc ? { lo: r3(p.per_1000.lo / acc), mid: r3(p.per_1000.mid / acc), hi: r3(p.per_1000.hi / acc) } : null, date: p.date,
            priced_as: p.task, from: p.from,
            // the lane's measured figure belongs to the route that lane runs, not to a rejected or untested row
            ...(p.production && state === 'live' ? { production: p.production } : {}),
            ...(perCall > 1 && !sized ? { note: `priced from one-item calls; this route sends ${perCall} a call, which costs less a page` } : {}) };
        }
      } else if (eng.length > 1) price = { measured: false, why: `${NM}: no stored calls of ${writer.label} correcting a draft` };
      else if (writer.level && writer.level !== 'low') price = { measured: false, why: `${NM}: no stored calls of ${writer.label}` };
      const d = r.defects;
      const gate = row.defects_rule?.gates?.[r.id];
      const paired = r.synthetic ? null : pairedWithLive(row, r, [live, liveNow]);
      // P(within 5 points) is the gate's (build.py within_p), and is shown only where it came from paired pages
      const vs = r.id === liveNow || r.id === live ? { is_live: true }
        : { paired, p_within_5: paired && gate && bar === live ? gate.p_accept_floor : null, no_paired_test: !paired };
      cellRows.push({
        cell: row.id, model: writer.key ?? eng.find((e) => e.key).key, models: eng.map((e) => e.label).join(' > '), task, route: r.id, state,
        notes, price,
        quality: r.n ? {
          label: 'measured', accept: `${r.k}/${r.n}`, wrong_text_pages: r.wrong != null ? `${r.wrong}/${r.n}` : null,
          defects: d ? { wrong_text_per_1k: d.wrong_text_per_1k, misleads_per_1k: d.misleads_per_1k, pages: d.pages, books: d.books } : null,
          newest_evidence: evidenceDate(row, r), source: `router build ${buildName}`,
        } : null,
        vs_live: vs,
      });
    }
    const have = new Set(cellRows.map((x) => x.model));
    for (const m of MODELS) {
      if (have.has(m.key)) continue;
      cellRows.push({ cell: row.id, model: m.key, models: m.name, task: isTr(row) ? 'translation' : 'page read', route: null, state: 'untested', notes: [], price: { measured: false, why: NM }, quality: null, vs_live: { no_paired_test: true } });
    }
    const ORDER = { live: 0, 'decided, not running': 1, 'tested and rejected': 2, untested: 3 };
    cellRows.sort((a, b) => ORDER[a.state] - ORDER[b.state] || MODELS.findIndex((m) => m.key === a.model) - MODELS.findIndex((m) => m.key === b.model) || String(a.route).localeCompare(String(b.route)));
    cells.push({ id: row.id, title: row.title, pages_waiting: row.pages_waiting ?? 0, live, live_now: liveNow, task: isTr(row) ? 'translation' : 'page read' });
    rows.push(...cellRows);
  }
  cells.sort((a, b) => b.pages_waiting - a.pages_waiting || a.id.localeCompare(b.id));
  const cellOrder = new Map(cells.map((c, i) => [c.id, i]));
  rows.sort((a, b) => cellOrder.get(a.cell) - cellOrder.get(b.cell));

  const doc = {
    _generated: `GENERATED by scripts/eval/model-scoreboard.mjs from committed files; do not edit. Regenerate: node scripts/eval/model-scoreboard.mjs (#1568). tests/unit/model-scoreboard.test.ts fails when this file is stale.`,
    inputs: {
      price_records: 'scripts/eval/estimator/ocr/route-costs.json',
      router_build: `${RT}/${buildName}.json`,
      pointer: `${RT}/current.json (table ${cur.table}, set ${cur.set})`,
      agy_bulk_model: AGY_BULK_MODEL,
      fee_week_usd: mp.FEE_WEEK_USD,
      production_read: [...new Set(Object.values(records.models).flatMap((r) => Object.values(r.tokens_per_page ?? {}).flatMap((a) => Object.values(a).map((t) => t.production?.scores).filter(Boolean))))],
    },
    models: MODELS.map(({ key, name, model }) => ({ key, name, model })),
    prices, cells, rows,
  };
  const json = `${JSON.stringify(doc, null, 1)}\n`;
  return { doc, json, md: renderMd(doc) };
}

function renderMd(doc) {
  const L = [];
  const name = (k) => doc.models.find((m) => m.key === k)?.name ?? k;
  L.push('<!-- GENERATED by scripts/eval/model-scoreboard.mjs from committed files; do not edit. Regenerate: node scripts/eval/model-scoreboard.mjs (#1568). -->');
  L.push('# Model scoreboard');
  L.push('');
  L.push(`Price from \`${doc.inputs.price_records}\` price_records through model-prior.mjs. Quality from the router build \`${doc.inputs.router_build}\`. Live routes from ${doc.inputs.pointer}; agy routes run on ${doc.inputs.agy_bulk_model}. Missing values read "${NM}". Page: /admin/router/models.`);
  L.push('');
  L.push('## Price per 1,000 items (plan fee, predicted)');
  L.push('');
  L.push('| model | task | range | date | source |');
  L.push('|---|---|---|---|---|');
  for (const p of doc.prices) L.push(`| ${name(p.model)} | ${p.task} | ${p.per_1000 ? `${usd(p.per_1000.lo)}–${usd(p.per_1000.hi)} (mid ${usd(p.per_1000.mid)})` : NM} | ${p.date ?? '-'} | ${p.source ?? p.why}${p.production ? `; ${p.production}` : ''} |`);
  L.push('');
  L.push('## By cell, most pages waiting first');
  for (const c of doc.cells) {
    L.push('');
    L.push(`### ${c.id}: ${fmtInt(c.pages_waiting)} pages waiting`);
    L.push('');
    L.push(`${c.title}. Live route: ${c.live}${c.live_now !== c.live ? ` (runs as ${c.live_now})` : ''}.`);
    L.push('');
    L.push('| model | task | route | state | price | quality | against the live route |');
    L.push('|---|---|---|---|---|---|---|');
    const rs = doc.rows.filter((x) => x.cell === c.id);
    for (const r of rs.filter((x) => x.route)) {
      L.push(`| ${r.models} | ${r.task} | ${r.route ?? '-'} | ${r.state}${r.notes.length ? ` (${r.notes.join('; ')})` : ''} | ${priceLine(r.price)} | ${qualityLine(r.quality)} | ${vsLine(r.vs_live)} |`);
    }
    const un = rs.filter((x) => !x.route);
    if (un.length) { L.push(''); L.push(`Untested here (${c.task}, quality ${NM}): ${un.map((x) => x.models).join(', ')}.`); }
  }
  L.push('');
  L.push('## Not measured: the next tests');
  L.push('');
  for (const m of doc.models) {
    const xs = doc.cells.filter((c) => !doc.rows.some((r) => r.cell === c.id && r.model === m.key && r.quality));
    L.push(`- **${m.name}**: no quality in ${xs.length} of ${doc.cells.length} cells${xs.length ? `: ${xs.map((c) => c.id).join(', ')}` : ''}.`);
  }
  return `${L.join('\n')}\n`;
}

const invokedDirectly = process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href;
if (invokedDirectly) {
  buildScoreboard().then(({ json, md }) => {
    if (process.argv.includes('--check')) {
      const stale = [[JSON_OUT, json], [MD_OUT, md]].filter(([f, s]) => !fs.existsSync(rel(f)) || fs.readFileSync(rel(f), 'utf8') !== s).map(([f]) => f);
      if (stale.length) { console.error(`stale: ${stale.join(', ')}. Run: node scripts/eval/model-scoreboard.mjs`); process.exit(1); }
      console.log('model scoreboard current'); return;
    }
    fs.writeFileSync(rel(JSON_OUT), json); fs.writeFileSync(rel(MD_OUT), md);
    console.log(`wrote ${JSON_OUT} and ${MD_OUT}`);
  }, (e) => { console.error(`model-scoreboard failed: ${e.stack}`); process.exit(1); });
}
