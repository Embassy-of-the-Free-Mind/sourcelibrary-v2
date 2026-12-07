#!/usr/bin/env node
// v3#1380 step 4: what one account-week buys, per task and engine. No model call: it reads the run's outputs,
// verdicts, per-call usage, the meter log and this job's own session transcripts.
//
//   points per item   = list $ per item / list $ per meter point          (Claude; the CLI's own total_cost_usd per call)
//                     = weekly share per agy request x requests per item  (agy; the milo pool's /quota drop over the run)
//   items per week    = 100 / points per item          usable per week = items per week x usable share
//   $ per 1,000 usable = weekly fee x (points per item / 100) / usable share x 1000
// The conversion (list $ per point) is measured on this run (every Claude call on this login in the window, the
// session's own tokens priced from its transcript) and given beside the ops history range. Ranges: Wilson 95% on the
// usable share, crossed with the low/high conversion.
//
// PRIOR ART: scripts/eval/estimator/ocr/route-costs.json (agy_share_per_call from the 10-27 run: one figure for every
//   task); the ops costs/subscription weekly reports (the $/point history); score-ocr.mjs, judge-tr.mjs, summary.mjs
//   in this folder (the usable rules); picture-derive-1358/judge.mjs score (per-picture verdicts). None of them joins
//   usable share to a quota share per task and engine.
//
//   node scripts/eval/capacity-1380/capacity.mjs --out=DIR [--session-glob=DIR] -> DIR/capacity.json, DIR/cost-rows.jsonl + table on stdout
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const OUT = arg('out');
const FEE_WEEK = Number(arg('fee-week', 46.15)); // $200 a month / 4.33 weeks, the same figure for a Claude Max and an agy plan
const HIST = { lo: 13.4, hi: 17.7, src: 'ops costs/subscription 2026-W45..W48 "Calibration $/point", all models, full-coverage weeks' };
const AGY_HIST_PER_CALL = 9.6e-6; // week per Flash-low call, 2026-10-23..30 (2026-10-27-agy-quota-pool-6740.md)
const SESSION_DIR = arg('session-dir', path.join(os.homedir(), '.claude/projects/-data-scratch-sl-sourcelibrary--claude-worktrees-job-capacity-1380'));
// Opus list prices per million tokens, used only to price this session's own turns (the CLI's cost is not in a transcript).
const OPUS = { in: 5, out: 25, cache_read: 0.5, cache_write_1h: 10, cache_write_5m: 6.25 };
const ENG = ['agy', 'haiku', 'sonnet', 'opus'];
const J = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
const sum = (a) => a.reduce((t, x) => t + (x || 0), 0);
function wilson(k, n, z = 1.96) {
  if (!n) return [null, null];
  const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [(c - m) / d, (c + m) / d];
}

// ---- per-item cost rows: { task, engine, item, list_usd (claude) | requests + tokens (agy) } ----
const rows = [];
const metaRows = (task, dir) => {
  for (const e of ENG) {
    const d = path.join(OUT, dir, e);
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d).filter((f) => f.endsWith('.meta.json'))) {
      const m = J(path.join(d, f)); if (!m) continue;
      const u = m.call_usage, ua = Array.isArray(m.usage) ? m.usage : null;
      rows.push({ task, engine: e, item: m.page_id, list_usd: u?.list_cost_usd ?? null, requests: e === 'agy' ? (m.calls ?? ua?.length ?? 1) : null, tokens: e === 'agy' ? sum((ua ?? [u]).map((x) => x?.total ?? ((x?.input || 0) + (x?.output || 0)))) : null });
    }
  }
};
metaRows('ocr', 'ocr'); metaRows('translation', 'tr');
const PIC = { opus: 'records-c.jsonl', agy: 'records-c-agy.jsonl', haiku: 'records-c-haiku.jsonl', sonnet: 'records-c-sonnet.jsonl' };
for (const e of ENG) for (const r of readJsonl(path.join(OUT, 'pic', PIC[e]))) {
  rows.push({ task: 'picture', engine: e, item: r.id, list_usd: r.list_cost_usd ?? null, requests: e === 'agy' ? (r.tries ?? 1) : null, tokens: e === 'agy' ? (r.usage?.total_tokens ?? null) : null });
}
for (const e of ENG) {
  const calls = readJsonl(path.join(OUT, 'cat', e, 'calls.jsonl'));
  const items = readJsonl(path.join(OUT, 'cat', e, 'derived-cache.jsonl')).length || 60;
  // per-call rows over 25 pictures: spread evenly over the call's items
  for (const c of calls) { const k = c.items || 25; for (let i = 0; i < k; i++) rows.push({ task: 'categorize', engine: e, item: null, list_usd: c.list_cost_usd != null ? c.list_cost_usd / k : null, requests: e === 'agy' ? (c.calls ?? 1) / k : null, tokens: e === 'agy' ? (c.usage?.total_tokens ?? 0) / k : null }); }
  void items;
}
for (const e of ENG) {
  const d = path.join(OUT, 'sum', e); if (!fs.existsSync(d)) continue;
  for (const f of fs.readdirSync(d).filter((f) => f.endsWith('.json'))) { const r = J(path.join(d, f)); rows.push({ task: 'summary', engine: e, item: r.book_id, list_usd: r.list_cost_usd ?? null, requests: e === 'agy' ? 1 : null, tokens: e === 'agy' ? ((r.usage?.input || 0) + (r.usage?.output || 0)) : null }); }
}

// ---- judge calls (Opus) on this login ----
const judgeUsd = sum([
  ...['verdicts-opus.jsonl', 'verdicts-opus-c-agy.jsonl', 'verdicts-opus-c-haiku.jsonl', 'verdicts-opus-c-sonnet.jsonl'].flatMap((f) => readJsonl(path.join(OUT, 'pic', f)).map((r) => r.list_cost_usd)),
  ...readJsonl(path.join(OUT, 'tr-judge', 'verdicts.jsonl')).map((r) => r.list_usd),
  ...readJsonl(path.join(OUT, 'sum', 'verdicts-opus.jsonl')).map((r) => r.list_cost_usd),
  ...ENG.flatMap((e) => readJsonl(path.join(OUT, 'cat', e, 'judge', 'calls.jsonl')).map((r) => r.list_cost_usd)),
]);
const writerUsd = sum(rows.map((r) => r.list_usd));

// ---- meter ----
const meter = readJsonl(path.join(OUT, 'meter.jsonl'));
const cl = meter.filter((m) => m.claude?.percent != null);
const ag = meter.filter((m) => m.agy?.weekly != null);

// ---- this job's own sessions, priced at Opus list; turns after the last Claude meter read are not counted (the meter never saw them) ----
const METER_END = cl.at(-1)?.at ?? null;
let sessionUsd = 0, sessionTok = { in: 0, out: 0, cr: 0, cw: 0 };
if (fs.existsSync(SESSION_DIR)) for (const f of fs.readdirSync(SESSION_DIR).filter((f) => f.endsWith('.jsonl'))) {
  const seen = new Set();
  for (const r of readJsonl(path.join(SESSION_DIR, f))) {
    const u = r.message?.usage; if (!u || r.type !== 'assistant') continue; if (METER_END && r.timestamp && r.timestamp > METER_END) continue;
    const id = r.message?.id; if (id && seen.has(id)) continue; if (id) seen.add(id);
    const cw1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0, cw5 = u.cache_creation?.ephemeral_5m_input_tokens ?? Math.max(0, (u.cache_creation_input_tokens || 0) - cw1h);
    sessionTok.in += u.input_tokens || 0; sessionTok.out += u.output_tokens || 0; sessionTok.cr += u.cache_read_input_tokens || 0; sessionTok.cw += cw1h + cw5;
    sessionUsd += ((u.input_tokens || 0) * OPUS.in + (u.output_tokens || 0) * OPUS.out + (u.cache_read_input_tokens || 0) * OPUS.cache_read + cw1h * OPUS.cache_write_1h + cw5 * OPUS.cache_write_5m) / 1e6;
  }
}

// ---- meter (read above, before the session block) ----
const c0 = cl[0]?.claude.percent, c1 = cl.at(-1)?.claude.percent;
const points = c1 - c0;
const totalUsd = writerUsd + judgeUsd + sessionUsd;
// Whole-point meter: the true movement lies in (points - 1, points + 1); the session before the first read is counted too.
const conv = { measured: points > 0 ? totalUsd / points : null, lo: points > 0 ? totalUsd / (points + 1) : null, hi: points > 1 ? totalUsd / (points - 1) : null, points, from: cl[0]?.at, to: cl.at(-1)?.at, list_usd: { writers: +writerUsd.toFixed(2), judges: +judgeUsd.toFixed(2), session: +sessionUsd.toFixed(2) } };
const PER_POINT = { lo: Math.min(conv.lo ?? Infinity, HIST.lo), mid: conv.measured ?? (HIST.lo + HIST.hi) / 2, hi: Math.max(conv.hi ?? 0, HIST.hi) };
const agyDrop = ag.length ? (ag[0].agy.weekly - ag.at(-1).agy.weekly) : null; // fraction of the week
const agyReq = sum(rows.filter((r) => r.engine === 'agy').map((r) => r.requests));
const agyTok = sum(rows.filter((r) => r.engine === 'agy').map((r) => r.tokens));
const agyPerReq = agyDrop != null && agyReq ? agyDrop / agyReq : null;
const agyPerTok = agyDrop != null && agyTok ? agyDrop / agyTok : null;

// ---- usable per item ----
const usable = {}; // `${task}|${engine}` -> { k, n }
const byItem = {}; // `${task}|${engine}` -> Map(item id -> usable), for the paired comparison
const put = (t, e, ok, id = null) => { const key = `${t}|${e}`; usable[key] ??= { k: 0, n: 0 }; usable[key].n++; if (ok) usable[key].k++; if (id != null) (byItem[key] ??= new Map()).set(id, Boolean(ok)); };
// OCR: only pages every engine was sent. The agy lane's image-set gate (v3#466) refused 3 pages whose stored images
// sit a leaf off their rows; claude-ocr.mjs has no read-side gate (cli-ocr.mjs apply holds it at the write), so the
// Claude arms read them. Those 3 are left out of every arm, not counted against agy (decided after the run, said so).
{
  const sc = readJsonl(path.join(OUT, 'ocr-scores.jsonl'));
  const everyone = new Set([...new Set(sc.map((r) => r.page_id))].filter((p) => ENG.every((e) => sc.some((r) => r.page_id === p && r.engine === e && r.called))));
  for (const r of sc) if (everyone.has(r.page_id)) { put('ocr', r.engine, r.usable, r.page_id); if (r.image_sha_ok !== false) put('ocr:image-matches-reference', r.engine, r.usable, r.page_id); }
}
{
  const key = J(path.join(OUT, 'tr-judge', 'key.json')) || [];
  const v = new Map(readJsonl(path.join(OUT, 'tr-judge', 'verdicts.jsonl')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
  const set = J(path.join(OUT, 'tr-set.json')) || [];
  const langOf = new Map(set.map((s) => [s.page_id, s.language]));
  for (const k of key.filter((k) => k.kind === 'item')) { const x = v.get(k.id); if (!x) continue; put('translation', k.engine, x.accept, k.page_id); put(`translation:${langOf.get(k.page_id)}`, k.engine, x.accept, k.page_id); }
  // a translation the engine failed to write counts as unusable
  for (const e of ENG) for (const s of set) if (!key.some((k) => k.kind === 'item' && k.engine === e && k.page_id === s.page_id) && fs.existsSync(path.join(OUT, 'tr', e))) { put('translation', e, false, s.page_id); put(`translation:${s.language}`, e, false, s.page_id); }
}
{
  const check = readJsonl(path.join(OUT, 'pic', 'check.jsonl'));
  const ARMKEY = { opus: ['judge-key.json', 'verdicts-opus.jsonl', 'c'], haiku: ['judge-key-c-haiku.json', 'verdicts-opus-c-haiku.jsonl', 'c-haiku'], sonnet: ['judge-key-c-sonnet.json', 'verdicts-opus-c-sonnet.jsonl', 'c-sonnet'], agy: ['judge-key-c-agy.json', 'verdicts-opus-c-agy.jsonl', 'c-agy'] };
  for (const [e, [kf, vf, arm]] of Object.entries(ARMKEY)) {
    const key = J(path.join(OUT, 'pic', kf)); if (!key) continue;
    const v = new Map(readJsonl(path.join(OUT, 'pic', vf)).filter((r) => r.out).map((r) => [r.id, r.out]));
    const recs = new Map(readJsonl(path.join(OUT, 'pic', PIC[e])).map((r) => [r.id, r]));
    for (const k of key.filter((k) => k.kind === 'item' && k.arm === arm)) {
      const x = v.get(k.id), rec = recs.get(k.picture), ch = check.find((c) => c.arm === arm && c.id === k.picture);
      if (!x) continue;
      const quotesOk = !ch || ch.failed === 0;
      const ok = rec?.out?.meaning ? quotesOk && x.supported === 'yes' && x.about_this_picture === 'yes' && !(x.invented || []).length : x.null_ok === true;
      put('picture', e, ok, k.picture);
    }
    const sample = readJsonl(path.join(OUT, 'pic', 'sample.jsonl')).length;
    for (let i = key.filter((k) => k.kind === 'item' && k.arm === arm).length; i < sample; i++) put('picture', e, false); // not written
  }
}
for (const e of ENG) {
  // picture-derive-1358/judge.mjs: usable = no topic or thing label of the picture marked wrong (planted labels and
  // repeats left out; kind and technique labels are not counted, as set before the run).
  const pk = J(path.join(OUT, 'cat', e, 'judge', 'packet.json'));
  const v = new Map(readJsonl(path.join(OUT, 'cat', e, 'judge', 'verdicts.jsonl')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
  if (!pk || !v.size) continue;
  for (const it of pk.items) {
    if (it.repeat_of) continue;
    const x = v.get(it.id); if (!x) continue;
    const wrong = it.labels.filter((l) => !l.planted && (l.axis === 'topic' || l.axis === 'thing') && String(x.labels[`L${l.n}`] ?? '').toLowerCase().replace(/[^a-z_]/g, '') === 'wrong');
    put('categorize', e, wrong.length === 0, it.id);
  }
}
{
  const key = J(path.join(OUT, 'sum', 'judge-key.json')) || [];
  const v = new Map(readJsonl(path.join(OUT, 'sum', 'verdicts-opus.jsonl')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
  const set = J(path.join(OUT, 'sum', 'set.json')) || [];
  for (const e of ENG) {
    if (!fs.existsSync(path.join(OUT, 'sum', e))) continue;
    for (const b of set) { const k = key.find((k) => k.kind === 'item' && k.engine === e && k.book === b.id); put('summary', e, k ? v.get(k.id)?.accept === true : false, b.id); }
  }
}

// ---- the judges' own checks: wrong-item controls caught, and repeat agreement (the noise floor the rule uses) ----
const controls = {};
{
  const key = J(path.join(OUT, 'tr-judge', 'key.json')) || [];
  const v = new Map(readJsonl(path.join(OUT, 'tr-judge', 'verdicts.jsonl')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
  const wp = key.filter((k) => k.kind === 'wrong_page' && v.has(k.id)), rp = key.filter((k) => k.kind === 'repeat' && v.has(k.id) && v.has(k.repeat_of));
  controls.translation = { wrong_page: { n: wp.length, caught: wp.filter((k) => v.get(k.id).accept === false).length }, repeats: { n: rp.length, same: rp.filter((k) => v.get(k.id).accept === v.get(k.repeat_of).accept).length } };
}
{
  const c = { wrong_context: { n: 0, caught: 0 }, planted: { n: 0, caught: 0 }, repeats: { n: 0, same: 0 } };
  for (const [kf, vf] of [['judge-key.json', 'verdicts-opus.jsonl'], ...['agy', 'haiku', 'sonnet'].map((e) => [`judge-key-c-${e}.json`, `verdicts-opus-c-${e}.jsonl`])]) {
    const key = J(path.join(OUT, 'pic', kf)) || [];
    const v = new Map(readJsonl(path.join(OUT, 'pic', vf)).filter((r) => r.out).map((r) => [r.id, r.out]));
    for (const k of key) {
      const x = v.get(k.id); if (!x) continue;
      if (k.kind === 'wrong_context') { c.wrong_context.n++; if (x.about_this_picture !== 'yes' || x.supported !== 'yes') c.wrong_context.caught++; }
      if (k.kind === 'planted') { c.planted.n++; if (x.about_this_picture !== 'yes' || x.supported !== 'yes') c.planted.caught++; } // another picture's record set on this one
      if (k.kind === 'repeat') { const o = key.find((y) => y.kind === 'item' && y.picture === k.picture && y.arm === k.arm); const y = o && v.get(o.id); if (y) { c.repeats.n++; if (y.supported === x.supported && y.about_this_picture === x.about_this_picture) c.repeats.same++; } }
    }
  }
  controls.picture = c;
}
controls.categorize = Object.fromEntries(ENG.map((e) => { const s = J(path.join(OUT, 'cat', e, 'judge', 'score.json')); return [e, s ? { planted: s.planted, repeat_agreement: s.repeat_agreement } : null]; }));
{
  const key = J(path.join(OUT, 'sum', 'judge-key.json')) || [];
  const v = new Map(readJsonl(path.join(OUT, 'sum', 'verdicts-opus.jsonl')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
  const wb = key.filter((k) => k.kind !== 'item' && k.kind !== 'repeat' && v.has(k.id)), first = (k) => key.find((x) => x.kind === 'item' && x.engine === k.engine && x.book === k.book)?.id;
  const rp = key.filter((k) => k.kind === 'repeat' && v.has(k.id) && v.has(first(k)));
  controls.summary = { wrong_book: { n: wb.length, caught: wb.filter((k) => v.get(k.id).accept === false).length }, repeats: { n: rp.length, same: rp.filter((k) => v.get(k.id).accept === v.get(first(k)).accept).length } };
}

// ---- table ----
const TASKS = ['ocr', 'ocr:image-matches-reference', 'translation', 'picture', 'categorize', 'summary'];
const table = [];
for (const t of [...TASKS, ...Object.keys(usable).map((k) => k.split('|')[0]).filter((t) => t.startsWith('translation:')).filter((x, i, a) => a.indexOf(x) === i)]) for (const e of ENG) {
  const base = t.split(':')[0];
  const rs = rows.filter((r) => r.task === base && r.engine === e);
  const u = usable[`${t}|${e}`];
  if (!rs.length || !u) continue;
  const share = u.k / u.n, [slo, shi] = wilson(u.k, u.n);
  let pts, ptsLo, ptsHi, basis;
  if (e === 'agy') {
    const req = sum(rs.map((r) => r.requests)) / rs.length, tok = sum(rs.map((r) => r.tokens)) / rs.length;
    const byReq = agyPerReq != null ? agyPerReq * req * 100 : null, byTok = agyPerTok != null ? agyPerTok * tok * 100 : null;
    // The 10-27 cross-day figure (9.6e-6 of a week per Flash-low call, route-costs.json) bounds the range too: one
    // three-hour /quota drop on a pool other boxes may also draw is a coarse reading.
    const byHist = AGY_HIST_PER_CALL * req * 100;
    pts = byReq; ptsLo = Math.min(byReq ?? Infinity, byTok ?? Infinity, byHist); ptsHi = Math.max(byReq ?? 0, byTok ?? 0, byHist);
    basis = `milo week ${(agyDrop * 100).toFixed(3)} pts over ${agyReq.toFixed(0)} requests; ${req.toFixed(2)} req/item, ${Math.round(tok)} tok/item`;
  } else {
    const usd = sum(rs.map((r) => r.list_usd)) / rs.length;
    pts = usd / PER_POINT.mid; ptsLo = usd / PER_POINT.hi; ptsHi = usd / PER_POINT.lo;
    basis = `list $${usd.toFixed(4)}/item`;
  }
  const perWeek = (p, s) => (p ? (100 / p) * s : null);
  // A usable share of 0 (or a Wilson low bound of 0) has no finite cost per usable item: null, never a number.
  const per1k = (p, s) => (p && s > 0 ? FEE_WEEK * (p / 100) / s * 1000 : null);
  table.push({ task: t, engine: e, n: u.n, usable: u.k, usable_share: +share.toFixed(3), usable_ci: [+slo.toFixed(3), +shi.toFixed(3)], points_per_item: pts, basis,
    usable_per_week: Math.round(perWeek(pts, share)), usable_per_week_range: [Math.round(perWeek(ptsHi, slo) || 0), Math.round(perWeek(ptsLo, shi) || 0)],
    usd_per_1k_usable: per1k(pts, share) != null ? +per1k(pts, share).toFixed(2) : null, usd_per_1k_range: [per1k(ptsLo, shi), per1k(ptsHi, slo)].map((x) => (x == null ? null : +x.toFixed(2))) });
}
// ---- paired: the same items, engine A usable and B not (a) against B usable and A not (b); exact two-sided sign test ----
const binom2 = (a, b) => { const n = a + b; if (!n) return 1; const k = Math.min(a, b); let p = 0, c = 1; for (let i = 0; i <= n; i++) { if (i <= k) p += c; c = c * (n - i) / (i + 1); } return Math.min(1, 2 * p / 2 ** n); };
const paired = [];
for (const t of [...new Set(Object.keys(byItem).map((k) => k.split('|')[0]))]) for (let i = 0; i < ENG.length; i++) for (let j = i + 1; j < ENG.length; j++) {
  const A = byItem[`${t}|${ENG[i]}`], B = byItem[`${t}|${ENG[j]}`]; if (!A || !B) continue;
  let a = 0, b = 0, n = 0; for (const [id, x] of A) if (B.has(id)) { n++; if (x && !B.get(id)) a++; if (!x && B.get(id)) b++; }
  paired.push({ task: t, a: ENG[i], b: ENG[j], n, only_a: a, only_b: b, share_diff: n ? +((a - b) / n).toFixed(3) : null, sign_p: +binom2(a, b).toFixed(3) });
}
const out = { at: new Date().toISOString(), fee_week: FEE_WEEK, conversion: { ...conv, used: PER_POINT, history: HIST }, agy: { weekly_drop: agyDrop, requests: agyReq, tokens: agyTok, share_per_request: agyPerReq, from: ag[0]?.at, to: ag.at(-1)?.at }, session_tokens: sessionTok, controls, paired, table };
fs.writeFileSync(path.join(OUT, 'capacity.json'), JSON.stringify(out, null, 1));
fs.writeFileSync(path.join(OUT, 'usable-items.jsonl'), Object.entries(byItem).flatMap(([key, m]) => { const [task, engine] = key.split('|'); return [...m].map(([item, ok]) => JSON.stringify({ task, engine, item, usable: ok })); }).join('\n') + '\n'); // per-item verdict, no text
fs.writeFileSync(path.join(OUT, 'cost-rows.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); // per-call cost, no text
console.log(JSON.stringify({ conversion: out.conversion, agy: out.agy, controls }, null, 1));
for (const r of table) console.log(`${r.task.padEnd(20)} ${r.engine.padEnd(7)} ${String(r.usable).padStart(3)}/${String(r.n).padEnd(3)} ${String(r.usable_share).padEnd(6)} pts/item ${r.points_per_item?.toExponential(2)}  usable/wk ${r.usable_per_week} [${r.usable_per_week_range}]  $/1k ${r.usd_per_1k_usable} [${r.usd_per_1k_range}]`);
