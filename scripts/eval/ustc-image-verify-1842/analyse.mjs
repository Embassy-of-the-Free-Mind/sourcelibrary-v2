// PRIOR ART: none for the leaf count — scripts/catalog-coverage/ustc-imprint-check.mjs twinOf finds look-alike records
// but never uses our page count; the imprint-less rule and the wrong-year list are new questions of #1842 (steps 4, 5, 7).
// No model calls. Reads books.pages_count and books.year from Mongo (read-only), the gate's judge file and the stage output.
//   node --env-file=/root/sourcelibrary/.env.production.local analyse.mjs <jfinal.jsonl> <work>
import fs from 'node:fs';
import { MongoClient } from 'mongodb';
import { twinOf, expectedScope, pageYear, foldLetters } from '../../catalog-coverage/ustc-imprint-check.mjs';
import { countFit, leafTieBreak, sidesFromPagination, imageAllowsEdition } from '../../catalog-coverage/ustc-image-check.mjs';
import { wilson } from '../lib/agreement-stats.mjs';
import { newPgClient } from '../../lib/pg-client.mjs';

const [, , JUDGE, WORK, CLAUSE5 = 'v2'] = process.argv;
const rows = fs.readFileSync(JUDGE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const pct = (k, n) => { const [lo, hi] = wilson(k, n); return `${k}/${n} (${n ? (100 * k / n).toFixed(0) : '-'}%, 95% CI ${(100 * lo).toFixed(0)}–${(100 * hi).toFixed(0)}%)`; };
const mc = new MongoClient(process.env.MONGODB_URI); await mc.connect();
const books = new Map((await mc.db('bookstore').collection('books').find({ id: { $in: [...new Set([...rows.map((r) => r.book_id), '6a42dd84e76baa13aa861bd3', '6ac5047b4ba7223afefbcc1f'])] } }, { projection: { id: 1, pages_count: 1, year: 1 } }).toArray()).map((b) => [b.id, b]));
await mc.close();
const report = {};

// ---------- step 5: leaf count ----------
console.log('== step 5: leaf count');
const ctrl = [['6a42dd84e76baa13aa861bd3', [{ sn: 3094344, pagination: 'pp. [8] 30 [2]' }, { sn: 3093907, pagination: 'pp. [10] 73 [1]' }], 3094344],
  ['6ac5047b4ba7223afefbcc1f', [{ sn: 4285, pagination: 'ff. [8] 474 [10]' }, { sn: 731, pagination: 'pp. 1073 [23]' }], 4285]];
report.controls = [];
for (const [id, cands, want] of ctrl) {
  const n = books.get(id)?.pages_count;
  for (const reading of ['sides', 'openings']) {
    const t = leafTieBreak(n, cands, reading);
    report.controls.push({ id, n, reading, picked: t.sn, want, pass: t.sn === want });
    console.log(`control ${id} pages_count=${n} ${reading}: picks ${t.sn} (${t.why}) want ${want} → ${t.sn === want ? 'PASS' : 'FAIL'}`, cands.map((c) => `${c.sn}:${sidesFromPagination(c.pagination)}`).join(' '));
  }
}
const chosenOf = (r) => (r.candidates ?? []).find((c) => String(c.sn) === String(r.sn));
const verified = rows.filter((r) => { const c = chosenOf(r); if (r.verdict !== 'same_edition' || !c || !r.imprint_check) return false; const tw = twinOf(c, r.candidates); return expectedScope({ bookYear: r.year ?? null, ustcYear: c.year, check: { ...r.imprint_check, ...(tw != null ? { twin_sn: tw } : {}) } }) === 'edition'; });
console.log(`verified rows (linker would show at edition scope, recomputed): ${verified.length}`);
for (const reading of ['sides', 'openings']) {
  let fit = 0, nofit = 0, nocount = 0, otherPreferred = [], uniqueRight = 0, uniqueOther = 0, undecided = 0;
  for (const r of verified) {
    const n = books.get(r.book_id)?.pages_count, c = chosenOf(r);
    const f = countFit(n, c.pagination, reading);
    if (!f) nocount++; else if (f.fits) fit++; else nofit++;
    const t = leafTieBreak(n, r.candidates, reading);
    if (t.sn === c.sn) uniqueRight++; else if (t.sn != null) { uniqueOther++; otherPreferred.push({ book_id: r.book_id, n, chosen: [c.sn, c.pagination], picked: [t.sn, r.candidates.find((x) => x.sn === t.sn)?.pagination] }); } else undecided++;
  }
  report[`known_${reading}`] = { fit, nofit, nocount, uniqueRight, uniqueOther, undecided, otherPreferred };
  console.log(`known (${reading}): chosen record fits ${fit}, does not fit ${nofit}, no count ${nocount}; tie-break over all candidates: picks chosen ${uniqueRight}, picks ANOTHER ${uniqueOther}, undecided ${undecided}`);
  for (const o of otherPreferred) console.log('   other preferred:', JSON.stringify(o));
}
// twin rows: chosen + every candidate twinOf would match
const twinSet = (c, cands) => { const out = [c]; let rest = cands.filter((x) => x.sn !== c.sn); for (;;) { const t = twinOf(c, rest); if (t == null) break; out.push(rest.find((x) => x.sn === t)); rest = rest.filter((x) => x.sn !== t); } return out; };
const twins = rows.filter((r) => r.verdict === 'same_edition' && chosenOf(r) && twinOf(chosenOf(r), r.candidates) != null);
const unsure = rows.filter((r) => r.verdict === 'unsure');
for (const [name, set, candsOf] of [['twin', twins, (r) => twinSet(chosenOf(r), r.candidates)], ['unsure', unsure, (r) => (r.candidates ?? []).filter((c) => !r.year || Math.abs(c.year - r.year) <= 1)]]) {
  const res = { one_fits: 0, several_fit: 0, none_fit: 0, no_count: 0, no_candidates: 0, agrees_with_judge: 0, differs_from_judge: 0, rows: [] };
  for (const r of set) {
    const cs = candsOf(r); const n = books.get(r.book_id)?.pages_count;
    if (!cs.length) { res.no_candidates++; continue; }
    const t = leafTieBreak(n, cs, 'sides');
    res[t.why]++;
    if (t.sn != null && r.sn != null) { if (t.sn === r.sn) res.agrees_with_judge++; else res.differs_from_judge++; }
    res.rows.push({ book_id: r.book_id, n, judge_sn: r.sn ?? null, picked: t.sn, why: t.why, cands: cs.map((c) => ({ sn: c.sn, year: c.year, pag: c.pagination, sides: sidesFromPagination(c.pagination) })) });
  }
  report[name] = res;
  console.log(`${name} rows ${set.length}: settles ${res.one_fits}; several fit ${res.several_fit}; none fit ${res.none_fit}; a candidate has no countable pagination ${res.no_count}; no candidate in year ${res.no_candidates}; of settled rows with a judge pick: agrees ${res.agrees_with_judge}, differs ${res.differs_from_judge}`);
}

// ---------- step 4: books that print no imprint ----------
console.log('\n== step 4: imprint-less rule');
const out70 = fs.readFileSync(`${WORK}/the70-out.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const key = JSON.parse(fs.readFileSync(`${WORK}/the70-key.json`, 'utf8'));
const pg = newPgClient(); await pg.connect();
const extraRecs = new Map((await pg.query('select sn, title, imprint, place, printer_1, year, format, pagination from ustc_editions where sn = any($1)', [Object.values(key).flatMap((k) => k.from_ustc)])).rows.map((x) => [+x.sn, { ...x, sn: +x.sn, year: +x.year }]));
await pg.end();
const classOf = (imp) => (imp == null ? 'none' : /s\.\s*l\.|s\.\s*n\./i.test(imp) ? 'sl_sn' : !imp.includes('[') ? 'full' : /^\[[^[\]]*\]\.?$/.test(imp.trim()) ? 'whole_bracket' : 'partial');
const noImprint = (imp) => { const s = String(imp ?? '').trim(); return /s\.\s*l\./i.test(s) && /s\.\s*n\./i.test(s) || /^\[[^[\]]*\]\.?$/.test(s) || (/^\[[^\]]*\][,.]?\s*\[[^\]]*\]/.test(s)); };
const placeless = (imp) => { const s = String(imp ?? '').trim(); return /^s\.\s*l\./i.test(s) || /^\[/.test(s); };
const printerless = (imp) => { const s = String(imp ?? '').trim(); return /s\.\s*n\./i.test(s) || /^\[[^\]]*\]\.?$/.test(s) || /,\s*\[[^\]]*\]/.test(s) || /^\[[^\]]*,[^\]]*\]/.test(s); };
const words = (t) => new Set(foldLetters(t).length ? String(t).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/v/g, 'u').replace(/j/g, 'i').split(/[^\p{L}]+/u).filter((w) => w.length >= 4) : []);
const jacc = (a, b) => { const A = words(a), B = words(b); let k = 0; for (const w of A) if (B.has(w)) k++; return A.size + B.size - k ? k / (A.size + B.size - k) : 0; };
/**
 * The proposed rule. rec = the record; ic = the stage's image_check for that record; cands = every record compared.
 * 1 USTC says the edition prints neither place nor printer (s.l./s.n. or the place and printer bracketed);
 * 2 the image read found the book's printed title page, and it prints no place and no printer;
 * 3 the printed year agrees, or none is printed and USTC's year is bracketed or the record says s.d.;
 * 4 the comparer calls the title on the page the same work;
 * 5 no other compared record of the same year has a title sharing 60% of its words (the only same-work record in the year);
 * 6 our page count fits the record's pagination.
 */
function imprintless(rec, ic, cands, readTitlePage, n) {
  const fail = [];
  if (!(placeless(rec.imprint) && printerless(rec.imprint))) fail.push('1_ustc_prints_imprint');
  if (!readTitlePage || ic.place !== 'not_printed' || ic.printer !== 'not_printed') fail.push('2_page_prints_imprint_or_no_title_page');
  const yearBracketed = classOf(rec.imprint) === 'whole_bracket' || /\[[^\]]*1\d{3}[^\]]*\]|s\.\s*d\./i.test(rec.imprint ?? '');
  if (ic.year === 'differs' || (ic.year === 'not_printed' && !yearBracketed)) fail.push('3_year');
  if (ic.title !== 'same') fail.push('4_title');
  // v1 (first run): another record of the year sharing 60% of its title words. It let through a third anonymous 1619
  // printing of one pamphlet whose title is reworded, so v2 also counts an imprint-less record of the year whose title
  // opens with the same word. Both are reported.
  const v1 = cands.some((o) => o.sn !== rec.sn && o.year === rec.year && jacc(o.title, rec.title) >= 0.6);
  const first = (t) => [...words(t)][0] ?? '';
  const v2 = v1 || cands.some((o) => o.sn !== rec.sn && o.year === rec.year && placeless(o.imprint) && printerless(o.imprint) && first(o.title) && first(o.title) === first(rec.title));
  if (CLAUSE5 === 'v1' ? v1 : v2) fail.push('5_not_only_in_year');
  const f = countFit(n, rec.pagination, 'sides');
  if (!f || !f.fits) fail.push('6_count');
  return fail;
}
const r4 = { real: [], plain: [], lookalike: [] };
for (const r of out70) {
  const c = chosenOf(r); if (!c || !['sl_sn', 'whole_bracket'].includes(classOf(c.imprint))) continue;
  const n = books.get(r.book_id)?.pages_count;
  const readTitlePage = (r.image_check?.leaves_read ?? []).some((l) => l.leaf_kind === 'title_page');
  const extra = key[r.book_id] ? Object.keys(key[r.book_id].records).map(Number) : [];
  const cands = [...r.candidates, ...(key[r.book_id]?.from_ustc ?? []).map((sn) => extraRecs.get(sn)).filter(Boolean)];
  // records from ustc_editions are not in r.candidates; the stage kept their checks in image_check_all, the key kept their kind
  for (const [sn, kind] of Object.entries(key[r.book_id]?.records ?? {})) {
    const rec = kind === 'real' ? c : cands.find((x) => String(x.sn) === sn) ?? null;
    if (!rec) continue;
    const ic = r.image_check_all?.[sn]; if (!ic) continue;
    const fail = imprintless(rec, ic, cands, readTitlePage, n);
    r4[kind].push({ book_id: r.book_id, sn: +sn, imprint: rec.imprint, cls: classOf(rec.imprint), pass: !fail.length, fail, ic: { year: ic.year, year_text: ic.year_text, title: ic.title, place: ic.place, printer: ic.printer }, n, pag: rec.pagination });
  }
  void extra;
}
console.log(`imprint-less rows (USTC: neither place nor printer printed): ${r4.real.length}`);
console.log(`  pass the rule: ${pct(r4.real.filter((x) => x.pass).length, r4.real.length)}`);
const why = {}; for (const x of r4.real.filter((x) => !x.pass)) for (const f of x.fail) why[f] = (why[f] || 0) + 1; console.log('  failing clause counts (real):', why);
for (const k of ['plain', 'lookalike']) console.log(`  decoys ${k}: refused ${pct(r4[k].filter((x) => !x.pass).length, r4[k].length)}`, r4[k].filter((x) => x.pass).map((x) => `${x.book_id}:${x.sn} ${x.imprint}`));
report.step4 = r4;

// ---------- step 7: our own wrong years ----------
console.log('\n== step 7: printed imprint that agrees with a candidate, printed year ≠ our stored year');
const wrongYears = [];
for (const r of rows) {
  const ic = r.imprint_check; const c = chosenOf(r);
  if (!ic || !c || ![ic.place, ic.printer].some((x) => x === 'agrees' || x === 'unconfirmed')) continue;
  const py = pageYear(ic.year_on_page); const stored = books.get(r.book_id)?.year ?? r.year;
  const sy = Number(String(stored ?? '').match(/\b1[4-7]\d\d\b/)?.[0]);
  if (py && sy && py !== sy) wrongYears.push({ source: 'ocr', book_id: r.book_id, title: r.title?.slice(0, 60), stored: stored, printed: py, printed_text: ic.year_on_page, leaf: ic.leaf, sn: c.sn, ustc_year: c.year, verdict: r.verdict, imprint_read: `${ic.place}/${ic.printer}` });
}
for (const r of out70) {
  const ic = r.image_check; const c = chosenOf(r);
  if (!ic || !c || !(ic.place === 'agrees' || ic.printer === 'agrees')) continue;
  const py = pageYear(ic.year_text); const stored = books.get(r.book_id)?.year ?? r.year;
  const sy = Number(String(stored ?? '').match(/\b1[4-7]\d\d\b/)?.[0]);
  if (py && sy && py !== sy) wrongYears.push({ source: 'image', book_id: r.book_id, title: r.title?.slice(0, 60), stored, printed: py, printed_text: ic.year_text, leaf: ic.leaf, sn: c.sn, ustc_year: c.year, verdict: r.verdict });
}
for (const w of wrongYears) console.log(JSON.stringify(w));
report.wrongYears = wrongYears;
fs.writeFileSync(`${WORK}/analyse.json`, JSON.stringify(report, null, 1));
