#!/usr/bin/env node
// PRIOR ART: scripts/eval/capacity-1380/capacity.mjs writes usable-items.jsonl (per-item verdict, no text); same idea, one file per engine.
// Writes scripts/eval/dataset/test-set-264/scores/<served model id>.jsonl: one row per (frame row, step) with CER where there is a reference
// and the judge's verdict and defect counts where it was judged, plus the ids that answered. No page text, no reference text, no page id.
//   node scripts/eval/testset-stage3-1961/build-scores.mjs --dir=$JOB_SCRATCH --judge=judge-B,judge-L-... [--cer=cer.jsonl]
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadFrame } from './lib.mjs';
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const DIR = path.resolve(arg('dir'));
const OUTD = path.join(ROOT, 'scripts/eval/dataset/test-set-264/scores');
const J = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const jl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const ARMS = { lite: 'gemini-3.1-flash-lite', haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5' };
const { rows } = loadFrame();
const byPage = new Map(rows.map((r) => [r.page_id, r]));
const out = {};   // arm -> Map(row -> record)
const rec = (arm, r) => { const m = (out[arm] ??= new Map()); if (!m.has(r.row)) m.set(r.row, { row: r.row, frame_cell: r.frame_cell, router_cell: r.router_cell, language: r.language, kind: r.kind, engine: ARMS[arm], steps: [] }); return m.get(r.row); };
const meta = (arm, page) => J(path.join(DIR, 'reads', arm, `${page}.meta.json`));
const ids = (arm, page) => { const m = meta(arm, page); return m ? { model_served: m.model ?? null, model_requested: m.model_requested ?? null, prompt_sent_hash: m.prompt_sent_hash ?? null, read_at: m.finished_at ?? null, read_ok: m.exit === 0 && !m.chatter, read_error: m.error_class ?? m.chatter ?? null, read_list_usd: m.call_usage?.list_cost_usd ?? null, image_matches_frame: m.image_sha256 && byPage.get(page)?.image_sha256 ? m.image_sha256 === byPage.get(page).image_sha256 : null } : null; };
// gate A: CER
for (const c of jl(path.join(DIR, arg('cer') || 'cer.jsonl'))) {
  const r = byPage.get(c.page_id); if (!r) continue;
  const x = rec(c.arm, r); Object.assign(x, ids(c.arm, c.page_id) ?? {});
  x.cer = { value: c.cer, usable: c.usable, floor: c.floor, step: 'gateA' };
}
// judged: every judge dir
for (const jd of (arg('judge') || '').split(',').filter(Boolean)) {
  const d = path.join(DIR, jd);
  const key = J(path.join(d, 'key.json')) ?? [], verdicts = new Map(jl(path.join(d, 'verdicts-opus.jsonl')).filter((v) => v.verdict).map((v) => [v.id, v]));
  const skipped = J(path.join(d, 'packet-skipped.json')) ?? [];
  const step = jd === 'judge-B' ? 'gateB' : 'layer';
  for (const k of key.filter((k) => k.kind === 'item')) {
    const r = byPage.get(k.page_id), v = verdicts.get(k.judged_as); if (!r || !v) continue;
    const dd = v.verdict.defects ?? [], n = (s) => dd.filter((x) => x.severity === s).length;
    const x = rec(k.route, r); Object.assign(x, ids(k.route, k.page_id) ?? {});
    x.judged = { step, batch: jd, accept: v.verdict.accept, fidelity: v.verdict.fidelity, misleads: n('misleads'), wrong_text: n('wrong_text'), cosmetic: n('cosmetic'), defect_classes: dd.map((q) => q.class), usable: v.verdict.accept === true && n('wrong_text') === 0, judge_model: v.model ?? null, judge_via: v.via ?? null, judged_at: v.at ?? null, judge_list_usd: v.list_usd ?? null };
  }
  for (const s of skipped) { const r = byPage.get(s.page_id); if (!r || s.why === 'no image') continue; const x = rec(s.arm, r); Object.assign(x, ids(s.arm, s.page_id) ?? {}); x.judged ??= { step, batch: jd, accept: false, usable: false, not_judged: s.why }; }
}
fs.mkdirSync(OUTD, { recursive: true });
for (const [arm, m] of Object.entries(out)) {
  const recs = [...m.values()].sort((a, b) => a.row.localeCompare(b.row)).map((x) => { const { steps, ...rest } = x; return { ...rest, prompt_ref: 'Standard OCR v19.3', issue: 1961 }; });
  fs.writeFileSync(path.join(OUTD, `${ARMS[arm]}.jsonl`), recs.map((x) => JSON.stringify(x)).join('\n') + '\n');
  console.log(ARMS[arm], recs.length, 'rows;', recs.filter((x) => x.cer).length, 'with CER;', recs.filter((x) => x.judged).length, 'judged');
}
