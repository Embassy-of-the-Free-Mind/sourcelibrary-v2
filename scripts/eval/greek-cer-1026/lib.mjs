// PRIOR ART: reference-check-1126/prep-tcp.mjs (META_BLOCKS, readText) and typed-gt-845 bin/score.py (lev, the
// fitting alignment, the invented-line rule); restated here because both run on import. The Greek letter units are new.
/** lib.mjs — shared by locate.mjs and score.mjs (#1026). No top-level work: safe to import. */
// The read without the blocks that are not the page's text (reference-check-1126/prep-tcp.mjs META_BLOCKS, the #1043
// list: the <vocab> keyword list, running heads, page numbers, signatures, metadata); margins, notes and unclear
// readings keep their text. Markdown heading marks go too.
const META_BLOCKS = /<(vocab|warning|page-num|language|script|page-type|columns|header|footer|sig|signature|catchword|meta|image-desc|scan-quality|summary|keywords|detected-images|figure|caption)\b[^>]*>[\s\S]*?<\/\1>/gi;
export const stripTags = (t) => String(t || '').replace(META_BLOCKS, '\n').replace(/<\/?[a-zA-Z][^<>]*>/g, ' ').replace(/^#+\s*/gm, '');

const G = /\p{Script=Greek}/u, M = /\p{M}/u;
export function units(text, kept) {
  const out = [];
  for (const ch of String(text || '').normalize('NFD')) {
    if (M.test(ch)) { if (kept && out.length && out[out.length - 1].greek) out[out.length - 1].u += ch; continue; }
    const g = G.test(ch) && /\p{L}/u.test(ch);
    out.push({ u: g ? ch.toLowerCase().replace('ς', 'σ') : '', greek: g });
  }
  return out.filter((x) => x.greek).map((x) => (kept ? x.u.normalize('NFC') : x.u));
}
export function lev(a, b) {
  const n = a.length, m = b.length; if (!n) return m; if (!m) return n;
  let prev = new Int32Array(m + 1), cur = new Int32Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= n; i++) { cur[0] = i; const ai = a[i - 1];
    for (let j = 1; j <= m; j++) { const s = prev[j - 1] + (ai === b[j - 1] ? 0 : 1), d = prev[j] + 1, x = cur[j - 1] + 1; cur[j] = s < d ? (s < x ? s : x) : (d < x ? d : x); }
    [prev, cur] = [cur, prev]; }
  return prev[m];
}
function fit(hyp, ref) {   // fitting alignment: free ends in ref; best edits
  const n = hyp.length, m = ref.length; let prev = new Int32Array(m + 1), cur = new Int32Array(m + 1);
  for (let i = 1; i <= n; i++) { cur[0] = i; for (let j = 1; j <= m; j++) { const s = prev[j - 1] + (hyp[i - 1] === ref[j - 1] ? 0 : 1), d = prev[j] + 1, x = cur[j - 1] + 1; cur[j] = s < d ? (s < x ? s : x) : (d < x ? d : x); } [prev, cur] = [cur, prev]; }
  let best = Infinity; for (let j = 0; j <= m; j++) if (prev[j] < best) best = prev[j]; return best;
}
const words = (t) => (String(t).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ').match(/\p{Script=Greek}+/gu) || []);
/** The read a route's draft came from: routes that correct the same draft are one family and cannot vouch for each other. */
export const familyOf = (route) => (route.startsWith('3flash') ? '3flash' : route);
/**
 * Invented lines. `ctxText` is the edition window; `others` are the texts of the OTHER families' reads of the page.
 * A line is off the edition when its best fit there has CER >= 0.5 and fewer than half its 3+-letter words occur there
 * (#1028); it is INVENTED only when it is also off every other family's read (#4925 invention_indep: an independent
 * read of the page vouches that the line is printed). `raw` counts the lines off the edition alone.
 */
export function inventedLines(text, ctxText, others = []) {
  const ctx = units(ctxText, false), ctxWords = new Set(words(ctxText));
  const O = others.map((t) => ({ u: units(stripTags(t), false), w: new Set(words(stripTags(t))) }));
  let inv = 0, raw = 0, n = 0; const ex = [];
  const off = (lf, ws, R, W) => fit(lf, R) / lf.length >= 0.5 && !(ws.length && ws.filter((w) => W.has(w)).length / ws.length >= 0.5);
  for (const line of stripTags(text).split('\n')) {
    const lf = units(line, false); if (lf.length < 6) continue; n++;
    const ws = words(line).filter((w) => w.length >= 3);
    if (!off(lf, ws, ctx, ctxWords)) continue;
    raw++;
    if (O.some((o) => !off(lf, ws, o.u, o.w))) continue;
    inv++; if (ex.length < 3) ex.push(line.trim().slice(0, 100));
  }
  return { inv, raw, n, ex };
}
