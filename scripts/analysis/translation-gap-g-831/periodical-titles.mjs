#!/usr/bin/env node
/**
 * #831 part 3: how many periodical TITLES sit behind the newspaper issues of each vernacular frame.
 * A frame (translation-share-sample.mjs, #7751 phase 11) is every work with a USTC edition; a newspaper issue is a work
 * all of whose editions are sn-less (one "work" per issue). This counts, per language, the frame, the issues, and the
 * distinct titles the issues collapse to under the #783 one-rule-per-title key (first four content words), plus a
 * coarser three-word key as a sensitivity check, and the largest titles.
 *
 * PRIOR ART: scripts/analysis/translation-share-two-instrument.mjs (#783, PR #807): its titleKey() is copied verbatim
 * so the grouping is the one that propagated the Gazette de Londres tag; it never counts titles over the whole frame.
 * scripts/analysis/translation-share-sample.mjs: the frame and the periodical_issue rule, copied.
 *
 * Usage: node periodical-titles.mjs <dir with work-graph-<lang>.jsonl> > periodical-titles.json
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const DIR = process.argv[2];
const titleKey = (t, n = 4) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z ]+/g, ' ')
  .split(/\s+/).filter((x) => x.length > 2 && !/^[ivxlcdm]+$/.test(x) && !['num', 'nro', 'anno'].includes(x)).slice(0, n).join(' ');
const out = {};
for (const L of ['german', 'french', 'italian', 'spanish', 'dutch']) {
  const f = path.join(DIR, `work-graph-${L}.jsonl`);
  if (!fs.existsSync(f)) { out[L] = { missing: f }; continue; }
  let frame = 0, issues = 0;
  const k4 = new Map(), k3 = new Map();
  for await (const line of readline.createInterface({ input: fs.createReadStream(f) })) {
    if (!line.trim()) continue;
    const w = JSON.parse(line);
    if (!(w.ustc_sns && w.ustc_sns.length >= 1)) continue;
    frame++;
    if (!w.ustc_sns.every((sn) => sn == null)) continue;
    issues++;
    const a = titleKey(w.title), b = titleKey(w.title, 3);
    const e = k4.get(a) || { n: 0, y0: 9999, y1: 0, ex: w.title }; e.n++; e.y0 = Math.min(e.y0, w.year_min || 9999); e.y1 = Math.max(e.y1, w.year_min || 0); k4.set(a, e);
    k3.set(b, (k3.get(b) || 0) + 1);
  }
  const top = [...k4].sort((x, y) => y[1].n - x[1].n);
  out[L] = { frame, issues, titles_k4: k4.size, titles_k3: k3.size, titles_k4_singletons: top.filter(([, e]) => e.n === 1).length,
    top: top.slice(0, 40).map(([k, e]) => ({ key: k, issues: e.n, years: `${e.y0}-${e.y1}`, example: String(e.ex).slice(0, 120) })) };
}
console.log(JSON.stringify(out, null, 1));
