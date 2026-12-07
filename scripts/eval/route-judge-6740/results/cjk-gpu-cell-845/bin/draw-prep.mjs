// PRIOR ART: the #845 agy cell test's bin/ (cloudlayer job import-early-cjk-845) — this is its copy for the GPU arms, kept as the run's record; run from $JOB_SCRATCH, not from the repo.
// Draw one page per book per cell (the #845 agy test's page where that book was drawn; else its rule), split it
// as the print lane's prep does (NDL ruler crop, gutter-detect, 3% overlap, R leaf first), keep one non-blank leaf.
import { createRequire } from 'module'; import fs from 'fs'; import { createHash } from 'crypto';
const REPO = '/root/worktrees/job-cjk-gpu-cell-845';
const require = createRequire(REPO + '/package.json');
const sharp = require('sharp'); const { MongoClient } = require('mongodb');
const { isSpread, innerInk, OVERLAP, INK_BLANK } = await import(REPO + '/scripts/lib/paddle-print-lane.mjs');
const gutterMod = await import(REPO + '/scripts/lib/gutter-detect.mjs');
const S = process.env.JOB_SCRATCH, OUT = S + '/cell';
const books = JSON.parse(fs.readFileSync(S + '/books.json', 'utf8'));
const prevKey = JSON.parse(fs.readFileSync(S + '/prev/judge/key.json', 'utf8')).filter((k) => k.kind === 'item');
const prevPage = new Map(prevKey.map((k) => [k.book_id, k.page_number]));
const h = (s) => parseInt(createHash('sha256').update('cell845:' + s).digest('hex').slice(0, 8), 16);
const cellOf = (b) => b.lang === 'Korean' ? 'kor' : b.script_type === 'handwritten' ? 'jms' : 'jpr';
const QUOTA = { kor: 22, jms: 20, jpr: 16 }, RES = 3;
const pick = [];
for (const cell of ['kor', 'jms', 'jpr']) {
  const bs = books.filter((b) => cellOf(b) === cell && b.pages >= 3);
  const prev = bs.filter((b) => prevPage.has(b.book_id)).sort((a, b) => h(a.book_id) - h(b.book_id));
  const rest = { 'importers-867': [], 'import-early-cjk-845': [] };
  for (const b of bs.filter((b) => !prevPage.has(b.book_id)).sort((a, b) => h(a.book_id) - h(b.book_id))) rest[b.camp].push(b);
  const got = [...prev]; let i = 0;
  while (got.length < QUOTA[cell] + RES && (rest['importers-867'].length || rest['import-early-cjk-845'].length)) {
    const q = i++ % 2 === 0 ? rest['importers-867'] : rest['import-early-cjk-845']; if (q.length) got.push(q.shift());
  }
  got.forEach((b, j) => pick.push({ ...b, cell, reserve: j >= QUOTA[cell], from_agy_test: prevPage.has(b.book_id) }));
}
const ua = { 'User-Agent': 'sourcelibrary-cell-test/845 (+https://sourcelibrary.org)' };
async function fetchBuf(url) { let last; for (let t = 0; t < 4; t++) { try { const r = await fetch(url, { headers: ua, signal: AbortSignal.timeout(90000) }); if (!r.ok) throw new Error('HTTP ' + r.status); return Buffer.from(await r.arrayBuffer()); } catch (e) { last = e; await new Promise((res) => setTimeout(res, 3000 * (t + 1))); } } throw last; }
async function rulerTop(buf) { // scripts/workers/paddle-print-lane.mjs rulerTop, unchanged
  const { data, info } = await sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info; const e = Math.max(4, Math.round(w * 0.03));
  const y0 = Math.round(h * 0.55), y1 = Math.round(h * 0.70);
  const edge = []; for (let y = y0; y < y1; y++) for (const x0 of [0, w - e]) for (let x = x0; x < x0 + e; x++) edge.push(data[y * w + x]);
  edge.sort((a, b) => a - b); const bg = edge[edge.length >> 1];
  const frac = (y) => { let k = 0; for (const x0 of [0, w - e]) for (let x = x0; x < x0 + e; x++) if (data[y * w + x] >= bg + 20) k++; return k / (2 * e); };
  const Fr = []; for (let y = 0; y < h; y++) Fr.push(y < y0 ? 0 : frac(y));
  for (let y = y0; y < h - 16; y++) { if (Fr[y] < 0.6) continue; let k = 0; for (let j = 0; j < 16; j++) if (Fr[y + j] >= 0.6) k++; if (k < 10) continue; let top = y; while (top > y0 && Fr[top - 1] >= 0.3) top--; return top; }
  return null;
}
async function leafInk(buf, [x0, y0, x1, y1]) { const { data, info } = await sharp(buf, { failOn: 'none' }).extract({ left: x0, top: y0, width: x1 - x0, height: y1 - y0 }).greyscale().resize(400, null, { fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true }); const v = innerInk(data, info.width, info.height); return v == null ? null : +v.toFixed(4); }
async function prepPage(buf, ndl) { // paddle-print-lane.mjs prepPage, unchanged logic
  const meta = await sharp(buf).metadata(); const w = meta.width, hh = meta.height;
  const ruler = ndl ? await rulerTop(buf) : null; const cropH = ruler != null ? Math.max(1, ruler - 4) : hh;
  const spread = isSpread(w, hh); const leaves = []; let gutter = null, how = null;
  if (spread) {
    const body = await sharp(buf).extract({ left: 0, top: 0, width: w, height: cropH }).jpeg({ quality: 92 }).toBuffer();
    const g = await gutterMod.detectGutterPixel(body); gutter = g.column; how = `pixel-${g.confidence}`;
    if (gutter == null || g.confidence !== 'high') { const gc = g.gap ? (g.gap.start + g.gap.end) / 2000 : null; if (gc != null && gc >= 0.35 && gc <= 0.65) { gutter = Math.round(gc * w); how = 'gap-centre'; } else { gutter = Math.round(w / 2); how = 'image-centre'; } }
    const f = gutter / w; const leftEnd = Math.round(Math.min(1, f + OVERLAP) * w), rightStart = Math.round(Math.max(0, f - OVERLAP) * w);
    leaves.push({ side: 'R', box: [rightStart, 0, w, cropH] }, { side: 'L', box: [0, 0, leftEnd, cropH] });
  } else leaves.push({ side: 'S', box: [0, 0, w, cropH] });
  for (const lf of leaves) { lf.ink = await leafInk(buf, lf.box); lf.blank = lf.ink != null && lf.ink < INK_BLANK; }
  return { w, h: hh, spread, ruler_row: ruler, crop_h: cropH, gutter, gutter_how: how, leaves };
}
const c = new MongoClient(process.env.MONGODB_URI); await c.connect(); const db = c.db('bookstore');
const rows = [];
for (const b of pick) {
  const n = b.pages; const lo = Math.max(3, Math.floor(n * 0.3)), hi = Math.max(lo, Math.floor(n * 0.7));
  let pn = prevPage.get(b.book_id) ?? (lo + (h(b.book_id + 'p') % (hi - lo + 1)));
  let row = null;
  for (let tries = 0; tries < 4 && !row; tries++, pn++) {
    const p = await db.collection('pages').findOne({ book_id: b.book_id, page_number: pn }, { projection: { id: 1, page_number: 1, photo: 1, 'ocr.data': 1 } });
    if (!p?.photo) continue;
    if (p.ocr?.data) { console.log('HAS OCR', b.book_id, pn); continue; }
    let buf; try { buf = await fetchBuf(p.photo); } catch (e) { console.log('FETCH FAIL', b.book_id, pn, e.message); continue; }
    const g = await prepPage(buf, b.host === 'dl.ndl.go.jp');
    const ok = g.leaves.filter((l) => !l.blank);
    if (!ok.length) { console.log('all blank', b.book_id, pn); continue; }
    const lf = ok.length === 2 ? ok[h(b.book_id + 'leaf') % 2] : ok[0];
    const [x0, y0, x1, y1] = lf.box;
    const jpg = await sharp(buf, { failOn: 'none' }).extract({ left: x0, top: y0, width: x1 - x0, height: y1 - y0 }).resize(2744, 2744, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92 }).toBuffer();
    const unit = `${p.id}-${lf.side}`; const file = `${OUT}/leaves/${unit}.jpg`; fs.writeFileSync(file, jpg);
    row = { unit, cell: b.cell, reserve: b.reserve, from_agy_test: b.from_agy_test, book_id: b.book_id, camp: b.camp, host: b.host, title: b.title, year: b.year, page_id: p.id, page_number: pn, photo: p.photo, spread: g.spread, gutter_how: g.gutter_how, ruler_row: g.ruler_row, side: lf.side, box: lf.box, ink: lf.ink, other_leaf_blank: g.leaves.length === 2 ? ok.length === 1 : null, leaf_file: file, leaf_sha256: createHash('sha256').update(jpg).digest('hex') };
  }
  if (row) { rows.push(row); console.log(row.cell, row.reserve ? 'R' : ' ', row.unit, row.gutter_how, row.ink, row.title.slice(0, 24)); } else console.log('NO PAGE', b.cell, b.book_id, b.title);
}
await c.close();
fs.writeFileSync(OUT + '/sample.json', JSON.stringify(rows, null, 1));
const t = {}; for (const r of rows) { const k = r.cell + (r.reserve ? '/res' : '') + '/' + r.camp; t[k] = (t[k] || 0) + 1; } console.log(t);
