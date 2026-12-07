#!/usr/bin/env node
// PRIOR ART: scripts/catalog-coverage/ustc-imprint-check.mjs reads the imprint from OCR TEXT (and is owned by #1804's
// pass, so it cannot be edited now); scripts/eval/paddle-correct-6561/opus.mjs is the sealed one-image claude -p runner
// this copies its call shape from; scripts/eval/lib/contact-sheet.mjs tiles pages but labels no leaf. None reads the
// imprint off the page IMAGE when the OCR shows none, which is what #1842 measured and this stage does.
/**
 * USTC image check (#1842): a second way to read a book's imprint, from the page IMAGE, for the judged rows of
 * the USTC linker (`ustc-edition-link.mjs`) whose OCR showed no place and no printer.
 *
 * Up to five calls per book (two sheets, a read per named leaf, a compare per read), all `claude -p` on the box's subscription login (no API key, no Gemini):
 *   1. SHEET  one contact sheet of the first 8 and last 4 leaves (every leaf when 12 or fewer), each tile
 *             labelled with its leaf number: which leaf is the title page, which carries a colophon.
 *   2. READ   each named leaf at 1800 px, BLIND: the model is shown no catalogue record. It copies place,
 *             printer and year exactly as printed and says what kind of leaf it is. Handwriting, a binding
 *             label, a bookplate, a dealer's or library slip, a privilege, a letter's dateline or another work's
 *             title page are not an imprint, and the prompt says so.
 *   3. COMPARE one text-only call: the printed words against every candidate record of the row, unmarked and
 *             in a fixed shuffled order, field by field. The comparer does not know which record the judge chose.
 * Then code decides, not the model: an `agrees` stands only when the words the comparer says it matched are in
 * the blind transcription (`quoteInText`), the year is compared in code (`pageYear`), and nothing counts from a
 * leaf that is not a printed title page or colophon.
 *
 * Why blind: a reader shown "Basel" will find "Basileae" on a smudge. A reader shown nothing that writes
 * "Basileae" read it. Decoys then cost no image call: the same transcription is compared with another record.
 *
 * Output: the judge rows, each with `image_check` = { leaf, leaf_kind, place, printer, year (each
 * agrees | differs | not_printed), place_text, printer_text, year_text, title_text, leaves_read, model, date }.
 * It writes no database and decides nothing a reader sees; `imageAllowsEdition` is the rule a linker change
 * would call (#1842 step 10, after #1804 closes).
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/catalog-coverage/ustc-image-check.mjs \
 *     --in <judge.jsonl> --out <out.jsonl> --work <dir> [--only-unread] [--cap 300] [--parallel 6] [--model sonnet]
 *   --only-unread  only rows judged same_edition whose OCR imprint check read neither place nor printer
 *   --work         scratch folder: images, the call ledger (calls.jsonl; --cap counts it) and per-call answers,
 *                  so a second run resumes instead of paying again.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { quoteInText, foldLetters, pageYear } from './ustc-imprint-check.mjs';

export const FRONT = 8, BACK = 4;
export const IMPRINT_KINDS = new Set(['title_page', 'colophon']);
export const LEAF_KINDS = ['title_page', 'colophon', 'text_start', 'half_title', 'other_work_title', 'privilege', 'dedication', 'letter',
  'binding', 'endpaper', 'bookplate', 'library_or_dealer_slip', 'blank', 'other'];

// ---------- prompts ----------

/** `which`: what the sheet holds, in words ("every leaf of the book", "its first 8 leaves and its last 4"). */
export const SHEET_PROMPT = (which) => `You are helping find the imprint of an early printed book (1450-1700).

Open ./page.jpg in your working directory with the Read tool (the only tool you have). It is a contact sheet of leaves of ONE scanned book: ${which}. Each tile is labelled LEAF <n> in yellow on black.

Name the leaves worth reading at full size to find where the book PRINTS its place, printer or publisher, and year:
- "title": the leaf that is the book's own printed title page (not a binding, endpaper, bookplate, library slip, half-title, or a later section's title).
- "colophon": a leaf near the end whose printed text ends with a colophon or printer's device with an imprint.
If the first leaves hold no title page but a text begins (the book has lost its title page, or never had one), give the leaf where the text begins as "title". Give null when there is nothing of the kind.

Reply with one JSON object and nothing else:
{"title":<leaf number or null>,"colophon":<leaf number or null>,"why":"<= 20 words"}`;

export const READ_PROMPT = `You are transcribing the imprint of an early printed book (1450-1700) from one page image.

Open ./page.jpg in your working directory with the Read tool (the only tool you have).

1. What kind of leaf is it? One of: ${LEAF_KINDS.join(', ')}.
   "title_page" is the book's OWN printed title page; a later section's or another work's title page is "other_work_title". "colophon" is printed text at the end of a work naming where, by whom or when it was printed.
2. Copy, EXACTLY AS PRINTED on this page (old spelling, Latin forms, abbreviations kept), the place of printing, the printer or publisher, and the date. Use null for anything this page does not print.
   NOT an imprint, never copy them as one: handwriting of any kind (an owner's note, a librarian's pencil attribution), a binding or spine label, a bookplate or stamp, a dealer's or library slip, a modern cover sheet, a privilege or licence, a letter's or dedication's dateline. If such a thing names a place, printer or date, put it in "not_imprint" instead.
3. Copy the first 25 printed words of the title, as printed (null if this is not a title page).

Reply with one JSON object and nothing else:
{"leaf_kind":"<kind>","printed_imprint":true|false,"place":<string or null>,"printer":<string or null>,"date":<string or null>,"title_words":<string or null>,"not_imprint":<string or null>,"why":"<= 20 words"}`;

export const COMPARE_PROMPT = (read, recs) => `A book's imprint was copied from its title page or colophon, exactly as printed. Compare it with each catalogue record below, field by field. The records are listed in no particular order; judge each on its own.

AS PRINTED
place: ${read.place ?? '(not printed)'}
printer or publisher: ${read.printer ?? '(not printed)'}
date: ${read.date ?? '(not printed)'}
title: ${read.title_words ?? '(not copied)'}

RECORDS
${recs.map((r) => `${r.label}. ${r.author_1 || '(no author)'} | ${r.title} | imprint: ${r.imprint || ''} | place: ${r.place || ''} | printer: ${[r.printer_1, r.printer_2].filter(Boolean).join('; ')}`).join('\n')}

For each record and each field answer:
  "agrees"       the printed words name the same place / the same printer or publisher (a Latin and a vernacular form are the same: Basileae = Basel, Lugduni Batavorum = Leiden, Argentorati = Strasbourg, Froschouerus = Froschauer; a publisher "impensis" or "verlegt" counts as the printer or publisher)
  "differs"      the printed words name another place / another printer or publisher
  "not_printed"  the page prints nothing for that field
For "agrees" copy into "matched" the printed words you matched, letter for letter from AS PRINTED above.
"title": "same" (the same work, allowing old spelling and a shortened title), "other" (another work), or "unknown".
Do not compare the date; that is done elsewhere.

Reply with one JSON object and nothing else:
{"records":{"<label>":{"place":"agrees|differs|not_printed","printer":"agrees|differs|not_printed","title":"same|other|unknown","matched":{"place":<string or null>,"printer":<string or null>}}, ...}}`;

// ---------- pure parts (unit-tested) ----------

/** The last JSON object in a model answer: Sonnet sometimes corrects itself after a first answer. */
export function lastJson(text) {
  const s = String(text ?? '');
  for (let end = s.lastIndexOf('}'); end >= 0; end = s.lastIndexOf('}', end - 1)) {
    let depth = 0;
    for (let i = end; i >= 0; i--) {
      if (s[i] === '}') depth++;
      else if (s[i] === '{' && --depth === 0) {
        try { return JSON.parse(s.slice(i, end + 1)); } catch { break; }
      }
    }
  }
  return null;
}

/** Leaves for the contact sheet: first 8 and last 4 page numbers, or all of them. */
export const sheetLeaves = (nums) => (nums.length <= FRONT + BACK ? [...nums] : [...nums.slice(0, FRONT), ...nums.slice(-BACK)]);
export const sheetWhich = (nums) => (nums.length <= FRONT + BACK ? 'every leaf of the book' : `its first ${FRONT} leaves and its last ${BACK}`);

/**
 * The second sheet, asked only when the first found no printed imprint: leaves 9-16 (a title page after a run
 * of endpapers, flyleaves and inserted plates) and the 8 leaves before the last 4 (an incunable's colophon sits
 * before its register, blanks and binding). Leaves already on the first sheet are left out.
 */
export function sheetLeaves2(nums) {
  if (nums.length <= FRONT + BACK) return [];
  const first = new Set(sheetLeaves(nums));
  return [...new Set([...nums.slice(FRONT, 2 * FRONT), ...nums.slice(-(BACK + 8), -BACK)])].filter((n) => !first.has(n));
}
export const SHEET2_WHICH = `leaves ${FRONT + 1} to ${2 * FRONT} from its front and the 8 leaves before its last ${BACK} (the first leaves and the very last ones showed no printed imprint)`;

/** The leaves the sheet named, in reading order, title first; only numbers that are leaves of the book. */
export function namedLeaves(sheet, nums) {
  const have = new Set(nums);
  const out = [];
  for (const k of ['title', 'colophon']) { const n = Number(sheet?.[k]); if (Number.isInteger(n) && have.has(n) && !out.includes(n)) out.push(n); }
  return out;
}

/** A blind read, normalised: fields kept only when the leaf is a printed title page or colophon. */
export function cleanRead(v) {
  if (!v || typeof v !== 'object') return null;
  const kind = LEAF_KINDS.includes(v.leaf_kind) ? v.leaf_kind : 'other';
  const s = (x) => (x == null || String(x).trim() === '' || /^null$/i.test(String(x).trim()) ? null : String(x).trim().slice(0, 300));
  // A title page that prints no imprint still counts: its title wording is compared, and "prints nothing" is a finding.
  const counts = IMPRINT_KINDS.has(kind);
  const printed = counts && v.printed_imprint !== false;
  return {
    leaf_kind: kind, counts,
    place: printed ? s(v.place) : null, printer: printed ? s(v.printer) : null, date: printed ? s(v.date) : null,
    title_words: s(v.title_words), not_imprint: s(v.not_imprint),
  };
}

/**
 * One state per field from the comparer's answer for one record, checked against the transcription:
 * an "agrees" whose matched words are not in the printed text is not evidence (not_printed).
 * "differs" is kept as the comparer said it, but only when the page prints something for the field.
 */
export function fieldState(state, matched, printed) {
  if (!printed) return 'not_printed';
  if (state === 'agrees') return matched && quoteInText(matched, printed) ? 'agrees' : 'not_printed';
  if (state === 'differs') return 'differs';
  return 'not_printed';
}

/** Year in code: the printed date against the record's year. */
export function yearState(printedDate, recordYear) {
  const y = pageYear(printedDate);
  if (y == null || recordYear == null) return 'not_printed';
  return y === Number(recordYear) ? 'agrees' : 'differs';
}

/**
 * Combine the reads of one book (title page first, then colophon) against one record.
 * Each field takes the first leaf that prints it; any leaf that prints a differing value makes it differs.
 */
export function combine(reads, perLeafCompare, record) {
  const out = { leaf: null, leaf_kind: null, place: 'not_printed', printer: 'not_printed', year: 'not_printed', place_text: null, printer_text: null, year_text: null, title: 'unknown' };
  let titleFromTitlePage = false;
  for (const { leaf, read } of reads) {
    if (!read?.counts) continue;
    const cmp = perLeafCompare[leaf] ?? {};
    const st = {
      place: fieldState(cmp.place, cmp.matched?.place, read.place),
      printer: fieldState(cmp.printer, cmp.matched?.printer, read.printer),
      year: yearState(read.date, record.year),
    };
    const txt = { place: read.place, printer: read.printer, year: read.date };
    let used = false;
    for (const f of ['place', 'printer', 'year']) {
      if (st[f] === 'differs') { out[f] = 'differs'; out[`${f}_text`] = txt[f]; used = true; }
      else if (st[f] === 'agrees' && out[f] === 'not_printed') { out[f] = 'agrees'; out[`${f}_text`] = txt[f]; used = true; }
    }
    // The title page speaks for the work; a colophon only fills in when no title page judged it.
    if (read.leaf_kind === 'title_page' && (cmp.title === 'same' || cmp.title === 'other')) { if (out.title !== 'other') out.title = cmp.title; titleFromTitlePage = true; }
    else if (!titleFromTitlePage && (cmp.title === 'same' || (cmp.title === 'other' && out.title !== 'same'))) out.title = cmp.title;
    if (used && out.leaf == null) { out.leaf = leaf; out.leaf_kind = read.leaf_kind; }
  }
  return out;
}

/**
 * The rule a linker change would call: mirrors imprintAllowsEdition() in ustc-imprint-check.mjs. The printer
 * agrees, neither place nor year differs, the printer is not alone (the place or the year agrees too), and the
 * comparer did not call the printed title another work. The title clause is #1842's: in the gate, 12 of 13 decoys
 * the imprint alone let through were another book by the same printer in the same year, and one real row's
 * "title page" was a different work bound first.
 */
export function imageAllowsEdition(ic) {
  if (!ic || ic.title === 'other') return false;
  if (ic.place === 'differs' || ic.year === 'differs' || ic.printer !== 'agrees') return false;
  return ic.place === 'agrees' || ic.year === 'agrees';
}

/** A looser rule reported beside it: place OR printer agrees, nothing differs. Measured, not recommended alone. */
export function imageAllowsLoose(ic) {
  if (!ic || ic.title === 'other') return false;
  if (ic.place === 'differs' || ic.year === 'differs' || ic.printer === 'differs') return false;
  return ic.place === 'agrees' || ic.printer === 'agrees';
}

// ---------- leaf count (no model) ----------

const ROMAN = { m: 1000, d: 500, c: 100, l: 50, x: 10, v: 5, i: 1 };
const roman = (s) => { let t = 0; const r = s.toLowerCase(); for (let i = 0; i < r.length; i++) { const a = ROMAN[r[i]], b = ROMAN[r[i + 1]] ?? 0; t += a < b ? -a : a; } return t; };

/**
 * Printed SIDES (page images a full scan would hold, covers aside) a USTC pagination string implies.
 * "ff. [8] 474 [10]" = 492 leaves = 984 sides; "pp. [8] 30 [2]" = 40 sides; "pp. xvi, 200" = 216;
 * "col." counts two columns a side. Segments switch unit at each "ff."/"pp."/"col.". Null when no count.
 * "[2] blank" counts. A range "pp. 1-200" counts its end. Signatures alone ("sig. A-Z8") give null.
 */
export function sidesFromPagination(pag) {
  // USTC writes a misnumbered last page with its correction: "101 (= 110)", "397 [=794]". Count the correction only.
  const s = String(pag ?? '').toLowerCase().replace(/\d+\s*[([]\s*=\s*(\d+)\s*[)\]]/g, '$1');
  if (!/\b(ff|pp|p|f|fol|col|cols|leaves|pages)\b\.?/.test(s)) return null;
  let unit = 'pp', total = 0, any = false;
  const re = /\b(ff|fol|f|leaves|pp|p|pages|cols?)\b\.?|\[?\b(\d+)\s*[-–]\s*(\d+)\b\]?|\[?\b(\d+)\b\]?|\[?\b([mdclxvi]+)\b\]?/g;
  for (let m; (m = re.exec(s));) {
    if (m[1]) { unit = /^(ff|fol|f|leaves)$/.test(m[1]) ? 'ff' : /^col/.test(m[1]) ? 'col' : 'pp'; continue; }
    let n = 0;
    if (m[2]) n = +m[3];
    else if (m[4]) n = +m[4];
    else if (m[5] && /^[mdclxvi]+$/.test(m[5]) && m[5].length <= 8) n = roman(m[5]);
    if (!n) continue;
    any = true;
    total += unit === 'ff' ? 2 * n : unit === 'col' ? n / 2 : n;
  }
  return any ? Math.round(total) : null;
}

/**
 * How well our page count fits a record. Two readings of `books.pages_count`: SIDES (one image per page,
 * the usual scan) and OPENINGS (one image per two-page spread). A scan adds covers, endpapers and flyleaves and
 * sometimes lacks a blank, so a fit is our count minus the expected count in [-4, +16], or within -5% to +12%.
 * Calibrated on the #1842 gate's 237 verified rows with a countable pagination (205 of them fit, 86%); a first,
 * wider guess (ratio 0.85-1.25 or within 12) failed the second positive control, 985 images against 984 and
 * 1,096 sides.
 */
export function countFit(ourCount, pag, reading = 'sides') {
  const sides = sidesFromPagination(pag);
  if (!sides || !ourCount) return null;
  const expected = reading === 'openings' ? sides / 2 : sides;
  const diff = ourCount - expected, rel = diff / expected;
  return { expected, ratio: ourCount / expected, fits: (diff >= -4 && diff <= 16) || (rel >= -0.05 && rel <= 0.12) };
}

/**
 * Leaf-count tie-break among candidates: returns the sn when exactly one candidate fits, else null, with the
 * reason. Candidates with no countable pagination make it unable to decide.
 */
export function leafTieBreak(ourCount, candidates, reading = 'sides') {
  const fits = [], unknown = [];
  for (const c of candidates) {
    const f = countFit(ourCount, c.pagination, reading);
    if (!f) unknown.push(c.sn); else if (f.fits) fits.push(c.sn);
  }
  if (unknown.length) return { sn: null, why: 'no_count', fits, unknown };
  if (fits.length === 1) return { sn: fits[0], why: 'one_fits', fits, unknown };
  return { sn: null, why: fits.length ? 'several_fit' : 'none_fit', fits, unknown };
}

/** Fixed shuffle of a row's candidates, labelled A, B, …: the comparer is never told which one the judge chose. */
export function labelRecords(bookId, recs) {
  const h = (sn) => crypto.createHash('sha256').update(`${bookId}:${sn}`).digest('hex');
  return [...recs].sort((a, b) => (h(a.sn) < h(b.sn) ? -1 : 1)).map((r, i) => ({ ...r, label: String.fromCharCode(65 + i) }));
}

// ---------- I/O (not unit-tested) ----------

const UA = { 'user-agent': 'Mozilla/5.0 (Source Library catalogue check)' };
const sized = (u, px) => (/\/full\/(full|max)\/0\/default\.jpg$/.test(u) ? u.replace(/\/full\/(full|max)\/0\//, `/full/!${px},${px}/0/`) : u);
const KEY = (() => { try { return fs.readFileSync('/root/.sl-internal-key', 'utf8').trim(); } catch { return null; } })();
const viaProxy = (u, px) => `https://sourcelibrary.org/api/image?url=${encodeURIComponent(u)}&w=${px}&q=85`;

/** One page image, long side px. Some hosts refuse the job boxes (e-rara answers 403); the site's own image proxy serves them. */
export async function fetchImage(urls, px) {
  const sharp = (await import('sharp')).default;
  for (const u of urls.filter(Boolean)) {
    for (const v of [...new Set([sized(u, px), u]), ...(KEY ? [viaProxy(u, px)] : [])]) {
      try {
        const r = await fetch(v, { headers: v.startsWith('https://sourcelibrary.org/') ? { ...UA, authorization: `Bearer ${KEY}` } : UA, signal: AbortSignal.timeout(90000) });
        if (!r.ok) continue;
        return await sharp(Buffer.from(await r.arrayBuffer())).rotate().resize(px, px, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
      } catch { /* next */ }
    }
  }
  return null;
}

export async function buildSheet(pages, file) {
  const sharp = (await import('sharp')).default;
  const CELL = 440, cols = 4;
  const tiles = [];
  for (const p of pages) {
    const buf = await fetchImage([p.archived_photo, p.photo], 900);
    const img = buf ? await sharp(buf).resize(CELL, CELL - 34, { fit: 'contain', background: '#fff' }).toBuffer()
      : await sharp({ create: { width: CELL, height: CELL - 34, channels: 3, background: '#eee' } }).jpeg().toBuffer();
    const svg = Buffer.from(`<svg width="${CELL}" height="34"><rect width="${CELL}" height="34" fill="#000"/><text x="10" y="25" font-family="DejaVu Sans, sans-serif" font-size="24" fill="#ff0">LEAF ${p.page_number}</text></svg>`);
    tiles.push({ img, svg, ok: !!buf });
  }
  const composites = [];
  tiles.forEach((t, i) => { const left = (i % cols) * CELL, top = Math.floor(i / cols) * CELL; composites.push({ input: t.svg, left, top }, { input: t.img, left, top: top + 34 }); });
  await sharp({ create: { width: cols * CELL, height: Math.ceil(tiles.length / cols) * CELL, channels: 3, background: '#fff' } }).composite(composites).jpeg({ quality: 82 }).toFile(file);
  return tiles.filter((t) => !t.ok).length;
}

function cleanEnv() { const e = { ...process.env }; for (const k of Object.keys(e)) if (/^ANTHROPIC_|^CLAUDE_CODE_USE_|^OPENROUTER/.test(k)) delete e[k]; return e; }

/** One claude -p call; with an image, the model may Read ./page.jpg and nothing else; without, no tools. */
export function callClaude({ prompt, image = null, model = 'sonnet', ws }) {
  return new Promise((resolve) => {
    fs.mkdirSync(ws, { recursive: true });
    if (image) fs.copyFileSync(image, path.join(ws, 'page.jpg'));
    const args = ['-p', prompt, '--model', model, '--output-format', 'json', '--max-turns', image ? '4' : '1',
      ...(image ? ['--allowedTools', 'Read'] : []), '--disallowedTools', `${image ? '' : 'Read,'}Bash,Edit,Write,WebFetch,WebSearch,Agent,Task,Glob,Grep`];
    const t0 = Date.now();
    const p = spawn('claude', args, { cwd: ws, env: cleanEnv() });
    let out = '', err = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => p.kill('SIGKILL'), 300000);
    p.on('close', (code) => {
      clearTimeout(timer); let j = {}; try { j = JSON.parse(out); } catch { /* error below */ }
      fs.rmSync(ws, { recursive: true, force: true });
      resolve({ text: j.result || '', model: Object.keys(j.modelUsage || {}).join(',') || model, secs: (Date.now() - t0) / 1000, usd: j.total_cost_usd ?? null, error: code === 0 && !j.is_error ? null : (err || out).slice(-300) });
    });
  });
}

/** A call with a ledger and a cache: an answer already on disk is not paid for again; --cap counts the ledger. */
export function makeCaller({ work, cap, model }) {
  const ledger = path.join(work, 'calls.jsonl'), cache = path.join(work, 'answers');
  fs.mkdirSync(cache, { recursive: true });
  const used = () => (fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8').split('\n').filter(Boolean).length : 0);
  return async function ask(kind, key, prompt, image) {
    const uid = crypto.createHash('sha256').update(`${kind}:${key}:${model}`).digest('hex').slice(0, 16);
    const f = path.join(cache, `${uid}.json`);
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
    if (used() >= cap) throw new Error('CAP');
    fs.appendFileSync(ledger, JSON.stringify({ uid, kind, at: new Date().toISOString() }) + '\n');
    const r = await callClaude({ prompt, image, model, ws: path.join(work, 'ws', uid) });
    if (/usage limit|rate limit|quota/i.test(r.error || '')) throw new Error(`LIMIT ${r.error}`);
    const row = { ...r, json: lastJson(r.text), kind, date: new Date().toISOString() };
    if (!r.error) fs.writeFileSync(f, JSON.stringify(row));
    return row;
  };
}

/**
 * The whole stage for one judged row. `extra` = more records to compare (decoys in an eval; none in the linker).
 * `knownLeaf` skips the contact sheet (a positive control reads the leaf the OCR check cited).
 */
export async function checkRow(r, { pagesColl, ask, work, extra = [], knownLeaf = null, model = 'sonnet' }) {
  const ps = await pagesColl.find({ book_id: r.book_id }, { projection: { page_number: 1, photo: 1, archived_photo: 1 } }).sort({ page_number: 1 }).toArray();
  const nums = ps.map((p) => p.page_number), byN = new Map(ps.map((p) => [p.page_number, p]));
  const imgDir = path.join(work, 'img'); fs.mkdirSync(imgDir, { recursive: true });
  const bookKey = crypto.createHash('sha256').update(`iv:${r.book_id}`).digest('hex').slice(0, 14);
  let leaves, sheet = null;
  if (knownLeaf != null) leaves = byN.has(knownLeaf) ? [knownLeaf] : [];
  else {
    const sl = sheetLeaves(nums);
    const sf = path.join(imgDir, `s-${bookKey}.jpg`);
    if (!fs.existsSync(sf)) { const failed = await buildSheet(sl.map((n) => byN.get(n)), sf); if (failed > sl.length / 2) { fs.rmSync(sf); return { ...r, image_check: { error: 'images_unavailable' } }; } }
    const a = await ask('sheet', r.book_id, SHEET_PROMPT(sheetWhich(nums)), sf);
    sheet = a.json; leaves = namedLeaves(sheet, nums);
  }
  const reads = [];
  const readLeaves = async (ns) => {
    for (const n of ns) {
      if (reads.some((x) => x.leaf === n)) continue;
      const lf = path.join(imgDir, `l-${crypto.createHash('sha256').update(`iv:${r.book_id}:${n}`).digest('hex').slice(0, 14)}.jpg`);
      if (!fs.existsSync(lf)) { const p = byN.get(n); const buf = await fetchImage([p.archived_photo, p.photo], 1800); if (!buf) continue; fs.writeFileSync(lf, buf); }
      const a = await ask('read', `${r.book_id}:${n}`, READ_PROMPT, lf);
      reads.push({ leaf: n, read: cleanRead(a.json), raw: a.json });
    }
  };
  await readLeaves(leaves);
  const printedSomething = () => reads.some((x) => x.read?.place || x.read?.printer || x.read?.date);
  let sheet2 = null;
  if (knownLeaf == null && !printedSomething()) {
    const s2 = sheetLeaves2(nums);
    if (s2.length) {
      const sf2 = path.join(imgDir, `s2-${bookKey}.jpg`);
      if (!fs.existsSync(sf2)) await buildSheet(s2.map((n) => byN.get(n)), sf2);
      const a = await ask('sheet2', r.book_id, SHEET_PROMPT(SHEET2_WHICH), sf2);
      sheet2 = a.json;
      await readLeaves(namedLeaves(sheet2, s2));
    }
  }
  const recs = labelRecords(r.book_id, [...(r.candidates ?? []), ...extra]);
  const perRecord = Object.fromEntries(recs.map((c) => [c.sn, {}]));
  for (const { leaf, read } of reads) {
    if (!read?.counts || !(read.place || read.printer || read.title_words)) continue;
    const a = await ask('compare', `${r.book_id}:${leaf}:${recs.map((c) => c.sn).join(',')}`, COMPARE_PROMPT(read, recs), null);
    for (const c of recs) perRecord[c.sn][leaf] = a.json?.records?.[c.label] ?? {};
  }
  const checks = Object.fromEntries(recs.map((c) => [c.sn, combine(reads, perRecord[c.sn], c)]));
  const chosen = checks[r.sn] ?? null;
  return {
    ...r,
    image_check: chosen && {
      ...chosen,
      title_text: reads.find((x) => x.read?.title_words)?.read.title_words ?? null,
      leaves_read: reads.map((x) => ({ leaf: x.leaf, leaf_kind: x.read?.leaf_kind ?? null, counts: !!x.read?.counts, not_imprint: x.read?.not_imprint ?? null })),
      sheet, sheet2, model, date: new Date().toISOString().slice(0, 10),
    },
    image_check_all: checks,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  const arg = (k, d = null) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
  const IN = arg('in'), OUT = arg('out'), WORK = arg('work');
  if (!IN || !OUT || !WORK) { console.error('usage: --in <judge.jsonl> --out <out.jsonl> --work <dir> [--only-unread] [--cap 300] [--parallel 6] [--model sonnet]'); process.exit(2); }
  const model = arg('model', 'sonnet'), cap = +arg('cap', 300), par = +arg('parallel', 6);
  let rows = fs.readFileSync(IN, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  if (argv.includes('--only-unread')) rows = rows.filter((r) => r.verdict === 'same_edition' && r.imprint_check?.place === 'not_on_page' && r.imprint_check?.printer === 'not_on_page');
  const done = new Set(fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).book_id) : []);
  const { MongoClient } = await import('mongodb');
  const mc = new MongoClient(process.env.MONGODB_URI); await mc.connect();
  const pagesColl = mc.db('bookstore').collection('pages');
  const ask = makeCaller({ work: WORK, cap, model });
  const todo = rows.filter((r) => !done.has(r.book_id)); let i = 0, stop = null;
  console.log(`${todo.length} rows to check (${done.size} done)`);
  await Promise.all(Array.from({ length: par }, async () => {
    while (i < todo.length && !stop) {
      const r = todo[i++];
      try { const o = await checkRow(r, { pagesColl, ask, work: WORK, model }); fs.appendFileSync(OUT, JSON.stringify(o) + '\n'); const ic = o.image_check; console.log(r.book_id, ic ? `${ic.place}/${ic.printer}/${ic.year} leaf ${ic.leaf}` : 'no check'); }
      catch (e) { if (/^(CAP|LIMIT)/.test(e.message)) stop = e.message; else console.log(r.book_id, 'ERR', e.message.slice(0, 120)); }
    }
  }));
  await mc.close();
  console.log(stop ? `STOPPED: ${stop}` : 'DONE');
}
