#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/judge.mjs `packet` (the file format: packet.json {items:[{id,task,lang,image_url,text}]} and key.json
// rows {id,judged_as,cell,route,kind,page_id,book_id}; one judge call per distinct (page, text)). judge.mjs's packet() is wired to its own draw
// (sample.json), so this writes the same two files from this job's reads. Arms are blind in packet.json; the key holds them.
// Controls (paired-arm-judge): `wrong_page` = this page's image with another BOOK's output from the same arm; `repeat` = the same output judged
// again under a new id (the noise floor); `anchor` = two stored-verdict items of latin-flash3-live-route-8632, re-judged each batch.
//   node scripts/eval/testset-stage3-1961/packet.mjs --dir=$JOB_SCRATCH --set=gateB-set.json --batch=B --out=DIR [--controls=6] [--repeats=6]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from './lib.mjs';
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const DIR = path.resolve(arg('dir')), OUT = path.resolve(arg('out')), BATCH = arg('batch', 'B');
const NCTL = Number(arg('controls', 6)), NREP = Number(arg('repeats', 6));
const ARMS = (arg('arms') || 'lite,haiku,sonnet').split(',');
const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const J = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const set = JSON.parse(fs.readFileSync(path.join(DIR, arg('set')), 'utf8'));
fs.mkdirSync(OUT, { recursive: true });
const items = [], key = [], unreadable = [];
const byId = new Map();
const add = (arm, r, kind, text, extra = {}, image_url) => {
  const tag = kind === 'item' ? `${BATCH}|${r.page_id}|${h(text.trim())}` : `${BATCH}|${kind}|${arm}|${r.page_id}|${extra.other ?? ''}|${extra.repeat_of ?? ''}`;
  const id = `j${h(tag).slice(0, 10)}`;
  if (!byId.has(id)) { byId.set(id, true); items.push({ id, task: 'ocr', lang: r.language ?? 'unknown', image_url, text }); }
  key.push({ id: `k${h(`${BATCH}|${kind}|${arm}|${r.page_id}|${extra.other ?? ''}`).slice(0, 10)}`, judged_as: id, cell: 'gate-b', frame_cell: r.frame_cell, row: r.row, route: arm, kind, page_id: r.page_id, book_id: r.book_id, ...extra });
};
const reads = {};
for (const r of set) for (const arm of ARMS) {
  const d = path.join(DIR, 'reads', arm), m = J(path.join(d, `${r.page_id}.meta.json`));
  const txt = fs.existsSync(path.join(d, `${r.page_id}.txt`)) ? fs.readFileSync(path.join(d, `${r.page_id}.txt`), 'utf8') : '';
  const ok = m && m.exit === 0 && txt.trim() && !m.chatter;
  (reads[arm] ??= new Map()).set(r.page_id, ok ? { text: txt.trim(), image_url: m.image_url, model: m.model } : null);
}
for (const r of set) {
  const url = ARMS.map((a) => reads[a].get(r.page_id)?.image_url).find(Boolean);
  for (const arm of ARMS) {
    const x = reads[arm].get(r.page_id);
    if (!x || !url) { unreadable.push({ page_id: r.page_id, row: r.row, frame_cell: r.frame_cell, arm, why: !url ? 'no image' : 'no usable read' }); continue; }
    add(arm, r, 'item', x.text, {}, url);
  }
}
// wrong-page controls: spread across the script groups, this page's image with the same arm's output for a page of another book
for (const arm of ARMS) {
  const ok = set.filter((r) => reads[arm].get(r.page_id));
  const order = ok.map((r) => [h(`ctl|${BATCH}|${arm}|${r.page_id}`), r]).sort((a, b) => a[0].localeCompare(b[0])).map(([, r]) => r);
  for (let i = 0; i < Math.min(NCTL, order.length); i++) {
    const r = order[i], o = order.slice(NCTL).find((q) => q.book_id !== r.book_id && q.language !== r.language) ?? order.find((q) => q.book_id !== r.book_id);
    const url = ARMS.map((a) => reads[a].get(r.page_id)?.image_url).find(Boolean);
    add(arm, r, 'wrong_page', reads[arm].get(o.page_id).text, { other: o.page_id }, url);
  }
  // repeats: the same output again (a new id), spread across the first pages of the hash order
  for (let i = 0; i < Math.min(NREP, order.length); i++) {
    const r = order[order.length - 1 - i], x = reads[arm].get(r.page_id);
    const url = ARMS.map((a) => reads[a].get(r.page_id)?.image_url).find(Boolean);
    const first = key.find((k) => k.kind === 'item' && k.route === arm && k.page_id === r.page_id);
    add(arm, r, 'repeat', x.text, { repeat_of: first?.id }, url);
  }
}
// anchors: stored verdicts of an earlier judged run (the same judge prompt, Opus), re-judged under this batch's ids
const AD = path.join(ROOT, 'scripts/eval/route-judge-6740/results/latin-flash3-live-route-8632');
const apk = new Map(J(path.join(AD, 'packet.json')).items.map((i) => [i.id, i]));
const avd = new Map(fs.readFileSync(path.join(AD, 'verdicts-opus.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse).filter((r) => r.verdict).map((r) => [r.id, r]));
for (const sid of ['j9a01fb7500', 'j2ca433111c']) {
  const it = apk.get(sid), sv = avd.get(sid);
  const id = `j${h(`${BATCH}|anchor|${sid}`).slice(0, 10)}`;
  items.push({ id, task: 'ocr', lang: it.lang, image_url: it.image_url, text: it.text });
  key.push({ id: `k${h(`${BATCH}|anchor|${sid}`).slice(0, 10)}`, judged_as: id, cell: 'gate-b', frame_cell: 'anchor', route: 'anchor', kind: 'anchor', page_id: `anchor:${sid}`, book_id: `anchor:${sid}`, stored: { id: sid, accept: sv.verdict.accept, fidelity: sv.verdict.fidelity, run: 'latin-flash3-live-route-8632', judge_model: sv.model ?? null } });
}
const order = items.map((it, i) => [h(`order:${it.id}`), i]).sort((a, b) => a[0].localeCompare(b[0])).map(([, i]) => i);
fs.writeFileSync(path.join(OUT, 'packet.json'), JSON.stringify({ items: order.map((i) => items[i]) }));
fs.writeFileSync(path.join(OUT, 'key.json'), JSON.stringify(key, null, 1));
fs.writeFileSync(path.join(OUT, 'packet-skipped.json'), JSON.stringify(unreadable, null, 1));
const tally = {}; for (const k of key) tally[`${k.route}/${k.kind}`] = (tally[`${k.route}/${k.kind}`] ?? 0) + 1;
console.log(`packet: ${items.length} judge calls; ${key.length} keyed rows; ${unreadable.length} arm-pages unreadable (counted unusable, not judged)`, tally);
