// Build correction items (p-opus, pL-opus) and the p-agy gpu-draft from the Paddle re-drafts. A draft under 30 letters
// gets no correction (no read), as cli-ocr.mjs's skip and cjk-gpu-cell-845 did.
import fs from 'fs'; import crypto from 'crypto';
const J = '/root/jobs/cjk-gpu-opus-845';
const P = JSON.parse(fs.readFileSync(`${J}/prep/prep.json`, 'utf8')).filter((r) => r.cell !== 'jms');
const run = JSON.parse(fs.readFileSync(`${J}/paddle/run.json`, 'utf8'));
const letters = (s) => (s.match(/[\p{L}\p{N}]/gu) || []).length;
const rd = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : null);
const mk = (L, cells, name) => { const rows = [], skip = [];
  for (const r of P) { if (!cells.includes(r.cell)) continue;
    const f = `${J}/paddle/${L}/out/${r.page_id}/crop.txt`; const t = rd(f);
    if (t == null || letters(t) < 30) { skip.push({ page_id: r.page_id, cell: r.cell, why: t == null ? 'no draft' : `draft ${letters(t)} letters` }); continue; }
    rows.push({ page_id: r.page_id, cell: r.cell, prompt_file: `${J}/prompts/${r.cell}-opus.txt`, draft_file: f, page: r.crop, tiles: r.tiles }); }
  fs.writeFileSync(`${J}/corr/${name}.items.jsonl`, rows.map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.writeFileSync(`${J}/corr/${name}.skipped.json`, JSON.stringify(skip, null, 1));
  console.log(name, rows.length, 'items', skip.length, 'skipped', JSON.stringify(skip)); return rows; };
const po = mk('off', ['kor', 'jpr'], 'p-opus'); mk('on', ['jpr'], 'pL-opus');
fs.mkdirSync(`${J}/agy/img`, { recursive: true });
const out = { _engine: { name: 'paddleocr-vl', model: 'PaddleOCR-VL-1.6-0.9B', ...run, layout: 0, input: 'text-block crop, full resolution' } }, ids = [];
for (const r of P) { const t = rd(`${J}/paddle/off/out/${r.page_id}/crop.txt`); if (t == null) continue;
  const buf = fs.readFileSync(r.crop); fs.copyFileSync(r.crop, `${J}/agy/img/${r.page_id}.jpg`);
  out[r.page_id] = { text: t, image_sha256: crypto.createHash('sha256').update(buf).digest('hex') }; ids.push(r.page_id); }
fs.writeFileSync(`${J}/agy/gpu-draft.json`, JSON.stringify(out)); fs.writeFileSync(`${J}/agy/ids.json`, JSON.stringify(ids));
console.log('p-agy', ids.length, 'drafts');
