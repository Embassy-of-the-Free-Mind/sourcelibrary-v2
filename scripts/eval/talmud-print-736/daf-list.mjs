#!/usr/bin/env node
// PRIOR ART: the pilot's daf.json (/root/jobs/talmud-print-734/daf.json, results/talmud-print-zoned-736/daf.json) was
// written by hand for 20 pages. src/lib/locus.ts reads loci from a locus_anchors row, not from page text, and has no
// Talmud parser. This derives the leaf -> daf list for whole volumes from the zoned reads' own <page-num> and <header>
// tags (v3#743), with the bases the pilot defined, and never from a page's position in the scan.
/**
 * Leaf -> daf list for zoned Talmud reads (v3#743).
 *
 *   node scripts/eval/talmud-print-736/daf-list.mjs --reads=DIR --manifest=FILE --books=FILE --out=daf.json
 *        [--nontext=FILE] [--pilot=FILE] [--overrides=FILE]
 *
 * --books: JSON {book_id: {tractate, kind: 'bavli-reversed' | 'ein-yaakov'}}.
 * Bases (the pilot's, v3#736):
 *   printed               the leaf prints its folio (<page-num> a Hebrew numeral): side a.
 *   verso-of-printed-recto  a Bavli leaf with no folio whose facing recto prints one. BSB scans run back to front, so
 *                         the recto of the leaf at page p is page p+1 (Gittin 68a = p96, 68b = p95). Named in `recto_page`.
 *   running-head          Ein Yaakov: the running head names the daf ("ברכות דף ג"), with no side.
 *   none                  nothing printed names a daf (prefaces, title, blanks, a verso whose recto prints nothing).
 * Never interpolated. A printed folio out of sequence with its neighbours is listed in `checks` for a look at the image;
 * --overrides (JSON {page_id: {daf, side, basis, how_read}}) records what that look found.
 * --sections (JSON {book_id: [{from_page, to_page, section, how}]}) labels the works bound after a tractate
 * (Piskei Tosafot, Rosh, ...): they carry their own foliation, so "Berakhot 1a" must not land on the Rosh.
 */
import fs from 'node:fs';
import path from 'node:path';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const V = { א: 1, ב: 2, ג: 3, ד: 4, ה: 5, ו: 6, ז: 7, ח: 8, ט: 9, י: 10, כ: 20, ך: 20, ל: 30, מ: 40, ם: 40, נ: 50, ן: 50, ס: 60, ע: 70, פ: 80, ף: 80, צ: 90, ץ: 90, ק: 100, ר: 200, ש: 300, ת: 400 };
/** A Hebrew numeral as printed (סח, ט״ו, קכ״ג) -> number, or null if it is not one. */
export function hebNum(s) {
  const t = String(s || '').replace(/[״׳"'.\s:·]/g, '');
  if (!t || /[^א-ת]/.test(t)) return null;
  let n = 0; for (const ch of t) { if (!(ch in V)) return null; n += V[ch]; }
  return n;
}
const tag = (text, t) => (text.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) || [])[1]?.trim() ?? null;
const EY_TRACTATES = ['ברכות', 'פאה', 'דמאי', 'כלאים', 'שביעית', 'תרומות', 'מעשרות', 'מעשר שני', 'חלה', 'ערלה', 'ביכורים', 'בכורים', 'שבת', 'עירובין', 'ערובין', 'פסחים'];
const EN = { ברכות: 'Berakhot', פאה: 'Peah', דמאי: 'Demai', כלאים: 'Kilayim', שביעית: 'Sheviit', תרומות: 'Terumot', מעשרות: 'Maasrot', 'מעשר שני': 'Maaser Sheni', חלה: 'Hallah', ערלה: 'Orlah', ביכורים: 'Bikkurim', בכורים: 'Bikkurim', שבת: 'Shabbat', עירובין: 'Eruvin', ערובין: 'Eruvin', פסחים: 'Pesachim' };

function main() {
  const READS = path.resolve(arg('reads'));
  const man = fs.readFileSync(arg('manifest'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const books = JSON.parse(fs.readFileSync(arg('books'), 'utf8'));
  const nontext = new Map((arg('nontext') ? JSON.parse(fs.readFileSync(arg('nontext'), 'utf8')) : []).map((r) => [r.page_id, r]));
  const pilot = new Map((arg('pilot') ? JSON.parse(fs.readFileSync(arg('pilot'), 'utf8')) : []).map((r) => [r.page_id, r]));
  const over = arg('overrides') && fs.existsSync(arg('overrides')) ? JSON.parse(fs.readFileSync(arg('overrides'), 'utf8')) : {};
  const sections = arg('sections') ? JSON.parse(fs.readFileSync(arg('sections'), 'utf8')) : {};
  const sectionOf = (bid, n) => (sections[bid] || []).find((x) => n >= Math.min(x.from_page, x.to_page) && n <= Math.max(x.from_page, x.to_page));
  const rows = [], checks = [];
  for (const [bid, b] of Object.entries(books)) {
    const ps = man.filter((m) => m.book_id === bid).sort((x, y) => x.page_number - y.page_number);
    const info = new Map();
    for (const p of ps) {
      const f = path.join(READS, `${p.page_id}.txt`);
      const text = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
      info.set(p.page_number, { p, text, num: text ? tag(text, 'page-num') : null, header: text ? tag(text, 'header') : null, type: text ? tag(text, 'page-type') : null });
    }
    for (const p of ps) {
      const i = info.get(p.page_number);
      const base = { book_id: bid, page_id: p.page_id, page_number: p.page_number };
      let row;
      if (over[p.page_id]) row = { ...base, tractate: b.tractate, ...over[p.page_id] };
      else if (pilot.has(p.page_id)) { const r = pilot.get(p.page_id); row = { ...base, tractate: r.tractate, daf: r.daf, side: r.side, basis: r.basis === 'running-head-daf-no-side' ? 'running-head' : r.basis, how_read: `${r.how_read} (pilot v3#736)` }; }
      else if (nontext.has(p.page_id)) row = { ...base, tractate: null, daf: null, side: null, basis: 'none', page_type: nontext.get(p.page_id).page_type, how_read: 'non-text leaf, not read' };
      else if (!i.text) row = { ...base, tractate: null, daf: null, side: null, basis: 'none', how_read: 'no read' };
      else if (b.kind === 'ein-yaakov') {
        const h = i.header || '';
        const m = h.match(/(ירושלמי\s+)?(מעשר שני|[א-ת]+)\s+דף\s+([א-ת״׳"']+)/);
        const tr = EY_TRACTATES.find((t) => h.includes(t));
        const yer = /ירושלמי/.test(h);
        if (m && hebNum(m[3])) row = { ...base, tractate: `${yer ? 'Yerushalmi ' : ''}${EN[m[2]] || EN[tr] || m[2]}`, daf: String(hebNum(m[3])), side: null, basis: 'running-head', how_read: `running head "${h}"` };
        else row = { ...base, tractate: tr ? `${yer ? 'Yerushalmi ' : ''}${EN[tr]}` : null, daf: null, side: null, basis: 'none', how_read: `no daf in the running head${h ? ` "${h}"` : ''}${i.type && i.type !== 'text' ? `; page-type ${i.type}` : ''}` };
      } else {
        const n = hebNum(i.num);
        if (n) row = { ...base, tractate: b.tractate, daf: String(n), side: 'a', basis: 'printed', how_read: `folio ${i.num} printed` };
        else {
          const r = info.get(p.page_number + 1), ro = r && over[r.p.page_id];
          const rn = ro ? (ro.side === 'a' ? Number(ro.daf) : null) : r && !pilot.has(r.p.page_id) ? hebNum(r.num) : (r && pilot.get(r.p.page_id)?.side === 'a' ? Number(pilot.get(r.p.page_id).daf) : null);
          if (!i.num && rn) row = { ...base, tractate: b.tractate, daf: String(rn), side: 'b', basis: 'verso-of-printed-recto', recto_page: p.page_number + 1, how_read: `no folio printed; back of p${p.page_number + 1} (folio printed); scan runs back to front` };
          else row = { ...base, tractate: b.tractate, daf: null, side: null, basis: 'none', how_read: i.num ? `page-num "${i.num}" is not a Hebrew folio` : 'no folio printed, and the facing recto prints none' };
        }
      }
      const sec = row.tractate ? sectionOf(bid, p.page_number) : null;
      if (sec) { row.section = sec.section; row.section_how = sec.how; }
      rows.push(row);
    }
    // sequence check on printed folios: in a reversed scan the folio grows as the page number falls
    const pr = rows.filter((r) => r.book_id === bid && r.basis === 'printed').sort((x, y) => y.page_number - x.page_number);
    for (let k = 1; k < pr.length; k++) {
      if ((pr[k].section || null) !== (pr[k - 1].section || null)) continue; // a new work restarts or continues its own foliation
      const d = Number(pr[k].daf) - Number(pr[k - 1].daf), gap = pr[k - 1].page_number - pr[k].page_number;
      if (d !== 1 || gap !== 2) checks.push({ book_id: bid, from_page: pr[k - 1].page_number, from_daf: pr[k - 1].daf, to_page: pr[k].page_number, to_daf: pr[k].daf, note: d === 0 ? 'same folio twice (duplicate scan?)' : `folio step ${d} over ${gap} pages` });
    }
  }
  fs.writeFileSync(arg('out'), JSON.stringify(rows, null, 1));
  if (arg('checks')) fs.writeFileSync(arg('checks'), JSON.stringify(checks, null, 1));
  const cov = {}; for (const r of rows) { const k = `${r.book_id.slice(0, 8)} ${r.basis}`; cov[k] = (cov[k] || 0) + 1; }
  console.log(JSON.stringify(cov, null, 1)); console.log(`${checks.length} sequence checks`);
}
if (import.meta.url === `file://${process.argv[1]}`) main();
