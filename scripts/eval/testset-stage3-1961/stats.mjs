// PRIOR ART: scripts/eval/lib/paired-stats.mjs (makeRng: the one seeded PRNG) and scripts/eval/capacity-1380/capacity.mjs (wilson, the exact
// two-sided sign test, copied there as one-liners because they are not exported). Only the two interval functions below are new.
import { makeRng } from '../lib/paired-stats.mjs';
export function wilson(k, n, z = 1.96) {
  if (!n) return [null, null];
  const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [Math.max(0, (c - m) / d), Math.min(1, (c + m) / d)];
}
export const binom2 = (a, b) => { const n = a + b; if (!n) return 1; const k = Math.min(a, b); let p = 0, c = 1; for (let i = 0; i <= n; i++) { if (i <= k) p += c; c = c * (n - i) / (i + 1); } return Math.min(1, 2 * p / 2 ** n); };
export const median = (a) => { const s = [...a].sort((x, y) => x - y); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
/** 95% percentile bootstrap interval of the median (seeded, 4000 resamples). */
export function medianCI(xs, iters = 4000, seed = 0x5eed) {
  if (xs.length < 2) return [null, null];
  const rng = makeRng(seed), ms = [];
  for (let i = 0; i < iters; i++) { const s = []; for (let j = 0; j < xs.length; j++) s.push(xs[Math.floor(rng() * xs.length)]); ms.push(median(s)); }
  ms.sort((a, b) => a - b); return [ms[Math.floor(iters * 0.025)], ms[Math.floor(iters * 0.975)]];
}
export const f = (x, d = 3) => (x == null ? '–' : Number(x).toFixed(d));
export const pct = (k, n) => (n ? `${k}/${n} [${wilson(k, n).map((x) => Math.round(x * 100)).join('–')}%]` : '0/0');
