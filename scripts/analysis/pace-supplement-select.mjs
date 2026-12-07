#!/usr/bin/env node
/**
 * Stage selector for the #832 pace supplement: which works each later read gets.
 *
 * PRIOR ART: the #787 job's select.py (scratch only, never committed: agy-counted + fails + a seeded 15% of the rest,
 * for an Opus re-read of enumeration rows, not of frame works) and gap-validation-cli-adjudicate.mjs --subset (a seeded
 * N of the whole input, which cannot take "every agy positive plus 10% of its negatives"). The reads themselves are
 * gap-validation-cli-adjudicate.mjs (#807, commit 2ead55c2f: --lang, --verify with the N/V/E/X origin).
 *
 * For each set (latin, german, french, italian, spanish, dutch) under --dir:
 *   reads/<set>-agy*.jsonl   agy rows (Latin in 3 shards) → merged to reads/<set>-agy.all.jsonl (last good row per key)
 *   sonnet set               every agy-FLAGGED work (verdict not "untranslated", or relationship "container") plus a
 *                            seeded 10% of the agy negatives: md5("832:" + key) < 0.10. The 10% is the sensitivity probe:
 *                            a confirmed positive found there stands for ×(negatives / probed) unprobed agy misses.
 *                            → sel/<set>-sonnet-blind.json
 *   verify set               works whose agy read is in and, if picked for Sonnet, whose Sonnet read is in; the
 *                            adjudicator's --verify then keeps those either read flags → sel/<set>-verify-blind.json
 * Prints one line per set: agy done/FAIL/flagged, Sonnet picked/done, verify ready.
 *
 * Usage: node scripts/analysis/pace-supplement-select.mjs --dir $JOB_SCRATCH
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = arg('dir', process.env.JOB_SCRATCH);
export const SETS = ['latin', 'german', 'french', 'italian', 'spanish', 'dutch'];
export const PROBE = 0.10;
export const probed = (key) => parseInt(crypto.createHash('md5').update(`832:${key}`).digest('hex').slice(0, 8), 16) / 2 ** 32 < PROBE;
export const flagged = (v) => v.translation_verdict !== 'untranslated' || v.relationship === 'container';
export function readRows(files) {
  const m = new Map();
  for (const f of files) if (fs.existsSync(f)) for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!l.trim()) continue; let r; try { r = JSON.parse(l); } catch { continue; }
    if (r.translation_verdict !== 'FAIL' || !m.has(r.key)) m.set(r.key, r);
  }
  return m;
}

function main() {
  const R = path.join(DIR, 'reads'), S = path.join(DIR, 'sel');
  fs.mkdirSync(S, { recursive: true });
  for (const set of SETS) {
    const blind = JSON.parse(fs.readFileSync(path.join(DIR, 'frames', `${set}-blind.json`), 'utf8'));
    const agyFiles = fs.readdirSync(R).filter((f) => f.startsWith(`${set}-agy`) && f.endsWith('.jsonl') && !f.includes('.all.')).map((f) => path.join(R, f));
    const agy = readRows(agyFiles);
    fs.writeFileSync(path.join(R, `${set}-agy.all.jsonl`), [...agy.values()].map((r) => JSON.stringify(r)).join('\n') + '\n');
    const good = [...agy.values()].filter((r) => r.translation_verdict !== 'FAIL');
    const pick = new Set(good.filter((r) => flagged(r) || probed(r.key)).map((r) => r.key));
    const son = readRows([path.join(R, `${set}-sonnet.jsonl`)]);
    const sonDone = new Set([...son.values()].filter((r) => r.translation_verdict !== 'FAIL').map((r) => r.key));
    const ready = new Set(good.filter((r) => !pick.has(r.key) || sonDone.has(r.key)).map((r) => r.key));
    const sub = (keys) => ({ ...blind, works: blind.works.filter((w) => keys.has(w.key)) });
    fs.writeFileSync(path.join(S, `${set}-sonnet-blind.json`), JSON.stringify(sub(pick)));
    fs.writeFileSync(path.join(S, `${set}-verify-blind.json`), JSON.stringify(sub(ready)));
    console.log(`${set}: agy ${good.length}/${blind.works.length} (FAIL ${agy.size - good.length}, flagged ${good.filter(flagged).length}); sonnet ${sonDone.size}/${pick.size}; verify-ready ${ready.size}`);
  }
}
if (import.meta.url === `file://${process.argv[1]}`) main();
