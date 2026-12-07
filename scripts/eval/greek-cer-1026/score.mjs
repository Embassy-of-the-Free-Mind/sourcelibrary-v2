#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/results/typed-gt-845/bin/score.py (CER = Levenshtein(read, span) / len(span)
// over the scored letters, raw and folded; the invented-line rule) and scripts/eval/typed-edition-1028/score-zh.mjs (the
// #1028 refinement of that rule). Both are CJK/Persian/Tibetan; neither has a Greek letter model or the two Greek folds
// the #1026 brief asks for. lib/metrics.mjs SCRIPT_DEFS.greek folds diacritics only (one fold). The rules are theirs.
/**
 * score.mjs — folded CER of every route's read of a Greek page against its edition span, and invented lines (#1026).
 *
 *   node scripts/eval/greek-cer-1026/score.mjs --arms=FILE[,FILE] --spans=FILE[,FILE] --out=FILE.json [--eye=FILE]
 *
 * Letters: Greek-script letters only (a Latin translation column, Arabic numerals and markup are not scored on either
 * side), lower case, final sigma as sigma. Two folds:
 *   cer_fold  accents, breathings, iota subscript and diaeresis folded (each letter is its base letter)
 *   cer_kept  the letter with its marks (NFC; grave and acute are different marks), so a dropped accent is an error
 * CER = Levenshtein(read, span) / len(span); the whole read is charged (text the edition lacks is an insertion), the
 * span is the page's stretch of the edition (locate.mjs). A route that returned no text for a page (a refusal) has no
 * row; its refusals are counted in the summary (a no-read is not a pass).
 * Invented line (typed-gt-845, refined in #1028): a read line of >= 6 folded letters whose best fitting alignment
 * anywhere in the window (the span with up to 200 letters either side) has CER >= 0.5, AND fewer than half of the line's
 * folded words of 3+ letters occur in that window at all (#1028's test, on words: for an alphabet of 24 letters every
 * line's letters are "in the span", so the test is applied to words). The test keeps a line that is real text in another
 * order (a two-column page read row by row) from counting.
 * A line off the edition that another family's read of the page also has is printed text the edition lacks (a heading,
 * a scholion, a strophe label), not an invention; `invented_off_edition` counts both. Families: the 3 Flash draft and its
 * corrections are one; each fresh read is its own (lib.mjs familyOf).
 * --eye: a by-eye verdict file {page_id: {ok: bool, note}}; a page judged not ok (the span is not what the page prints)
 * is dropped from the score with its reason.
 */
import fs from 'fs';
import { stripTags, units, lev, inventedLines, familyOf } from './lib.mjs';

const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const q = (xs, p) => { const s = [...xs].sort((a, b) => a - b); if (!s.length) return null; const i = (s.length - 1) * p, lo = Math.floor(i); return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo); };

if (import.meta.url === `file://${process.argv[1]}`) {
  const load = (fs_) => fs_.split(',').flatMap((f) => fs.readFileSync(f, 'utf8').trim().split('\n').map(JSON.parse));
  const arms = new Map(load(arg('arms')).map((r) => [r.page_id, r])), spans = load(arg('spans'));
  const eye = arg('eye') ? JSON.parse(fs.readFileSync(arg('eye'), 'utf8')) : {};
  const rows = [], dropped = [], refused = {};
  for (const s of spans) {
    const a = arms.get(s.page_id);
    for (const [route, why] of Object.entries(a?.refused || {})) (refused[`${s.period}|${route}`] ??= []).push({ page_id: s.page_id, why });
    if (s.status !== 'located') { dropped.push({ page_id: s.page_id, why: s.status === 'untrimmed' ? 'no arm aligns to the window at < 0.5 CER (not the page\'s text)' : s.why }); continue; }
    if (eye[s.page_id] && eye[s.page_id].ok === false) { dropped.push({ page_id: s.page_id, why: `by eye: ${eye[s.page_id].note}` }); continue; }
    if (s.span_letters < 150) { dropped.push({ page_id: s.page_id, why: `span under 150 Greek letters (${s.span_letters})` }); continue; }
    const refF = units(s.span, false), refK = units(s.span, true);
    const ctx = s.window_context ?? s.span;
    for (const [route, text] of Object.entries(a.arms)) {
      const t = stripTags(text), hF = units(t, false), hK = units(t, true);
      const iv = inventedLines(text, ctx, Object.entries(a.arms).filter(([k]) => familyOf(k) !== familyOf(route)).map(([, v]) => v));
      rows.push({ page_id: s.page_id, book_id: s.book_id, cell: `greek|print-${s.period}`, period: s.period, frame: s.frame, route,
        ref_letters: refF.length, hyp_letters: hF.length, cer_fold: +(lev(hF, refF) / refF.length).toFixed(4), cer_kept: +(lev(hK, refK) / refK.length).toFixed(4),
        invented_lines: iv.inv, invented_off_edition: iv.raw, lines: iv.n, invented_examples: iv.ex, work: s.work });
    }
  }
  fs.writeFileSync(arg('out'), JSON.stringify(rows, null, 0));
  fs.writeFileSync(arg('out').replace(/\.json$/, '-dropped.json'), JSON.stringify({ dropped, refused }, null, 1));
  const by = {};
  for (const r of rows) (by[`${r.period}|${r.route}`] ??= []).push(r);
  for (const [k, rs] of Object.entries(by).sort()) console.log(k.padEnd(36), 'n', rs.length, 'books', new Set(rs.map((r) => r.book_id)).size, 'median fold', q(rs.map((r) => r.cer_fold), 0.5)?.toFixed(3), 'kept', q(rs.map((r) => r.cer_kept), 0.5)?.toFixed(3), 'inv', rs.reduce((x, r) => x + r.invented_lines, 0), '>10%', rs.filter((r) => r.cer_fold > 0.1).length);
  console.log('dropped', dropped.length, 'refused', Object.fromEntries(Object.entries(refused).map(([k, v]) => [k, v.length])));
}
