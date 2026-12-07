#!/usr/bin/env node
// v3#1395: the best read per page, from the Opus judge's verdicts, staged for the normal writer (cli-translate.mjs
// apply). The brief's rule: usable (accept), nothing omitted or added (no wrong_text defect, no sure critical on the
// rubric), the fewest defects by the router's weights (wrong_text 3, misleads 1; cosmetic 0.1 to break ties), ties to
// Opus (the live reader); written only on a page without a human edit (the draw, and the door again) and only where the
// best read is judged at least as good as the stored English (stored not accepted, or fidelity >= and weighted
// defects <=). Planted controls and repeats are never candidates. The reads not chosen stay in R2 candidate-reads.
//
// PRIOR ART: scripts/batch/cli-translate.mjs apply (THE writer; this only copies the chosen reads, their metas and the
//   exact prompt files into one folder per arm, so apply checks each prompt hash and OCR hash as it always does);
//   scripts/eval/english-repair-342 (chose among arms by eye and wrote nothing).
//
//   node scripts/eval/pali-cell-1395/choose.mjs --out=RUN      -> RUN/choice.json, RUN/apply/<arm>/
import fs from 'node:fs';
import path from 'node:path';
import { isSureCritical } from '../../lib/severity-rubric.mjs';

const OUT = process.argv.find((a) => a.startsWith('--out='))?.slice(6);
const JD = path.join(OUT, 'judge');
const ORDER = ['opus', 'sonnet', 'agy']; // the tie order: Opus first
const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const key = JSON.parse(fs.readFileSync(path.join(JD, 'key.json'), 'utf8'));
const V = new Map(jsonl(path.join(JD, 'verdicts-opus.jsonl')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
export const weight = (v) => (v.defects ?? []).reduce((a, d) => a + ({ wrong_text: 3, misleads: 1 }[d.severity] ?? 0.1), 0);
// The judge writes the rubric's certainty as `sure`; isSureCritical reads the stored field name (severity_v2_sure).
const sureCritical = (d) => isSureCritical({ ...d, severity_v2_sure: d.severity_v2_sure === true || d.sure === true });
const clean = (v) => v.accept && !(v.defects ?? []).some((d) => d.severity === 'wrong_text' || sureCritical(d));

const pages = [...new Set(key.filter((k) => k.kind === 'item').map((k) => k.page_id))];
const choice = [];
for (const page of pages) {
  const ks = key.filter((k) => k.kind === 'item' && k.page_id === page);
  const cands = ORDER.map((arm) => ks.find((k) => k.route === arm)).filter((k) => k && V.has(k.id) && clean(V.get(k.id)));
  cands.sort((a, b) => weight(V.get(a.id)) - weight(V.get(b.id)) || V.get(b.id).fidelity - V.get(a.id).fidelity || ORDER.indexOf(a.route) - ORDER.indexOf(b.route));
  const best = cands[0];
  const st = ks.find((k) => k.route === 'stored');
  const sv = st && V.get(st.id);
  let write = false, why;
  if (!best) why = 'no arm read is usable with nothing omitted or added';
  else if (st && !sv) why = 'stored English not judged';
  else if (!sv) { write = true; why = 'no stored English'; }
  else if (!sv.accept) { write = true; why = 'stored English not accepted'; }
  else if (V.get(best.id).fidelity >= sv.fidelity && weight(V.get(best.id)) <= weight(sv)) { write = true; why = 'best read >= stored (fidelity and weighted defects)'; }
  else why = 'stored English judged better';
  choice.push({ page_id: page, book_id: ks[0].book_id, best: best?.route ?? null, best_weight: best ? weight(V.get(best.id)) : null, best_fidelity: best ? V.get(best.id).fidelity : null,
    stored: sv ? { accept: sv.accept, fidelity: sv.fidelity, weight: weight(sv) } : null, write, why });
}
fs.rmSync(path.join(OUT, 'apply'), { recursive: true, force: true });
for (const c of choice.filter((x) => x.write)) {
  const src = path.join(OUT, 'tr', c.best), dst = path.join(OUT, 'apply', c.best);
  fs.mkdirSync(path.join(dst, 'prompts'), { recursive: true });
  const meta = JSON.parse(fs.readFileSync(path.join(src, `${c.page_id}.meta.json`), 'utf8'));
  for (const f of [`${c.page_id}.meta.json`, `${c.page_id}.txt`, meta.prompt_sent_file].filter(Boolean)) fs.copyFileSync(path.join(src, f), path.join(dst, f));
}
fs.writeFileSync(path.join(OUT, 'choice.json'), JSON.stringify(choice, null, 1));
const tally = (f) => choice.reduce((m, c) => ({ ...m, [f(c)]: (m[f(c)] ?? 0) + 1 }), {});
console.log(JSON.stringify({ pages: choice.length, write: tally((c) => (c.write ? c.best : 'no')), why: tally((c) => c.why) }, null, 1));
