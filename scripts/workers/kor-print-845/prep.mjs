#!/usr/bin/env node
// PRIOR ART: scripts/workers/paddle-print-lane.mjs `prep` (#6101: fetch, NDL ruler crop, split at the gutter with 3 %
// overlap, ink per leaf; copied here, with its rulerTop unchanged) and the cjk-gpu-opus-845 prep.py (full-resolution
// text-block crops, which the route was measured on). The #6101 lane cannot be pointed at these books: it is Chinese /
// Japanese only, writes the Paddle draft with no correction, and does not crop to the text block.
//
// Prep for the Korean hanmun print release (#845, job kor-release-845). READ-ONLY on Mongo.
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/workers/kor-print-845/prep.mjs list  --dir $J
//        writes $J/books.json (the in-scope books) and $J/pages/<bid>.json (the page rows to read)
//   node ... prep.mjs prep --dir $J [--book <bid>] [--concurrency 6]
//        per page: fetch the image, crop NDL's ruler strip, split a spread at the gutter, cut a spread at its
//        fold (frame.mjs), save $J/crops/<bid>/<pn>-<side>.jpg (long side capped at 3600 px), measure ink;
//        writes $J/prep/<bid>.json (the book's checkpoint) and appends the non-blank leaves to $J/manifest.tsv
//        (paddle-zh-run.py's format, the path relative to $J).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { withMongo } from '../../lib/mongo.mjs';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { VISIBLE_PAGE_MATCH } from '../../lib/page-counts.mjs';
import { isSpread, innerInk, OVERLAP, INK_BLANK } from '../../lib/paddle-print-lane.mjs';
import { detectGutterPixel } from '../../lib/gutter-detect.mjs';
import { foldBand } from './frame.mjs';

const MAIN = import.meta.url === `file://${path.resolve(process.argv[1] || '')}`;
const argv = MAIN ? process.argv.slice(2) : [];
const CMD = argv[0];
const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d; };
const J = arg('--dir', process.env.JOB_SCRATCH ? `${process.env.JOB_SCRATCH}/lane` : '/tmp');
const HOLD = 'cell-test-pending-845';
const MAX_SIDE = 3600;
const ANALYSE_H = 1600;
const log = (m) => { const l = `${new Date().toISOString()} ${m}`; console.log(l); fs.appendFileSync(path.join(J, 'prep.log'), l + '\n'); };
if (MAIN) fs.mkdirSync(J, { recursive: true });

// ── list ───────────────────────────────────────────────────────────────────────────────
async function list() {
  const exclude = new Set((arg('--exclude', '') ? fs.readFileSync(arg('--exclude'), 'utf8') : '').split(/\s+/).filter(Boolean));
  await withMongo(async (db) => {
    const books = await db.collection('books').find({ 'pipeline_auto.hold.reason': HOLD, language: 'Korean' },
      { projection: { id: 1, title: 1, year: 1, pages_count: 1, script_type: 1, image_source: 1, acquisition_campaign: 1, languages: 1 } }).sort({ id: 1 }).toArray();
    fs.mkdirSync(path.join(J, 'pages'), { recursive: true });
    const out = [];
    for (const b of books) {
      if (exclude.has(b.id)) continue;
      const pages = await db.collection('pages').find({ book_id: b.id, ...VISIBLE_PAGE_MATCH }, { projection: {
        id: 1, page_number: 1, photo: 1, archived_photo: 1, cropped_photo: 1, enhanced_photo: 1, photo_original: 1, split_from_spread: 1, 'ocr.data': 1,
      } }).sort({ page_number: 1 }).toArray();
      const rows = pages.map((p) => ({ pid: p.id, pn: p.page_number, src: getPageSource(p)?.replace(/\s+/g, '') || null, has_ocr: !!p.ocr?.data }));
      fs.writeFileSync(path.join(J, 'pages', `${b.id}.json`), JSON.stringify(rows));
      out.push({ bid: b.id, title: b.title, year: b.year, pages: rows.length, with_ocr: rows.filter((r) => r.has_ocr).length, no_image: rows.filter((r) => !r.src).length,
        provider: b.image_source?.provider || null, source_url: b.image_source?.source_url || null, campaign: b.acquisition_campaign || null, script_type: b.script_type || null });
    }
    fs.writeFileSync(path.join(J, 'books.json'), JSON.stringify(out, null, 1));
    log(`LIST ${out.length} books, ${out.reduce((s, b) => s + b.pages, 0)} pages, ${out.reduce((s, b) => s + b.with_ocr, 0)} already with OCR, ${out.reduce((s, b) => s + b.no_image, 0)} with no image`);
  });
}

// ── prep ───────────────────────────────────────────────────────────────────────────────
// One gate per source host. The first run (5 at a time a process, 3 processes, all hosts mixed) had NDL's CloudFront
// answer 403 "Service Unavailable / please visit later" to 250 of 366 page fetches within ten minutes, and kyudb reset
// connections. So NDL is fetched one image at a time with a gap, kyudb two at a time, and a refused fetch waits
// minutes, not seconds, before it is tried again. NDL's 403 here is a rate block, not a rights refusal: the same
// URLs served the #845 test (archive-fetch-failures.md asks that this be checked before a 403 is retried).
const HOSTS = { 'dl.ndl.go.jp': { max: 1, gap: 2500, waits: [60, 180, 420, 900] }, 'kyudb.snu.ac.kr': { max: 2, gap: 800, waits: [30, 90, 240, 600] } };
const DEFAULT_HOST = { max: 6, gap: 0, waits: [5, 20, 60] };
const gates = new Map();
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
async function gated(host, fn) {
  const cfg = HOSTS[host] || DEFAULT_HOST;
  const g = gates.get(host) || gates.set(host, { busy: 0, queue: [], last: 0 }).get(host);
  if (g.busy >= cfg.max) await new Promise((res) => g.queue.push(res));
  g.busy++;
  try {
    let wait; while ((wait = Math.max(g.last + cfg.gap, g.pauseUntil || 0) - Date.now()) > 0) await sleep(wait);
    return await fn();
  } finally { g.last = Date.now(); g.busy--; g.queue.shift()?.(); }
}
async function fetchBuf(url) {
  const host = new URL(url).host;
  const cfg = HOSTS[host] || DEFAULT_HOST;
  let last;
  for (let t = 0; t <= cfg.waits.length; t++) {
    try {
      return await gated(host, async () => {
        const r = await fetch(url, { headers: { 'User-Agent': 'sourcelibrary-korean-print/845 (+https://sourcelibrary.org)' }, signal: AbortSignal.timeout(120000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const buf = Buffer.from(await r.arrayBuffer());
        // kyudb answers 200 with an empty body for every page of two books (安東權氏族譜, 眞言勸供): not a block, not retried.
        if (!buf.length) throw Object.assign(new Error('empty 200 body'), { noRetry: true });
        return buf;
      });
    } catch (e) {
      last = e;
      if (e.noRetry) break;
      if (t < cfg.waits.length) {
        const g = gates.get(host); if (g) g.pauseUntil = Math.max(g.pauseUntil || 0, Date.now() + cfg.waits[t] * 1000);
        log(`fetch ${host} ${String(e.message || e).slice(0, 40)}: waiting ${cfg.waits[t]} s (try ${t + 1})`); await sleep(cfg.waits[t] * 1000);
      }
    }
  }
  throw last;
}

/** scripts/workers/paddle-print-lane.mjs rulerTop, unchanged. */
async function rulerTop(buf) {
  const { data, info } = await sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info; const e = Math.max(4, Math.round(w * 0.03));
  const y0 = Math.round(h * 0.55), y1 = Math.round(h * 0.70);
  const edge = []; for (let y = y0; y < y1; y++) for (const x0 of [0, w - e]) for (let x = x0; x < x0 + e; x++) edge.push(data[y * w + x]);
  edge.sort((a, b) => a - b); const bg = edge[edge.length >> 1];
  const frac = (y) => { let k = 0; for (const x0 of [0, w - e]) for (let x = x0; x < x0 + e; x++) if (data[y * w + x] >= bg + 20) k++; return k / (2 * e); };
  const Fr = []; for (let y = 0; y < h; y++) Fr.push(y < y0 ? 0 : frac(y));
  for (let y = y0; y < h - 16; y++) {
    if (Fr[y] < 0.6) continue;
    let k = 0; for (let j = 0; j < 16; j++) if (Fr[y + j] >= 0.6) k++;
    if (k < 10) continue;
    let top = y; while (top > y0 && Fr[top - 1] >= 0.3) top--;
    return top;
  }
  return null;
}

/**
 * One page → its leaves. A spread is cut at the fold (frame.mjs foldBand) with no overlap; where no fold band is found,
 * at paddle-print-lane.mjs's gutter (detectGutterPixel, its fallbacks unchanged) with its 3 % overlap, recorded as
 * `cut: 'gutter-overlap'` so those leaves are the ones looked at by eye. No other crop: the NDL ruler strip only.
 */
export async function prepPage(buf, { ndl, outBase }) {
  const meta = await sharp(buf, { failOn: 'none' }).metadata();
  const w = meta.width, h = meta.height;
  const ruler = ndl ? await rulerTop(buf) : null;
  const cropH = ruler != null ? Math.max(1, ruler - 4) : h;
  const spread = isSpread(w, h);
  const leaves = [];
  let gutter = null, how = null, cut = null, fold = null;
  if (spread) {
    const s = Math.min(1, ANALYSE_H / cropH);
    const { data, info } = await sharp(buf, { failOn: 'none' }).extract({ left: 0, top: 0, width: w, height: cropH }).greyscale()
      .resize(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(cropH * s))).raw().toBuffer({ resolveWithObject: true });
    fold = foldBand(data, info.width, info.height);
    if (fold) {
      gutter = Math.round(fold.x * w / info.width); how = 'fold-band'; cut = 'fold';
      leaves.push({ side: 'R', box: [gutter, 0, w, cropH] }, { side: 'L', box: [0, 0, gutter, cropH] });
    } else {
      const body = await sharp(buf).extract({ left: 0, top: 0, width: w, height: cropH }).jpeg({ quality: 92 }).toBuffer();
      const g = await detectGutterPixel(body);
      gutter = g.column; how = `pixel-${g.confidence}`;
      if (gutter == null || g.confidence !== 'high') {
        const gc = g.gap ? (g.gap.start + g.gap.end) / 2000 : null;
        if (gc != null && gc >= 0.35 && gc <= 0.65) { gutter = Math.round(gc * w); how = 'gap-centre'; } else { gutter = Math.round(w / 2); how = 'image-centre'; }
      }
      const f = gutter / w; cut = 'gutter-overlap';
      leaves.push({ side: 'R', box: [Math.round(Math.max(0, f - OVERLAP) * w), 0, w, cropH] }, { side: 'L', box: [0, 0, Math.round(Math.min(1, f + OVERLAP) * w), cropH] });
    }
  } else { leaves.push({ side: 'S', box: [0, 0, w, cropH] }); cut = 'single'; }
  for (const lf of leaves) {
    const [x0, y0, x1, y1] = lf.box; const cw = x1 - x0, ch = y1 - y0;
    let crop = sharp(buf, { failOn: 'none' }).extract({ left: x0, top: y0, width: cw, height: ch });
    if (Math.max(cw, ch) > MAX_SIDE) crop = crop.resize(cw >= ch ? { width: MAX_SIDE } : { height: MAX_SIDE });
    const jpg = await crop.jpeg({ quality: 92 }).toBuffer();
    const small = await sharp(jpg).greyscale().resize(400, null, { fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
    const ink = innerInk(small.data, small.info.width, small.info.height);
    lf.ink = ink == null ? null : +ink.toFixed(4);
    lf.blank = lf.ink != null && lf.ink < INK_BLANK;
    const file = `${outBase}-${lf.side}.jpg`;
    fs.writeFileSync(file, jpg);
    lf.crop_file = file; lf.crop_sha256 = crypto.createHash('sha256').update(jpg).digest('hex');
    const m = await sharp(jpg).metadata(); lf.crop_size = [m.width, m.height];
    lf.text_box = lf.box;
  }
  return { w, h, spread, ruler_row: ruler, crop_h: cropH, gutter, gutter_how: how, cut, fold: fold ? { width: fold.width, band: fold.band } : null, leaves };
}

async function prep() {
  const books = JSON.parse(fs.readFileSync(path.join(J, 'books.json'), 'utf8'));
  const only = arg('--book', null);
  const conc = Number(arg('--concurrency', 6));
  fs.mkdirSync(path.join(J, 'prep'), { recursive: true });
  const t = { books: 0, pages: 0, leaves: 0, blank: 0, failed: 0, spreads: 0, fold: 0, gutter_overlap: 0 };
  const [si, sn] = String(arg('--shard', '0/1')).split('/').map(Number);
  const provider = arg('--provider', null);
  // --skip FILE: books not to prep (whitespace-separated ids): the out-of-scope list (scope.json).
  const SKIP = new Set((arg('--skip', '') ? fs.readFileSync(arg('--skip'), 'utf8') : '').split(/\s+/).filter(Boolean));
  for (const [bi, b] of books.entries()) {
    if (only && b.bid !== only) continue;
    if (provider && b.provider !== provider) continue;
    if (SKIP.has(b.bid)) continue;
    if (bi % sn !== si) continue;
    const pf = path.join(J, 'prep', `${b.bid}.json`);
    // Resume: a checkpoint with failed pages is redone for those pages only; its good pages and their manifest
    // lines stand (only the leaves of newly prepped pages are appended).
    const prior = fs.existsSync(pf) ? JSON.parse(fs.readFileSync(pf, 'utf8')) : null;
    if (prior && !prior.pages.some((r) => r.error)) continue;
    const kept = new Map((prior?.pages || []).filter((r) => !r.error).map((r) => [r.pid, r]));
    const rows = JSON.parse(fs.readFileSync(path.join(J, 'pages', `${b.bid}.json`), 'utf8')).filter((r) => r.src && !r.has_ocr);
    const ndl = /^(ndl|ndl_japan)$/.test(b.provider || '');
    const dir = path.join(J, 'crops', b.bid); fs.mkdirSync(dir, { recursive: true });
    const res = rows.map((p) => kept.get(p.pid) || null); let next = 0;
    const fresh = new Set();
    await Promise.all(Array.from({ length: conc }, async () => {
      while (next < rows.length) {
        const i = next++; const p = rows[i];
        if (res[i]) continue;
        fresh.add(i);
        try { res[i] = { pn: p.pn, pid: p.pid, src: p.src, ...(await prepPage(await fetchBuf(p.src), { ndl, outBase: path.join(dir, String(p.pn)) })) }; }
        catch (e) { res[i] = { pn: p.pn, pid: p.pid, src: p.src, error: String(e.message || e).slice(0, 160) }; }
      }
    }));
    const man = [];
    for (const [i, r] of res.entries()) {
      t.pages++;
      if (r.error) { t.failed++; continue; }
      if (!fresh.has(i)) continue;
      if (r.spread) t.spreads++;
      if (r.cut === 'fold') t.fold++; if (r.cut === 'gutter-overlap') t.gutter_overlap++;
      for (const lf of r.leaves) {
        t.leaves++;
        if (lf.blank) { t.blank++; continue; }
        man.push(`${b.bid}\t${r.pn}-${lf.side}\t${path.relative(J, lf.crop_file)}`);
      }
    }
    if (man.length) fs.appendFileSync(path.join(J, 'manifest.tsv'), man.join('\n') + '\n');
    fs.writeFileSync(pf, JSON.stringify({ bid: b.bid, ndl, prepped_at: new Date().toISOString(), pages: res }));
    t.books++;
    log(`prepped ${b.bid} (${rows.length} pages) ${JSON.stringify(t)}`);
  }
  log(`PREP shard ${si}/${sn} ${JSON.stringify(t)}`);
}

if (MAIN) {
  if (CMD === 'list') await list();
  else if (CMD === 'prep') await prep();
  else { console.error('usage: prep.mjs list|prep --dir DIR'); process.exit(2); }
}
