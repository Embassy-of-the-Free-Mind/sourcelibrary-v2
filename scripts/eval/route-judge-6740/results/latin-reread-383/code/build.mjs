// PRIOR ART: scripts/eval/route-judge-6740/paired-arm.mjs + judge.mjs (the instrument; this is a one-off driver over it, not a new judge) and scripts/eval/router-confirm/confirm.mjs (draws fresh books and runs new OCR; this run reuses page_revisions, so no new reads).
// Build judge.mjs-format files in RUN: packet.json (blind, shuffled), key.json, pairs.json (break subset), recipe.json.
import fs from 'node:fs'; import crypto from 'node:crypto';
const RUN = process.env.JOB_SCRATCH + '/run';
const SEED = '383-latin-compare-2026-11-15';
const h = (s) => crypto.createHash('sha256').update(SEED + ':' + s).digest('hex');
const S = JSON.parse(fs.readFileSync(RUN + '/sample.json', 'utf8')).pages;
const T = JSON.parse(fs.readFileSync(RUN + '/sample-targeted.json', 'utf8')).pages;
export const NOTE = 'Also describe the LEAF itself (not the candidate), in two extra fields of your JSON: "typeface": the dominant typeface of the body text, one of "roman", "italic", "blackletter", "mixed", "other"; and "scan": how legible the image is, one of "good", "fair", "poor".';
const items = [], key = [];
const add = (kind, cell, arm, p, text, img = p.image_url, extra = {}) => {
  const id = 'i' + h(`${kind}:${cell}:${arm}:${p.page_id}:${extra.other ?? ''}`).slice(0, 12);
  items.push({ id, task: 'ocr', lang: 'Latin', image_url: img, text, judge_note: NOTE });
  key.push({ id: 'k' + h('key:' + id).slice(0, 10), judged_as: id, cell, route: arm, kind, page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, stratum: p.stratum ?? null, ...extra });
};
for (const p of S) { add('item', 'latin-blanket', 'lite', p, p.lite); add('item', 'latin-blanket', 'agy', p, p.agy); }
for (const p of T) { add('item', 'latin-targeted', 'lite', p, p.lite); add('item', 'latin-targeted', 'agy', p, p.agy); }
// wrong-page controls: 10 per arm, this page's image with the same arm's text from a book in another stratum
const ord = [...S].sort((a, b) => h('wp' + a.page_id).localeCompare(h('wp' + b.page_id)));
const textPages = S.filter((p) => !/<page-type>\s*blank/i.test(p.agy));
for (const arm of ['lite', 'agy']) {
  ord.filter((p) => !/<page-type>\s*blank/i.test(p.agy)).slice(arm === 'lite' ? 0 : 10, arm === 'lite' ? 10 : 20).forEach((p) => {
    const o = textPages.find((q) => q.stratum !== p.stratum && q.book_id !== p.book_id && h('o' + q.page_id + p.page_id) < h('o' + p.page_id + q.page_id));
    add('wrong_page', 'latin-blanket', arm, p, o[arm], p.image_url, { other: o.page_id });
  });
}
// repeats: 10 per arm, the same output judged a second time
for (const arm of ['lite', 'agy']) ord.slice(arm === 'lite' ? 20 : 30, arm === 'lite' ? 30 : 40).forEach((p) => add('repeat', 'latin-blanket', arm, p, p[arm], p.image_url, { other: 'repeat' }));
items.sort((a, b) => h('ord' + a.id).localeCompare(h('ord' + b.id)));
fs.writeFileSync(RUN + '/packet.json', JSON.stringify({ items }, null, 1));
fs.writeFileSync(RUN + '/key.json', JSON.stringify(key, null, 1));
// break subset: one call per arm per pair, pages in reading order
const pairs = [];
for (const p of S.filter((x) => x.neighbour)) {
  const a = { page_id: p.page_id, page_number: p.page_number, image_url: p.image_url, lite: p.lite, agy: p.agy };
  const [x, y] = [a, p.neighbour].sort((u, v) => u.page_number - v.page_number);
  for (const arm of ['lite', 'agy']) pairs.push({ id: 'b' + h(`pair:${arm}:${p.page_id}`).slice(0, 12), arm, book_id: p.book_id, stratum: p.stratum, pages: [x, y].map((q) => ({ page_id: q.page_id, page_number: q.page_number, image_url: q.image_url, ocr: q[arm] })) });
}
pairs.sort((a, b) => h('ord' + a.id).localeCompare(h('ord' + b.id)));
fs.writeFileSync(RUN + '/pairs.json', JSON.stringify(pairs, null, 1));
console.log('items', items.length, 'key', key.length, 'pairs', pairs.length, Object.entries(key.reduce((m, k) => ((m[k.cell + '/' + k.kind + '/' + k.route] = (m[k.cell + '/' + k.kind + '/' + k.route] || 0) + 1), m), {})));
