// PRIOR ART: scripts/eval/model-scoreboard.mjs (the generator; these lines lived there, moved out so the page at
//   /admin/router/models can import them without the generator's node:fs code). No other formatter prints these rows.
/** One line per field of a model-scoreboard row (#1568), shared by MODEL-SCOREBOARD.md and /admin/router/models. Pure. */
export const NM = 'not measured';
export const usd = (x) => `$${x.toFixed(2)}`;
const rng = (p) => (p ? `${usd(p.lo)}–${usd(p.hi)}` : NM);
export function priceLine(p) {
  if (!p?.label) return p?.why ?? NM;
  return `${rng(p.per_1000_items)} per 1,000 items${p.per_1000_usable ? `, ${rng(p.per_1000_usable)} per 1,000 usable` : ', per usable not measured'} (${p.label}, ${p.date}${p.from ? `, from ${p.from}` : ''})${p.note ? `; ${p.note}` : ''}${p.production ? `; ${p.production}` : ''}`;
}
export function qualityLine(q) {
  if (!q) return NM;
  const d = q.defects ? `wrong text ${q.defects.wrong_text_per_1k} and misleads ${q.defects.misleads_per_1k} per 1,000 words (${q.defects.pages} pages, ${q.defects.books} books)` : `defects per 1,000 words ${NM}`;
  return `${q.accept} accepted${q.wrong_text_pages ? `, wrong text on ${q.wrong_text_pages} pages` : ''}; ${d} (${q.label}, newest evidence ${q.newest_evidence ?? 'date not recorded'})`;
}
export function vsLine(v) {
  if (v.is_live) return 'is the live route';
  const parts = [];
  if (v.paired) parts.push(`paired on ${v.paired.n} pages: ${v.paired.route_only} accepted only here, ${v.paired.live_only} only on the live route, ${v.paired.difference_points >= 0 ? '+' : ''}${v.paired.difference_points} points; interval not stored by the build`);
  else parts.push('no paired test');
  if (v.p_within_5 != null) parts.push(`P(within 5 points) ${v.p_within_5}`);
  return parts.join('; ');
}
