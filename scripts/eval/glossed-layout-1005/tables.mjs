#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/paired-arm.mjs score — accept/wrong_text k/n, controls, noise floor and the
// simple-ratio defect rates come from it unchanged; it does not report this test's glossed-leaf fields (main text
// all/part/none, commentary, zones, invented and wrong-number counts) or the per-arm list-price cost, which is all this adds.
/**
 * Per-arm table for the glossed-leaf test (#1005), from the judge's files.
 *   node scripts/eval/glossed-layout-1005/tables.mjs --judge=DIR --reads=READS_DIR > table.json
 * DIR: key.json, packet.json, verdicts-opus.jsonl. READS_DIR: {B,C,D,E}/<page_id>.meta.json (+ D,E calls.jsonl).
 * Severity weighting: (misleads + 3 x wrong_text) per 1,000 words of the arm's text (rules.json wrong_text_weight 3).
 * Cost: list-price equivalent per page. Opus = claude-ocr.mjs list_cost_usd; agy = usage x gemini-3.8-flash list
 * (scripts/lib/model-pricing.mjs; cache reads at the input rate, an upper bound); A (stored) = 0, already paid.
 */
import fs from 'node:fs';
import path from 'node:path';
import { MODEL_PRICING } from '../../lib/model-pricing.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const J = arg('judge'), R = arg('reads');
const key = JSON.parse(fs.readFileSync(path.join(J, 'key.json'), 'utf8'));
const packet = JSON.parse(fs.readFileSync(path.join(J, 'packet.json'), 'utf8')).items;
const text = Object.fromEntries(packet.map((p) => [p.id, p.text]));
const verdicts = fs.readFileSync(path.join(J, 'verdicts-opus.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const vById = {};
for (const v of verdicts) if (v.verdict) vById[v.id] = v.verdict; // last wins
const words = (t) => String(t || '').split(/\s+/).filter(Boolean).length;
const price = MODEL_PRICING['gemini-3.8-flash'];

function agyUsd(meta) {
  let usd = 0;
  for (const u of meta.usage || []) usd += ((u.input || 0) + (u.cache_read || 0)) / 1e6 * price.input + ((u.output || 0) + (u.thinking || 0)) / 1e6 * price.output;
  return usd;
}
const opusCost = {};
for (const arm of ['D', 'E']) {
  const f = path.join(R, arm, 'calls.jsonl');
  if (!fs.existsSync(f)) continue;
  for (const l of fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)) {
    const c = JSON.parse(l);
    opusCost[`${arm}:${c.call_id}`] = c.usage?.list_cost_usd ?? 0;
  }
}
function costFor(arm, pageId) {
  if (arm === 'A') return 0;
  const mf = path.join(R, arm, `${pageId}.meta.json`);
  if (!fs.existsSync(mf)) return null;
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  if (arm === 'B' || arm === 'C') return agyUsd(m);
  return opusCost[`${arm}:${m.call_id}`] ?? null;
}

const arms = {};
const perLeaf = [];
const controls = [], repeats = [];
for (const k of key) {
  const v = vById[k.judged_as || k.id];
  if (k.kind === 'wrong_page') { controls.push({ route: k.route, accept: v?.accept ?? null, fidelity: v?.fidelity ?? null }); continue; }
  if (k.kind === 'repeat') { repeats.push({ id: k.id, of: k.repeat_of, route: k.route, page_id: k.page_id }); continue; }
  if (k.kind !== 'item') continue;
  const a = (arms[k.route] ||= { n: 0, judged: 0, accept: 0, main: { all: 0, part: 0, none: 0 }, comm: { all: 0, part: 0, none: 0 }, zones_ok: 0, zones_n: 0, invented: 0, invented_pages: 0, numbers: 0, number_pages: 0, misleads: 0, wrong_text: 0, words: 0, usd: 0, usd_n: 0, fid: 0 });
  a.n++;
  const usd = costFor(k.route, k.page_id);
  if (usd != null) { a.usd += usd; a.usd_n++; }
  if (!v) { perLeaf.push({ page_id: k.page_id, book_id: k.book_id, route: k.route, judged: false }); continue; }
  a.judged++;
  const w = words(text[k.id]);
  const mis = (v.defects || []).filter((d) => d.severity === 'misleads').length;
  const wt = (v.defects || []).filter((d) => d.severity === 'wrong_text').length;
  a.accept += v.accept ? 1 : 0; a.fid += v.fidelity || 0;
  a.main[v.main_text] = (a.main[v.main_text] || 0) + 1;
  a.comm[v.commentary] = (a.comm[v.commentary] || 0) + 1;
  if (k.route === 'C' || k.route === 'E') { a.zones_n++; if (v.zones_separate) a.zones_ok++; }
  a.invented += v.invented_count || 0; if (v.invented_count) a.invented_pages++;
  a.numbers += v.wrong_numbers_count || 0; if (v.wrong_numbers_count) a.number_pages++;
  a.misleads += mis; a.wrong_text += wt; a.words += w;
  perLeaf.push({ page_id: k.page_id, book_id: k.book_id, route: k.route, judged: true, accept: v.accept, fidelity: v.fidelity, main: v.main_text, comm: v.commentary, zones: v.zones_separate, invented: v.invented_count, numbers: v.wrong_numbers_count, misleads: mis, wrong_text: wt, words: w, usd });
}
for (const a of Object.values(arms)) {
  a.sev_per_1k = a.words ? +(((a.misleads + 3 * a.wrong_text) / a.words) * 1000).toFixed(2) : null;
  a.wrong_text_per_1k = a.words ? +((a.wrong_text / a.words) * 1000).toFixed(2) : null;
  a.mean_fidelity = a.judged ? +(a.fid / a.judged).toFixed(2) : null;
  a.usd_per_page = a.usd_n ? +(a.usd / a.usd_n).toFixed(4) : null;
  a.words_per_page = a.judged ? Math.round(a.words / a.judged) : null;
  delete a.fid; a.usd = +a.usd.toFixed(3);
}
// noise floor: repeat verdict vs its original
const noise = repeats.map((r) => {
  const orig = key.find((k) => k.id === r.of);
  const v1 = orig && vById[orig.judged_as || orig.id], v2 = vById[r.id];
  return { route: r.route, page_id: r.page_id, accept: [v1?.accept, v2?.accept], main: [v1?.main_text, v2?.main_text], invented: [v1?.invented_count, v2?.invented_count], numbers: [v1?.wrong_numbers_count, v2?.wrong_numbers_count] };
});
console.log(JSON.stringify({ arms, controls, noise, perLeaf }, null, 1));
