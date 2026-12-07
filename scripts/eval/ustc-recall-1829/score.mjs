/**
 * v3 #1829, step 6: the tally. A pool book GAINS when the image judge answers same_edition with an sn
 * among the new candidates whose USTC year (field or bracketed) is within one of the year printed on
 * our page (our stored year when the page prints none). Each gain is credited to the addition it needs
 * (search.mjs `need`), or to the judge when the old search had already proposed it.
 *
 *   node score.mjs <work-dir>   → <work-dir>/score.json, and a summary on stdout
 *
 * PRIOR ART: scripts/eval/lib/agreement-stats.mjs wilson (imported).
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { wilson } from '../lib/agreement-stats.mjs';
import { yearsOf } from './lib.mjs';
import { POOL } from './pool-def.mjs';

const [, , WORK] = process.argv;
const rj = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const pool = new Map(rj(`${WORK}/pool.jsonl`).map((r) => [r.uid, r]));
const F = new Map(rj(`${WORK}/facts.jsonl`).map((r) => [r.uid, r]));
const S = new Map(rj(`${WORK}/search.jsonl`).map((r) => [r.uid, r]));
const J = new Map(rj(`${WORK}/judged.jsonl`).map((r) => [r.uid, r]));

// An addition's name as a cause. A gain that needs one addition is credited to it; one that needs none
// (several would each find it) is credited to the additions that are each enough alone, joined by "or".
const CAT = { bracketYear: 'corrected year', pageYear: 'corrected year', stem: 'name form', pageAuthor: 'name form', authorAlone: 'author alone at the same year', imprintBonus: 'place or printer from the page' };
const cat = (k, s) => CAT[k] ?? (s.catalogue_title_words === 0 ? 'no usable catalogue title' : 'title language or wording');
const CAUSE = (c, s) => {
  if (c.in_old) return 'judge: already proposed, the image read settles it';
  const need = [...new Set(c.need.map((k) => cat(k, s)))].sort();
  if (need.length) return need.join(' + ');
  const enough = [...new Set((c.enough || []).map((k) => cat(k, s)))].sort();
  return enough.length ? enough.join(' or ') : 'only all additions together';
};
const books = [];
for (const [uid, p] of pool) {
  const f = F.get(uid)?.facts ?? null, s = S.get(uid), j = J.get(uid);
  const v = j?.judge; const c = v?.verdict === 'same_edition' ? s.candidates.find((x) => x.sn === v.sn) : null;
  const py = f?.year || null;
  const fits = c ? yearsOf(c).some((y) => Math.abs(y - (py || p.year)) <= 1) : false;
  const gain = !!(c && fits);
  books.push({ uid, book_id: p.book_id, stratum: p.stratum, control: p.control, in_pool: POOL.has(p.stratum), kind: f?.kind ?? null,
    title: p.title, author: p.author, stored_year: p.year, page_year: py, page_year_printed: f?.year_printed ?? null,
    n_old: s.old.length, n_new: s.candidates.length, verdict: v?.verdict ?? (s.candidates.length ? 'no reply' : 'no candidates'), sn: v?.sn ?? null,
    gain, cause: gain ? CAUSE(c, s) : null, need: c?.need ?? null, enough: c?.enough ?? null, record: c ? { sn: c.sn, imprint: c.imprint, title: c.title.slice(0, 120), author: c.author_1, year: c.year, pagination: c.pagination } : null,
    rejected_for_year: !!(c && !fits), place: v?.place ?? null, printer: v?.printer ?? null, reason: v?.reason ?? null,
    decoy: j?.decoy ? { decoy_sn: j.decoy.decoy_sn, verdict: j.decoy.verdict?.verdict ?? null, took_decoy: j.decoy.verdict?.sn === j.decoy.decoy_sn && j.decoy.verdict?.verdict === 'same_edition' } : null,
    usd: (F.get(uid)?.usd || 0) + (j?.judge_usd || 0) + (j?.decoy?.usd || 0) });
}
const P = books.filter((b) => b.in_pool);
const k = P.filter((b) => b.gain).length;
const tally = (arr, key) => arr.reduce((m, b) => ((m[b[key] ?? 'null'] = (m[b[key] ?? 'null'] || 0) + 1), m), {});
const printable = P.filter((b) => b.kind === 'printed_title_page' || b.kind === 'printed_no_title_page');
const D = books.filter((b) => b.decoy?.verdict);
const yearFix = books.filter((b) => b.page_year && b.stored_year && Math.abs(b.page_year - b.stored_year) > 1);
const gainsSorted = P.filter((b) => b.gain).map((b) => [crypto.createHash('sha256').update(`eye-1829:${b.book_id}`).digest('hex'), b]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, b]) => b);
const res = {
  pool: P.length, gains: k, share: +(k / P.length).toFixed(3), ci95: wilson(k, P.length).map((x) => +x.toFixed(3)),
  printed_books: printable.length, gains_of_printed: printable.filter((b) => b.gain).length, ci95_printed: wilson(printable.filter((b) => b.gain).length, printable.length).map((x) => +x.toFixed(3)),
  by_cause: tally(P.filter((b) => b.gain), 'cause'),
  // For the order of changes in propose: of the gains the old search missed, how many each change finds ALONE,
  // and how many cannot be found without it.
  by_change: Object.fromEntries(['pageTitle', 'stem', 'pageAuthor', 'bracketYear', 'pageYear', 'authorAlone', 'imprintBonus'].map((k) => {
    const G = P.filter((b) => b.gain && b.need && !b.cause.startsWith('judge'));
    return [k, { alone: G.filter((b) => b.enough.includes(k)).length, needed: G.filter((b) => b.need.includes(k)).length, of: G.length }];
  })),
  by_stratum: Object.fromEntries(Object.entries(tally(P, 'stratum')).map(([s, n]) => [s, `${P.filter((b) => b.stratum === s && b.gain).length}/${n}`])),
  by_kind: Object.fromEntries(Object.entries(tally(P, 'kind')).map(([s, n]) => [s, `${P.filter((b) => b.kind === s && b.gain).length}/${n}`])),
  verdicts: tally(P, 'verdict'),
  rejected_for_year: P.filter((b) => b.rejected_for_year).length,
  unparsed_stratum: { books: books.filter((b) => b.stratum === 'unparsed').length, gains: books.filter((b) => b.stratum === 'unparsed' && b.gain).length },
  controls: books.filter((b) => b.control).map((b) => ({ book_id: b.book_id, want: b.control, got: b.gain ? b.sn : null, verdict: b.verdict, sn: b.sn, ok: b.gain && b.sn === b.control })),
  decoys: { shown: D.length, refused: D.filter((b) => !b.decoy.took_decoy).length, took: D.filter((b) => b.decoy.took_decoy).map((b) => b.book_id) },
  usd_list_price: { total: +books.reduce((a, b) => a + b.usd, 0).toFixed(2), per_book: +(books.reduce((a, b) => a + b.usd, 0) / books.length).toFixed(3) },
  year_contradictions: yearFix.map((b) => ({ book_id: b.book_id, title: b.title.slice(0, 60), stored: b.stored_year, page: b.page_year, printed: b.page_year_printed, record: b.gain ? `${b.record.sn} ${b.record.imprint}` : null })),
  eye_draw: gainsSorted.slice(0, 20).map((b) => b.uid),
};
fs.writeFileSync(`${WORK}/score.json`, JSON.stringify({ ...res, books }, null, 1));
console.log(JSON.stringify({ ...res, year_contradictions: res.year_contradictions.length }, null, 1));
