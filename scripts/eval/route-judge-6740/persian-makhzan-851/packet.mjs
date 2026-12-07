#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/persian-cell2-851/packet.mjs — test 2's packet, unchanged except for its
// arms: two-read carried over from test 2 (its reads, so its items, controls and repeats keep their ids and their
// verdicts carry over through judge.mjs --reuse), plus the two arms of #851 test 3 (the MAKHZAN reader alone, and its
// draft corrected by Opus: scripts/eval/persian-makhzan-851/).
/**
 *   node packet.mjs --run=<#851 cell dir> --c2=<test 2 two-read.mjs out dir> --arms=<test 3 arms dir> --out=<results dir>
 * --arms holds makhzan/ (assemble_pages.py) and makhzan-opus/ (correct.mjs).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const RUN = path.resolve(arg('run'));
const OUT = path.resolve(arg('out'));
fs.mkdirSync(OUT, { recursive: true });
const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const sel = JSON.parse(fs.readFileSync(path.join(RUN, 'selection.json'), 'utf8'));

// Test 1 and 2's judge notes, byte for byte.
const BASE = 'READING RULE FOR THIS PAGE: the page is in Persian (Perso-Arabic script; it may also carry Arabic passages, and Persian or Arabic-Indic numerals). Compare word by word: a wrong, missing or added dot (ب پ ت ث ن ی), a confused letter (ک/گ, ج/چ/ح/خ, ز/ژ/ر, د/ذ), a dropped or added word, or a line out of order changes the text, and is a defect. Text that is fluent Persian but not on this leaf is invented (the worst defect). Reading direction is right to left; a marginal note may be transcribed apart from the main text.';
const NOTES = {
  print: `${BASE} This leaf is printed: mostly lithographed (written by a calligrapher and printed from stone, often nastaʿlīq), some typeset.`,
  manuscript: `${BASE} This leaf is HANDWRITTEN (a manuscript, often nastaʿlīq or shikasta, with catchwords and marginal glosses). Unreadable words should be marked as such, not guessed: a guessed word that the image does not support is invented.`,
};
const C2 = path.resolve(arg('c2'));
const ARMS_DIR = path.resolve(arg('arms'));
const ARMS = {
  'two-read': { dir: path.join(C2, 'arms/two-read'), served: 'test 2\'s read, carried over (two-read.mjs: two Opus strip reads, folded diff, Opus adjudication with 2x zoom crops), not served' },
  makhzan: { dir: path.join(ARMS_DIR, 'makhzan'), served: 'this run\'s read (Qwen2.5-VL-7B LoRA trained on OpenITI MAKHZAN, kraken 7.1.1 blla lines, reads joined in kraken order, no tags), not served' },
  'makhzan>opus': { dir: path.join(ARMS_DIR, 'makhzan-opus'), served: 'this run\'s read (the makhzan draft corrected by Opus via claude -p: page + 4 strips, live OCR prompt + Persian slot + line draft block), not served' },
};
const REPEATS = 3;

function output(arm, p) {
  const d = arm.dir;
  let m; try { m = JSON.parse(fs.readFileSync(path.join(d, `${p.page_id}.meta.json`), 'utf8')); } catch { return { none: 'not read' }; }
  if ((m.exit ?? 0) !== 0 || m.error_class || m.wrapper || m.error) return { none: m.error_class || m.wrapper || m.error || `exit ${m.exit}` };
  let t = ''; try { t = fs.readFileSync(path.join(d, `${p.page_id}.txt`), 'utf8').trim(); } catch { /* none */ }
  return t ? { text: t } : { none: 'empty' };
}

const sample = { built_at: new Date().toISOString(), run: RUN, rule: sel.rule, cells: {} };
const items = [], key = [], skipped = [], seen = new Set();
const add = (cell, route, p, kind, text, extra = {}) => {
  const tag = kind === 'item' ? `${cell}:${p.page_id}:${h(text.trim())}` : `${kind}:${cell}:${route}:${p.page_id}:${extra.other ?? ''}`;
  const id = `j${h(tag).slice(0, 10)}`;
  const image_file = path.join(RUN, 'img', `${p.page_id}.jpg`);
  if (!seen.has(id)) { seen.add(id); items.push({ id, task: 'ocr', lang: 'Persian', image_url: p.image_url, image_file, text, judge_note: NOTES[cell] }); }
  key.push({ id: `k${h(`${kind}:${cell}:${route}:${p.page_id}:${extra.other ?? ''}`).slice(0, 10)}`, judged_as: id, cell, route, kind,
    served: ARMS[route].served, page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, ...extra });
};
for (const cell of ['print', 'manuscript']) {
  const pages = sel[cell];
  for (const p of pages) if (!fs.existsSync(path.join(RUN, 'img', `${p.page_id}.jpg`))) throw new Error(`no image for ${p.page_id}`);
  sample.cells[cell] = { task: 'ocr', lang: 'Persian', paired: true, routes: Object.keys(ARMS),
    pages: pages.map(({ book_id, page_id, page_number, title, year, provider, image_url }) => ({ book_id, page_id, page_number, title, year, provider, image_url })) };
  for (const [route, arm] of Object.entries(ARMS)) {
    const ok = [];
    for (const p of pages) {
      const o = output(arm, p);
      if (!o.text) { skipped.push({ cell, route, page_id: p.page_id, book_id: p.book_id, why: o.none }); continue; }
      ok.push([p, o]);
      add(cell, route, p, 'item', o.text);
    }
    if (ok.length < 4) continue;
    const ord = [...ok].sort((a, b) => h(`ctl:${route}:${a[0].page_id}`).localeCompare(h(`ctl:${route}:${b[0].page_id}`)));
    const [p0] = ord[0], [p1, o1] = ord.find(([q]) => q.book_id !== p0.book_id);
    add(cell, route, p0, 'wrong_page', o1.text, { other: p1.page_id });
    for (const [p, o] of ord.slice(1, 1 + REPEATS)) add(cell, route, p, 'repeat', o.text, { other: 'repeat' });
  }
}
items.sort((a, b) => h(`order:${a.id}`).localeCompare(h(`order:${b.id}`)));
fs.writeFileSync(path.join(OUT, 'sample.json'), JSON.stringify(sample, null, 1));
fs.writeFileSync(path.join(OUT, 'packet.json'), JSON.stringify({ items }, null, 1));
fs.writeFileSync(path.join(OUT, 'key.json'), JSON.stringify(key, null, 1));
fs.writeFileSync(path.join(OUT, 'packet-skipped.json'), JSON.stringify(skipped, null, 1));
const tally = {}; for (const k of key) { const t = `${k.cell}/${k.route}/${k.kind}`; tally[t] = (tally[t] ?? 0) + 1; }
console.log(`packet: ${items.length} judge calls; ${key.length} key rows; skipped ${skipped.length}`); console.log(tally);
