#!/usr/bin/env node
// PRIOR ART: /root/jobs/talmud-print-734/bin/clean.py — the pilot's hand-run strip of trailing English parentheticals
// (58 lines, v3#736), job scratch, never committed, and it flagged nothing it could not strip. cli-ocr.mjs apply's
// chatter guard looks for a model's preamble or summary, not for an English note on a Hebrew text line. This is the
// check v3#743 runs on every zoned read before apply: strip what is a placement note, refuse what is still English.
/**
 * Strip check for zoned Talmud reads (v3#743).
 *
 *   node scripts/eval/talmud-print-736/strip-check.mjs --in=READ_DIR --out=WRITE_DIR [--report=FILE]
 *
 * Copies READ_DIR (prompts/, prompt-ref.json, every .meta.json) to WRITE_DIR and, for each <page_id>.txt:
 *  1. strips a trailing parenthetical with Latin letters on a text line ("ירמיה כה (beside ה׳ ממרום ישאג)") and a leading
 *     bracketed one ("[right margin, beside Tosafot] …"), and drops a text line that is nothing but such a note;
 *  2. FLAGS the page if any text line still holds a Latin-letter word after the library's markup is set aside. Markup
 *     lines (<warning>, <note>, <meta>, <vocab>, <header>, <page-num>, <scan-quality>, <language>, <script>,
 *     <page-type>, also when they run over several lines) and a bracketed description inside <unclear> (`<unclear>[illegible — N words]</unclear>`), and an `[illegible…]` mark after a
 *     partial reading, are allowed.
 * A flagged page's .txt is NOT copied to WRITE_DIR, so apply cannot write it; the report row says why. A page that
 * prints Latin letters (a Basel signature line) is cleared by eye: put the cleaned text in WRITE_DIR by hand.
 *  3. drops from each <warning> the sentences about how the model saw the page ("the tiles", "the overlap", "the seam"):
 *     a reader has no tiles; what such a sentence says about certainty is already in the <unclear> marks. A warning left
 *     empty is dropped.
 *  4. drops from each <warning> the sentence that names the passage by the standard foliation ("By its content this is
 *     Gittin 34b"): recalled, not printed, and wrong against the printed folio on 22 of 111 pages (see DAF_GUESS).
 *  5. drops the same recalled daf from <vocab> ("no folio number printed (by content 29b)"); a gloss equal to the
 *     printed Hebrew folio beside it is kept (see cleanVocab). Counted in daf_cut.
 * The report (JSONL) has one row per page: {page_id, stripped, dropped, warn_cut, daf_cut, flagged: [line...], ok}.
 */
import fs from 'node:fs';
import path from 'node:path';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const MARKUP = /^<(warning|meta|vocab|note|header|page-num|scan-quality|language|script|page-type)\b/;
const OPEN = /^<(warning|vocab|meta|header)\b[^>]*>/;
// A note is a bracket whose words are English. Markup inside it (<unclear>…</unclear>) is not English: testing the raw
// span made a bracketed Hebrew passage holding an <unclear> mark read as a note, and stripped it (8 on Ein Yaakov, v3#743).
const PAREN = /\s*\(([^()]*)\)\s*$/;
const LEAD = /^\s*\[([^\]]*)\]\s*/;
const untag = (s) => s.replace(/<\/?[a-z-]+[^>]*>/g, '');
const english = (s) => /[A-Za-z]{2,}/.test(untag(s));
const cut = (l, re) => { const m = l.match(re); return m && english(m[1]) ? l.replace(re, '') : l; };
const LATIN_WORD = /[A-Za-z]{2,}/;

const PROCESS = /\btiles?\b|\boverlap|\bseam\b|\bmagnif/i;
// The reader's own identification of the passage by the standard foliation ("By its content this is Gittin 34b",
// "the text matches Berakhot 49b–50a in the standard pagination"). It is recalled, not printed, and it disagreed with
// the printed folio (or the verso of the printed recto) on 22 of 111 Basel pages (v3#743): a reader would take it for
// the page's locus. The daf of a leaf comes from what the leaf prints (daf-list.mjs), so the sentence is cut.
// A "No folio number is printed" clause at its head is kept.
const DAF_GUESS = /\b(Berakhot|Gittin|Sanhedrin|Shabbat|Eruvin|Pesa[ck]?him|Bava Metzia)\s+\d+[ab]?\b|\bstandard\s+(\(Vilna\)\s+)?(folio|foliation|pagination|editions?\b|numbering|daf)|\bVilna\s+(folio|foliation|pagination|numbering)/i;
// The same identification in forms that name no tractate or say no "standard folio" ("The text is Sanhedrin, Perek
// Helek (end of 110b)", "the b side of folio 82 of Sanhedrin", "around 10b–11a", "Going by the text, it is the verso
// (60b)"): 9 more sentences on Sanhedrin, Gittin and Berakhot pages (v3#743). A bare daf number is cut only beside a
// recall cue, so a printed citation ("Etz Yosef cites Rashi on AZ 28a") or a gloss on a printed folio stays.
const DAF_NUM_W = /\b\d{1,3}[ab]\b|\bfolio\s+\d+|\b[ab] side of folio\b/i;
const RECALL_CUE = /\b(by|from|going by)\s+(its\s+|the\s+)?(content|text)\b|\bthe text (is|runs|matches|on the page)\b|\bstandard\b|\baround\b|\bVilna\b|\bidentification\b|\brange\b/i;
const isDafGuess = (s) => DAF_GUESS.test(s) || (DAF_NUM_W.test(s) && RECALL_CUE.test(s));
const NO_FOLIO = /^(No folio number is (printed|visible)[^;,.]*)/;

export function cleanWarnings(text) {
  let cut = 0, dafCut = 0;
  const t = text.replace(/<warning>([\s\S]*?)<\/warning>\n?/g, (whole, body) => {
    const sents = body.trim().split(/(?<=[.!?])\s+(?=[A-Z"“(])/);
    const keep = [];
    let afterDaf = false;
    for (const s of sents) {
      // "so page-num is left out": the tag's name means nothing to a reader
      const x = s.replace(/,?\s*(and\s+)?so\s+(no\s+)?(<?page-num>?|page number)\s+is\s+(left out|given)(\s+here)?/i, '').replace(/\s+([.;])$/, '$1');
      if (PROCESS.test(x)) { cut++; afterDaf = false; continue; }
      if (isDafGuess(x)) { dafCut++; afterDaf = true; const m = x.match(NO_FOLIO); if (m && !isDafGuess(m[1])) keep.push(`${m[1]}.`); continue; }
      // the sentence that only points back at a cut one ("That number is not on the page.")
      if (afterDaf && /^(That|This|The)\s+(number|identification|folio|daf)\b|^(But|However),?\s+(the page|it|that)\b|^The page (itself )?does not( print)?\b|^Check (them|it|this)\b|\bpoints to that folio\b/i.test(x)) { dafCut++; continue; }
      afterDaf = false;
      keep.push(x);
    }
    if (keep.length === sents.length && keep.every((x, i) => x === sents[i])) return whole;
    return keep.length ? `<warning>${keep.join(' ')}</warning>\n` : '';
  });
  return { text: t, cut, dafCut };
}

// Rule 5: the same recalled daf inside <vocab> ("no folio number printed (by content 29b)", "Vilna 23b–24a", "the text
// matches 14b"): 199 such clauses in the 725 reads of v3#743. A Western gloss is kept only where it is the value of the
// Hebrew folio printed beside it ("folio מב (42a)"); a side the leaf does not print (an Ein Yaakov "דף יב (12b)") loses
// its letter. Everything else that names a daf by number goes.
const HEB_VAL = { א: 1, ב: 2, ג: 3, ד: 4, ה: 5, ו: 6, ז: 7, ח: 8, ט: 9, י: 10, כ: 20, ך: 20, ל: 30, מ: 40, ם: 40, נ: 50, ן: 50, ס: 60, ע: 70, פ: 80, ף: 80, צ: 90, ץ: 90, ק: 100, ר: 200, ש: 300, ת: 400 };
const gematria = (s) => [...s.replace(/[׳״'"]/g, '')].reduce((a, ch) => (HEB_VAL[ch] ? a + HEB_VAL[ch] : NaN), 0);
const PRINTED_GLOSS = /((?:folio|דף)\s+(?:דף\s+)?([א-ת׳״"]+)\s*)\((\d+)([ab])?\)/g;
const DAF_NUM = String.raw`\d+[ab](?:\s*[–-]\s*\d+[ab]?)?|\d+\s*[–-]\s*\d+[ab]`;
const VOCAB_DAF = new RegExp(String.raw`(?:(?:the\s+)?(?:text|passage|contents?)\s+(?:corresponds\s+to|matches|of|is|=)\s+|(?:matches|corresponds\s+to|by\s+content|=)\s*|(?:standard|Vilna|likely|daf|folio|b\s+side,)\s+)*(?:(?:Berakhot|Gittin|Sanhedrin)\s+)?(?:${DAF_NUM})\b`, 'gi');

export function cleanVocab(text) {
  let vocabDafCut = 0;
  const t = text.replace(/<vocab>([\s\S]*?)<\/vocab>/g, (whole, body) => {
    const kept = [];
    let b = body.replace(PRINTED_GLOSS, (m, head, heb, num, side) => {
      if (gematria(heb) !== Number(num)) return m; // not the printed value: VOCAB_DAF removes the number below
      kept.push(`${head}(${num}${side === 'a' ? 'a' : ''})`);
      return `\u0000${kept.length - 1}\u0000`;
    });
    // a parenthesis that names a daf keeps only what the leaf shows ("verso"); "(verso, by content 29b)" -> "(verso)"
    b = b.replace(/\(([^()]*)\)/g, (m, inner) => {
      if (!new RegExp(DAF_NUM).test(inner)) return m;
      vocabDafCut++;
      const keep = [...new Set(inner.match(/\b(verso|recto)\b/gi) || [])].map((s) => s.toLowerCase());
      return keep.length ? `(${keep.join(', ')})` : '';
    });
    b = b.replace(VOCAB_DAF, () => { vocabDafCut++; return ''; }).replace(/\s*\bby content\b/gi, '');
    b = b.replace(/\(\s*[,;.]?\s*\)/g, '').replace(/\(\s*[,;]\s*/g, '(').replace(/\s*[,;]\s*\)/g, ')')
      .replace(/,\s*,/g, ',').replace(/,\s*\(/g, ' (').replace(/[ \t]{2,}/g, ' ').replace(/\s+([,;.)])/g, '$1').replace(/;\s*;/g, ';').replace(/[;,]\s*\./g, '.');
    b = b.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)]);
    return b === body ? whole : `<vocab>${b}</vocab>`;
  });
  return { text: t, vocabDafCut };
}

export function stripCheck(raw) {
  const w = cleanWarnings(raw);
  const { text: vtext, vocabDafCut } = cleanVocab(w.text);
  const { cut: warnCut } = w, dafCut = w.dafCut + vocabDafCut;
  const text = vtext;
  const out = [], flagged = [];
  let stripped = 0, dropped = 0, inside = null;
  for (const line of text.split('\n')) {
    if (inside) { out.push(line); if (line.includes(`</${inside}>`)) inside = null; continue; }
    if (MARKUP.test(line)) {
      out.push(line);
      const m = line.match(OPEN); if (m && !line.includes(`</${m[1]}>`)) inside = m[1];
      continue;
    }
    let l = line;
    const n = cut(cut(l, PAREN), LEAD);
    if (n !== l) { stripped++; l = n; if (!l.trim()) { dropped++; continue; } }
    // the prompt's own gap mark, also after a partial reading: <unclear>ויתורו׳ [illegible]</unclear> (Berakhot, v3#743)
    const bare = l.replace(/<unclear>\[[^\]]*\]<\/unclear>/g, '').replace(/\[illegible[^\]]*\]/gi, '').replace(/<\/?[a-z-]+[^>]*>/g, '');
    if (LATIN_WORD.test(bare)) flagged.push(line);
    out.push(l);
  }
  return { text: out.join('\n'), stripped, dropped, warnCut, dafCut, flagged };
}

async function main() {
  const IN = path.resolve(arg('in')), OUT = path.resolve(arg('out'));
  fs.mkdirSync(OUT, { recursive: true });
  const rows = [];
  for (const f of fs.readdirSync(IN)) {
    const p = path.join(IN, f);
    if (fs.statSync(p).isDirectory()) { fs.cpSync(p, path.join(OUT, f), { recursive: true }); continue; }
    if (!f.endsWith('.txt')) { fs.copyFileSync(p, path.join(OUT, f)); continue; }
    const id = f.replace(/\.txt$/, '');
    const r = stripCheck(fs.readFileSync(p, 'utf8'));
    const ok = r.flagged.length === 0;
    if (ok) fs.writeFileSync(path.join(OUT, f), r.text); else fs.rmSync(path.join(OUT, f), { force: true });
    rows.push({ page_id: id, stripped: r.stripped, dropped: r.dropped, warn_cut: r.warnCut, daf_cut: r.dafCut, flagged: r.flagged, ok });
  }
  if (arg('report')) fs.writeFileSync(arg('report'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log(`${rows.length} reads: ${rows.filter((r) => r.ok).length} pass, ${rows.filter((r) => !r.ok).length} flagged; ${rows.reduce((a, r) => a + r.stripped, 0)} placement notes stripped; ${rows.reduce((a, r) => a + r.warn_cut, 0)} process sentences and ${rows.reduce((a, r) => a + r.daf_cut, 0)} recalled-daf sentences cut from warnings`);
}
if (import.meta.url === `file://${process.argv[1]}`) await main();
