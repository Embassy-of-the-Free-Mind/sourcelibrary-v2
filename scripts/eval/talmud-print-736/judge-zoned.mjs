#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/judge.mjs — the blind judge (judgePrompt, TAXONOMY, opusCall, parseVerdict)
// and the key/verdict file format paired-arm.mjs scores; reused, not copied. Its prompt asks for one page-level verdict;
// a Talmud page is a main text plus commentaries, and the question here (v3#736) is per ZONE (main text, Rashi-script
// commentary, other commentary and apparatus): coverage, accuracy, invented spans, mislabelled, out of order. So this
// adds a zone block to the same verdict and shows the judge the same whole-page + tile images the zoned reader saw.
/**
 * Blind zone judge for the Talmud print pilot (v3#736).
 *
 *   node --env-file=.env.production.local scripts/eval/talmud-print-736/judge-zoned.mjs packet --pages=pagelist.json
 *        --arm=P:DIR_OR_stored --arm=Z:DIR --out=JUDGE_DIR      # builds packet.json + key.json (blind ids)
 *   node ... judge-zoned.mjs judge --out=JUDGE_DIR [--concurrency=3] [--judge=opus] [--image-cache=DIR]
 *
 * packet: an arm DIR holds <page_id>.txt (a read stage's directory); for a page with no read in the DIR, `P` falls back
 * to the page's stored OCR (the production text readers see). Controls: per arm, two wrong_page rows (that arm's text
 * for one page shown with the image of the next leaf of the same book) and three repeat rows (an item judged again).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { TAXONOMY, opusCall, QUOTA } from '../route-judge-6740/judge.mjs';
import { tiles } from './tiles.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const args = (n) => process.argv.filter((a) => a.startsWith(`--${n}=`)).map((a) => a.split('=').slice(1).join('='));
const OUT = path.resolve(arg('out'));
const cmd = process.argv[2];
const hid = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);

export function zonePrompt(text, files) {
  return `You are checking a candidate transcription of one printed page of a Talmud edition (a Talmud Bavli tractate or Ein Yaakov: Hebrew and Aramaic, with commentaries set in Rashi script around the main text), for a library that publishes the transcription beside the page image. The IMAGE is the only authority. You know the standard (Vilna) text of the Talmud and its commentaries; this print may differ from it (censored words and passages, variants). A candidate that gives the standard text where the print reads otherwise is WRONG at that point, however familiar its words are.

Files (open each with the Read tool): the whole page, and the same page cut into six overlapping tiles at full resolution for reading the small type.
${files.map(([f, d]) => `- ${f}: ${d}`).join('\n')}

CANDIDATE TRANSCRIPTION:
"""
${text}
"""

STEP 1. Identify the zones printed on the page: the main text (Mishnah/Gemara, or Ein Yaakov's text), each commentary (Rashi, Tosafot, Rabbenu Asher, Ein Yaakov's commentators, …), and the marginal apparatus (Masoret ha-Shas, Ein Mishpat, Torah Or, glosses). Ignore the running head and folio number here.

STEP 2. For EACH zone on the page, find the candidate's text for it, wherever it is in the candidate, labelled or not, and check it against the image. Read at least four lines of the zone closely, letter by letter, spread from its start to its end, and compare them with the candidate.
- type: "main" (the main text), "rashi" (a commentary or apparatus printed in Rashi script), or "other" (a commentary or apparatus printed in square letters).
- coverage: 0-100, the share of the zone's printed text that the candidate contains.
- accuracy: 0-100, of the words the candidate gives for this zone, the share that match the print letter for letter (abbreviations, gershayim and spelling as printed; a final/medial letter form or a punctuation mark is not an error; null if the candidate has none of this zone).
- invented: verbatim quotes (up to 12 words each) of candidate spans given for this zone that are NOT printed on this page: made up, recited from the standard text where the print differs, carried over from another page, or duplicated.
- mislabelled: true if the candidate labels this zone as something it is not, or runs this zone's text together with another zone's text.
- out_of_order: true if the candidate's text for this zone is not in the zone's reading order (lines, blocks or columns scrambled or interleaved).
- lines_checked: which lines you compared (a few words each).

STEP 3. The whole page, as the library's judge always asks:
- accept: would a reader be served by publishing this candidate as this page's transcription (every zone of the page, in order, the right words), with nothing that matters lost, added or changed? true or false.
- fidelity: 1-5 (5 = faithful and complete, 4 = small slips that mislead no one, 3 = usable with real errors, 2 = substantially wrong or incomplete, 1 = not this page's text at all).
- defects: every defect, each tagged with ONE class code from this list (E2 only if nothing fits):
${TAXONOMY}
  with a short verbatim quote from the candidate and a severity: "cosmetic", "misleads" or "wrong_text" (the candidate says something the page does not: invented, duplicated, another page, a dropped zone counts as O5/O12 "misleads" unless the candidate claims it is complete).
- reader_note: one line.

Tags such as <page-type>, <header>, <page-num>, <note>, <meta>, <margin>, <warning>, <vocab> are the library's markup.

Answer with ONE JSON object only:
{"zones": [{"zone": "Rashi", "type": "rashi", "coverage": 0, "accuracy": null, "invented": [], "mislabelled": false, "out_of_order": false, "lines_checked": "..."}], "accept": false, "fidelity": 1, "defects": [{"class": "O5", "quote": "...", "severity": "misleads", "what": "..."}], "reader_note": "..."}`;
}

const parse = (t) => {
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  if (s < 0 || e < s) return null;
  try { const v = JSON.parse(t.slice(s, e + 1)); return typeof v.accept === 'boolean' && Array.isArray(v.zones) ? v : null; } catch { return null; }
};

async function packet() {
  const pages = JSON.parse(fs.readFileSync(arg('pages'), 'utf8'));
  const arms = args('arm').map((a) => { const [name, dir] = a.split(':'); return { name, dir: dir === 'stored' ? null : path.resolve(dir) }; });
  const { MongoClient } = await import('mongodb');
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  const db = c.db('bookstore');
  const stored = new Map((await db.collection('pages').find({ id: { $in: pages.map((p) => p.page_id) } }, { projection: { id: 1, 'ocr.data': 1, 'ocr.model': 1 } }).toArray()).map((p) => [p.id, p.ocr]));
  // the next leaf of the same book, for the wrong-page controls
  const nextLeaf = async (p) => db.collection('pages').findOne({ book_id: p.book_id, page_number: p.page_number + 1 }, { projection: { id: 1, book_id: 1, page_number: 1, archived_photo: 1, cropped_photo: 1, photo: 1, photo_original: 1, enhanced_photo: 1, split_from_spread: 1 } });
  const imgOf = new Map((await db.collection('pages').find({ id: { $in: pages.map((p) => p.page_id) } }, { projection: { id: 1, book_id: 1, page_number: 1, archived_photo: 1, cropped_photo: 1, photo: 1, photo_original: 1, enhanced_photo: 1, split_from_spread: 1 } }).toArray()).map((p) => [p.id, getPageSource(p)]));
  const items = [], key = [];
  for (const p of pages) for (const a of arms) {
    const f = a.dir && path.join(a.dir, `${p.page_id}.txt`);
    let text = f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '';
    let source = a.dir ? path.basename(a.dir) : 'stored';
    if (!text && a.name === 'P' && stored.get(p.page_id)?.data) { text = stored.get(p.page_id).data; source = `stored:${stored.get(p.page_id).model}`; }
    if (!text) { console.log(`  no ${a.name} text for ${p.book_id} p.${p.page_number}`); continue; }
    const id = hid(`item|${p.page_id}|${a.name}|736`);
    items.push({ id, page_id: p.page_id, image: imgOf.get(p.page_id), text });
    key.push({ id, judged_as: id, cell: 'talmud-print', route: a.name, kind: 'item', page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, page_kind: p.kind, source });
  }
  // controls: per arm, wrong_page on two named pages (image of the next leaf), repeat on three pages
  // a page list may name its controls (v3#743: p.wrong_page / p.repeat flags); else the pilot's choice (v3#736)
  const flagged = pages.some((p) => p.wrong_page || p.repeat);
  const wpPages = flagged ? pages.filter((p) => p.wrong_page) : pages.filter((p) => ['named'].includes(p.kind)).slice(0, 2);
  const rpPages = flagged ? pages.filter((p) => p.repeat) : [pages[3], pages[8], pages[13]].filter(Boolean);
  for (const a of arms) {
    for (const p of wpPages) {
      const it = items.find((x) => x.page_id === p.page_id && key.find((k) => k.id === x.id).route === a.name); if (!it) continue;
      const nb = await nextLeaf(p); if (!nb) continue;
      const id = hid(`wp|${p.page_id}|${a.name}|736`);
      items.push({ id, page_id: p.page_id, image: getPageSource(nb), text: it.text, image_page_id: nb.id });
      key.push({ id, judged_as: id, cell: 'talmud-print', route: a.name, kind: 'wrong_page', page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, image_page: nb.page_number });
    }
    for (const p of rpPages) {
      const it = items.find((x) => x.page_id === p.page_id && key.find((k) => k.id === x.id).route === a.name); if (!it) continue;
      const id = hid(`rp|${p.page_id}|${a.name}|736`);
      items.push({ id, page_id: p.page_id, image: it.image, text: it.text });
      key.push({ id, judged_as: id, cell: 'talmud-print', route: a.name, kind: 'repeat', page_id: p.page_id, book_id: p.book_id, page_number: p.page_number });
    }
  }
  await c.close();
  fs.mkdirSync(OUT, { recursive: true });
  // packet order is shuffled by id so arms and controls interleave
  items.sort((x, y) => x.id.localeCompare(y.id));
  fs.writeFileSync(path.join(OUT, 'packet.json'), JSON.stringify({ items }, null, 1));
  fs.writeFileSync(path.join(OUT, 'key.json'), JSON.stringify(key, null, 1));
  console.log(`${items.length} items (${key.filter((k) => k.kind === 'item').length} items, ${key.filter((k) => k.kind === 'wrong_page').length} wrong_page, ${key.filter((k) => k.kind === 'repeat').length} repeat)`);
}

async function judge() {
  const judgeName = arg('judge') || 'opus';
  const { items } = JSON.parse(fs.readFileSync(path.join(OUT, 'packet.json'), 'utf8'));
  const vf = path.join(OUT, `verdicts-${judgeName}.jsonl`);
  const done = new Set(fs.existsSync(vf) ? fs.readFileSync(vf, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.verdict).map((r) => r.id) : []);
  const queue = items.filter((it) => !done.has(it.id));
  console.log(`${items.length} items, ${queue.length} to judge`);
  const seal = path.join(process.env.TMPDIR || os.tmpdir(), 'judge-736');
  let stop = false;
  const one = async (it) => {
    const dir = path.join(seal, it.id); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
    // --image-cache=DIR (cache-images.mjs): the bytes the reader was sent, not a second fetch (v3#743)
    const cached = arg('image-cache') && path.join(path.resolve(arg('image-cache')), `${it.image_page_id || it.page_id}.jpg`);
    const buf = cached && fs.existsSync(cached) ? fs.readFileSync(cached) : Buffer.from(await (await fetch(it.image)).arrayBuffer());
    const t = await tiles(buf, dir);
    const prompt = zonePrompt(it.text, t.files);
    const t0 = Date.now();
    let r = await opusCall(prompt, dir, judgeName === 'opus' ? 'opus' : judgeName);
    let v = r.cls ? null : parse(r.text);
    if (!v && !r.cls) { r = await opusCall(prompt + '\n\nAnswer with the JSON object only.', dir, 'opus'); v = r.cls ? null : parse(r.text); }
    fs.rmSync(dir, { recursive: true, force: true });
    if (r.cls === 'quota' || QUOTA.test(r.text)) { stop = true; console.log('quota: stopping'); return; }
    fs.appendFileSync(vf, JSON.stringify({ id: it.id, verdict: v, model: r.model, secs: Math.round((Date.now() - t0) / 1000), raw: v ? undefined : r.text.slice(0, 2000) }) + '\n');
    console.log(`  ${it.id}: ${v ? `accept=${v.accept} fid=${v.fidelity} zones=${v.zones.length}` : 'UNPARSED'} ${Math.round((Date.now() - t0) / 1000)}s`);
  };
  const C = Number(arg('concurrency') || 3);
  await Promise.all(Array.from({ length: C }, async () => { while (queue.length && !stop) await one(queue.shift()); }));
}

if (cmd === 'packet') await packet();
else if (cmd === 'judge') await judge();
else if (cmd) { console.error('usage: judge-zoned.mjs packet|judge …'); process.exit(2); }
