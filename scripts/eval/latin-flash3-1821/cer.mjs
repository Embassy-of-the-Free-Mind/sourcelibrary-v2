#!/usr/bin/env node
// PRIOR ART: scripts/eval/lib/metrics.mjs scoreAgainstReference (the house CER: Latin folds, markup cleaned, windowed
// error rate) — called as is; this file only feeds it analyse.py's rows and prints JSON.
//   node scripts/eval/latin-flash3-1821/cer.mjs IN.json   (rows {page_id, kind, ref, texts: {arm: text|null}})
import fs from 'node:fs';
import { scoreAgainstReference } from '../lib/metrics.mjs';

const rows = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const out = rows.map((r) => {
  const ref = fs.readFileSync(r.ref, 'utf8');
  const cer = {};
  for (const [arm, t] of Object.entries(r.texts)) {
    if (!t) { cer[arm] = null; continue; }
    const s = scoreAgainstReference(ref, t, 'latin');
    cer[arm] = s.windowedCer ?? s.cer;
  }
  return { page_id: r.page_id, book_id: r.book_id, kind: r.kind, cer };
});
process.stdout.write(JSON.stringify(out));
