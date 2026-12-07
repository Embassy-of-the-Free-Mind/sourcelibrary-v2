// PRIOR ART: scripts/eval/lib/contact-sheet.mjs (sheetFor) — it tiles without leaf labels and one sheet per call;
// the reader must NAME a leaf, so each tile here carries its page number, and the front and back of the book share one sheet.
// Also $JOB_SCRATCH/imgcheck/fetch.mjs (1800 px fetch, IIIF sizing), copied below as fetchImage.
//
// Step 1 of #1842, read-only. For each book in <rows.json> ([{uid, book_id}]), one contact sheet of the
// first 8 leaves and the last 4 (all leaves when the book has 12 or fewer), each tile labelled with its leaf
// number, written to <dir>/sheet/<uid>.jpg; and <dir>/sheet-req.jsonl for the sealed runner
// (scripts/eval/paddle-correct-6561/opus.mjs). The question asks which leaf is the title page and which carries
// a colophon. Writes no database.
//   node --env-file=/root/sourcelibrary/.env.production.local sheets.mjs <rows.json> <dir>
import fs from 'node:fs';
import sharp from 'sharp';
import { MongoClient } from 'mongodb';

export const FRONT = 8, BACK = 4, CELL = 440;
const UA = { 'user-agent': 'Mozilla/5.0 (Source Library catalogue check)' };
const sized = (u, px) => (/\/full\/(full|max)\/0\/default\.jpg$/.test(u) ? u.replace(/\/full\/(full|max)\/0\//, `/full/!${px},${px}/0/`) : u);

// Some hosts refuse this box (e-rara answers 403 to Hetzner addresses); the site's own image proxy serves them.
const KEY = (() => { try { return fs.readFileSync('/root/.sl-internal-key', 'utf8').trim(); } catch { return null; } })();
const viaProxy = (u, px) => `https://sourcelibrary.org/api/image?url=${encodeURIComponent(u)}&w=${px}&q=85`;

export async function fetchImage(urls, px) {
  for (const u of urls.filter(Boolean)) {
    for (const v of [...new Set([sized(u, px), u]), ...(KEY ? [viaProxy(u, px)] : [])]) {
      try {
        const r = await fetch(v, { headers: v.startsWith('https://sourcelibrary.org/') ? { ...UA, authorization: `Bearer ${KEY}` } : UA, signal: AbortSignal.timeout(90000) });
        if (!r.ok) continue;
        const buf = Buffer.from(await r.arrayBuffer());
        return await sharp(buf).rotate().resize(px, px, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
      } catch { /* next */ }
    }
  }
  return null;
}

export const pickSheetLeaves = (nums) => (nums.length <= FRONT + BACK ? nums : [...nums.slice(0, FRONT), ...nums.slice(-BACK)]);

async function labelled(buf, n) {
  const img = buf ? await sharp(buf).resize(CELL, CELL - 34, { fit: 'contain', background: '#fff' }).toBuffer()
    : await sharp({ create: { width: CELL, height: CELL - 34, channels: 3, background: '#eee' } }).jpeg().toBuffer();
  const svg = Buffer.from(`<svg width="${CELL}" height="34"><rect width="${CELL}" height="34" fill="#000"/><text x="10" y="25" font-family="DejaVu Sans, sans-serif" font-size="24" fill="#ff0">LEAF ${n}</text></svg>`);
  return sharp({ create: { width: CELL, height: CELL, channels: 3, background: '#fff' } })
    .composite([{ input: svg, left: 0, top: 0 }, { input: img, left: 0, top: 34 }]).jpeg({ quality: 82 }).toBuffer();
}

export const SHEET_PROMPT = (leaves) => `You are helping find the imprint of an early printed book (1450-1700).

Open ./page.jpg in your working directory with the Read tool (the only tool you have). It is a contact sheet of leaves of ONE scanned book: ${leaves.length <= FRONT + BACK ? 'every leaf of the book' : `its first ${FRONT} leaves and its last ${BACK}`}. Each tile is labelled LEAF <n> in yellow on black.

Name the leaves worth reading at full size to find where the book PRINTS its place, printer or publisher, and year:
- "title": the leaf that is the book's own printed title page (not a binding, endpaper, bookplate, library slip, half-title, or a later section's title).
- "colophon": a leaf near the end whose printed text ends with a colophon or printer's device with an imprint.
If the first leaves hold no title page but a text begins (the book has lost its title page, or never had one), give the leaf where the text begins as "title". Give null when there is nothing of the kind.

Reply with one JSON object and nothing else:
{"title":<leaf number or null>,"colophon":<leaf number or null>,"why":"<= 20 words"}`;

if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , ROWS, DIR] = process.argv;
  const rows = JSON.parse(fs.readFileSync(ROWS, 'utf8'));
  fs.mkdirSync(`${DIR}/sheet`, { recursive: true });
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  const pages = c.db('bookstore').collection('pages');
  const req = [], meta = {};
  for (const r of rows) {
    const ps = await pages.find({ book_id: r.book_id }, { projection: { page_number: 1, photo: 1, archived_photo: 1 } }).sort({ page_number: 1 }).toArray();
    const byN = new Map(ps.map((p) => [p.page_number, p]));
    const leaves = pickSheetLeaves(ps.map((p) => p.page_number));
    const f = `${DIR}/sheet/${r.uid}.jpg`;
    if (!fs.existsSync(f)) {
      const tiles = [];
      for (const n of leaves) { const p = byN.get(n); tiles.push(await labelled(await fetchImage([p.archived_photo, p.photo], 900), n)); }
      const cols = 4, rowsN = Math.ceil(tiles.length / cols);
      await sharp({ create: { width: cols * CELL, height: rowsN * CELL, channels: 3, background: '#fff' } })
        .composite(tiles.map((t, i) => ({ input: t, left: (i % cols) * CELL, top: Math.floor(i / cols) * CELL }))).jpeg({ quality: 82 }).toFile(f);
    }
    meta[r.uid] = { book_id: r.book_id, leaves, n_pages: ps.length };
    req.push({ uid: r.uid, image: f, prompt: SHEET_PROMPT(leaves) });
    process.stdout.write('.');
  }
  await c.close();
  fs.writeFileSync(`${DIR}/sheet-req.jsonl`, req.map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.writeFileSync(`${DIR}/sheet-meta.json`, JSON.stringify(meta));
  console.log(`\n${req.length} sheets`);
}
