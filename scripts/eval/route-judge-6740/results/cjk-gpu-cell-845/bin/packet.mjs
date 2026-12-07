// PRIOR ART: the #845 agy cell test's bin/ (cloudlayer job import-early-cjk-845) — this is its copy for the GPU arms, kept as the run's record; run from $JOB_SCRATCH, not from the repo.
// #845 GPU cell test packet: arm-n (NDL Koten OCR, jms) and arm-p (PaddleOCR-VL > agy correction, kor + jpr).
// Pattern of prev/bin/packet.mjs (the agy cell test): one leaf per book, controls per cell.
import fs from 'fs'; import { createHash } from 'crypto';
import { envelope } from '/root/worktrees/job-cjk-gpu-cell-845/scripts/lib/ndl-koten-lane.mjs';
const R = '/root/jobs/cjk-gpu-cell-845';
const S = JSON.parse(fs.readFileSync(`${R}/cell/sample.json`, 'utf8')).filter((r) => !r.excluded);
const OUTD = `${R}/cell/judge`;
const h = (s) => createHash('sha256').update('gpu845:' + s).digest('hex');
const LANG = { kor: 'Korean (books printed in Korea before 1600 are mostly in literary Chinese, hanmun, sometimes with hangul)', jms: 'Japanese', jpr: 'Japanese' };
const ARM = { jms: 'arm-n', kor: 'arm-p', jpr: 'arm-p' };
const noRead = [];
const rows = S.map((b) => {
  let text = '';
  if (b.cell === 'jms') { const f = `${R}/ndl/out/${b.unit}/1.txt`; if (fs.existsSync(f)) text = envelope(fs.readFileSync(f, 'utf8'), 'manuscript'); }
  else { const f = `${R}/agy/reads/${b.page_id}.txt`; if (fs.existsSync(f)) text = fs.readFileSync(f, 'utf8'); }
  const script = (text.match(/<script>(.*?)<\/script>/) || [])[1] || null;
  if (!text.trim()) noRead.push({ cell: b.cell, page_id: b.page_id, book_id: b.book_id, why: b.cell === 'jms' ? 'no NDL output' : 'paddle draft under 30 letters: corrector not called' });
  return { ...b, text, script };
}).filter((b) => b.text.trim());
const items = [], key = [];
const add = (b, kind, text, extra = {}, salt = '') => {
  const id = 'j' + h(`${kind}:${b.page_id}:${salt}:${text}`).slice(0, 10);
  items.push({ id, task: 'ocr', lang: LANG[b.cell], image_file: b.leaf_file, text });
  key.push({ id: 'k' + h(`key:${kind}:${b.page_id}:${salt}`).slice(0, 10), judged_as: id, cell: b.cell, route: ARM[b.cell], kind, page_id: b.page_id, book_id: b.book_id, page_number: b.page_number, unit: b.unit, host: b.host, reserve: b.reserve, script_tag: b.script, ...extra });
};
for (const b of rows) add(b, 'item', b.text);
for (const g of ['kor', 'jms', 'jpr']) {
  const gr = rows.filter((r) => r.cell === g);
  const o = gr[Math.floor(gr.length / 2)];
  add(gr[0], 'wrong_page', o.text, { other: o.page_id });
  for (const b of gr.slice(1, 3)) add(b, 'repeat', b.text, {}, 'rep');
  let planted = 0;
  for (const b of gr.slice(3)) {
    if (planted >= 2) break;
    const lines = b.text.split('\n'); let li = lines.findIndex((l, i) => i > lines.length / 3 && (l.match(/[一-鿿]/g) || []).length >= 8);
    if (li < 0) li = lines.findIndex((l) => !/^</.test(l) && (l.match(/[一-鿿]/g) || []).length >= 6);
    if (li < 0) continue;
    const chars = [...lines[li]]; const idxs = chars.map((c, i) => (/[一-鿿]/.test(c) ? i : -1)).filter((i) => i >= 0);
    const at = idxs[Math.floor(idxs.length / 2)], orig = chars[at];
    const sub = ['海', '鳥', '金', '車', '馬', '火', '森'].find((c) => c !== orig && !lines[li].includes(c));
    chars[at] = sub; lines[li] = chars.join('');
    add(b, 'planted', lines.join('\n'), { plant: { orig, planted: sub, line: li, context: lines[li] } }); planted++;
  }
}
const order = items.map((it) => [h('o:' + it.id), it]).sort((a, b) => a[0].localeCompare(b[0])).map(([, it]) => it);
fs.mkdirSync(OUTD, { recursive: true });
fs.writeFileSync(`${OUTD}/packet.json`, JSON.stringify({ items: order }, null, 1));
fs.writeFileSync(`${OUTD}/key.json`, JSON.stringify(key, null, 1));
fs.writeFileSync(`${OUTD}/no-read.json`, JSON.stringify(noRead, null, 1));
const t = {}; for (const k of key) t[`${k.cell}/${k.kind}`] = (t[`${k.cell}/${k.kind}`] ?? 0) + 1; console.log(items.length, 'items', t, 'no read', noRead.length);
