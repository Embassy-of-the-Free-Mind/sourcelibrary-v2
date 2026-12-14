// PRIOR ART: scripts/lib/what-ran.mjs (the counts; this is its printout, split out so situation.mjs and the daily mail
// read it without importing notes-step.mjs's page writers, which the lane registry test counts as a writer).
// Looked in: scripts/lib/facet-day.mjs (mail blocks), scripts/maintenance/situation.mjs (format()).
/** what-ran printout (#2182 step 1): the two situation / mail blocks from a snapshot's stored `what_ran`. No imports. */

/** Pure: page-work rows summed by model x prompt x kind (languages and lanes folded), for the printout. */
export function byEngine(rows) {
  const m = new Map();
  for (const r of rows ?? []) {
    const key = `${r.model}|${r.prompt}|${r.kind}|${r.site ?? ''}`;
    const x = m.get(key) ?? { model: r.model, prompt: r.prompt, arm: r.arm, kind: r.kind, site: r.site, pages: 0, books: 0 };
    x.pages += r.pages; x.books += r.books; // books summed across languages and lanes: a book is in one language
    m.set(key, x);
  }
  return [...m.values()].sort((a, b) => b.pages - a.pages);
}

const num = (n) => (typeof n === 'number' ? n.toLocaleString('en-US') : String(n));

/** Pure: the two situation blocks from a snapshot's `what_ran`. */
export function formatWhatRan(w, { maxRows = 6 } = {}) {
  if (!w) return ['== Page work yesterday: not in the latest stage snapshot (scripts/lib/what-ran.mjs, #2182)'];
  const L = [];
  const fold = (rows, kind) => rows.filter((r) => r.kind === kind).reduce((a, r) => a + r.pages, 0);
  const tr = byEngine(w.translation ?? []), ocr = byEngine(w.ocr ?? []);
  L.push(`== Page work on ${w.day}, by engine (stage snapshot; a page written twice counts twice): translation ${num(fold(tr, 'read'))} read + ${num(fold(tr, 'edit'))} edited · OCR ${num(fold(ocr, 'read'))} read + ${num(fold(ocr, 'edit'))} edited`);
  const line = (task, r) => `   ${task.padEnd(4)} ${String(r.model).padEnd(26)} ${(r.kind === 'edit' ? `edit by ${r.site}` : r.prompt).slice(0, 44).padEnd(44)} ${num(r.pages).padStart(7)} pages ${num(r.books).padStart(5)} books${r.kind === 'read' && r.arm !== 'plain' && task === 'tr' ? ` (${r.arm === 'inline' ? 'inline-notes prompt' : r.arm})` : ''}`;
  for (const r of tr.slice(0, maxRows)) L.push(line('tr', r));
  if (tr.length > maxRows) L.push(`   tr   … ${tr.length - maxRows} more (--json)`);
  for (const r of ocr.slice(0, maxRows)) L.push(line('ocr', r));
  if (ocr.length > maxRows) L.push(`   ocr  … ${ocr.length - maxRows} more (--json)`);
  if (!tr.length && !ocr.length) L.push('   no page was written');
  L.push(`== Quality stages on ${w.day}: declared (routes yes / part) / fired`);
  for (const s of w.stages ?? []) {
    const d = w.declared?.[s.stage];
    const decl = d ? `${d.yes} yes / ${d.partial} part` : '?';
    const fired = s.count == null ? `not counted: ${s.why}` : `${num(s.count)} ${s.unit ?? ''}`.trim();
    L.push(`   ${String(s.label).padEnd(20)} ${decl.padEnd(15)} ${fired.slice(0, 110)}`);
  }
  // The gap rule's verdict (what-ran-gaps.mjs, #2182 C): every gap, nightly; the phone rang only for the new loud ones.
  if (Array.isArray(w.gaps)) {
    if (!w.gaps.length) L.push('   route gaps: none (every engine + prompt that wrote is declared; every declared stage fired or is waived)');
    // "paged" only when the push went out (`paged`, written after it was sent); new but unsent says so.
    for (const g of w.gaps) L.push(`   GAP${(w.paged ?? []).includes(g.key) ? ' (new, paged)' : (w.new_gaps ?? []).includes(g.key) ? ' (new, NOT paged: push not sent)' : g.loud ? '' : ' (too few pages to page)'}: ${g.text}`);
  }
  return L;
}
