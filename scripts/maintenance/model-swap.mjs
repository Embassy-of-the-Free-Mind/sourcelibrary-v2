#!/usr/bin/env node
// PRIOR ART: scripts/lib/model-swap.mjs (the decisions; this file is its I/O), scripts/eval/gemini4-1476/writers.sh +
//   score.mjs (the #1476 page-read run this repeats per candidate: cli-ocr.mjs read --fresh, CER against test-set-264),
//   the new-model-test skill (#1557: steps 0 and 1, unattended), scripts/maintenance/router-routing-rows.mjs and
//   scripts/eval/model-scoreboard.mjs (the generators a router change must rerun; called, not copied), and the hand swap
//   of v3 #1472 / PR #1510 that this replaces.
/**
 * model-swap (v3 #1599): when Google withdraws the agy bulk model, test the replacements and move the lanes by a PR
 * that merges itself, without a session.
 *
 *   node --env-file=.env.production.local scripts/maintenance/model-swap.mjs watch
 *        Cron, every 10 min, on ONE box (gex45). Reads `agy models` on every logged-in agy home (free: no model turn).
 *        Fires once per withdrawal (two reads CONFIRM_MS apart, scripts/lib/model-swap.mjs), pages ntfy, and starts
 *        `run` detached. State: /root/agy-quota/model-swap/<model>.json; log: model-swap-<model>.log beside it.
 *   node ... model-swap.mjs run --withdrawn=<model> [--pages=57] [--max-candidates=3] [--out=DIR] [--issue=N]
 *        The swap: step 0 price for every candidate agy lists (scripts/eval/model-prior.mjs records), cheapest first;
 *        step 1 on the sealed panel (scripts/eval/model-swap/panel-ocr.json), paired with the withdrawn model's stored
 *        reads; the first candidate that passes the #1557 rule wins. Then a PR off origin/main (pins, translation table,
 *        waivers ending in 14 days, ledger, panel reads, the generated router rows), with the swap's own tests run
 *        first; it is tier:auto and merges itself when green. The boxes pull main hourly and install-claude-job.sh
 *        reinstalls agy-guard, so the lanes run the new model within the hour after the merge. No candidate passing:
 *        a PR that only records it, a high page, and the lanes stay down.
 *
 * Dry run (the #1599 acceptance test): `watch --pretend=<a name agy does not list> --as=<the live bulk model>
 *   --dry-run --inline` treats the made-up name as the lanes' model; when it fires, the swap runs as if `--as` had been
 *   withdrawn (its stored panel reads are the baseline, its pins move), on `--pages` panel pages. The PR is a DRAFT
 *   labelled `blocked` and `dry-run`, so it never merges; results go as a comment on --issue (no issue is filed).
 *   Real lanes, allowed-model files and crontabs are not touched by either mode: a swap changes the repo only.
 *
 * Gemini runs only through agy on the subscription (the agy-guard on PATH; heavy calls declared with
 * AGY_ALLOW_HEAVY=v3#1599). Never the paid API: nothing here imports a Gemini client.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AGY_BULK_DEFAULT, AGY_BULK_HISTORY, AGY_WITHDRAWN_BULK, agyRouteStage } from '../lib/agy-bulk-model.mjs';
import { loadCurrentTable } from '../lib/router-binding.mjs';
import { oneLine, parseAgyModels, withdrawalStep, candidateModels, priceCandidates, pairedVerdict, applyPins, swapTranslationTable, swapWaivers, swapSummary, failedTests, newFailures, NOISE_CER, MARGIN_POINTS, PASS_P } from '../lib/model-swap.mjs';
import { cerOf, FLOOR } from '../eval/capacity-1380/score-ocr.mjs';
import { skipIfEngineUnavailable } from '../lib/engines.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const REPO = 'Embassy-of-the-Free-Mind/sourcelibrary-v3';
const PANEL = 'scripts/eval/model-swap/panel-ocr.json';
const LEDGER = 'scripts/eval/model-swap/swaps.json';
const COSTS = 'scripts/eval/estimator/ocr/route-costs.json';
const TOKENS = 'scripts/eval/gemini4-1476/results/tokens.jsonl';
const TR_TABLE = 'scripts/lib/translation-routing-table.json';
const CURRENT = 'scripts/eval/estimator/router-table/current.json';
const STATE_DIR = '/root/agy-quota/model-swap';
const AGY = process.env.AGY_BIN || 'agy';
// A worktree has no env file of its own (the main checkout's is the one on every box).
const ENVF = process.env.SL_ENV_FILE || [path.join(ROOT, '.env.production.local'), '/root/sourcelibrary/.env.production.local', '/data/scratch/sl/sourcelibrary/.env.production.local'].find((f) => fs.existsSync(f));

const argv = process.argv.slice(2);
const arg = (k, d = null) => argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? (argv.includes(`--${k}`) ? true : d);
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const today = () => new Date().toISOString().slice(0, 10);
const log = (m) => console.log(`[model-swap] ${new Date().toISOString()} ${m}`);
const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20, ...opts });

/** Logged-in agy homes: root's own login and every /root/.agy-* with a token file. */
export function agyHomes(base = '/root') {
  const tok = (h) => path.join(h, '.gemini/antigravity-cli/antigravity-oauth-token');
  const homes = fs.existsSync(tok(base)) ? [base] : [];
  for (const d of (() => { try { return fs.readdirSync(base); } catch { return []; } })()) {
    if (/^\.agy-/.test(d) && fs.existsSync(tok(path.join(base, d)))) homes.push(path.join(base, d));
  }
  return homes;
}

/** `agy models` per home; models null when the read failed or was empty. */
function readLists(homes) {
  return homes.map((home) => {
    const r = sh(AGY, ['models'], { env: { ...process.env, HOME: home, AGY_HOME: '' }, timeout: 90_000 });
    const models = r.status === 0 ? parseAgyModels(r.stdout) : null;
    return { home, models: models?.length ? models : null, error: r.status === 0 ? null : (r.stderr || r.error?.message || `exit ${r.status}`).slice(-200) };
  });
}

async function page(title, body, priority = 'high') {
  try {
    const { ntfyPost } = await import('../lib/ntfy-send.mjs');
    await ntfyPost(null, { method: 'POST', headers: { Title: title, Priority: priority, Tags: 'robot' }, body }, { src: 'model-swap.mjs' });
  } catch (e) { log(`ntfy failed: ${e.message}`); }
}

// ───────────────────────────── watch

async function watch() {
  // #2182: `agy models` on a suspended login refreshes its quota against Google (374 such reads on 2026-12-10)
  skipIfEngineUnavailable('agy', 'model-swap watch');
  const dir = arg('state-dir', STATE_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const dry = Boolean(arg('dry-run'));
  // The models the lanes name: the bulk model and whatever an allowed-model file holds an account to.
  const held = agyHomes().map((h) => { try { return fs.readFileSync(path.join(h, 'allowed-model'), 'utf8').trim(); } catch { return ''; } }).filter(Boolean);
  const pretend = arg('pretend');
  // a held model already on the withdrawn list is not watched: agy-guard.sh runs it as the bulk model
  const watched = pretend ? [pretend] : [...new Set([AGY_BULK_DEFAULT, ...held.filter((m) => !AGY_WITHDRAWN_BULK.includes(m))])];
  const reads = readLists(agyHomes());
  for (const r of reads) if (!r.models) log(`no list from ${r.home}: ${r.error ?? 'empty'}`);
  for (const model of watched) {
    const sf = path.join(dir, `${model}.json`);
    const state = fs.existsSync(sf) ? J(sf) : null;
    const step = withdrawalStep(model, reads, state, new Date(), { confirmMs: Number(arg('confirm-ms', 8 * 60_000)) });
    if (step.state) fs.writeFileSync(sf, JSON.stringify(step.state, null, 1)); else if (state && step.status === 'listed') fs.rmSync(sf);
    log(`${model}: ${step.status}${step.listed ? ` (listed on ${step.listed.length} home(s))` : ''}`);
    if (!step.fire) continue;
    // Only the bulk model is swapped. An account held to another model (or to one already withdrawn) pages: the
    // swap moves the bulk pins, so a swap "from" a model that is not the bulk model would test and move nothing real.
    if (!pretend && model !== AGY_BULK_DEFAULT) {
      await page(`agy model ${model} withdrawn: an account is held to it (v3 #1599)`,
        `agy models no longer lists ${model} on ${step.state.homes.join(', ')} (first missing ${step.state.first_missing_at}). It is not the bulk model (${AGY_BULK_DEFAULT}), so no swap runs: point the allowed-model file(s) naming it at ${AGY_BULK_DEFAULT} or remove them.`, 'high');
      continue;
    }
    if (!ENVF) { log('no .env.production.local found (set SL_ENV_FILE): the swap cannot start'); await page('model swap cannot start (v3 #1599)', `${model} is withdrawn but no env file was found on ${os.hostname()}; set SL_ENV_FILE.`, 'high'); continue; }
    const as = pretend ? arg('as', AGY_BULK_DEFAULT) : model;
    const runArgs = [path.join(HERE, 'model-swap.mjs'), 'run', `--withdrawn=${as}`, `--detected=${sf}`, ...argv.filter((a) => /^--(dry-run|pages|max-candidates|issue|out|base-ref|pr-base|candidates)\b/.test(a))];
    if (pretend) runArgs.push(`--pretend=${pretend}`);
    await page(`${dry ? 'DRY RUN: ' : ''}agy model ${model} withdrawn: automatic swap started (v3 #1599)`,
      `agy models no longer lists ${model} on ${step.state.homes.join(', ')} (first missing ${step.state.first_missing_at}). Every lane naming it is down. The swap tests the candidates agy lists on the sealed page panel and opens a PR that moves the lanes if one reads as well; it pages again with the result.${dry ? ' Dry run: no lane moves.' : ''}`,
      dry ? 'low' : 'high');
    if (arg('inline')) { await run(runArgs.slice(2)); continue; }
    const out = fs.openSync(path.join(dir, `model-swap-${model}.log`), 'a');
    spawn(process.execPath, [`--env-file=${ENVF}`, ...runArgs], { detached: true, stdio: ['ignore', out, out], cwd: ROOT }).unref();
    log(`started the swap for ${as} (log ${path.join(dir, `model-swap-${model}.log`)})`);
  }
}

// ───────────────────────────── run

function spreadPages(pages, n) {
  if (!n || n >= pages.length) return pages;
  const step = pages.length / n;
  return Array.from({ length: n }, (_, i) => pages[Math.floor(i * step)]);
}

/** One candidate's panel reads through the production read stage, on root's own agy login. */
function readPanel(model, pages, out) {
  const dir = path.join(out, 'arms', model);
  fs.mkdirSync(dir, { recursive: true });
  const ids = path.join(dir, 'page-ids.json');
  fs.writeFileSync(ids, JSON.stringify(pages.map((p) => p.page_id)));
  const env = { ...process.env, CANDIDATE_READS: 'off', AGY_JOB: `model-swap-${model}`, AGY_ALLOW_HEAVY: 'v3#1599 model swap', AGY_HEAVY_BOX_CAP: String(40 + pages.length * 2), AGY_HEAVY_DAILY_CAP: String(pages.length * 2 + 20), AGY_QUOTA_MODEL: model };
  delete env.AGY_HOME; delete env.AGY_BULK_MODEL;
  const r = sh(process.execPath, [`--env-file=${ENVF}`, path.join(ROOT, 'scripts/batch/cli-ocr.mjs'), 'read', `--out=${dir}`, `--page-ids-file=${ids}`, `--model=${model}`, '--concurrency=4', '--fresh', '--stop-on-quota', '--job=model-swap-1599'], { env, cwd: ROOT, timeout: 50 * 60_000 });
  fs.writeFileSync(path.join(dir, 'read.log'), `${r.stdout}\n${r.stderr}`);
  const reads = {}, tokens = [];
  let excluded = 0;
  for (const p of pages) {
    const metaF = path.join(dir, `${p.page_id}.meta.json`);
    if (!fs.existsSync(metaF)) continue;
    const meta = J(metaF);
    if (meta.image_sha256 && p.image_sha256 && meta.image_sha256 !== p.image_sha256) { excluded++; continue; }   // the sealed image changed
    const txtF = path.join(dir, `${p.page_id}.txt`);
    const txt = fs.existsSync(txtF) ? fs.readFileSync(txtF, 'utf8') : '';
    const read = Boolean(meta.exit === 0 && txt.trim() && !meta.chatter);
    const cer = read ? cerOf(txt, fs.readFileSync(path.join(ROOT, p.ref), 'utf8'), p.language) : 1;
    const usable = cer != null && cer <= FLOOR[p.kind === 'manuscript' ? 'manuscript' : 'print'];
    reads[p.page_id] = { cer: cer == null ? null : +cer.toFixed(4), usable, read };
    for (const u of meta.usage ?? []) tokens.push({ task: 'ocr', arm: model, item: p.page_id, input: u.input, output: u.output, thinking: u.thinking, cache_read: u.cache_read });
  }
  return { reads, tokens, exit: r.status, excluded, called: Object.keys(reads).length };
}

export async function run(args = argv) {
  const A = (k, d = null) => args.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? (args.includes(`--${k}`) ? true : d);
  // --from-result: a finished test's result.json, its PR step redone (a push or gh failure after a 25-minute panel read)
  // with no page read again. The verdict, reads and winner are the file's; only the PR, issue comment and page are new.
  if (A('from-result')) {
    const prev = J(A('from-result'));
    const out = A('out', path.dirname(A('from-result')));
    const result = { ...prev, at: new Date().toISOString(), dry_run: Boolean(A('dry-run')) || prev.dry_run, base_ref: A('base-ref', prev.base_ref ?? 'origin/main'), pr_base: A('pr-base', prev.pr_base ?? 'main'), out, redone_from: A('from-result') };
    delete result.pr;
    log(`PR step redone from ${A('from-result')} (${result.withdrawn} -> ${result.winner ?? 'none'}); no page read`);
    return finish(result, out, A('issue'));
  }
  const withdrawn = A('withdrawn');
  if (!withdrawn) { console.error('usage: model-swap.mjs run --withdrawn=<model> [--dry-run] [--pages=N] [--max-candidates=3] [--issue=N] [--out=DIR]'); return 2; }
  const dry = Boolean(A('dry-run'));
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);
  const out = A('out', path.join(process.env.JOB_SCRATCH || os.tmpdir(), `model-swap-${withdrawn}-${stamp}`));
  fs.mkdirSync(out, { recursive: true });
  const detected = A('detected') && fs.existsSync(A('detected')) ? J(A('detected')) : null;
  const panel = J(path.join(ROOT, PANEL));
  const base = panel.stored[withdrawn];
  const pages = spreadPages(panel.pages, Number(A('pages', 0)) || 0);
  const reads = readLists(agyHomes());
  const list = reads.find((r) => r.models)?.models ?? [];
  const history = [...new Set([...AGY_BULK_HISTORY, withdrawn])];
  const cands = A('candidates') ? String(A('candidates')).split(',') : candidateModels(list, history);
  const records = J(path.join(ROOT, COSTS)).price_records;
  const tokensRows = fs.readFileSync(path.join(ROOT, TOKENS), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const priced = priceCandidates(cands, { records, tokensRows, withdrawn });
  log(`withdrawn ${withdrawn}; ${cands.length} candidate(s) agy lists: ${priced.map((c) => `${c.model} ${c.ratio != null ? `${c.ratio.toFixed(1)}x` : '?'}`).join(', ')}`);
  const result = { v: 1, at: new Date().toISOString(), dry_run: dry, base_ref: A('base-ref', 'origin/main'), pr_base: A('pr-base', 'main'), withdrawn, pretend: A('pretend') || null, detected, box: os.hostname(), pages: pages.length,
    rule: { margin_points: MARGIN_POINTS, pass_p: PASS_P, noise_cer: NOISE_CER, panel: PANEL }, candidates: priced, tested: [], winner: null, why_none: null };
  if (!base) result.why_none = `the panel holds no stored reads of ${withdrawn}, so nothing can be paired with it`;
  else if (!priced.length) result.why_none = 'agy lists no Gemini model at effort low or medium that has not already been the bulk model';
  else {
    for (const c of priced.slice(0, Number(A('max-candidates', 3)))) {
      log(`reading ${pages.length} panel pages on ${c.model}`);
      const r = readPanel(c.model, pages, out);
      const t = { model: c.model, price: c, called: r.called, excluded: r.excluded, read_exit: r.exit };
      if (!r.called) { t.error = `no page read (cli-ocr exit ${r.exit}${r.exit === 3 ? ': quota' : ''})`; result.tested.push(t); continue; }
      t.paired = pairedVerdict(pages, base, r.reads);
      const own = priceCandidates([c.model], { records, tokensRows: r.tokens, withdrawn: c.model })[0];
      const baseUsd = result.candidates.find((x) => x.model === c.model)?.usd_per_page;
      t.price_own_tokens = { usd_per_page: own?.usd_per_page ?? null, calls: r.tokens.length, ratio_to_prior: own?.usd_per_page && baseUsd ? own.usd_per_page / baseUsd : null };
      t.reads = r.reads;
      result.tested.push(t);
      log(`${c.model}: ${t.paired.cand_k}/${t.paired.n} usable vs ${t.paired.base_k}/${t.paired.n}; +${t.paired.gained} -${t.paired.lost}; P(within ${MARGIN_POINTS}) ${t.paired.verdict?.p_within}: ${t.paired.pass ? 'PASS' : 'no pass'}`);
      if (t.paired.pass) { result.winner = c.model; break; }
    }
    if (!result.winner) result.why_none = 'no candidate reached P(within 5 points) >= 0.80 against the withdrawn model on the panel';
  }
  result.out = out;
  result.summary = swapSummary(result);
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 1));
  log(`result: ${path.join(out, 'result.json')}\n${result.summary}`);
  return finish(result, out, A('issue'));
}

/** The PR, the issue comment and the page, from a result (a fresh test's, or --from-result's). */
async function finish(result, out, issueArg) {
  const { withdrawn, dry_run: dry } = result;
  let pr;
  try { pr = await openPr(result, out); } catch (e) {
    // a git or gh failure after a 25-minute test: say so on the issue and the page; --from-result redoes this step
    log(`PR step failed: ${e.message}`);
    pr = { error: `${e.message.slice(0, 300)} (redo: model-swap.mjs run --from-result=${path.join(out, 'result.json')})` };
    sh('git', ['worktree', 'remove', '--force', path.join(out, 'repo')], { cwd: ROOT });
  }
  result.pr = pr;
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 1));
  const issue = await report(result, issueArg);
  await page(`${dry ? 'DRY RUN: ' : ''}${result.winner ? `agy lanes move ${withdrawn} -> ${result.winner}` : `agy lanes stay DOWN: no replacement for ${withdrawn}`} (v3 #1599)`,
    `${result.summary}\nPR: ${pr?.url ?? `none (${pr?.error ?? '?'})`}${pr?.tests_failed ? ' (its tests FAILED locally: labelled blocked)' : ''}\nIssue: ${issue ?? 'none'}`, dry ? 'low' : result.winner && pr?.url && !pr?.tests_failed ? 'default' : 'high');
  return 0;
}

// ───────────────────────────── the PR

const short = (m) => m.replace(/^gemini-/, '');
/** The files holding SWAP PIN lines; the tests that quote the marker are not pins. */
export const PIN_GREP = 'SWAP PIN: (bulk model|withdrawn bulk models|free models)';

/** Append waivers to current.json's `waivers` (its last key) as one-line entries, keeping every other byte. */
export function appendWaivers(text, waivers) {
  const end = text.lastIndexOf(']');
  const before = text.slice(0, end).replace(/\s*$/, '');
  const add = waivers.map((w) => `  ${oneLine(w)}`).join(',\n');
  const out = `${before},\n${add}\n ${text.slice(end)}`;
  JSON.parse(out);
  return out;
}

async function openPr(result, out) {
  const { withdrawn, winner, dry_run: dry } = result;
  const to = winner;
  const branch = `model-swap/${short(withdrawn)}-${to ? `to-${short(to)}` : 'none'}-${result.at.slice(0, 16).replace(/[-:T]/g, '')}${dry ? '-dry-run' : ''}`;
  const wt = path.join(out, 'repo');
  const git = (...a) => { const r = sh('git', a, { cwd: wt }); if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return r.stdout; };
  // --base-ref / --pr-base: only for a dry run of an unmerged swap (the branch that adds the pins); a real swap is off main
  const baseRef = result.base_ref ?? 'origin/main', prBase = result.pr_base ?? 'main';
  let r = sh('git', ['fetch', '-q', 'origin', baseRef.replace(/^origin\//, '')], { cwd: ROOT });
  r = sh('git', ['worktree', 'add', '-q', '-b', branch, wt, baseRef], { cwd: ROOT });
  if (r.status !== 0) { log(`worktree add failed: ${r.stderr}`); return { error: r.stderr.trim() }; }
  try { fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(wt, 'node_modules')); } catch { /* none */ }
  const vend = path.join(ROOT, 'src/lib/vendor/lamejs-bundle.js');
  if (fs.existsSync(vend)) { fs.mkdirSync(path.join(wt, 'src/lib/vendor'), { recursive: true }); fs.copyFileSync(vend, path.join(wt, 'src/lib/vendor/lamejs-bundle.js')); }
  // the whole unit suite on the tree as it is, so the run after the edits blames the swap only for what it broke
  const suite = (tag, files = ['tests/unit']) => {
    const jf = path.join(out, `tests-${tag}.json`);
    // AGY_BOX_SLOTS=0: the guard tests run the real agy-guard.sh, whose box-wide slot wait would sit behind this box's lanes
    const vt = sh('npx', ['vitest', 'run', ...files, '--reporter=json', `--outputFile=${jf}`], { cwd: wt, timeout: 20 * 60_000, env: { ...process.env, AGY_BOX_SLOTS: '0' } });
    fs.writeFileSync(path.join(out, `tests-${tag}.log`), `${vt.stdout}\n${vt.stderr}`);
    try { return failedTests(J(jf), wt); } catch { return null; }
  };
  const before = suite('before');
  const day = today();
  const why = to ? `Chosen unattended by the #1599 swap: ${to} read the sealed panel within ${MARGIN_POINTS} points of ${withdrawn}'s stored reads (${result.tested.at(-1).paired.cand_k}/${result.tested.at(-1).paired.n} usable against ${result.tested.at(-1).paired.base_k}/${result.tested.at(-1).paired.n}, P ${result.tested.at(-1).paired.verdict.p_within}).` : '';
  const files = [];
  let cells = [];
  if (to) {
    for (const f of sh('git', ['grep', '-l', '-E', PIN_GREP, '--', '.', ':(exclude)tests'], { cwd: wt }).stdout.split('\n').filter(Boolean)) {
      const p = path.join(wt, f);
      const { text, edits } = applyPins(fs.readFileSync(p, 'utf8'), { from: withdrawn, to });
      if (edits) { fs.writeFileSync(p, text); files.push(f); }
    }
    const tr = swapTranslationTable(fs.readFileSync(path.join(wt, TR_TABLE), 'utf8'), { from: withdrawn, to, today: day, why: `v3 #1599: Google withdrew ${withdrawn}; the automatic swap moved the agy lanes to ${to}.` });
    fs.writeFileSync(path.join(wt, TR_TABLE), tr.text); files.push(`${TR_TABLE} (${tr.rows} rows)`);
    const table = loadCurrentTable(path.join(wt, path.dirname(CURRENT)));
    cells = swapWaivers(table, { from: withdrawn, to, today: day, why });
    fs.writeFileSync(path.join(wt, CURRENT), appendWaivers(fs.readFileSync(path.join(wt, CURRENT), 'utf8'), cells.map((c) => c.waiver)));
    const pf = path.join(wt, PANEL);
    const panel = J(pf);
    panel.stored[to] = result.tested.at(-1).reads;
    fs.writeFileSync(pf, `${JSON.stringify(panel, null, 1)}\n`);
    for (const g of [['scripts/maintenance/router-routing-rows.mjs', '--write'], ['scripts/eval/model-scoreboard.mjs']]) {
      const gr = sh(process.execPath, g, { cwd: wt });
      log(`${g[0]}: exit ${gr.status}${gr.status ? ` ${gr.stderr.slice(-300)}` : ''}`);
    }
  }
  // the ledger: what /admin/router/models shows
  const lf = path.join(wt, LEDGER);
  const ledger = fs.existsSync(lf) ? J(lf) : { _doc: '', swaps: [] };
  const until = cells[0]?.waiver.until ?? null;
  ledger.swaps.push({ at: result.at, box: result.box, dry_run: dry, pretend: result.pretend, withdrawn, winner: to ?? null,
    status: dry ? 'dry run' : to ? 'swapped' : 'down: no candidate passed', why_none: result.why_none, waivers_until: until, cells: cells.map((c) => c.cell), pages: result.pages,
    candidates: result.candidates.map((c) => ({ model: c.model, ratio: c.ratio == null ? null : +c.ratio.toFixed(2), tokens_from: c.tokens_from })),
    tested: result.tested.map((t) => ({ model: t.model, n: t.paired?.n ?? 0, base_k: t.paired?.base_k ?? null, cand_k: t.paired?.cand_k ?? null, gained: t.paired?.gained ?? null, lost: t.paired?.lost ?? null, p_within: t.paired?.verdict?.p_within ?? null, pass: Boolean(t.paired?.pass), error: t.error ?? null })) });
  fs.writeFileSync(lf, `${JSON.stringify(ledger, null, 1)}\n`);
  files.push(LEDGER);
  // the swap's own tests: the whole unit suite on the swapped tree, against the run before the edits
  const after = suite('after');
  let broke = before && after ? newFailures(before, after) : null;
  // once more for the files of what broke: a test that reads the clock or a live file can fail on one run of a box
  // (spare-lane-drain did in the dry run), and only a failure that comes back is the swap's
  if (broke?.length) {
    const again = suite('again', [...new Set(broke.map((t) => t.split(' > ')[0]))]);
    if (again) { const flaky = broke.filter((t) => !again.has(t)); if (flaky.length) log(`not reproduced on a second run, not blamed: ${flaky.join('; ')}`); broke = broke.filter((t) => again.has(t)); }
  }
  const testsFailed = broke == null || broke.length > 0;
  fs.writeFileSync(path.join(out, 'swap-tests.log'), broke == null ? 'the suite did not report (see tests-before.log / tests-after.log)\n' : `${broke.length} test(s) the swap broke (${before.size} failing before the edits on this box, not blamed):\n${broke.join('\n')}\n`);
  log(`swap tests on the swapped tree: ${testsFailed ? `FAILED${broke ? `: ${broke.length} broken by the swap` : ': no report'}` : `passed (${before.size} fail on this box either way)`} (${path.join(out, 'swap-tests.log')})`);
  git('add', '-A');
  const title = `${dry ? '[DRY RUN] ' : ''}model swap: ${withdrawn} withdrawn${to ? `, agy lanes move to ${to}` : ', no replacement passed (lanes stay down)'} (#1599)`;
  git('commit', '-q', '-s', '-m', `${title}\n\n${result.summary}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`);
  git('push', '-q', 'origin', `HEAD:${branch}`);
  const body = prBody(result, cells, files, until, testsFailed);
  const bf = path.join(out, 'pr-body.md');
  fs.writeFileSync(bf, body);
  const pr = sh('gh', ['pr', 'create', '--repo', REPO, '--base', prBase, '--head', branch, '--title', title, '--body-file', bf, ...(dry ? ['--draft'] : [])], { cwd: wt });
  const url = pr.stdout.trim().split('\n').pop();
  if (pr.status !== 0) { log(`gh pr create failed: ${pr.stderr}`); return { branch, error: pr.stderr.trim(), tests_failed: testsFailed }; }
  const labels = [...(dry ? ['blocked', 'dry-run'] : []), ...(testsFailed ? ['blocked'] : [])];
  if (labels.length) {
    for (const l of new Set(labels)) sh('gh', ['label', 'create', l, '--repo', REPO, '--force'], { cwd: wt });
    sh('gh', ['pr', 'edit', url, '--repo', REPO, '--add-label', [...new Set(labels)].join(',')], { cwd: wt });
  }
  sh('git', ['worktree', 'remove', '--force', wt], { cwd: ROOT });
  log(`PR ${url}`);
  return { url, branch, tests_failed: testsFailed, labels };
}

function prBody(result, cells, files, until, testsFailed) {
  const { withdrawn, winner, dry_run: dry } = result;
  const L = [];
  if (dry) L.push(`**DRY RUN (v3 #1599 acceptance test). Draft, labelled \`blocked\`: never merge.** The detector watched \`${result.pretend}\`, a name agy does not list, standing in for the lanes' model; the swap then ran as if \`${withdrawn}\` had been withdrawn.`, '');
  L.push(`### What happened`, '', result.summary, '');
  if (winner) {
    L.push(`### What this PR changes`, '',
      `- The agy bulk model is \`${winner}\` (route stage \`${agyRouteStage(winner)}\`): the SWAP PIN lines and the translation table's agy rows (\`${withdrawn}\` goes to engine_history). Files: ${files.map((f) => `\`${f}\``).join(', ')}.`,
      `- agy-guard maps accounts held to \`${withdrawn}\` (allowed-model) onto \`${winner}\`, so no box file needs an edit; the boxes pick the guard up on their hourly pull (install-claude-job.sh).`,
      `- ${cells.length} router cell(s) served by an agy bulk stage get a waiver ending **${until}**: ${cells.map((c) => `\`${c.cell}\``).join(', ')}. Each lapses unless a session decides the cell on ${winner}'s own lane verdicts (lane-judge-sampler files them under \`${agyRouteStage(winner)}\`). A lapsed waiver makes the lanes' binding check report a mismatch and page, which is the reminder.`,
      `- \`${PANEL}\` gains ${winner}'s panel reads, the baseline for the next withdrawal; \`${LEDGER}\` records the swap for /admin/router/models.`, '');
  } else L.push(`### What this PR changes`, '', `Only the ledger (\`${LEDGER}\`), so /admin/router/models says the lanes are down and why. No lane moves.`, '');
  L.push(`### The rule (written before the run)`, '', `Candidates: every Gemini model \`agy models\` lists at effort low or medium that has never been the bulk model, cheapest predicted list $ a page first (model-prior records, scripts/eval/model-prior.mjs). Each reads ${result.pages} pages of the sealed page-read panel (test-set-264, typed references) through \`cli-ocr.mjs read --fresh\` on agy; each page is paired with ${withdrawn}'s stored read. A page counts as gained or lost only when usable flips and the CER moves ${NOISE_CER} or more. Pass: P(within ${MARGIN_POINTS} points) ≥ ${PASS_P} (\`withinMargin\`, the #1557 rule). The first candidate to pass wins; none passing means the lanes stay down.`, '');
  L.push(`### Out of scope`, '', `Translation and picture quality of the new model are not tested here (the panel is page reads); the 14-day waivers are the window for that. Claude routes, and swapping a model that still works, are the router's job (#360).`, '');
  if (testsFailed) L.push(`**The swap's own tests failed on the swapped tree** (\`swap-tests.log\` in the run folder on ${result.box}), so this PR is labelled \`blocked\` and will not merge itself.`, '');
  L.push('Part of #1599', '');   // issue-link: the title names #1599, and the swap never finishes it
  L.push('🤖 Generated with [Claude Code](https://claude.com/claude-code)');
  return L.join('\n');
}

async function report(result, issueArg) {
  const body = [`**Automatic model swap (v3 #1599)${result.dry_run ? ': DRY RUN' : ''}** on ${result.box}, ${result.at}`, '', result.summary, '', `PR: ${result.pr?.url ?? `none (${result.pr?.error ?? '?'})`}`, `Run folder on ${result.box}: \`${result.out}\``].join('\n');
  let issue = issueArg;
  if (!issue) {
    const r = sh('gh', ['issue', 'create', '--repo', REPO, '--title', `agy bulk model ${result.withdrawn} withdrawn: ${result.winner ? `lanes moved to ${result.winner}` : 'lanes down, no replacement passed'} (automatic swap, #1599)`, '--body', `${body}\n\nDone when: the waived cells are decided on ${result.winner ?? 'a replacement'}'s own verdicts before the waivers end.`]);
    log(`issue: ${r.stdout.trim() || r.stderr.trim()}`);
    return r.stdout.trim() || null;
  }
  const r = sh('gh', ['issue', 'comment', String(issue), '--repo', REPO, '--body', body]);
  log(`comment on #${issue}: ${r.stdout.trim() || r.stderr.trim()}`);
  return `#${issue}`;
}

const invoked = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (invoked) {
  const cmd = argv[0];
  const go = cmd === 'watch' ? watch().then(() => 0) : cmd === 'run' ? run(argv.slice(1)) : Promise.resolve((console.error('usage: model-swap.mjs watch [--pretend=M --as=M --dry-run --inline] | run --withdrawn=M [--dry-run --pages=N --issue=N] | run --from-result=result.json [--issue=N]'), 2));
  go.then((c) => process.exit(c), (e) => { console.error(`model-swap failed: ${e.stack}`); process.exit(1); });
}
