// PRIOR ART: cjk-gpu-cell-845 bin/packet.mjs (same controls: wrong-page, repeat, planted Han swap; same lang strings; same
// judge image = the cell-845 leaf). This packet ALSO carries the cell-845 items unchanged as baseline arms (their ids,
// texts and Opus verdicts are reused, not re-judged by Opus), so every arm is scored on the same pages with one key.
// Arms (sealed names in recipe.json): base-p, base-n (cell-845), n-full, n-opus, p-opus, pL-opus, p-agy (this run).
import fs from 'fs'; import { createHash } from 'crypto';
import { envelope } from '/root/worktrees/job-cjk-gpu-opus-845/scripts/lib/ndl-koten-lane.mjs';
const J = '/root/jobs/cjk-gpu-opus-845', OLD = '/root/worktrees/job-cjk-gpu-opus-845/scripts/eval/route-judge-6740/results/cjk-gpu-cell-845';
const OUTD = process.argv[2] || `${J}/judge`;
const S = JSON.parse(fs.readFileSync('/root/jobs/cjk-gpu-cell-845/cell/sample.json', 'utf8')).filter((r) => !r.excluded);
const h = (s) => createHash('sha256').update('opus845:' + s).digest('hex');
const LANG = { kor: 'Korean (books printed in Korea before 1600 are mostly in literary Chinese, hanmun, sometimes with hangul)', jms: 'Japanese', jpr: 'Japanese' };
const rd = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
// new arms: where the text comes from, per cell
const ARMS = {
  'n-full': { cells: ['jms'], text: (b) => { const t = rd(`${J}/ndl/lines/${b.unit}.txt`); return t.trim() ? envelope(t, 'manuscript') : ''; } },
  'n-opus': { cells: ['jms'], text: (b) => rd(`${J}/corr/jms-ndl-opus/${b.page_id}.txt`) },
  'p-opus': { cells: ['kor', 'jpr'], text: (b) => rd(`${J}/corr/p-opus/${b.page_id}.txt`) },
  'pL-opus': { cells: ['jpr'], text: (b) => rd(`${J}/corr/pL-opus/${b.page_id}.txt`) },
  'p-agy': { cells: ['kor', 'jpr'], text: (b) => rd(`${J}/agy/reads/${b.page_id}.txt`) },
};
const only = (process.argv[3] || '').split(',').filter(Boolean);
const items = [], key = [], noRead = [];
// baseline: the cell-845 packet as it was judged
const opk = JSON.parse(fs.readFileSync(`${OLD}/packet.json`, 'utf8')).items, okey = JSON.parse(fs.readFileSync(`${OLD}/key.json`, 'utf8'));
const byId = new Map(opk.map((it) => [it.id, it]));
for (const k of okey) { const route = k.route === 'arm-n' ? 'base-n' : 'base-p'; items.push(byId.get(k.judged_as)); key.push({ ...k, route, from: 'cjk-gpu-cell-845' }); }
for (const nr of JSON.parse(fs.readFileSync(`${OLD}/no-read.json`, 'utf8'))) noRead.push({ ...nr, route: 'base-p' });
const add = (route, b, kind, text, extra = {}, salt = '') => {
  const id = 'q' + h(`${route}:${kind}:${b.page_id}:${salt}:${text}`).slice(0, 10);
  items.push({ id, task: 'ocr', lang: LANG[b.cell], image_file: b.leaf_file, text });
  key.push({ id: 'k' + h(`key:${route}:${kind}:${b.page_id}:${salt}`).slice(0, 10), judged_as: id, cell: b.cell, route, kind, page_id: b.page_id, book_id: b.book_id, page_number: b.page_number, unit: b.unit, host: b.host, reserve: b.reserve, ...extra });
};
for (const [route, A] of Object.entries(ARMS)) {
  if (only.length && !only.includes(route)) continue;
  for (const cell of A.cells) {
    const gr = S.filter((b) => b.cell === cell).map((b) => ({ ...b, text: A.text(b) }));
    for (const b of gr) if (!b.text.trim()) noRead.push({ cell, route, page_id: b.page_id, book_id: b.book_id, why: 'no output (no draft, CONTAIN, or unparsed)' });
    const ok = gr.filter((b) => b.text.trim());
    for (const b of ok) add(route, b, 'item', b.text);
    const o = ok[Math.floor(ok.length / 2)];
    add(route, ok[0], 'wrong_page', o.text, { other: o.page_id });
    add(route, ok[1], 'repeat', ok[1].text, {}, 'rep');
    let planted = 0;
    for (const b of ok.slice(3)) {
      if (planted >= 2) break;
      const lines = b.text.split('\n'); let li = lines.findIndex((l, i) => i > lines.length / 3 && (l.match(/[一-鿿]/g) || []).length >= 8);
      if (li < 0) li = lines.findIndex((l) => !/^</.test(l) && (l.match(/[一-鿿]/g) || []).length >= 6);
      if (li < 0) continue;
      const chars = [...lines[li]]; const idxs = chars.map((c, i) => (/[一-鿿]/.test(c) ? i : -1)).filter((i) => i >= 0);
      const at = idxs[Math.floor(idxs.length / 2)], orig = chars[at];
      const sub = ['海', '鳥', '金', '車', '馬', '火', '森'].find((c) => c !== orig && !lines[li].includes(c));
      chars[at] = sub; lines[li] = chars.join('');
      add(route, b, 'planted', lines.join('\n'), { plant: { orig, planted: sub, line: li, context: lines[li] } }); planted++;
    }
  }
}
const order = items.map((it) => [h('o:' + it.id), it]).sort((a, b) => a[0].localeCompare(b[0])).map(([, it]) => it);
fs.mkdirSync(OUTD, { recursive: true });
fs.writeFileSync(`${OUTD}/packet.json`, JSON.stringify({ items: order }, null, 1));
fs.writeFileSync(`${OUTD}/key.json`, JSON.stringify(key, null, 1));
fs.writeFileSync(`${OUTD}/no-read.json`, JSON.stringify(noRead, null, 1));
const t = {}; for (const k of key) t[`${k.route}/${k.cell}/${k.kind}`] = (t[`${k.route}/${k.cell}/${k.kind}`] ?? 0) + 1; console.log(items.length, 'items', t, 'no read', noRead.length);
