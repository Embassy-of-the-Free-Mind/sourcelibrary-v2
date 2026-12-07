#!/usr/bin/env node
// v3#1476: the Gemini 4 arms against flash-low's stored #1380 numbers, per task: usable k/n with Wilson 95%, the paired
// sign test against flash-low on the same items, the pool's share of a week per call and per item (each (arm, task)
// block between two settled /quota reads), usable items per pool-week and $ per 1,000 usable with #1380's conversion
// (fee x share per item / usable share), and tokens per call (input / output / thinking, feeds #1404).
//
// PRIOR ART: scripts/eval/capacity-1380/capacity.mjs (the conversion, the usable rules and the table; it reads one run
//   folder with fixed engine names and one meter for the whole agy chain) and score-ocr.mjs (cerOf, FLOOR: imported
//   unchanged). This joins those rules to per-block meter reads and to the stored flash-low baseline.
//
//   node scripts/eval/gemini4-1476/score.mjs --base=BASE [--tasks=ocr,translation,picture]
//     -> scripts/eval/gemini4-1476/results/{scores.json, table.md, ocr-scores.jsonl, tokens.jsonl}
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cerOf, FLOOR } from '../capacity-1380/score-ocr.mjs';
import { wilson } from '../lib/agreement-stats.mjs';
import { binomTwoSided } from '../lib/paired-stats.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const BASE = arg('base', '/root/jobs/gemini4-1476');
const TASKS = arg('tasks', 'ocr,translation,picture').split(',');
const RES = path.join(HERE, 'results');
fs.mkdirSync(RES, { recursive: true });
export const ARMS = ['gemini-4-neon-low', 'gemini-4-neon-medium', 'gemini-4-carbon-low', 'gemini-4-hydrogen-low'];
export const LABEL = { 'flash-low': 'Flash 3.8 low (#1380, stored)', 'gemini-4-neon-low': 'Neon Low', 'gemini-4-neon-medium': 'Neon Medium', 'gemini-4-carbon-low': 'Carbon Low', 'gemini-4-hydrogen-low': 'Hydrogen Low' };
const FEE_WEEK = 46.15; // $200 a month / 4.33 weeks, one plan (capacity-1380/capacity.mjs)
// flash-low's share of a week per request: this run's #1380 check (5.0e-6) and the 10-27 week of 30K calls (9.6e-6).
const FLASH_PER_REQ = { lo: 5.0e-6, hi: 9.6e-6 };
const J = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
const sum = (a) => a.reduce((t, x) => t + (x || 0), 0);
const med = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const STORED = path.join(ROOT, 'scripts/eval/capacity-1380/results');

// ---- the meter: each (task, arm) block's drop between its settled "before" reads and the next block's ----
// /quota is served by (at least) two replicas that answer alternately, one a step behind; spend only lowers "remaining",
// so a settle window's reading is the LOWEST of its idle reads, not the last one (2026-12-01 probes: 0.9990035 and
// 0.9989957 alternating on both homes for minutes with nothing calling). A read taken while calls are in flight dips
// lower still (the 09:01Z james read) and is never used: every settle read is taken with the pool idle.
const low = (rows) => rows.reduce((a, r) => (a == null || r.gemini.weekly < a.gemini.weekly ? r : a), null);
const low5 = (rows) => Math.min(...rows.map((r) => r.gemini.h5));
function blocks(dir = BASE) {
  const m = readJsonl(path.join(dir, 'meter.jsonl')).filter((r) => r.gemini?.weekly != null);
  const stages = readJsonl(path.join(dir, 'stages.jsonl'));
  const out = {};
  for (const s of stages.filter((s) => s.start)) {
    const before = low(m.filter((r) => r.tag === `before:${s.stage}:${s.arm}`));
    const end = stages.find((e) => e.end && e.stage === s.stage && e.arm === s.arm);
    if (!before || !end) continue;
    // the after read is the last read of the next settle (whatever its tag), taken after this block ended
    const nextTag = m.find((r) => r.at > end.end)?.tag;
    const after = nextTag ? low(m.filter((r) => r.tag === nextTag)) : null;
    if (!after) continue;
    const settledAfter = m.filter((r) => r.tag === nextTag).length >= 2;
    out[`${s.stage}|${s.arm}`] = { weekly: before.gemini.weekly - after.gemini.weekly, h5: low5(m.filter((r) => r.tag === `before:${s.stage}:${s.arm}`)) - low5(m.filter((r) => r.tag === nextTag)), from: before.at, to: after.at, start: s.start, end: end.end, rc: end.rc, settled_after: settledAfter, before_w: before.gemini.weekly, after_w: after.gemini.weekly };
  }
  return out;
}

// ---- tokens per call ----
const tok = (u) => (u ? { input: u.input ?? u.input_tokens ?? null, output: u.output ?? u.output_tokens ?? null, thinking: u.thinking ?? u.thinking_tokens ?? null, cache_read: u.cache_read ?? u.cache_read_tokens ?? null } : null);
function callsOf(task, arm) {
  const A = path.join(BASE, 'arms', arm);
  if (task === 'ocr') return fs.readdirSync(path.join(A, 'ocr')).filter((f) => f.endsWith('.meta.json')).flatMap((f) => { const m = J(path.join(A, 'ocr', f)); return (m?.usage || []).map((u) => ({ item: m.page_id, ...tok(u) })); });
  if (task === 'translation') return readJsonl(path.join(A, 'tr', 'calls.jsonl')).map((c) => ({ item: c.call_id, cls: c.cls, ...tok(c.usage) }));
  if (task === 'picture') return readJsonl(path.join(A, 'pic', 'records-c-agy.jsonl')).flatMap((r) => Array.from({ length: r.tries || 1 }, (_, i) => ({ item: r.id, ...(i === (r.tries || 1) - 1 ? tok(r.usage) : {}) })));
  return [];
}

// ---- the paired sign test against flash-low ----
function paired(mapA, mapB) {
  let a = 0, b = 0;
  for (const [id, ok] of mapA) { if (!mapB.has(id)) continue; const o = mapB.get(id); if (ok && !o) a++; else if (!ok && o) b++; }
  return { arm_only: a, flash_only: b, p: +binomTwoSided(a, a + b).toFixed(3) };
}

// Root's pool moved while this chain was idle from about 11:40Z (production lanes with --agy-home=default resumed on
// Hydrogen, then job hydrogen-pf-1514 from 12:30Z). A block that ends after that has other callers' spend in it: its
// cost is withheld (shown as "pool busy"), not reported.
const ROOT_BUSY_FROM = '2026-12-01T11:40:00Z';
const summary = { generated: new Date().toISOString(), fee_week: FEE_WEEK, flash_per_request: FLASH_PER_REQ, tasks: {} };
const meter = blocks();
const tokenRows = [];
const table = [];
const fmt = (x, d = 2) => (x == null || !Number.isFinite(x) ? '—' : x.toFixed(d));
const pct = (k, n) => `${k}/${n} (${Math.round((100 * k) / n)}%)`;
const ci = ([lo, hi]) => `${Math.round(lo * 100)}–${Math.round(hi * 100)}%`;
const pv = (p) => (p < 0.001 ? '< 0.001' : `= ${p}`);
const sci = (x) => (x == null ? '—' : x.toExponential(1));

function taskRows(task, items, flashMap, armMaps, extra = {}) {
  const T = (summary.tasks[task] = { n_items: items, arms: {} });
  const n = flashMap.size;
  const fk = [...flashMap.values()].filter(Boolean).length;
  const fPerItem = { lo: FLASH_PER_REQ.lo * (extra.flashReqPerItem ?? 1), hi: FLASH_PER_REQ.hi * (extra.flashReqPerItem ?? 1) };
  T.arms['flash-low'] = { k: fk, n, wilson: wilson(fk, n), share_per_item: fPerItem, usd_per_1000_usable: { lo: (FEE_WEEK * fPerItem.lo / (fk / n)) * 1000, hi: (FEE_WEEK * fPerItem.hi / (fk / n)) * 1000 }, usable_per_week: { lo: (1 / fPerItem.hi) * (fk / n), hi: (1 / fPerItem.lo) * (fk / n) }, ...(extra.flashExtra ?? {}) };
  for (const arm of ARMS) {
    const mp = armMaps[arm]; if (!mp) continue;
    const k = [...mp.values()].filter(Boolean).length, nn = mp.size;
    const b0 = meter[`${task === 'translation' ? 'tr' : task === 'picture' ? 'pic' : 'ocr'}|${arm}`];
    const busy = !!(b0 && b0.to > ROOT_BUSY_FROM);
    const b = busy ? null : b0;
    const calls = callsOf(task, arm);
    for (const c of calls) tokenRows.push({ task, arm, ...c });
    const perCall = b && calls.length ? b.weekly / calls.length : null;
    const perItem = b ? b.weekly / extra.itemsCalled(arm) : null;
    const u = k / nn;
    T.arms[arm] = { k, n: nn, wilson: wilson(k, nn), paired_vs_flash: paired(mp, flashMap), paired_vs_hydrogen: arm === 'gemini-4-hydrogen-low' ? null : paired(mp, armMaps['gemini-4-hydrogen-low'] ?? new Map()), pool_busy: busy, meter_withheld: busy ? b0 : null, calls: calls.length, meter: b ?? null, share_per_call: perCall, share_per_item: perItem, h5_per_item: b ? b.h5 / extra.itemsCalled(arm) : null,
      usable_per_week: perItem ? u / perItem : null, usd_per_1000_usable: perItem ? (FEE_WEEK * perItem / u) * 1000 : null,
      tokens_per_call: { input: med(calls.map((c) => c.input)), output: med(calls.map((c) => c.output)), thinking: med(calls.map((c) => c.thinking)) }, ...(extra.armExtra?.(arm) ?? {}) };
  }
  return T;
}

function printTask(task, T, splits) {
  table.push(`\n### ${task}\n`, '| arm | usable | Wilson 95% | vs flash-low (arm only / flash only, p) | share of a week per call (pool root, provisional) | per item | usable per pool-week | $ per 1,000 usable | median tokens in / out / thinking |', '|---|---|---|---|---|---|---|---|---|');
  for (const [arm, a] of Object.entries(T.arms)) {
    if (arm === 'flash-low') { table.push(`| ${LABEL[arm]} | ${pct(a.k, a.n)} | ${ci(a.wilson)} | — | ${sci(FLASH_PER_REQ.lo)}–${sci(FLASH_PER_REQ.hi)} per request | ${sci(a.share_per_item.lo)}–${sci(a.share_per_item.hi)} | ${Math.round(a.usable_per_week.lo / 1000)}K–${Math.round(a.usable_per_week.hi / 1000)}K | ${fmt(a.usd_per_1000_usable.lo)}–${fmt(a.usd_per_1000_usable.hi)} | ${a.tokens ?? '—'} |`); continue; }
    const t = a.tokens_per_call;
    table.push(`| ${LABEL[arm]} | ${pct(a.k, a.n)} | ${ci(a.wilson)} | ${a.paired_vs_flash.arm_only} / ${a.paired_vs_flash.flash_only}, p ${pv(a.paired_vs_flash.p)} | ${a.pool_busy ? 'pool busy' : sci(a.share_per_call)} | ${a.pool_busy ? 'pool busy' : sci(a.share_per_item)} | ${a.usable_per_week ? `${Math.round(a.usable_per_week / 1000)}K` : '—'} | ${fmt(a.usd_per_1000_usable)} | ${t.input ?? '—'} / ${t.output ?? '—'} / ${t.thinking ?? '—'} |`);
  }
  const vh = Object.entries(T.arms).filter(([, a]) => a.paired_vs_hydrogen).map(([arm, a]) => `${LABEL[arm]} ${a.paired_vs_hydrogen.arm_only} / ${a.paired_vs_hydrogen.flash_only}, p ${pv(a.paired_vs_hydrogen.p)}`);
  if (vh.length) table.push('', `Paired against Hydrogen Low (other arm only / Hydrogen only): ${vh.join('; ')}.`);
  if (splits) { table.push('', splits); }
}

// ---- 1. page read ----
if (TASKS.includes('ocr')) {
  const set = J(path.join(BASE, 'run1380', 'ocr-set.json'));
  const stored = readJsonl(path.join(STORED, 'ocr-scores.jsonl'));
  // the 57 pages every #1380 engine was sent (agy's image-set gate refused 3); flash-low = engine "agy"
  const engines = ['agy', 'haiku', 'sonnet', 'opus'];
  const every = new Set(set.map((s) => s.page_id).filter((p) => engines.every((e) => stored.some((r) => r.page_id === p && r.engine === e && r.called))));
  const flash = new Map(stored.filter((r) => r.engine === 'agy' && every.has(r.page_id)).map((r) => [r.page_id, r.usable]));
  const flashCer = new Map(stored.filter((r) => r.engine === 'agy' && every.has(r.page_id)).map((r) => [r.page_id, r.cer]));
  const rows = [];
  const armMaps = {};
  for (const arm of ARMS) {
    const dir = path.join(BASE, 'arms', arm, 'ocr'); if (!fs.existsSync(dir)) continue;
    if (!fs.readdirSync(dir).some((f) => f.endsWith('.meta.json'))) continue;
    const mp = new Map();
    for (const it of set) {
      if (!every.has(it.page_id)) continue;
      const ref = fs.readFileSync(path.join(ROOT, it.ref.path), 'utf8');
      const meta = J(path.join(dir, `${it.page_id}.meta.json`));
      const txt = fs.existsSync(path.join(dir, `${it.page_id}.txt`)) ? fs.readFileSync(path.join(dir, `${it.page_id}.txt`), 'utf8') : '';
      const read = Boolean(meta && meta.exit === 0 && txt.trim() && !meta.chatter);
      const cer = read ? cerOf(txt, ref, it.language) : 1;
      const floor = FLOOR[it.kind === 'manuscript' ? 'manuscript' : 'print'];
      const usable = cer != null && cer <= floor;
      mp.set(it.page_id, usable);
      rows.push({ row: it.row, page_id: it.page_id, language: it.language, kind: it.kind, arm, called: Boolean(meta), read, cer: cer == null ? null : +cer.toFixed(4), usable, flash_cer: flashCer.get(it.page_id), image_sha_ok: meta?.image_sha256 ? meta.image_sha256 === it.image_sha256 : null, error: meta?.error_class ?? meta?.chatter ?? null });
    }
    armMaps[arm] = mp;
  }
  fs.writeFileSync(path.join(RES, 'ocr-scores.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const T = taskRows('ocr', every.size, flash, armMaps, { flashReqPerItem: 62 / 57, /* #1380 cost-rows: 62 agy requests for the 57 pages */ itemsCalled: (arm) => fs.readdirSync(path.join(BASE, 'arms', arm, 'ocr')).filter((f) => f.endsWith('.meta.json')).length,
    armExtra: (arm) => ({ median_cer: med(rows.filter((r) => r.arm === arm).map((r) => r.cer ?? 1)), failed: rows.filter((r) => r.arm === arm && !r.read).length }),
    flashExtra: { median_cer: med([...flashCer.values()]) } });
  const set57 = set.filter((s) => every.has(s.page_id));
  const grp = (s) => (s.language === 'Latin' ? 'Latin' : s.language === 'Chinese' ? 'Chinese' : 'other print');
  const by = {};
  for (const g of ['Latin', 'other print', 'Chinese']) {
    const ids = set57.filter((s) => grp(s) === g).map((s) => s.page_id);
    by[g] = { n: ids.length, 'flash-low': ids.filter((i) => flash.get(i)).length };
    for (const arm of Object.keys(armMaps)) by[g][arm] = ids.filter((i) => armMaps[arm].get(i)).length;
  }
  T.by_script = by;
  const shaOk = set57.filter((s) => s.image_sha256 && rows.find((r) => r.page_id === s.page_id)?.image_sha_ok !== false).map((s) => s.page_id);
  void shaOk;
  const split = `By script (usable k/n; flash-low / ${Object.keys(armMaps).map((a) => LABEL[a]).join(' / ')}): ` + Object.entries(by).map(([g, v]) => `${g} ${[v['flash-low'], ...Object.keys(armMaps).map((a) => v[a])].join('/')} of ${v.n}`).join('; ') + `. Median CER: flash-low ${T.arms['flash-low'].median_cer}, ` + Object.keys(armMaps).map((a) => `${LABEL[a]} ${T.arms[a].median_cer}`).join(', ') + '.';
  printTask('Page read (CER vs typed reference, 57 pages)', T, split);
}

// ---- 2. translation: usable = the blind Opus judge accepts it (judge-tr.mjs, flash-low re-judged in the same stream);
// a page an arm failed to write counts as unusable ----
if (TASKS.includes('translation') && fs.existsSync(path.join(BASE, 'tr-judge', 'key.json'))) {
  const set = J(path.join(BASE, 'run1380', 'tr-set.json'));
  const key = J(path.join(BASE, 'tr-judge', 'key.json'));
  const v = new Map(readJsonl(path.join(BASE, 'tr-judge', 'verdicts.jsonl')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
  const mapOf = (arm) => new Map(set.map((s) => { const k = key.find((k) => k.kind === 'item' && k.arm === arm && k.page_id === s.page_id); return [s.page_id, k ? v.get(k.id)?.accept === true : false]; }));
  const unjudged = key.filter((k) => !v.has(k.id)).length;
  const flash = mapOf('flash-low');
  const armMaps = Object.fromEntries(ARMS.filter((a) => key.some((k) => k.arm === a)).map((a) => [a, mapOf(a)]));
  // flash-low's stored #1380 verdicts on the same pages (the judge drift check: same English, judged a day apart)
  const old = new Map(readJsonl(path.join(STORED, 'usable-items.jsonl')).filter((r) => r.task === 'translation' && r.engine === 'agy' && r.item).map((r) => [r.item, r.usable]));
  const drift = { n: 0, same: 0, old_k: 0, new_k: 0 };
  for (const [id, ok] of flash) if (old.has(id)) { drift.n++; if (old.get(id) === ok) drift.same++; if (old.get(id)) drift.old_k++; if (ok) drift.new_k++; }
  // Invented text (page-error-taxonomy T7 fluent-over-garble, T10 invented scholarship, O1 confabulation) that the judge
  // marked as misleading a reader or wrong text, not cosmetic: pages with one, and defects.
  const INVENT = new Set(['T7', 'T10', 'O1']);
  const trExtra = (arm) => { const vs = key.filter((k) => k.kind === 'item' && k.arm === arm).map((k) => v.get(k.id)).filter(Boolean); const inv = vs.map((x) => (x.defects || []).filter((d) => INVENT.has(d.class) && d.severity !== 'cosmetic'));
    return { written: vs.length, mean_fidelity: +(sum(vs.map((x) => x.fidelity)) / vs.length).toFixed(2), invent_pages: inv.filter((d) => d.length).length, invent_defects: sum(inv.map((d) => d.length)), invent_by_class: Object.fromEntries([...INVENT].map((c) => [c, sum(inv.map((d) => d.filter((x) => x.class === c).length))])) }; };
  const T = taskRows('translation', set.length, flash, armMaps, { itemsCalled: () => set.length, flashReqPerItem: 1,
    armExtra: (arm) => trExtra(arm), flashExtra: trExtra('flash-low') });
  const langs = [...new Set(set.map((s) => s.language))].sort();
  T.by_language = Object.fromEntries(langs.map((l) => { const ids = set.filter((s) => s.language === l).map((s) => s.page_id); return [l, { n: ids.length, 'flash-low': ids.filter((i) => flash.get(i)).length, ...Object.fromEntries(Object.keys(armMaps).map((a) => [a, ids.filter((i) => armMaps[a].get(i)).length])) }]; }));
  const wp = key.filter((k) => k.kind === 'wrong_page' && v.has(k.id)), rp = key.filter((k) => k.kind === 'repeat' && v.has(k.id) && v.has(k.repeat_of));
  T.controls = { wrong_page: { n: wp.length, caught: wp.filter((k) => v.get(k.id).accept === false).length }, repeats: { n: rp.length, same: rp.filter((k) => v.get(k.id).accept === v.get(k.repeat_of).accept).length }, unjudged, flash_rejudge_vs_1380: drift };
  const inv = `Invented text judged misleading or wrong (T7/T10/O1; pages with one, defects; mean fidelity 1-5): ${['flash-low', ...Object.keys(armMaps)].map((a) => `${LABEL[a]} ${T.arms[a].invent_pages} pages, ${T.arms[a].invent_defects} (${Object.values(T.arms[a].invent_by_class).join('/')}), fidelity ${T.arms[a].mean_fidelity}`).join('; ')}.\n`;
  const split = inv + `By language (usable k/n; flash-low / ${Object.keys(armMaps).map((a) => LABEL[a]).join(' / ')}): ` + Object.entries(T.by_language).map(([l, x]) => `${l} ${[x['flash-low'], ...Object.keys(armMaps).map((a) => x[a])].join('/')} of ${x.n}`).join('; ') + `.\nControls: wrong-page caught ${T.controls.wrong_page.caught}/${T.controls.wrong_page.n}; repeats agree ${T.controls.repeats.same}/${T.controls.repeats.n}; unjudged ${unjudged}. flash-low re-judged today vs its #1380 verdicts: ${drift.same}/${drift.n} same (accepted ${drift.old_k} then, ${drift.new_k} now).`;
  printTask(`Translation (blind Opus judge, ${set.length} pages)`, T, split);
}

// ---- 3. picture record: usable = #1380's rule (capacity-1380/capacity.mjs): a meaning given passes the quote check and
// the blind judge finds it supported, about this picture, nothing invented; a null meaning the judge calls right; a
// record not written is unusable. All five arms judged in ONE stream (run.mjs judge-multi) under neutral codes. ----
const PJ = path.join(BASE, 'pic-judge');
if (TASKS.includes('picture') && fs.existsSync(path.join(PJ, 'judge-key-multi.json'))) {
  const codes = J(path.join(PJ, 'arms.json')); // { code: arm }
  const key = J(path.join(PJ, 'judge-key-multi.json'));
  const v = new Map(readJsonl(path.join(PJ, 'verdicts-opus-multi.jsonl')).filter((r) => r.out).map((r) => [r.id, r.out]));
  const check = readJsonl(path.join(PJ, 'check.jsonl'));
  const sample = readJsonl(path.join(PJ, 'sample.jsonl')).map((s) => s.id);
  const armOf = (code) => codes[code];
  const invented = {};
  const mapOf = (code) => {
    const recs = new Map(readJsonl(path.join(PJ, `records-${code}.jsonl`)).map((r) => [r.id, r]));
    return new Map(sample.map((pid) => {
      const k = key.find((k) => k.kind === 'item' && k.arm === code && k.picture === pid); const x = k && v.get(k.id);
      if (!x) return [pid, false];
      const rec = recs.get(pid), ch = check.find((c) => c.arm === code && c.id === pid);
      if ((x.invented || []).length) (invented[armOf(code)] ??= []).push({ picture: pid, invented: x.invented });
      const quotesOk = !ch || ch.failed === 0;
      return [pid, rec?.out?.meaning ? quotesOk && x.supported === 'yes' && x.about_this_picture === 'yes' && !(x.invented || []).length : x.null_ok === true];
    }));
  };
  const flashCode = Object.keys(codes).find((c) => codes[c] === 'flash-low');
  const flash = mapOf(flashCode);
  const armMaps = Object.fromEntries(Object.keys(codes).filter((c) => c !== flashCode).map((c) => [codes[c], mapOf(c)]));
  const old = new Map(readJsonl(path.join(STORED, 'usable-items.jsonl')).filter((r) => r.task === 'picture' && r.engine === 'agy' && r.item).map((r) => [r.item, r.usable]));
  const drift = { n: 0, same: 0, old_k: 0, new_k: 0 };
  for (const [id, ok] of flash) if (old.has(id)) { drift.n++; if (old.get(id) === ok) drift.same++; if (old.get(id)) drift.old_k++; if (ok) drift.new_k++; }
  const recCount = (arm) => readJsonl(path.join(BASE, 'arms', arm, 'pic', 'records-c-agy.jsonl')).length;
  const T = taskRows('picture', sample.length, flash, armMaps, { itemsCalled: (arm) => recCount(arm), flashReqPerItem: 1,
    armExtra: (arm) => { const code = Object.keys(codes).find((c) => codes[c] === arm); const rs = check.filter((c) => c.arm === code && !c.control); return { written: rs.length, with_meaning: rs.filter((x) => x.meaning).length, quotes: sum(rs.map((x) => x.quotes)), quotes_failed: sum(rs.map((x) => x.failed)), invented: (invented[arm] ?? []).length }; },
    flashExtra: { invented: 0 } });
  T.arms['flash-low'].invented = (invented['flash-low'] ?? []).length;
  const c = { wrong_context: { n: 0, caught: 0 }, repeats: { n: 0, same: 0 } };
  for (const k of key) {
    const x = v.get(k.id); if (!x) continue;
    if (k.kind === 'wrong_context') { c.wrong_context.n++; if (x.about_this_picture !== 'yes' || x.supported !== 'yes') c.wrong_context.caught++; }
    if (k.kind === 'repeat') { const o = key.find((y) => y.kind === 'item' && y.picture === k.picture && y.arm === k.arm); const y = o && v.get(o.id); if (y) { c.repeats.n++; if (y.supported === x.supported && y.about_this_picture === x.about_this_picture) c.repeats.same++; } }
  }
  T.controls = { ...c, unjudged: key.filter((k) => !v.has(k.id)).length, flash_rejudge_vs_1380: drift };
  T.invented = invented;
  const split = `Invented (judge's \`invented\` non-empty), per arm: ${['flash-low', ...Object.keys(armMaps)].map((a) => `${LABEL[a]} ${(invented[a] ?? []).length}`).join(', ')}.\nControls: wrong-context caught ${c.wrong_context.caught}/${c.wrong_context.n}; repeats agree ${c.repeats.same}/${c.repeats.n}; unjudged ${T.controls.unjudged}. flash-low re-judged today vs its #1380 verdicts: ${drift.same}/${drift.n} same (usable ${drift.old_k} then, ${drift.new_k} now).`;
  printTask(`Picture record (blind Opus judge, ${sample.length} pictures)`, T, split);
}

// ---- the meter check (remeter.sh): a fixed 20-item batch per model and task on one named pool, HOME set ----
const RM = path.join(BASE, 'remeter');
if (fs.existsSync(path.join(RM, 'stages.jsonl'))) {
  const rb = blocks(RM);
  summary.remeter = {};
  const rows = [];
  for (const [k, b] of Object.entries(rb)) {
    const [stage, arm] = k.split('|');
    const dir = path.join(RM, arm, stage);
    const calls = stage === 'ocr' ? fs.readdirSync(dir).filter((f) => f.endsWith('.meta.json')).length : readJsonl(path.join(dir, 'calls.jsonl')).length;
    const ok = stage === 'ocr' ? fs.readdirSync(dir).filter((f) => f.endsWith('.meta.json')).filter((f) => J(path.join(dir, f))?.exit === 0).length : readJsonl(path.join(dir, 'calls.jsonl')).filter((c) => !c.cls).length;
    const chain = meter[`${stage}|${arm}`];
    const chainPer = chain ? chain.weekly / (stage === 'ocr' ? 57 : 70) : null;
    summary.remeter[k] = { ...b, calls, ok, share_per_call: calls ? b.weekly / calls : null, chain_share_per_item: chainPer, discarded: 'production lanes resumed on milo during the block (~11:40-11:55Z); remeter stopped 12:00Z, then dropped on Derek 13:29Z note (hydrogen-pf-1514 measures production cost per call)' };
    rows.push(`| ${LABEL[arm]} | ${stage === 'ocr' ? 'page read' : 'translation'} | ${ok}/${calls} | ${sci(calls ? b.weekly / calls : null)} | ${sci(chainPer)} | ${b.settled_after ? 'yes' : 'no'} |`);
  }
  table.push('\n### Meter check — DISCARDED (production lanes resumed on milo during the block; not a cost figure)\n', '| arm | task | calls ok | share of a week per call | writers chain (pool root) per item | settled |', '|---|---|---|---|---|---|', ...rows);
}

fs.writeFileSync(path.join(RES, 'tokens.jsonl'), tokenRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
fs.writeFileSync(path.join(RES, 'scores.json'), JSON.stringify({ ...summary, meter_blocks: meter }, null, 1));
fs.writeFileSync(path.join(RES, 'table.md'), table.join('\n') + '\n');
console.log(table.join('\n'));
