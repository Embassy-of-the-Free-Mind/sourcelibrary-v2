#!/usr/bin/env node
// PRIOR ART: scripts/eval/error-zoo/LANE-B-BEFORE-AFTER.md — the paired before/after plan for lane B (blind judge, before
// text from page_revisions, made-worse line, stop rule); never run. This is that plan made standing for the wrong-leaf
// repair lane, cut to a sample per route cell (Derek's notes on v3#627, 2026-11-20 15:58Z and 16:01Z).
// scripts/eval/route-judge-6740/judge.mjs judgePrompt/opusCall/parseVerdict — the judge, used unchanged, one text a call.
// rel(), the #199 better/same/worse rule, moved here from scripts/batch/wrong-leaf-repair.mjs (which imports it back). scripts/audit/spare-paired-fifths.mjs
// and paired-fifths-daily.sh — the daily Opus lane whose risk stratum gives up the slots this takes.
/**
 * repair-recheck (v3#627) — did the wrong-leaf repair lane leave each page better than it found it? A sample of the pages
 * scripts/batch/wrong-leaf-repair.mjs wrote is read again by Opus against the image, the text before the repair and the
 * text after it in two separate calls, each blind to which text is new. Before and after fidelity are stored per page
 * (book_checks rows, method repair-recheck). A page whose repair scored worse is put back: its transcription is restored
 * from the repair's page_revisions snapshot, its English is withheld again, its book stays held, and the repair lane
 * leaves it for a person.
 *
 * Sampling, per ROUTE CELL (language / what was rewritten / English reader; routeCell()):
 *   sampling  fewer than 20 pages re-checked: draw up to 20 − n
 *   settled   20 or more, worse ≤ 2: 5 a week as an audit
 *   stopped   20 or more, worse ≥ better: no more re-checks, and the repair lane sends no more pages to that cell
 *   watch     20 or more, neither (3+ worse, but fewer than better): keep the 5-a-week audit
 * Only pages written in the last 7 days are drawn; one page a book before a second from the same book. The repairs are the
 * daily repair's runs (`wrong-leaf-repair-<time>`) and, since v3#1409, the spare lane's repair waves (`spare-fix-<time>`).
 * The slots come out of the daily paired-fifths round's risk stratum (paired-fifths-daily.sh), not on top of it.
 *
 *   node --env-file=.env.production.local scripts/audit/repair-recheck.mjs draw --run=DIR [--max=20] [--runs=ID[,ID]]
 *        (--runs: only pages those repair runs wrote; the spare lane re-checks each wave this way, v3#1409)
 *   … run --run=DIR [--max-calls=N] [--apply] [--judge=claude-p|agy-opus]
 *        judge, record, put back the worse ones (without --apply: judge only). --judge (#1490): claude-p (the default,
 *        `claude -p` Opus behind the weekly ceiling) or agy-opus (Opus through agy's Claude allowance on every agy account
 *        of the box, 2 calls at once an account, an account under 10% of either Claude bucket takes no more calls;
 *        scripts/lib/agy-opus-judge.mjs). A run directory keeps the judge of its first call (judge-path.json): one judge
 *        per re-check, so a page's before and after are always read by the same reader.
 *   … report [--post] [--issue=627]               better / same / worse per route cell, all time and this week
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { makeRng } from '../eval/lib/paired-stats.mjs';

export const METHOD_ID = 'repair-recheck';
export const METHOD_VERSION = '1';
export const STRATUM = 'repaired-627';
export const SETTLE_N = 20;
export const SETTLE_WORSE_MAX = 2;
export const AUDIT_PER_WEEK = 5;
export const WITHIN_DAYS = 7;
/** A paired-fifths book check costs five Opus calls; a re-check costs two. */
export const CALLS_PER_BOOK = 5;
export const CALLS_PER_PAGE = 2;
// The daily repair's runs, and the spare lane's repair waves (wrong-leaf-repair.mjs --source=flags, v3#930; v3#1409 step 4
// re-checks each wave). Not their `-ocr` twins, and not book sweeps or census rounds (`spare-fix-sweep-*`).
export const REPAIR_RUN_RE = /^(?:wrong-leaf-repair|spare-fix)-\d{12}$/;

// ── pure (tests/unit/repair-recheck-627.test.ts) ──

/** The repair lane's name (wrong-leaf-repair.mjs LANE). */
export const REPAIR_LANE = 'wrong-leaf-repair-627';

/** The #199 audits' rule (sr.mjs rel): worse = lower fidelity, or accepted → not accepted; better = the reverse. */
export function rel(c0, s0) {
  const c = { accept: !!c0.accept, fidelity: Number(c0.fidelity) }, s = { accept: !!s0.accept, fidelity: Number(s0.fidelity) };
  const worse = c.fidelity < s.fidelity || (s.accept && !c.accept);
  const better = !worse && (c.fidelity > s.fidelity || (!s.accept && c.accept));
  return worse ? 'worse' : better ? 'better' : 'same';
}

/** The English reader, from a translation's model/engine fields or a translate lane. */
export const enReader = (x) => (/claude|opus/i.test(typeof x === 'string' ? x : JSON.stringify(x ?? {})) ? 'opus' : 'agy');

/** A repaired page's route cell (the re-check's unit, scripts/audit/repair-recheck.mjs): language / what the repair
 *  rewrote / who wrote the English. */
export const routeCell = ({ lang, ocrRewritten, en }) => `${String(lang || 'unknown').toLowerCase()}/${ocrRewritten ? 'ocr+en' : 'en'}/${en}`;

/** pairs: [{ cell, rel, at }] → Map(cell → { n, better, same, worse, week, status }). */
export function cellStates(pairs, now = new Date()) {
  const weekAgo = now.getTime() - 7 * 864e5;
  const m = new Map();
  for (const p of pairs) {
    const s = m.get(p.cell) ?? { n: 0, better: 0, same: 0, worse: 0, week: 0 };
    s.n++; s[p.rel]++;
    if (new Date(p.at).getTime() >= weekAgo) s.week++;
    m.set(p.cell, s);
  }
  for (const s of m.values()) s.status = statusOf(s);
  return m;
}

export function statusOf({ n, better, worse }) {
  if (n < SETTLE_N) return 'sampling';
  if (worse >= better) return 'stopped';
  return worse <= SETTLE_WORSE_MAX ? 'settled' : 'watch';
}

/** How many more pages of a cell to re-check now. */
export function wanted(s) {
  if (!s) return SETTLE_N;
  if (s.status === 'sampling') return SETTLE_N - s.n;
  if (s.status === 'stopped') return 0;
  return Math.max(0, AUDIT_PER_WEEK - s.week);
}

/**
 * candidates: [{ page_id, book_id, cell, … }], states from cellStates, max pages. Uniform inside a cell (rng), one page
 * a book first; cells in turn so a small cap is shared. Pure given rng.
 */
export function drawPages(candidates, states, max, rng = Math.random) {
  const byCell = new Map();
  for (const c of candidates) (byCell.get(c.cell) ?? byCell.set(c.cell, []).get(c.cell)).push(c);
  const queues = [];
  for (const [cell, list] of [...byCell].sort(([a], [b]) => a.localeCompare(b))) {
    const want = wanted(states.get(cell));
    if (!want) continue;
    const shuffled = [...list];
    for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
    const seen = new Set(), first = [], rest = [];
    for (const c of shuffled) (seen.has(c.book_id) ? rest : (seen.add(c.book_id), first)).push(c);
    queues.push({ cell, want, list: [...first, ...rest] });
  }
  const out = [];
  for (let round = 0; out.length < max && queues.some((q) => q.list.length && q.want); round++) {
    for (const q of queues) {
      if (out.length >= max) break;
      if (!q.want || !q.list.length) continue;
      out.push(q.list.shift()); q.want--;
    }
  }
  return out;
}

/** The text before the repair, for one field: the repair's own snapshot, or (when it found the field empty, a withheld
 *  page) the newest earlier snapshot that held text. revs: that page+field's rows, newest first. */
export function beforeText(revs, repairRunId) {
  const own = revs.find((r) => r.run_id === repairRunId);
  if (!own) return null;
  if (typeof own.data === 'string' && own.data.trim()) return own.data;
  const t = new Date(own.created_at).getTime();
  return revs.find((r) => new Date(r.created_at).getTime() < t && typeof r.data === 'string' && r.data.trim())?.data ?? null;
}

/** The book_checks page verdict for the AFTER text. */
export function afterVerdict(v) {
  const wrong = (v.defects ?? []).filter((d) => d?.severity === 'wrong_text');
  if (!v.accept || wrong.length) return { outcome: 'serious', page_verdict: 'fix', errors: [{ stage: 'translation', problem: String((wrong[0] ?? v.defects?.[0])?.what ?? `not accepted, fidelity ${v.fidelity}`).slice(0, 300) }] };
  if (Number(v.fidelity) < 4 || (v.defects ?? []).some((d) => d?.severity === 'misleads')) return { outcome: 'minor', page_verdict: 'caveat' };
  return { outcome: 'clean', page_verdict: 'show' };
}

/**
 * The row's reader (#1490), from the verdict rows behind it ({ model, via, pool }): via claude-p for rows that recorded
 * none (every row before #1490); pool the agy account, or `mixed` when the pages were read on several.
 */
export function readerOf(rows) {
  const via = rows[0]?.via ?? 'claude-p';
  const pools = [...new Set(rows.map((r) => r.pool).filter(Boolean))];
  const model = via === 'agy' ? (rows[0]?.model ?? 'claude-opus-5-5-high') : 'claude-opus-5-5';
  return { kind: 'model', model, image_opened: true, via, ...(via === 'agy' && pools.length ? { pool: pools.length === 1 ? pools[0] : 'mixed' } : {}) };
}

/** The pair's result: rel(after, before), the #199 rule. */
export const pairRel = (before, after) => rel(after, before);

export function reportMarkdown(states, { now = new Date() } = {}) {
  const rows = [...states].sort(([a], [b]) => a.localeCompare(b));
  const out = [`**Wrong-leaf repair, re-checked before/after (v3#627, method \`${METHOD_ID}\`), ${now.toISOString().slice(0, 10)}.** Opus read each sampled repaired page against its image twice, the English before and after the repair, blind to which is new. A page scored worse was put back (transcription restored, English withheld, left for a person).`, '',
    '| route cell | re-checked | better | same | worse | this week | status |', '|---|---:|---:|---:|---:|---:|---|'];
  for (const [cell, s] of rows) out.push(`| ${cell} | ${s.n} | ${s.better} | ${s.same} | ${s.worse} | ${s.week} | ${s.status} |`);
  if (!rows.length) out.push('| (none yet) | 0 | | | | | |');
  out.push('', `Rule: 20 pages a cell, then 5 a week. At 20+, worse ≤ ${SETTLE_WORSE_MAX} settles a cell; worse ≥ better stops the repair lane sending pages to it.`);
  return out.join('\n');
}

// ── data ──

/** Every pair recorded so far, from the method's rows. */
export async function recordedPairs(db) {
  const rows = await db.collection('book_checks').find({ method_id: METHOD_ID }, { projection: { _id: 0, 'frame.pairs': 1 } }).toArray();
  return rows.flatMap((r) => r.frame?.pairs ?? []);
}

/** What the repair lane must leave alone: pages put back by a re-check, and cells that are stopped. */
export async function recheckBlocks(db) {
  const pairs = await recordedPairs(db);
  const states = cellStates(pairs);
  return { reverted: new Set(pairs.filter((p) => p.reverted).map((p) => p.page_id)), stopped: new Set([...states].filter(([, s]) => s.status === 'stopped').map(([c]) => c)) };
}

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const has = (n) => process.argv.includes(`--${n}`);
const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

async function candidates(db, now = new Date(), runs = null) {
  const since = new Date(now.getTime() - WITHIN_DAYS * 864e5);
  const runFilter = runs?.length ? { $in: runs } : { $regex: '^(wrong-leaf-repair|spare-fix)-' };
  const revs = await db.collection('page_revisions').find({ run_id: runFilter, field: 'translation', created_at: { $gte: since } }, { projection: { _id: 0, page_id: 1, book_id: 1, run_id: 1, created_at: 1 } }).toArray();
  const done = new Set((await recordedPairs(db)).map((p) => p.page_id));
  const out = [], books = new Map();
  for (const r of revs) {
    if (!REPAIR_RUN_RE.test(r.run_id) || done.has(r.page_id) || out.some((o) => o.page_id === r.page_id)) continue;
    const p = await db.collection('pages').findOne({ id: r.page_id }, { projection: { _id: 0, id: 1, book_id: 1, page_number: 1, 'translation.data': 1, 'translation.updated_at': 1, 'translation.model': 1, 'translation.engine.name': 1, 'translation.engine.model': 1, translation_withheld: 1 } });
    if (!p?.translation?.data || p.translation_withheld) continue;
    // rewritten by something else since the repair: not the repair's text any more
    if (p.translation.updated_at && new Date(p.translation.updated_at).getTime() > new Date(r.created_at).getTime() + 10 * 60e3) continue;
    if (!books.has(p.book_id)) books.set(p.book_id, await db.collection('books').findOne({ id: p.book_id }, { projection: { _id: 0, language: 1 } }));
    const ocrRewritten = !!(await db.collection('page_revisions').findOne({ run_id: `${r.run_id}-ocr`, page_id: p.id, field: 'ocr' }, { projection: { _id: 1 } }));
    out.push({ page_id: p.id, book_id: p.book_id, page_number: p.page_number, lang: books.get(p.book_id)?.language ?? 'unknown', repair_run: r.run_id, repaired_at: r.created_at, ocr_rewritten: ocrRewritten, cell: routeCell({ lang: books.get(p.book_id)?.language, ocrRewritten, en: enReader(p.translation) }) });
  }
  return out;
}

async function draw(db) {
  const RUN = path.resolve(arg('run'));
  const f = path.join(RUN, 'recheck.jsonl');
  fs.mkdirSync(RUN, { recursive: true });
  if (fs.existsSync(f)) { console.log(JSON.stringify({ pages: jsonl(f).length, kept: true })); return; }
  const states = cellStates(await recordedPairs(db));
  // --runs=ID[,ID]: only the pages those repair runs wrote (the spare lane's re-check of one wave, v3#1409).
  const cand = await candidates(db, new Date(), (arg('runs') || '').split(',').filter((r) => REPAIR_RUN_RE.test(r)));
  const picked = drawPages(cand, states, Number(arg('max', SETTLE_N)), makeRng(parseInt(crypto.createHash('sha256').update(RUN).digest('hex').slice(0, 8), 16)));
  fs.writeFileSync(f, picked.map((p) => JSON.stringify(p)).join('\n') + (picked.length ? '\n' : ''));
  console.log(JSON.stringify({ pages: picked.length, calls: picked.length * CALLS_PER_PAGE, candidates: cand.length, cells: Object.fromEntries([...new Set(cand.map((c) => c.cell))].map((c) => [c, { candidates: cand.filter((x) => x.cell === c).length, drawn: picked.filter((x) => x.cell === c).length, status: states.get(c)?.status ?? 'sampling' }])) }));
}

export async function fetchImage(page, dest) {
  const { getPageSource } = await import('../lib/page-image-url.mjs');
  const url = getPageSource(page);
  if (!url) throw new Error('no image url');
  const r = await fetch(url, { headers: { 'User-Agent': 'SourceLibrary-recheck/627 (https://sourcelibrary.org)' }, signal: AbortSignal.timeout(60e3) });
  if (!r.ok) throw new Error(`image HTTP ${r.status}`);
  let buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 4e6) { const { default: sharp } = await import('sharp'); buf = await sharp(buf).resize(3000, 3000, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer(); }
  fs.writeFileSync(dest, buf);
}

/** Put a worse repair back: the transcription from the repair's snapshot, the English withheld, the book held. */
async function putBack(db, it, { run_id }) {
  const { revertRun } = await import('../lib/page-text-writer.mjs');
  const { recountBook } = await import('../lib/page-counts.mjs');
  const { holdBook } = await import('../lib/pipeline-hold.mjs');
  const { containHold, runWithhold } = await import('../lib/wrong-leaf-containment.mjs');
  const out = {};
  if (it.ocr_rewritten) out.ocr = await revertRun(db, `${it.repair_run}-ocr`, { apply: true, pageIds: new Set([it.page_id]) }).then((r) => ({ restorable: r.restorable, changed: r.changed.length, tally: r.tally }));
  out.hold = (await holdBook(db, it.book_id, containHold({ method_id: METHOD_ID, run_id, pages: [it.page_number] }))).outcome;
  const w = runWithhold({ book_id: it.book_id, pages: [it.page_number], check: `${METHOD_ID}:${run_id}`, evidence: `${METHOD_ID} ${run_id}: the repair (${it.repair_run}) scored worse than the text it replaced (fidelity ${it.before.fidelity} → ${it.after.fidelity})`, apply: true });
  out.withheld = w.summary?.withheld ?? null;
  await recountBook(db, it.book_id, { reason: `${METHOD_ID}: a repaired page put back (v3#627)` });
  return out;
}

async function run(db) {
  const RUN = path.resolve(arg('run'));
  const items = jsonl(path.join(RUN, 'recheck.jsonl'));
  const apply = has('apply'), maxCalls = Number(arg('max-calls', items.length * CALLS_PER_PAGE));
  const vf = path.join(RUN, 'recheck-verdicts.jsonl');
  const have = new Map(jsonl(vf).filter((r) => r.verdict).map((r) => [`${r.page_id}:${r.arm}`, r.verdict]));
  if (!items.length) { console.log('repair-recheck: nothing drawn'); return; }
  const { judgePrompt, opusCall, parseVerdict } = await import('../eval/route-judge-6740/judge.mjs');
  const limits = await import('../lib/model-limits.mjs');
  const J = await import('../lib/agy-opus-judge.mjs');
  const weeklyMax = Number(process.env.ROUTE_JUDGE_WEEKLY_MAX || 85);
  // One judge per re-check (#1490): verdicts written before the lock existed were claude-p's.
  if (!fs.existsSync(path.join(RUN, J.JUDGE_LOCK)) && have.size) J.lockJudge(RUN, 'claude-p');
  const judge = J.lockJudge(RUN, arg('judge'));
  const pool = new J.AgyJudgePool({ accounts: judge === 'agy-opus' ? J.agyAccounts() : [] });
  if (judge === 'agy-opus' && !pool.read().length) { console.log('repair-recheck: stopped (agy: every account under its Claude floor); a re-run resumes'); return; }
  console.log(`repair-recheck: judge ${judge}${judge === 'agy-opus' ? ` on ${pool.live().map(J.accountName).join(', ')}` : ''}`);
  let calls = 0, stop = null;
  const queue = [...items];
  const recheckOne = async (it, home) => {
    const p = await db.collection('pages').findOne({ id: it.page_id });
    const revs = await db.collection('page_revisions').find({ page_id: it.page_id }, { projection: { _id: 0, run_id: 1, field: 1, data: 1, created_at: 1 } }).sort({ created_at: -1 }).toArray();
    const en0 = beforeText(revs.filter((r) => r.field === 'translation'), it.repair_run);
    const ocr0 = it.ocr_rewritten ? beforeText(revs.filter((r) => r.field === 'ocr'), `${it.repair_run}-ocr`) : p?.ocr?.data;
    if (!p?.translation?.data || !en0) { fs.appendFileSync(vf, JSON.stringify({ page_id: it.page_id, skip: !en0 ? 'no text before the repair' : 'no English now' }) + '\n'); return null; }
    it.texts = { before: { ocr: ocr0 ?? '', en: en0 }, after: { ocr: p.ocr?.data ?? '', en: p.translation.data } };
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'recheck-'));
    try {
      await fetchImage(p, path.join(ws, 'page.jpg'));
      const arms = crypto.randomInt(2) ? ['before', 'after'] : ['after', 'before'];
      for (const arm of arms) {
        if (have.has(`${it.page_id}:${arm}`)) continue;
        if (stop) break;
        if (calls >= maxCalls) { stop = { reason: `--max-calls ${maxCalls}` }; break; }
        if (judge === 'claude-p') { const b = limits.claudeBlocked({ weeklyMax }); if (b) { stop = b; break; } }
        calls++;
        const prompt = judgePrompt({ task: 'translation', lang: it.lang, source: it.texts[arm].ocr, text: it.texts[arm].en }, 'the file ./page.jpg in your working directory (open it with Read before you answer)');
        const r = judge === 'agy-opus' ? await J.agyJudgeCall(prompt, ws, home, { images: ['page.jpg'] }) : await opusCall(prompt, ws);
        if (r.cls === 'quota') {
          // agy: that account is off for the run, and the page goes back for another account. claude-p: the run stops.
          if (judge === 'agy-opus') { calls--; if (!pool.off(home)) stop = { reason: 'quota on every agy account' }; return 'requeue'; }
          limits.noteLimitHit('claude', { reason: r.text.slice(0, 200) }); stop = { reason: 'quota reply' }; break;
        }
        const v = parseVerdict(r.text);
        fs.appendFileSync(vf, JSON.stringify({ page_id: it.page_id, arm, verdict: v, model: r.model, via: judge === 'agy-opus' ? 'agy' : 'claude-p', ...(r.pool && { pool: r.pool }), ...(r.cls && { cls: r.cls }), raw: v ? undefined : String(r.text).slice(0, 300), at: new Date().toISOString() }) + '\n');
        if (v) have.set(`${it.page_id}:${arm}`, v);
      }
    } catch (e) { fs.appendFileSync(vf, JSON.stringify({ page_id: it.page_id, skip: String(e.message).slice(0, 200) }) + '\n'); }
    finally { fs.rmSync(ws, { recursive: true, force: true }); }
    return null;
  };
  // claude-p: one page at a time, as before. agy-opus: AGY_PER_ACCOUNT workers on each open account (4 at most); each
  // account's Claude group is read again every few pages, and one that falls under its floor takes no more.
  const workers = judge === 'agy-opus' ? pool.homes(4) : [null];
  let sinceRead = 0;
  await Promise.all(workers.map(async (home0) => {
    let home = home0;
    while (!stop && queue.length) {
      if (judge === 'agy-opus') {
        if (++sinceRead >= 5) { sinceRead = 0; pool.read(); }
        if (pool.open.get(home) === false) { home = pool.live()[0]; if (home === undefined) { stop ??= { reason: 'agy: every account under its Claude floor' }; break; } }
      }
      const it = queue.shift();
      if (!it) break;
      if ((await recheckOne(it, home)) === 'requeue') queue.unshift(it);
    }
  }));
  if (stop) console.log(`repair-recheck: stopped (${stop.reason}); a re-run resumes`);
  // record and put back, per book, the pages with both verdicts
  const done = items.filter((it) => have.has(`${it.page_id}:before`) && have.has(`${it.page_id}:after`) && it.texts);
  const vrow = new Map(jsonl(vf).filter((r) => r.verdict).map((r) => [`${r.page_id}:${r.arm}`, r]));
  const runId = `${METHOD_ID}-${path.basename(RUN)}`;
  const { recordPageVerdicts } = await import('../lib/book-checks.mjs');
  const already = new Set((await recordedPairs(db)).map((x) => x.page_id));
  const summary = { run_id: runId, apply, judge, pages: done.length, calls, by_rel: {}, put_back: [] };
  for (const book_id of new Set(done.map((d) => d.book_id))) {
    const list = done.filter((d) => d.book_id === book_id && !already.has(d.page_id));
    if (!list.length) continue;
    const pairs = [];
    for (const it of list) {
      it.before = have.get(`${it.page_id}:before`); it.after = have.get(`${it.page_id}:after`);
      it.rel = pairRel(it.before, it.after);
      summary.by_rel[it.rel] = (summary.by_rel[it.rel] || 0) + 1;
      pairs.push({ page_id: it.page_id, page_number: it.page_number, cell: it.cell, repair_run: it.repair_run, before_fidelity: Number(it.before.fidelity), after_fidelity: Number(it.after.fidelity), before_accept: it.before.accept, after_accept: it.after.accept, rel: it.rel, reverted: apply && it.rel === 'worse', at: new Date().toISOString() });
    }
    if (!apply) continue;
    const rec = await recordPageVerdicts(db, {
      method_id: METHOD_ID, method_version: METHOD_VERSION, run_id: runId, checked_at: new Date(), selection: 'picked', stages: ['translation'],
      reader: readerOf(list.flatMap((it) => ['before', 'after'].map((arm) => vrow.get(`${it.page_id}:${arm}`)).filter(Boolean))), evidence_path: vf, reader_warning: false, exposure: 'live',
      frame: { stratum: STRATUM, repair_lane: REPAIR_LANE, pairs },
      verdicts: list.map((it) => ({ page_id: it.page_id, ...afterVerdict(it.after), note: `repair ${it.rel}: fidelity ${it.before.fidelity} → ${it.after.fidelity}`, verdict: `before fidelity ${it.before.fidelity} ${it.before.accept ? 'accepted' : 'not accepted'}; after fidelity ${it.after.fidelity} ${it.after.accept ? 'accepted' : 'not accepted'}; ${it.rel}`, defects: (it.after.defects ?? []).slice(0, 10), judged: { ocr: it.texts.after.ocr, translation: it.texts.after.en } })),
      note: `v3#627 re-check of the wrong-leaf repair lane, cell ${[...new Set(list.map((i) => i.cell))].join(', ')}`,
    }, { contain: false });
    if (rec.failed?.length) console.log(`record ${book_id}: ${JSON.stringify(rec.failed)}`);
    for (const it of list.filter((i) => i.rel === 'worse')) {
      try { summary.put_back.push({ page_id: it.page_id, ...(await putBack(db, it, { run_id: runId })) }); }
      catch (e) { summary.put_back.push({ page_id: it.page_id, error: String(e.message).slice(0, 200) }); }
    }
  }
  fs.writeFileSync(path.join(RUN, 'recheck-summary.json'), JSON.stringify(summary, null, 1));
  console.log(`repair-recheck: ${JSON.stringify(summary)}`);
}

async function report(db) {
  const md = reportMarkdown(cellStates(await recordedPairs(db)));
  console.log(md);
  if (has('post')) {
    const { execFileSync } = await import('node:child_process');
    const f = path.join(process.env.TMPDIR || os.tmpdir(), `repair-recheck-${Date.now()}.md`);
    fs.writeFileSync(f, md);
    if (fs.statSync(f).size < 100) throw new Error('report body empty; not posting');
    execFileSync('gh', ['issue', 'comment', arg('issue', '627'), '--repo', arg('repo', 'Embassy-of-the-Free-Mind/sourcelibrary-v3'), '--body-file', f], { stdio: 'inherit' });
  }
}

async function main() {
  const cmd = process.argv[2];
  if (!['draw', 'run', 'report'].includes(cmd)) { console.error('usage: repair-recheck.mjs draw|run|report (see the header)'); process.exit(2); }
  if (cmd !== 'report' && !arg('run')) { console.error('--run=DIR required'); process.exit(2); }
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  try { await ({ draw, run, report }[cmd])(client.db('bookstore')); } finally { await client.close(); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
