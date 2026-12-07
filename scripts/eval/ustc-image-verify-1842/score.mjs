// PRIOR ART: $JOB_SCRATCH/imgcheck/score.py (#1804 third check: yes/no per call). Here the verdict is the stage's own
// rule (imageAllowsEdition) applied to every record of a row, so real and decoy are scored by the code that would ship.
//   node score.mjs <work> <set>   → prints the tables, writes <work>/<set>-scored.json
import fs from 'node:fs';
import { imageAllowsEdition, imageAllowsLoose } from '../../catalog-coverage/ustc-image-check.mjs';
import { wilson } from '../lib/agreement-stats.mjs';

const [, , WORK, SET] = process.argv;
const rows = fs.readFileSync(`${WORK}/${SET}-out.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const key = JSON.parse(fs.readFileSync(`${WORK}/${SET}-key.json`, 'utf8'));
const classOf = (imp) => (imp == null ? 'none' : /s\.\s*l\.|s\.\s*n\./i.test(imp) ? 'sl_sn' : !imp.includes('[') ? 'full' : /^\[[^[\]]*\]\.?$/.test(imp.trim()) ? 'whole_bracket' : 'partial');
const ci = (k, n) => { const [lo, hi] = wilson(k, n); return `${k}/${n} (${(100 * k / n).toFixed(0)}%, 95% CI ${(100 * lo).toFixed(0)}–${(100 * hi).toFixed(0)}%)`; };

const real = [], decoy = { plain: [], lookalike: [] }, perRow = [];
for (const r of rows) {
  const k = key[r.book_id]; if (!k) continue;
  const c = r.candidates.find((x) => x.sn === r.sn);
  const all = r.image_check_all ?? {};
  const ic = all[r.sn];
  const row = { book_id: r.book_id, sn: r.sn, imprint: c?.imprint, cls: classOf(c?.imprint), verified: imageAllowsEdition(ic), loose: imageAllowsLoose(ic), ic: ic && { place: ic.place, printer: ic.printer, year: ic.year, leaf: ic.leaf, place_text: ic.place_text, printer_text: ic.printer_text, year_text: ic.year_text, title: ic.title }, leaves_read: r.image_check?.leaves_read, title_text: r.image_check?.title_text };
  real.push(row); perRow.push(row);
  for (const [sn, kind] of Object.entries(k.records)) {
    if (kind === 'real' || !all[sn]) continue;
    decoy[kind].push({ book_id: r.book_id, sn: +sn, accepted: imageAllowsEdition(all[sn]), loose: imageAllowsLoose(all[sn]), ic: all[sn] });
  }
}
const out = { set: SET, n: real.length };
console.log(`== ${SET}: ${real.length} rows`);
console.log(`verified (printer agrees + place or year, nothing differs): ${ci(real.filter((x) => x.verified).length, real.length)}`);
console.log(`loose (place or printer agrees, nothing differs): ${ci(real.filter((x) => x.loose).length, real.length)}`);
const by = {};
for (const x of real) { by[x.cls] ??= { n: 0, v: 0, l: 0, differs: 0, nothing: 0 }; const b = by[x.cls]; b.n++; if (x.verified) b.v++; if (x.loose) b.l++; if (x.ic && [x.ic.place, x.ic.printer, x.ic.year].includes('differs')) b.differs++; if (!x.ic || (x.ic.place === 'not_printed' && x.ic.printer === 'not_printed')) b.nothing++; }
console.table(by);
for (const kind of ['plain', 'lookalike']) {
  const d = decoy[kind];
  console.log(`decoys ${kind}: refused ${ci(d.filter((x) => !x.accepted).length, d.length)}; loose rule refused ${d.filter((x) => !x.loose).length}/${d.length}`);
  for (const x of d.filter((x) => x.accepted)) console.log(`   accepted ${kind}: ${x.book_id} sn ${x.sn} ${x.ic.place}/${x.ic.printer}/${x.ic.year} "${x.ic.place_text}" "${x.ic.printer_text}" "${x.ic.year_text}"`);
}
out.by = by; out.rows = perRow; out.decoys = decoy;
fs.writeFileSync(`${WORK}/${SET}-scored.json`, JSON.stringify(out, null, 1));
