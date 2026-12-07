// PRIOR ART: scripts/eval/route-judge-6740/results/agy-example-1032/bin/runs.mjs (#1032) counts 8-word runs SHARED
// between a read and its example; this counts runs a read REPEATS inside itself and the Opus read's runs it LACKS,
// the two ways a tiled read can go wrong at a seam (#1039). scripts/lib/ocr-loop-guard.mjs judges loops (a passage
// repeated many times), not a single seam written twice.
//
// Two mechanical counts per read, over words folded the same way for every arm (markup and meta tags removed,
// lower case, letters only, u->v, j->i):
//   repeated  8-word runs that occur earlier in the same read (a seam written twice adds about its length - 7)
//   missing   share of the Opus read's distinct 8-word runs that the read does not contain (a seam dropped raises it;
//             so does every misread word, so compare an arm with the kept agy arm, not with zero)
// Usage: seams.mjs <ids.json> <opusDir> <arm=dir>...   -> JSON lines to stdout, totals last
import fs from 'node:fs';
const META = 'scan-quality|language|lang|script|page-type|warning|meta|vocab|image-desc|summary|keywords|notes?|columns|detected-images?|header|sig|page-num';
export const words = (t) => String(t || '').replace(new RegExp(`<(${META})\\b[^>]*>[\\s\\S]*?</\\1>`, 'gi'), ' ').replace(/<[^>]+>/g, ' ')
  .toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z\s]/g, ' ').replace(/u/g, 'v').replace(/j/g, 'i').split(/\s+/).filter(Boolean);
export const grams = (w, n = 8) => { const g = []; for (let i = 0; i + n <= w.length; i++) g.push(w.slice(i, i + n).join(' ')); return g; };
export function seamCounts(read, opus) {
  const g = grams(words(read)); const seen = new Set(); let repeated = 0;
  for (const x of g) { if (seen.has(x)) repeated++; seen.add(x); }
  const og = new Set(grams(words(opus))); let miss = 0; for (const x of og) if (!seen.has(x)) miss++;
  return { words: words(read).length, repeated, missing_share: og.size ? Number((miss / og.size).toFixed(3)) : null };
}
if (process.argv[1]?.endsWith('seams.mjs')) {
  const [idsFile, opusDir, ...armArgs] = process.argv.slice(2);
  const ids = JSON.parse(fs.readFileSync(idsFile, 'utf8')).map((x) => x.id || x);
  const arms = armArgs.map((a) => a.split('='));
  const tot = {};
  for (const id of ids) {
    const opus = fs.readFileSync(`${opusDir}/${id}.txt`, 'utf8');
    for (const [arm, dir] of arms) {
      const f = `${dir}/${id}.txt`; if (!fs.existsSync(f)) continue;
      const c = seamCounts(fs.readFileSync(f, 'utf8'), opus);
      console.log(JSON.stringify({ id, arm, ...c }));
      const t = (tot[arm] ??= { n: 0, repeated: 0, pages_repeated: 0, missing: 0 }); t.n++; t.repeated += c.repeated; t.pages_repeated += c.repeated > 0; t.missing += c.missing_share;
    }
  }
  for (const t of Object.values(tot)) t.missing = Number((t.missing / t.n).toFixed(3));
  console.log(JSON.stringify({ totals: tot }));
}
