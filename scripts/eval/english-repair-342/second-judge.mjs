#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/judge.mjs (judgePrompt + TAXONOMY: the Opus judge of the 2026-11-14 test, one
// text a call; reused here for the defect classes and severity words, so the two judges count the same thing) and its
// header's pairwise agy judge (judges translations from the OCR text alone, with no image: does not fit, the image is the
// authority here). scripts/eval/english-repair-342/repair.mjs (the agy gated call this copies). None judges A against D
// pairwise, in both orders, against the image.
/**
 * Step 2 of #342's 2026-11-15 plan: a SECOND-FAMILY judge (Gemini through agy) on 40 of the 200 pages of the
 * 2026-11-14 English repair test, stored English (A) against blind review (D), PAIRWISE in both orders, with the same
 * page image and transcription the Opus judge saw. Reports agreement with Opus on better / same / worse for D.
 * Writes nothing to the database; spends agy calls only (2 a page).
 *
 *   AGY_HOME=/root/.agy-milo node scripts/eval/english-repair-342/second-judge.mjs draw  --img=DIR
 *   AGY_HOME=/root/.agy-milo node scripts/eval/english-repair-342/second-judge.mjs judge --img=DIR [--limit=N]
 *   node scripts/eval/english-repair-342/second-judge.mjs score
 *
 * draw: 40 pages, seeded (10 en_only, 10 both, 20 clean), among pages where Opus judged both A and D; fetches each
 *       page's archived image from the library API into --img (the packet's image_file paths live on another box).
 * judge: one call per (page, order); order 'AD' shows A as Text 1, 'DA' shows D as Text 1. Stops on a quota reply.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { gatedImageRead, agyUsage } from '../../lib/agy-cli.mjs';
import { agyBlocked } from '../../lib/model-limits.mjs';
import { TAXONOMY } from '../route-judge-6740/judge.mjs';
import { getPageSource } from '../../lib/page-image-url.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const RES = path.join(ROOT, 'scripts/eval/route-judge-6740/results/english-repair-342');
const OUT = path.join(RES, 'second-judge');
const MODEL = 'gemini-3.8-flash-low';
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const SEV = new Set(['misleads', 'wrong_text']);
const h = (s) => createHash('sha256').update(s).digest('hex');
const gz = (f) => zlib.gunzipSync(fs.readFileSync(path.join(RES, f))).toString('utf8');

function load() {
  const key = JSON.parse(fs.readFileSync(path.join(RES, 'key.json'), 'utf8')).filter((k) => k.kind === 'item');
  const items = new Map(JSON.parse(gz('packet.json.gz')).items.map((i) => [i.id, i]));
  const verd = new Map();
  for (const l of gz('verdicts-opus.jsonl.gz').split('\n').filter(Boolean)) {
    const r = JSON.parse(l); if (r.verdict && Array.isArray(r.verdict.defects)) verd.set(r.id, r.verdict);
  }
  const pages = new Map();
  for (const k of key) {
    if (!['stored', 'blind'].includes(k.route)) continue;
    const it = items.get(k.id), v = verd.get(k.id); if (!it || !v) continue;
    const p = pages.get(k.page_id) ?? { page_id: k.page_id, book_id: k.book_id, cell: k.cell };
    p[k.route === 'stored' ? 'A' : 'D'] = { text: it.text, serious: v.defects.filter((d) => SEV.has(d.severity)).length, fidelity: v.fidelity };
    p.lang = it.lang; p.source = it.source; pages.set(k.page_id, p);
  }
  return [...pages.values()].filter((p) => p.A && p.D);
}

export function pairPrompt(p, order) {
  const [t1, t2] = order === 'AD' ? [p.A.text, p.D.text] : [p.D.text, p.A.text];
  return `You are checking two candidate English translations of one page of a historical ${p.lang} book, for a library that publishes one of them beside the original. The transcription below may contain recognition errors; the page image is the authority for what the page says. Read the page yourself.

TRANSCRIPTION (${p.lang}):
"""
${p.source}
"""

TEXT 1:
"""
${t1}
"""

TEXT 2:
"""
${t2}
"""

For EACH text, list every serious defect: a span where a reader would understand something not quite on the page ("misleads") or where the text says something the page does not: invented, dropped, duplicated, another page, untranslated, a wrong word that changes the sense ("wrong_text"). Style, word choice that keeps the sense, and markup do not count. Tag each with ONE class code from this list (E2 only if nothing fits):
${TAXONOMY}

Then say which text serves a reader better as this page's translation (the page's statements, negations, names and numbers; style aside): "1", "2", or "same" if neither is better.

Tags such as <page-type>, <header>, <note>, <meta>, <margin> are the library's markup; judge them only where they misplace or drop the page's content.

Answer with one JSON object only: {"text1": {"defects": [{"class": "O6", "quote": "short verbatim span", "severity": "misleads", "what": "a few words"}], "fidelity": 1-5}, "text2": {"defects": [...], "fidelity": 1-5}, "better": "1" | "2" | "same", "why": "one line"}`;
}

function parse(t) {
  const s = String(t || ''); const i = s.indexOf('{'), j = s.lastIndexOf('}');
  if (i < 0 || j < i) return null;
  try { const v = JSON.parse(s.slice(i, j + 1)); return v.text1 && v.text2 && ['1', '2', 'same'].includes(String(v.better)) ? v : null; } catch { return null; }
}

async function draw() {
  const img = arg('img'); if (!img) throw new Error('--img=DIR');
  fs.mkdirSync(img, { recursive: true }); fs.mkdirSync(OUT, { recursive: true });
  const pages = load();
  const pick = (cell, n) => pages.filter((p) => p.cell === cell).sort((a, b) => h(`sj342:${a.page_id}`).localeCompare(h(`sj342:${b.page_id}`))).slice(0, n);
  const set = [...pick('en_only', 10), ...pick('both', 10), ...pick('clean', 20)];
  const key = fs.readFileSync('/root/.sl-internal-key', 'utf8').trim();
  for (const p of set) {
    const f = path.join(img, `${p.page_id}.jpg`);
    if (fs.existsSync(f)) continue;
    const r = await fetch(`https://sourcelibrary.org/api/pages/${p.page_id}`, { headers: { Authorization: `Bearer ${key}` } });
    const d = await r.json(); const u = getPageSource(d);  // split-aware (a split page's archived_photo is the whole spread); the 40 drawn 2026-11-29 resolve the same either way
    const im = await fetch(u); if (!im.ok) throw new Error(`${p.page_id}: image HTTP ${im.status}`);
    fs.writeFileSync(f, Buffer.from(await im.arrayBuffer()));
  }
  fs.writeFileSync(path.join(OUT, 'set.json'), JSON.stringify(set.map((p) => ({ page_id: p.page_id, book_id: p.book_id, cell: p.cell, lang: p.lang })), null, 1));
  console.log(`drew ${set.length} pages: ${JSON.stringify(set.reduce((a, p) => ({ ...a, [p.cell]: (a[p.cell] ?? 0) + 1 }), {}))}`);
}

async function judge() {
  const img = arg('img'); const limit = Number(arg('limit', 1e9));
  const byId = new Map(load().map((p) => [p.page_id, p]));
  const set = JSON.parse(fs.readFileSync(path.join(OUT, 'set.json'), 'utf8'));
  const file = path.join(OUT, 'verdicts-gemini.jsonl');
  const done = new Set(fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(JSON.parse).filter((r) => r.verdict).map((r) => `${r.page_id}:${r.order}`) : []);
  const todo = set.flatMap((s) => ['AD', 'DA'].map((o) => [s, o])).filter(([s, o]) => !done.has(`${s.page_id}:${o}`)).slice(0, limit);
  console.log(`${todo.length} calls to make (AGY_HOME=${process.env.AGY_HOME || 'default'})`);
  let i = 0, stop = null;
  const one = async ([s, order]) => {
    const b = agyBlocked(MODEL); if (b) { stop = b; return; }
    const p = byId.get(s.page_id); const t0 = Date.now();
    const res = await gatedImageRead(pairPrompt(p, order), fs.readFileSync(path.join(img, `${s.page_id}.jpg`)), { model: MODEL, task: 'ocr', attempts: 2, tmp: process.env.TMPDIR });
    if (res.cls === 'quota') { stop = { reason: 'quota reply', text: String(res.text).slice(0, 200) }; return; }
    const v = parse(res.text);
    fs.appendFileSync(file, JSON.stringify({ page_id: s.page_id, cell: s.cell, order, model: MODEL, verdict: v, raw: v ? undefined : String(res.text).slice(0, 2000), cls: res.cls ?? null, usage: agyUsage(res.usage), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
    console.log(`  ${s.page_id} ${order}: ${v ? `better=${v.better}` : `unparsed ${res.cls || ''}`} ${Math.round((Date.now() - t0) / 1000)}s`);
  };
  await Promise.all(Array.from({ length: Number(arg('concurrency', 2)) }, async () => { while (!stop && i < todo.length) await one(todo[i++]); }));
  if (stop) { console.log(`STOPPED: ${JSON.stringify(stop)}`); process.exit(3); }
}

function score() {
  const byId = new Map(load().map((p) => [p.page_id, p]));
  const rows = fs.readFileSync(path.join(OUT, 'verdicts-gemini.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse).filter((r) => r.verdict);
  const cmp = (d, a) => (d < a ? 'better' : d > a ? 'worse' : 'same');
  const per = new Map();
  for (const r of rows) {
    const v = r.verdict, ser = (t) => (t.defects || []).filter((d) => SEV.has(d.severity)).length;
    const [nA, nD] = r.order === 'AD' ? [ser(v.text1), ser(v.text2)] : [ser(v.text2), ser(v.text1)];
    const pref = v.better === 'same' ? 'same' : ((v.better === '2') === (r.order === 'AD') ? 'better' : 'worse');
    const e = per.get(r.page_id) ?? { page_id: r.page_id, cell: r.cell }; e[r.order] = { nA, nD, count: cmp(nD, nA), pref }; per.set(r.page_id, e);
  }
  const both = [...per.values()].filter((e) => e.AD && e.DA);
  const opus = (e) => { const p = byId.get(e.page_id); return cmp(p.D.serious, p.A.serious); };
  // Gemini's call for a page: the two orders' serious counts summed (a page judged twice); its stated preference
  // counts only where the two orders agree, else 'same' (an order-dependent preference is no preference).
  const gCount = (e) => cmp(e.AD.nD + e.DA.nD, e.AD.nA + e.DA.nA);
  const gPref = (e) => (e.AD.pref === e.DA.pref ? e.AD.pref : 'same');
  const tab = (f, g, sub) => {
    const L = ['better', 'same', 'worse'], m = Object.fromEntries(L.map((a) => [a, Object.fromEntries(L.map((b) => [b, 0]))]));
    for (const e of sub) m[f(e)][g(e)]++;
    const agree = L.reduce((s, x) => s + m[x][x], 0);
    const opposite = m.better.worse + m.worse.better;
    return { n: sub.length, agree, agree_pct: Math.round(100 * agree / sub.length), opposite, matrix_rows_opus_cols_gemini: m };
  };
  const groups = { all: both, flagged: both.filter((e) => e.cell !== 'clean'), clean: both.filter((e) => e.cell === 'clean') };
  const out = { generated_by: 'scripts/eval/english-repair-342/second-judge.mjs', model: MODEL, pages: both.length, calls: rows.length, results: {} };
  for (const [g, sub] of Object.entries(groups)) {
    out.results[g] = {
      opus_vs_gemini_count: tab(opus, gCount, sub),
      opus_vs_gemini_preference: tab(opus, gPref, sub),
      gemini_order_consistency: { pref_same_both_orders: sub.filter((e) => e.AD.pref === e.DA.pref).length, count_same_both_orders: sub.filter((e) => e.AD.count === e.DA.count).length, n: sub.length },
      gemini_D_by_count: Object.fromEntries(['better', 'same', 'worse'].map((x) => [x, sub.filter((e) => gCount(e) === x).length])),
      opus_D: Object.fromEntries(['better', 'same', 'worse'].map((x) => [x, sub.filter((e) => opus(e) === x).length])),
      gemini_serious_A: sub.reduce((s, e) => s + e.AD.nA + e.DA.nA, 0) / 2, gemini_serious_D: sub.reduce((s, e) => s + e.AD.nD + e.DA.nD, 0) / 2,
      opus_serious_A: sub.reduce((s, e) => s + byId.get(e.page_id).A.serious, 0), opus_serious_D: sub.reduce((s, e) => s + byId.get(e.page_id).D.serious, 0),
    };
  }
  out.pages_detail = both.map((e) => ({ ...e, opus: opus(e), opus_A: byId.get(e.page_id).A.serious, opus_D: byId.get(e.page_id).D.serious, gemini_count: gCount(e), gemini_pref: gPref(e) }));
  fs.writeFileSync(path.join(OUT, 'score.json'), JSON.stringify(out, null, 1));
  for (const [g, r] of Object.entries(out.results)) console.log(g, JSON.stringify({ count: r.opus_vs_gemini_count, pref: r.opus_vs_gemini_preference, order: r.gemini_order_consistency, gD: r.gemini_D_by_count, oD: r.opus_D, gA: r.gemini_serious_A, gDs: r.gemini_serious_D, oA: r.opus_serious_A, oDs: r.opus_serious_D }));
}

const cmd = process.argv[2];
if (import.meta.url === `file://${process.argv[1]}`) {
  if (cmd === 'draw') await draw(); else if (cmd === 'judge') await judge(); else if (cmd === 'score') score();
  else { console.log('usage: draw|judge|score'); process.exit(2); }
}
