#!/usr/bin/env node
/**
 * PRIOR ART: scripts/maintenance/loeb-facing-census.mjs (v2#8321) already finds facing-page
 * LOEBS and writes `books.facing_translation`, which src/lib/facing-translation.ts reads to pair
 * the leaves, turn the reader by opening and serve the printed English as the translation. It
 * looks only at books whose title or publisher says Loeb or Heinemann, only at English, and only
 * at 1912-1930. It cannot see a Greek text with a facing Latin version, a Syriac one with Latin,
 * or an English facing edition from another series. This script is the series-blind,
 * language-blind census that says how many of those we hold; it writes nothing and is a
 * candidate list for that flag, not a second flag. scripts/audit/detect-book-languages.mjs
 * (#4117) counts pages per language but not their ORDER, so a facing edition and a Latin book
 * with a Greek appendix read the same; its page-tag parsing is copied here.
 *
 * WHY: a facing-page edition prints the original on one leaf and a translation opposite. The
 * reader wants the two leaves as one opening and the printed translation credited to its
 * translator. Outside the flagged Loebs we treat each leaf as a separate page of one text in one
 * language: the reader turns one leaf at a time, and each side gets its own machine English,
 * including the side that is already a translation of the other.
 *
 * MEASURED 2026-11-20 on the mirror (82,702 books, 62,546 with 20+ tagged pages):
 *   facing 460 (374 live), same_page 654 (462 live), two_languages 2,799 (1,907 live).
 *   Against the Loeb census: 79 of its 80 live flagged books come out `facing` here (the one
 *   miss alternates on 6% of pages). 295 live `facing` books carry no flag; 78 of them have
 *   English on one side, 217 do not (Greek+Latin 108, French+Latin 28, German+Latin 14).
 *   By eye, two consecutive leaves each: 5 of 6 `facing` books opened are an original facing its
 *   translation; the sixth showed plates at the leaves drawn.
 *   `same_page` is NOT mostly facing editions: by scan shape (pages.image_width/height, which the
 *   mirror does not carry) 39 of 462 live books are unsplit two-leaf spreads (31 of them Loebs),
 *   39 are mixed and 375 are single leaves that print two languages on one page (verse with its
 *   translation beneath, columns, German prose full of Latin).
 *
 * WHAT IT MEASURES, per book, from the per-page <language> tag the OCR model wrote:
 *   - the two most common primary languages A and B (compared by family, so Chinese and
 *     Classical Chinese are one);
 *   - ALTERNATION: pages inside a run of at least RUN consecutive pages that switch A/B/A/B.
 *     This is the signature of a facing-page edition and of nothing else we hold;
 *   - SAME PAGE: pages whose own tag names both A and B (columns, interlinear glosses, or a
 *     spread that was never split into two leaves).
 *
 * VERDICTS
 *   facing         alternating pages >= 20 and >= 25% of tagged pages
 *   same_page      both languages named on >= 40% of tagged pages (and not facing)
 *   two_languages  each language on >= 15% of pages, but in blocks, not alternating
 *   (anything else is not reported)
 *
 * NEVER WRITES to a database. Reads the local corpus mirror only (zero Atlas load).
 *
 * Usage:
 *   node scripts/audit/facing-page-editions.mjs                       # whole mirror
 *   node scripts/audit/facing-page-editions.mjs --book-id=<id>        # one book, with its page sequence
 *   node scripts/audit/facing-page-editions.mjs --mirror=DIR --out=FILE --run=6
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseLanguageField, languageFamily } from '../lib/language-normalize.mjs';

const arg = (name, dflt) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : dflt;
};
const MIRROR = arg('mirror', path.join(os.homedir(), 'sl-corpus'));
const OUT = arg('out', 'scripts/output/facing-page-editions.jsonl');
const RUN = Number(arg('run', 6));
const ONE = arg('book-id', null);
const MIN_TAGGED = 20;

const famCache = new Map();
/** A page's tag -> the language families it names, in the order written. */
function familiesOf(raw) {
  if (famCache.has(raw)) return famCache.get(raw);
  let out = [];
  try { out = [...new Set(parseLanguageField(raw).map((l) => languageFamily(l)).filter(Boolean))]; } catch { out = []; }
  famCache.set(raw, out);
  return out;
}

/** Read one mirror file into [{ p, fams }] ordered by page number, without parsing the whole line. */
function pagesOf(file) {
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    const pm = line.match(/^\{"p":(\d+)/);
    const tm = line.slice(0, 700).match(/<language>([^<]{0,80})<\/language>/);
    if (!pm || !tm) continue;
    const fams = familiesOf(tm[1].trim());
    if (fams.length) rows.push({ p: Number(pm[1]), fams });
  }
  return rows.sort((a, b) => a.p - b.p);
}

export function profile(rows, run = RUN) {
  const primary = {};
  for (const r of rows) primary[r.fams[0]] = (primary[r.fams[0]] || 0) + 1;
  const ranked = Object.entries(primary).sort((a, b) => b[1] - a[1]);
  if (ranked.length < 2) return null;
  const [A, B] = [ranked[0][0], ranked[1][0]];
  const n = rows.length;
  // Pages in alternating runs: consecutive page numbers, primary language switching each page.
  let alt = 0, longest = 0, start = 0;
  const flush = (end) => { const len = end - start; if (len >= run) { alt += len; longest = Math.max(longest, len); } };
  for (let i = 1; i <= rows.length; i++) {
    const ok = i < rows.length
      && rows[i].p === rows[i - 1].p + 1
      && rows[i].fams[0] !== rows[i - 1].fams[0]
      && [A, B].includes(rows[i].fams[0]) && [A, B].includes(rows[i - 1].fams[0]);
    if (!ok) { flush(i); start = i; }
  }
  const both = rows.filter((r) => r.fams.includes(A) && r.fams.includes(B)).length;
  // Which side each language sits on, inside the alternation (page-number parity).
  const parity = { [A]: [0, 0], [B]: [0, 0] };
  for (const r of rows) if (parity[r.fams[0]]) parity[r.fams[0]][r.p % 2]++;
  return {
    tagged: n, A, B, share_A: +(primary[A] / n).toFixed(3), share_B: +(primary[B] / n).toFixed(3),
    alt_pages: alt, alt_share: +(alt / n).toFixed(3), longest_run: longest,
    both_pages: both, both_share: +(both / n).toFixed(3),
    A_on_even_share: +(parity[A][0] / Math.max(1, parity[A][0] + parity[A][1])).toFixed(2),
  };
}

export function verdict(p) {
  if (!p) return null;
  if (p.alt_pages >= 20 && p.alt_share >= 0.25) return 'facing';
  if (p.both_share >= 0.4) return 'same_page';
  if (p.share_B >= 0.15) return 'two_languages';
  return null;
}

if (ONE) {
  const rows = pagesOf(path.join(MIRROR, 'books', `${ONE}.jsonl`));
  const p = profile(rows);
  console.log(JSON.stringify({ verdict: verdict(p), ...p }, null, 1));
  console.log(rows.slice(0, 400).map((r) => `${r.p}:${r.fams.join('+')}`).join(' '));
  process.exit(0);
}

const meta = new Map();
for (const line of fs.readFileSync(path.join(MIRROR, 'books.jsonl'), 'utf8').split('\n')) {
  if (!line) continue;
  try { const b = JSON.parse(line); meta.set(b.id, b); } catch { /* skip a half-written line */ }
}
const files = fs.readdirSync(path.join(MIRROR, 'books')).filter((f) => f.endsWith('.jsonl'));
fs.mkdirSync(path.dirname(OUT), { recursive: true });
const out = fs.createWriteStream(OUT);
const counts = { books: 0, judged: 0, facing: 0, same_page: 0, two_languages: 0 };
const live = { facing: 0, same_page: 0, two_languages: 0 };
const pairs = {};
for (const f of files) {
  counts.books++;
  if (counts.books % 5000 === 0) console.error(`${counts.books}/${files.length} facing=${counts.facing} same_page=${counts.same_page}`);
  const id = f.slice(0, -6);
  let rows;
  try { rows = pagesOf(path.join(MIRROR, 'books', f)); } catch { continue; }
  if (rows.length < MIN_TAGGED) continue;
  counts.judged++;
  const p = profile(rows);
  const v = verdict(p);
  if (!v) continue;
  counts[v]++;
  const b = meta.get(id) || {};
  const isLive = b.visible === true && (b.pages_count || 0) > 0;
  if (isLive) live[v]++;
  if (v === 'facing') { const k = [p.A, p.B].sort().join(' + '); pairs[k] = (pairs[k] || 0) + 1; }
  out.write(JSON.stringify({ id, verdict: v, live: isLive, title: b.title, author: b.author, catalogued: b.language, published: b.published, pages_count: b.pages_count, pages_translated: b.pages_translated, ...p }) + '\n');
}
out.end();
console.log(JSON.stringify({ mirror: MIRROR, out: OUT, run: RUN, counts, live, facing_language_pairs: Object.entries(pairs).sort((a, b) => b[1] - a[1]).slice(0, 25) }, null, 1));
