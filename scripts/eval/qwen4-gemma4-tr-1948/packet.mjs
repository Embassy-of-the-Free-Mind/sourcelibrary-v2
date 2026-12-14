#!/usr/bin/env node
// PRIOR ART: scripts/eval/lite-vs-hydrogen-1923/judge.mjs packet-a (the same packet for two fixed arms, ids salted
//   with that run, not exported and its module runs a CLI step on import). Its controlsAndRepeats is repeated here
//   unchanged. No new judge: `lite-vs-hydrogen-1923/judge.mjs judge --out=DIR` reads this packet as it stands.
//
// v3#1948: six arms of the same 70 pages in one blind shuffled stream, 6 wrong-page controls and 4 repeats per arm
// (#1923's proportion). Source and image are the ones the #1476 judge read.
//   node scripts/eval/qwen4-gemma4-tr-1948/packet.mjs --out=DIR --arms=$JOB_SCRATCH/arms
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const OUT = arg('out'), NEW = arg('arms'), SCR = process.env.JOB_SCRATCH;
const OLD = '/root/jobs/gemini4-1476';
const hx = (s) => crypto.createHash('sha256').update(`qwen4-gemma4-tr-1948|${s}`).digest('hex').slice(0, 12);
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const ARMS = {
  'hydrogen-low': path.join(OLD, 'arms', 'gemini-4-hydrogen-low', 'tr'),
  'flash-lite': '/root/jobs/lite-vs-hydrogen-tr-1923/arms/flash-lite/tr',
  'qwen4-35b': path.join(NEW, 'qwen4-35b', 'tr'),
  'gemma-4-31b': path.join(NEW, 'gemma-4-31b', 'tr'),
  'gemma-4-26b': path.join(NEW, 'gemma-4-26b', 'tr'),
  'qwen4-max': path.join(NEW, 'qwen4-max', 'tr'),
};

function controlsAndRepeats(items, perArm, repsPerArm) {
  const out = [];
  for (const route of [...new Set(items.map((x) => x.route))]) {
    const own = items.filter((x) => x.route === route).sort((a, b) => hx(`ctl:${a.id}`).localeCompare(hx(`ctl:${b.id}`)));
    let n = 0;
    for (const host of own) {
      if (n >= perArm) break;
      const donor = own.find((d) => d.lang === host.lang && d.book_id !== host.book_id && d.page_id !== host.page_id);
      if (!donor) continue;
      out.push({ ...host, id: hx(`ctl:${route}:${host.page_id}`), kind: 'wrong_page', donor_page: donor.page_id, text: donor.text });
      n++;
    }
    const reps = own.slice().sort((a, b) => hx(`rep:${a.id}`).localeCompare(hx(`rep:${b.id}`))).slice(0, repsPerArm);
    for (const r of reps) out.push({ ...r, id: hx(`rep:${r.id}`), kind: 'repeat', repeat_of: r.id });
  }
  return out;
}

const src = new Map(J(path.join(OLD, 'tr-judge', 'packet.json')).items.filter((x) => x.kind === 'item').map((x) => [x.page_id, x]));
const imgDir = path.join(SCR, 'img'); fs.mkdirSync(imgDir, { recursive: true });
const items = [], missing = [];
for (const s of J(path.join(OLD, 'run1380', 'tr-set.json'))) {
  const p = src.get(s.page_id);
  if (!p) throw new Error(`no #1476 source for ${s.page_id}`);
  const img = path.join(imgDir, `${s.page_id}.jpg`);
  if (!fs.existsSync(img)) fs.copyFileSync(p.image_file, img);
  for (const [route, dir] of Object.entries(ARMS)) {
    const m = J(path.join(dir, `${s.page_id}.meta.json`));
    const base = { id: hx(`item:${route}:${s.page_id}`), kind: 'item', route, cell: 'translation', page_id: s.page_id, book_id: s.book_id, lang: s.language, task: 'translation' };
    if (m.exit !== 0) { missing.push({ ...base, failure: m.failure ?? m.error }); continue; }
    items.push({ ...base, source: p.source, text: fs.readFileSync(path.join(dir, `${s.page_id}.txt`), 'utf8'), image_file: img, ...(m.lenient && { lenient: true }), ...(m.tag_mismatch && { tag_mismatch: true }) });
  }
}
const all = [...items, ...controlsAndRepeats(items, 6, 4)].map((x) => (x.kind === 'item' ? x : { ...x, lenient: undefined }));
all.sort((a, b) => hx(`order:${a.id}`).localeCompare(hx(`order:${b.id}`)));
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'key.json'), JSON.stringify(all.map(({ source, text, image_file, ...k }) => ({ ...k, judged_as: k.id, image: path.basename(image_file) })), null, 1));
fs.writeFileSync(path.join(OUT, 'no-text.json'), JSON.stringify(missing, null, 1));
fs.writeFileSync(path.join(OUT, 'packet.json'), JSON.stringify({ items: all.map(({ id, lang, task, source, text, image_file }) => ({ id, lang, task, source, text, image_file })) }));
const t = {}; for (const it of all) t[`${it.route}/${it.kind}`] = (t[`${it.route}/${it.kind}`] ?? 0) + 1;
console.log(`packet: ${all.length} judge calls; pages with no text: ${missing.length}`, t);
