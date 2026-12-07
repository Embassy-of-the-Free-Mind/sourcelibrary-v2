#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/judge.mjs `packet` — the key.json / packet.json shape this writes is its
// format, so judge.mjs `judge` and paired-arm.mjs `check`/`score` run on it unchanged. It does not fit as is: its packet
// stage reads arms from a router-test sample and its own correction folders; #1441's arms are the frozen stored read and
// two GPU drafts in this run's scratch files, and the B/C items cover only the pre-registered 60-page subset.
/**
 * Blind packet + key for #1441 (pre-registration §4). Ids are opaque (sha256 of a salt, the arm and the page) and stable,
 * so a rebuild after the drafts land keeps every verdict already given.
 *   node scripts/eval/agree-route-1441/build.mjs --sample=S/sample.json --img=DIR --out=RESULTS [--pero=pero.json] [--ovis=ovis.jsonl]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const S = JSON.parse(fs.readFileSync(arg('sample'), 'utf8'));
const IMG = arg('img'), OUT = arg('out');
const CELL = 'latin-flash3/print';
const texts = { '3flash': new Map(S.pages.map((p) => [p.page_id, p.text])) };
if (arg('pero')) { const j = JSON.parse(fs.readFileSync(arg('pero'), 'utf8')); texts.pero = new Map(Object.entries(j).filter(([k]) => k !== '_engine').map(([k, v]) => [k, v.text ?? ''])); }
if (arg('ovis')) texts.ovis = new Map(fs.readFileSync(arg('ovis'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((r) => [r.page_id, r.text]));
const id = (kind, arm, pid) => h(`agree-1441-id|${kind}|${arm}|${pid}`).slice(0, 12);
const key = [], items = [];
const add = (kind, arm, p, imgPage, extra = {}) => {
  const jid = id(kind, arm, p.page_id);
  key.push({ id: jid, judged_as: jid, cell: CELL, route: arm, kind, page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, half: p.half, stratum: p.stratum, ...(kind === 'wrong_page' && { image_page_id: imgPage.page_id }), ...extra });
  items.push({ id: jid, task: 'ocr', lang: 'Latin', image_file: path.join(IMG, `${imgPage.page_id}.jpg`), text: texts[arm].get(p.page_id) });
};
const ordered = [...S.pages].sort((a, b) => h(`agree-1441-ctl${a.page_id}`).localeCompare(h(`agree-1441-ctl${b.page_id}`)));
for (const [arm, T] of Object.entries(texts)) {
  const pages = S.pages.filter((p) => T.has(p.page_id) && (arm === '3flash' || p.drafts));
  for (const p of pages) add('item', arm, p, p);
  // wrong-page control: the arm's text on one page, judged against the image of the next page in a seeded order (another book)
  const p = ordered.find((x) => pages.includes(x)), q = ordered.find((x) => x.book_id !== p.book_id && x !== p);
  if (p && q) add('wrong_page', arm, p, q);
}
// noise floor: 6 stored-read items judged a second time (R4), the first 6 in the control order
for (const p of ordered.slice(0, 6)) add('repeat', '3flash', p, p);
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'key.json'), JSON.stringify(key, null, 1));
fs.writeFileSync(path.join(OUT, 'packet.json'), JSON.stringify({ items }, null, 1));
const c = {}; for (const k of key) c[`${k.route}/${k.kind}`] = (c[`${k.route}/${k.kind}`] ?? 0) + 1;
console.log(c);
