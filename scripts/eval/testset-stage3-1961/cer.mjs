#!/usr/bin/env node
// PRIOR ART: scripts/eval/capacity-1380/score-ocr.mjs (prep/cerOf = benchmark-score.mjs normalisation; usable = CER <= floor, an empty or
// failed read counts as CER 1). Imported, not copied. Reads DIR/reads/<arm>/ and the set file; writes DIR/cer.jsonl. No model call.
//   node scripts/eval/testset-stage3-1961/cer.mjs --dir=DIR --set=gateA-set.json
import fs from 'node:fs';
import path from 'node:path';
import { cerOf, FLOOR } from '../capacity-1380/score-ocr.mjs';
import { ROOT } from './lib.mjs';
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const DIR = path.resolve(arg('dir'));
const set = JSON.parse(fs.readFileSync(path.join(DIR, arg('set') || 'gateA-set.json'), 'utf8')).filter((r) => r.ref);
const J = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const rows = [];
for (const it of set) {
  const ref = fs.readFileSync(path.join(ROOT, it.ref), 'utf8');
  for (const arm of ['lite', 'haiku', 'sonnet']) {
    const d = path.join(DIR, 'reads', arm);
    const m = J(path.join(d, `${it.page_id}.meta.json`)); if (!m) continue;
    const txt = fs.existsSync(path.join(d, `${it.page_id}.txt`)) ? fs.readFileSync(path.join(d, `${it.page_id}.txt`), 'utf8') : '';
    const read = Boolean(m.exit === 0 && txt.trim() && !m.chatter);
    const cer = read ? cerOf(txt, ref, it.language) : 1;
    const floor = FLOOR[it.kind];
    rows.push({ row: it.row, page_id: it.page_id, frame_cell: it.frame_cell, language: it.language, kind: it.kind, arm, model: m.model ?? null, model_requested: m.model_requested ?? null, prompt_sent_hash: m.prompt_sent_hash ?? null,
      read_at: m.finished_at ?? null, read, cer: cer == null ? null : +cer.toFixed(4), floor, usable: cer != null && cer <= floor, image_sha_ok: m.image_sha256 && it.image_sha256 ? m.image_sha256 === it.image_sha256 : null, ref_chars: ref.length, read_chars: txt.length,
      usd: m.call_usage?.list_cost_usd ?? null, error: m.error_class ?? m.chatter ?? null });
  }
}
fs.writeFileSync(path.join(DIR, 'cer.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
for (const arm of ['lite', 'haiku', 'sonnet']) { const rs = rows.filter((r) => r.arm === arm); console.log(arm, `n ${rs.length} read ${rs.filter((r) => r.read).length} usable ${rs.filter((r) => r.usable).length} cer`, rs.map((r) => r.cer).join(' '), 'models', [...new Set(rs.map((r) => r.model))].join(','), 'usd', rs.reduce((t, r) => t + (r.usd || 0), 0).toFixed(4)); }
