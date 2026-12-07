// PRIOR ART: /data/scratch/sl/jobs/speculum-reread-1004/bin (the #1004 judge, reused) and scripts/eval/route-judge-6740/paired-arm.mjs — this file is the #1032 job's copy, kept so the run can be repeated; paired-arm.mjs scores, it does not judge multi-arm packets
// Copied-runs count (#1032): n-word runs a read shares with the example transcription, against the same count for a
// reference read of the same page (Opus; law formulae repeat, so it is the floor). Words: markup and metadata tags
// stripped, lower-cased, punctuation dropped, u/v and i/j folded.
import fs from 'node:fs';
const META = 'scan-quality|language|lang|script|page-type|warning|meta|vocab|image-desc|summary|keywords|notes?|columns|detected-images?|header|sig';
export const words = (t) => String(t || '').replace(new RegExp(`<(${META})\\b[^>]*>[\\s\\S]*?</\\1>`, 'gi'), ' ')
  .replace(/<[^>]+>/g, ' ').toLowerCase().replace(/v/g, 'u').replace(/j/g, 'i').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
export const grams = (w, n) => { const s = new Set(); for (let i = 0; i + n <= w.length; i++) s.add(w.slice(i, i + n).join(' ')); return s; };
// Maximal shared stretches: positions in `read` covered by an n-gram shared with `ex`; returns [{start,len,text}]
export function shared(read, ex, n, exclude = null) {
  const rw = words(read), eg = grams(words(ex), n), xg = exclude ? grams(words(exclude), n) : null;
  const cover = new Array(rw.length).fill(false); let count = 0; const hit = new Set();
  for (let i = 0; i + n <= rw.length; i++) { const g = rw.slice(i, i + n).join(' '); if (eg.has(g) && !(xg && xg.has(g))) { hit.add(g); for (let k = i; k < i + n; k++) cover[k] = true; } }
  const spans = []; for (let i = 0; i < rw.length;) { if (!cover[i]) { i++; continue; } let j = i; while (j < rw.length && cover[j]) j++; spans.push({ start: i, len: j - i, of: rw.length, text: rw.slice(i, j).join(' ') }); i = j; }
  return { runs: hit.size, words_covered: cover.filter(Boolean).length, spans };
}
if (process.argv[1].endsWith('runs.mjs')) {
  const [ex, ...files] = process.argv.slice(2);
  const e = fs.readFileSync(ex, 'utf8');
  for (const f of files) { const r = shared(fs.readFileSync(f, 'utf8'), e, 8); console.log(f, r.runs, r.words_covered, JSON.stringify(r.spans.map((s) => [s.start, s.len, s.of]))); }
}
