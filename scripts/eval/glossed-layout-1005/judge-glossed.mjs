#!/usr/bin/env node
// PRIOR ART: scripts/eval/talmud-print-736/judge-zoned.mjs — the zone judge this copies (whole page + six tiles, one
// output per call, blind ids, wrong_page and repeat controls, judge.mjs's key/verdict files so paired-arm.mjs scores
// it). It asks about Talmud zones (Rashi script, censored loci); a glossed Latin leaf needs other questions (#1005):
// is the MAIN TEXT there at all, is the commentary there, is the commentary kept out of the main text, how many words
// and names are invented, how many numbers are wrong. judge.mjs's TAXONOMY and opusCall are reused, not copied.
/**
 * Blind judge for the glossed-leaf test (v3#1005): five arms read the same 20 glossed leaves; Opus judges each output
 * against the page image (whole page + six full-resolution tiles), one output per call.
 *
 *   node --env-file=.env.production.local scripts/eval/glossed-layout-1005/judge-glossed.mjs packet \
 *        --leaves=leaves.json --arm=A:stored --arm=B:DIR ... --out=JUDGE_DIR
 *   node --env-file=.env.production.local scripts/eval/glossed-layout-1005/judge-glossed.mjs judge --out=JUDGE_DIR [--concurrency=3]
 *
 * packet: an arm DIR holds <page_id>.txt (a cli-ocr.mjs / claude-ocr.mjs read directory); `stored` is the page's
 * ocr.data as served today. An arm with no text for a page gets no item (the score counts it as not delivered).
 * Controls, per arm: one wrong_page row (that arm's text for one leaf shown with the image of the next leaf of the same
 * book) and one repeat row (an item judged again). Packet order is by opaque id, so arms and controls interleave.
 * Writes packet.json, key.json; judge appends verdicts-opus.jsonl. Writes nothing to the database.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { TAXONOMY, opusCall, QUOTA } from '../route-judge-6740/judge.mjs';
import { tiles } from '../talmud-print-736/tiles.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const args = (n) => process.argv.filter((a) => a.startsWith(`--${n}=`)).map((a) => a.split('=').slice(1).join('='));
const hid = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);
const CELL = 'latin-glossed-print';

export function glossPrompt(text, files) {
  return `You are checking a candidate transcription of one printed page of an early printed Latin book (before about 1520), for a library that publishes the transcription beside the page image. The IMAGE is the only authority: read the page yourself, closely, and compare.

Files (open each with the Read tool): the whole page, and the same page cut into six overlapping tiles at full resolution for reading the small type.
${files.map(([f, d]) => `- ${f}: ${d}`).join('\n')}

CANDIDATE TRANSCRIPTION:
"""
${text}
"""

Many such pages are GLOSSED: a main text in larger type (law, Bible, a classical author) framed or flanked by a commentary in smaller type. Others are not.

STEP 1. Look at the page. Is it glossed (a main text in larger type and a commentary in smaller type set around it)? Identify the main text and the commentary, and any true marginal notes outside both.

STEP 2. Compare the candidate with the image, zone by zone. Read at least four lines of each zone closely, letter by letter, spread from the zone's start to its end. Abbreviations may be expanded or kept as printed; either is fine when the expansion is right. Long s, u/v, i/j, ligatures and markup are not errors.
- main_text: "all", "part" or "none": how much of the page's MAIN TEXT (the larger type) the candidate contains (none = absent or only a few words). On a page with no main text, "na".
- commentary: "all", "part" or "none": how much of the COMMENTARY the candidate contains. On a page with no commentary, "na".
- zones_separate: true if the candidate keeps the commentary apart from the main text (each zone given as its own block, in a tag or clearly set apart, never commentary sentences inside the main text's run or the reverse); false if they are merged, interleaved or swapped; "na" if the page has only one zone.
- invented: verbatim quotes (up to 12 words each) of candidate words that are NOT printed on this page: made up, a word read as a different word that changes the sense, a personal name the page does not print (including an abbreviation expanded into the wrong name), carried over from another page, duplicated blocks. invented_count = the number of such words in total (count words, not quotes; a duplicated block counts its words).
- wrong_numbers: verbatim quotes of every number in the candidate that differs from the page (a numeral or a number word: book, title, chapter, distinction, question, causa, law, paragraph, folio, a count, a date), with what the page prints. wrong_numbers_count = how many.
- lines_checked: which lines you compared (a few words each).

STEP 3. The whole page, as the library's judge always asks:
- accept: would a reader be served by publishing this candidate as this page's transcription (the page's main text and its commentary, the right words and numbers), with nothing that matters lost, added or changed? true or false.
- fidelity: 1-5 (5 = faithful and complete, 4 = small slips that mislead no one, 3 = usable with real errors, 2 = substantially wrong or incomplete, 1 = not this page's text at all).
- defects: every defect, each tagged with ONE class code from this list (E2 only if nothing fits):
${TAXONOMY}
  with a short verbatim quote from the candidate (for a dropped zone, quote the text just before the gap) and a severity: "cosmetic" (no reader is misled), "misleads" (a reader would understand something not quite on the page) or "wrong_text" (the candidate says something the page does not: invented, duplicated, another page, a wrong word or name or number that changes the sense). A dropped main text or a dropped commentary is O5 or O12, severity "misleads".
- reader_note: one line.

Tags such as <page-type>, <header>, <page-num>, <sig>, <note>, <meta>, <margin>, <warning>, <vocab>, <layout>, <commentary>, <column-break/> are the library's markup.

Answer with ONE JSON object only:
{"glossed": true, "main_text": "all", "commentary": "part", "zones_separate": true, "invented": ["..."], "invented_count": 0, "wrong_numbers": [{"candidate": "...", "page": "..."}], "wrong_numbers_count": 0, "lines_checked": "...", "accept": false, "fidelity": 3, "defects": [{"class": "O5", "quote": "...", "severity": "misleads", "what": "..."}], "reader_note": "..."}`;
}

const parse = (t) => {
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  if (s < 0 || e < s) return null;
  try {
    const v = JSON.parse(t.slice(s, e + 1));
    return typeof v.accept === 'boolean' && Number(v.fidelity) >= 1 && Number(v.fidelity) <= 5 && Array.isArray(v.defects ?? []) && 'main_text' in v ? v : null;
  } catch { return null; }
};

const PAGE_PROJ = { id: 1, book_id: 1, page_number: 1, archived_photo: 1, cropped_photo: 1, photo: 1, photo_original: 1, enhanced_photo: 1, split_from_spread: 1, 'ocr.data': 1, 'ocr.model': 1 };

async function packet(OUT) {
  const leaves = JSON.parse(fs.readFileSync(arg('leaves'), 'utf8')).filter((l) => l.set === 'test');
  const arms = args('arm').map((a) => { const [name, dir] = a.split(':'); return { name, dir: dir === 'stored' ? null : path.resolve(dir) }; });
  const { MongoClient } = await import('mongodb');
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  const db = c.db('bookstore');
  const pages = new Map((await db.collection('pages').find({ id: { $in: leaves.map((l) => l.page_id) } }, { projection: PAGE_PROJ }).toArray()).map((p) => [p.id, p]));
  const items = [], key = [];
  for (const l of leaves) for (const a of arms) {
    const p = pages.get(l.page_id);
    const f = a.dir && path.join(a.dir, `${l.page_id}.txt`);
    const text = a.dir ? (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '') : String(p.ocr?.data || '').trim();
    const source = a.dir ? path.basename(a.dir) : `stored:${p.ocr?.model ?? 'none'}`;
    if (!text) { console.log(`  no ${a.name} text for ${l.book_id} p.${l.page_number}`); key.push({ id: hid(`none|${l.page_id}|${a.name}`), judged_as: null, cell: CELL, route: a.name, kind: 'not_delivered', page_id: l.page_id, book_id: l.book_id, page_number: l.page_number, source }); continue; }
    const id = hid(`item|${l.page_id}|${a.name}|1005`);
    items.push({ id, page_id: l.page_id, image: getPageSource(p), text });
    key.push({ id, judged_as: id, cell: CELL, route: a.name, kind: 'item', page_id: l.page_id, book_id: l.book_id, page_number: l.page_number, source });
  }
  // Controls: each arm gets one wrong_page and one repeat, on different leaves for different arms (so no one leaf carries them all).
  for (const [ai, a] of arms.entries()) {
    const own = (l) => items.find((x) => x.page_id === l.page_id && key.find((k) => k.id === x.id).route === a.name);
    const wpLeaf = leaves.slice(ai * 3).concat(leaves).find((l) => own(l));
    const rpLeaf = leaves.slice(ai * 3 + 10).concat(leaves).find((l) => own(l) && l !== wpLeaf);
    if (wpLeaf) {
      const nb = await db.collection('pages').findOne({ book_id: wpLeaf.book_id, page_number: wpLeaf.page_number + 1 }, { projection: PAGE_PROJ });
      const id = hid(`wp|${wpLeaf.page_id}|${a.name}|1005`);
      items.push({ id, page_id: wpLeaf.page_id, image: getPageSource(nb), image_page_id: nb.id, text: own(wpLeaf).text });
      key.push({ id, judged_as: id, cell: CELL, route: a.name, kind: 'wrong_page', page_id: wpLeaf.page_id, book_id: wpLeaf.book_id, page_number: wpLeaf.page_number, image_page: nb.page_number });
    }
    if (rpLeaf) {
      const it = own(rpLeaf); const id = hid(`rp|${rpLeaf.page_id}|${a.name}|1005`);
      items.push({ id, page_id: rpLeaf.page_id, image: it.image, text: it.text });
      key.push({ id, judged_as: id, cell: CELL, route: a.name, kind: 'repeat', repeat_of: it.id, page_id: rpLeaf.page_id, book_id: rpLeaf.book_id, page_number: rpLeaf.page_number });
    }
  }
  await c.close();
  fs.mkdirSync(OUT, { recursive: true });
  items.sort((x, y) => x.id.localeCompare(y.id));
  fs.writeFileSync(path.join(OUT, 'packet.json'), JSON.stringify({ items }, null, 1));
  fs.writeFileSync(path.join(OUT, 'key.json'), JSON.stringify(key.filter((k) => k.judged_as), null, 1));
  fs.writeFileSync(path.join(OUT, 'not-delivered.json'), JSON.stringify(key.filter((k) => !k.judged_as), null, 1));
  console.log(`${items.length} items (${key.filter((k) => k.kind === 'item').length} items, ${key.filter((k) => k.kind === 'wrong_page').length} wrong_page, ${key.filter((k) => k.kind === 'repeat').length} repeat; ${key.filter((k) => !k.judged_as).length} not delivered)`);
}

async function judge(OUT) {
  const { items } = JSON.parse(fs.readFileSync(path.join(OUT, 'packet.json'), 'utf8'));
  const vf = path.join(OUT, 'verdicts-opus.jsonl');
  const prior = fs.existsSync(vf) ? fs.readFileSync(vf, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const done = new Set(prior.filter((r) => r.verdict).map((r) => r.id));
  const tries = new Map(); for (const r of prior) if (!r.verdict) tries.set(r.id, (tries.get(r.id) ?? 0) + 1);
  const queue = items.filter((it) => !done.has(it.id) && (tries.get(it.id) ?? 0) < 2);
  console.log(`${items.length} items, ${queue.length} to judge`);
  const seal = path.join(process.env.TMPDIR || os.tmpdir(), 'judge-1005');
  let stop = false;
  const one = async (it) => {
    const dir = path.join(seal, it.id); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
    const buf = Buffer.from(await (await fetch(it.image)).arrayBuffer());
    const t = await tiles(buf, dir);
    const prompt = glossPrompt(it.text, t.files);
    const t0 = Date.now();
    let r = await opusCall(prompt, dir, 'opus');
    let v = r.cls ? null : parse(r.text);
    let cost = r.cost ?? 0;
    if (!v && !r.cls) { r = await opusCall(prompt + '\n\nAnswer with the JSON object only.', dir, 'opus'); v = r.cls ? null : parse(r.text); cost += r.cost ?? 0; }
    fs.rmSync(dir, { recursive: true, force: true });
    if (r.cls === 'quota' || (!v && QUOTA.test(r.text))) { stop = true; console.log('quota: stopping'); return; }
    fs.appendFileSync(vf, JSON.stringify({ id: it.id, judge: 'opus', verdict: v, model: r.model, list_usd: cost, usage: r.usage, secs: Math.round((Date.now() - t0) / 1000), raw: v ? undefined : String(r.text).slice(0, 1500), at: new Date().toISOString() }) + '\n');
    console.log(`  ${it.id}: ${v ? `accept=${v.accept} fid=${v.fidelity} main=${v.main_text} comm=${v.commentary} inv=${v.invented_count} num=${v.wrong_numbers_count}` : 'UNPARSED'} ${Math.round((Date.now() - t0) / 1000)}s`);
  };
  const C = Math.max(1, Math.min(4, Number(arg('concurrency') || 3)));
  await Promise.all(Array.from({ length: C }, async () => { while (queue.length && !stop) await one(queue.shift()); }));
  if (stop) process.exit(3);
}

const cmd = process.argv[2];
const OUT = arg('out') && path.resolve(arg('out'));
if (cmd === 'packet') await packet(OUT);
else if (cmd === 'judge') await judge(OUT);
else if (cmd) { console.error('usage: judge-glossed.mjs packet|judge --out=DIR …'); process.exit(2); }
