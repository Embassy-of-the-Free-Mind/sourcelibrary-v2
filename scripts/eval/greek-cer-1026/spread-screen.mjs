#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/split-check-unread-7605.mjs (applies a screen's verdicts: split_checked or
// needs_splitting; reused as is, with --sweep) and scripts/eval/experiments/2026-10-30-unread-spread-wait-screen-7605.md
// (the method: 10-book contact sheets, pages at 25/50/75% plus the widest page, Opus one sheet per call). The sheet maker
// of #7605 lived in that job's scratch on gex45 and was never committed; scripts/audit/spread-screen.mjs is a stored-ratio
// census, not a by-eye screen. This makes the #7605 sheets for the Greek books the first-read lane holds as possible spreads.
/**
 * spread-screen.mjs — the #7605 spread screen for the Greek first-read frame (#1026).
 *
 *   node --env-file=.env.production.local scripts/eval/greek-cer-1026/spread-screen.mjs sheets --dir=DIR [--languages=grc]
 *   node ... spread-screen.mjs judge --dir=DIR [--par=3]
 *   then: scripts/maintenance/split-check-unread-7605.mjs --screen DIR --sweep split-check-unread-1026 [--apply]
 *
 * sheets: the visible-unread books in --languages that firstReadSkip passes and spreadReason holds (no crop data, not
 * split_checked). One row a book: its pages at 25/50/75% of the page range and, when any stored page is wider than 1.2,
 * the widest; each image scaled to 360 px high. Ten rows a sheet (DIR/screen-NNN.jpg), DIR/index.json as #7605's:
 * [{sheet, rows: [{tag, book_id, pages, shown}]}].
 * judge: claude -p Opus (route-judge-6740 opusCall, sealed workspace), one sheet a call, asked per image whether it shows
 * one page or two facing pages; writes DIR/screen-NNN.verdict.json. Control: the first sheet carries no control row;
 * the 10-book control of #7605 is that job's, and its result (10/10, identical in two runs) is the one cited.
 */
import fs from 'node:fs';
import path from 'node:path';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const MODE = process.argv[2];
const DIR = arg('dir');
if (!DIR) { console.error('--dir=DIR is required'); process.exit(2); }
fs.mkdirSync(DIR, { recursive: true });
const H = 360, PER_SHEET = 10;

export const PROMPT = (n) => `The image ./sheet.jpg in your working directory is a contact sheet of ${n} scanned books, one book a row, labelled B1, B2, ... on the left; each image in a row is labelled with its page number. Open it with Read.

For every image, say whether it shows ONE page (a single leaf; a fold-out plate, map or table printed across a whole sheet counts as one) or TWO facing pages of an open book side by side (two text blocks or two leaves with a gutter between them). A strip of the facing page at the edge is still one page.

Reply with JSON only, one key a row: {"B1": {"two_page": [page numbers showing two facing pages], "unclear": [page numbers you cannot call]}, ...}. Empty lists when every image of the row is one page.`;

async function sheets() {
  const sharp = (await import('sharp')).default;
  const { withMongo } = await import('../../lib/mongo.mjs');
  const { getPageSource } = await import('../../lib/page-image-url.mjs');
  const lane = await import('../../batch/cli-ocr-lane.mjs');
  const langs = arg('languages', 'grc').split(',');
  await withMongo(async (db) => {
    const books = (await db.collection('books').find(lane.FIRST_READ_BOOKS, { projection: { id: 1, title: 1, language: 1, published: 1, visible: 1, pages_count: 1, pages_ocr: 1, image_source: 1, needs_splitting: 1, split_completed: 1, translation_state: 1, pipeline_auto: 1, ocr_model: 1, 'archive_metadata.jp2_offset_repaired': 1, 'archive_metadata.jp2_offset_post_verdict': 1 } }).toArray())
      .filter((b) => !lane.firstReadSkip(b, { languages: langs }));
    const rows = [];
    for (const b of books) {
      const pages = await db.collection('pages').find({ book_id: b.id, page_number: { $gte: 0 } }, { projection: { id: 1, page_number: 1, image_width: 1, image_height: 1, crop: 1, cropped_photo: 1, split_from_spread: 1, photo: 1, photo_original: 1, archived_photo: 1, enhanced_photo: 1, 'ocr.data': 1 } }).sort({ page_number: 1 }).toArray();
      const unread = pages.filter((p) => !p.ocr?.data);
      if (!lane.spreadReason(b, unread)) continue;
      const pick = [0.25, 0.5, 0.75].map((f) => pages[Math.min(pages.length - 1, Math.floor(f * pages.length))]);
      const wide = pages.filter((p) => p.image_width && p.image_height).sort((x, y) => y.image_width / y.image_height - x.image_width / x.image_height)[0];
      if (wide && wide.image_width / wide.image_height > 1.2 && !pick.includes(wide)) pick.push(wide);
      rows.push({ book_id: b.id, title: b.title, published: b.published, pages: pages.length, unread: unread.length, pick: [...new Map(pick.map((p) => [p.id, p])).values()] });
    }
    console.log(`${books.length} books in the frame; ${rows.length} held as possible spreads; ${rows.reduce((k, r) => k + r.unread, 0)} unread pages`);
    const index = [];
    for (let s = 0; s < rows.length; s += PER_SHEET) {
      const name = `screen-${String(s / PER_SHEET + 1).padStart(3, '0')}.jpg`, comps = [], out = [];
      let y = 0, width = 0;
      for (const [i, r] of rows.slice(s, s + PER_SHEET).entries()) {
        const tag = `B${i + 1}`, shown = [];
        let x = 100;
        comps.push({ input: label(tag, 96, H, 40), left: 0, top: y });
        for (const p of r.pick) {
          const url = getPageSource(p);
          try {
            const buf = await fetchImg(url);
            const img = await sharp(buf).resize({ height: H }).jpeg({ quality: 70 }).toBuffer();
            const { width: w } = await sharp(img).metadata();
            comps.push({ input: img, left: x, top: y + 30 }, { input: label(`p.${p.page_number}`, w, 30, 22), left: x, top: y });
            shown.push(p.page_number); x += w + 16;
          } catch (e) { console.log(`${r.book_id} p.${p.page_number}: ${e.message}`); }
        }
        width = Math.max(width, x); y += H + 46;
        out.push({ tag, book_id: r.book_id, title: r.title, published: r.published, pages: r.pages, unread: r.unread, shown, ...(shown.length < r.pick.length ? { error: 'image fetch failed' } : {}) });
      }
      await sharp({ create: { width, height: y, channels: 3, background: '#ffffff' } }).composite(comps).jpeg({ quality: 72 }).toFile(path.join(DIR, name));
      index.push({ sheet: name, rows: out });
      console.log(`${name}: ${out.length} books`);
    }
    fs.writeFileSync(path.join(DIR, 'index.json'), JSON.stringify(index, null, 1));
  }, { timeoutMs: 3 * 3600e3 });
}

function label(text, w, h, size) {
  return Buffer.from(`<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="white"/><text x="4" y="${Math.round(h * 0.75)}" font-size="${size}" font-family="sans-serif" font-weight="bold" fill="black">${text}</text></svg>`);
}

async function fetchImg(url) {
  const { createHash } = await import('node:crypto');
  const cache = path.join(DIR, 'img'); fs.mkdirSync(cache, { recursive: true });
  const f = path.join(cache, createHash('sha256').update(url).digest('hex').slice(0, 24));
  if (fs.existsSync(f) && fs.statSync(f).size > 1000) return fs.readFileSync(f);
  for (let k = 0; k < 3; k++) {
    try { const r = await fetch(url, { headers: { 'user-agent': 'SourceLibrary-eval/1.0 (#1026 spread screen)' } }); if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); fs.writeFileSync(f, b); return b; } } catch { /* retry */ }
    await new Promise((s) => setTimeout(s, 3000 * (k + 1)));
  }
  throw new Error(`image ${url}`);
}

async function judge() {
  const { opusCall } = await import('../route-judge-6740/judge.mjs');
  const limits = await import('../../lib/model-limits.mjs');
  const index = JSON.parse(fs.readFileSync(path.join(DIR, 'index.json'), 'utf8'));
  const queue = index.filter((s) => !fs.existsSync(path.join(DIR, s.sheet.replace(/\.jpg$/, '.verdict.json'))));
  const WEEKLY = Number(process.env.ROUTE_JUDGE_WEEKLY_MAX || 85);
  let stop = null;
  async function worker() {
    while (queue.length && !stop) {
      const s = queue.shift();
      const ws = path.join(DIR, 'ws', s.sheet.replace(/\.jpg$/, '')); fs.mkdirSync(ws, { recursive: true });
      fs.copyFileSync(path.join(DIR, s.sheet), path.join(ws, 'sheet.jpg'));
      for (let a = 0; a < 3; a++) {
        const b = limits.claudeBlocked({ weeklyMax: WEEKLY }); if (b) { stop = `meter: ${b.reason}`; break; }
        const r = await opusCall(PROMPT(s.rows.length), ws);
        fs.appendFileSync(path.join(DIR, 'calls.jsonl'), JSON.stringify({ sheet: s.sheet, attempt: a, at: new Date().toISOString(), cls: r.cls, model: r.model, usage: r.usage }) + '\n');
        if (r.cls === 'quota') { stop = 'quota reply'; break; }
        const m = String(r.text || '').match(/\{[\s\S]*\}/);
        let v = null; try { v = m && JSON.parse(m[0]); } catch { v = null; }
        if (v && s.rows.every((row) => v[row.tag] && Array.isArray(v[row.tag].two_page) && Array.isArray(v[row.tag].unclear))) {
          fs.writeFileSync(path.join(DIR, s.sheet.replace(/\.jpg$/, '.verdict.json')), JSON.stringify(v));
          const flagged = s.rows.filter((row) => v[row.tag].two_page.length || v[row.tag].unclear.length).map((row) => row.tag);
          console.log(`${s.sheet}: ${flagged.length ? 'flagged ' + flagged.join(',') : 'all single'}`); break;
        }
        console.log(`${s.sheet}: attempt ${a} ${r.cls || 'no parse'}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Number(arg('par', 3)) }, worker));
  console.log(`done; ${stop ? `STOPPED: ${stop}; ` : ''}sheets left ${queue.length}`);
}

if (MODE === 'sheets') await sheets();
else if (MODE === 'judge') await judge();
else { console.error('mode: sheets | judge'); process.exit(2); }
