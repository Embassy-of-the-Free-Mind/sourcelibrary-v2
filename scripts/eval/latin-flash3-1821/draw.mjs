#!/usr/bin/env node
// PRIOR ART: scripts/eval/haiku-cell-1548/draw.mjs — the latin-flash3/print frame, the seeded book walk, the page inside
//   its block of 4 consecutive scans, and the packet's wrong-page / planted / repeat controls are copied from it (its
//   draw() is not exported and is wired to three cells and two arms). Seed 1548 is kept on purpose, so #1548's 28
//   latin-flash3 books come up again and their earlier Hydrogen verdicts are a re-read check. route-judge-6740/judge.mjs
//   `correct` is the Opus and Hydrogen correction recipe this run follows (arms.sh calls the same two readers with the
//   same flags). scripts/eval/benchmark/refs/ (latin-r4-5924, eebo-tcp-latin-5660 and others) holds the leaf-checked
//   typed references the CER panel uses; no earlier run scored the latin-flash3 arms against them.
/**
 * v3#1821: Latin print with stored 3 Flash text (router cell latin-flash3/print, 692,318 waiting pages). Four arms on the
 * same pages: the stored 3flash text; 3flash>opus (correct.mjs); agy-h4-low@4-read (cli-ocr.mjs read --per-call=4, the
 * live lane's read); 3flash>agy-h4-low (cli-ocr.mjs correct mode, one page a call). Preregistration: PREREG.md.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/latin-flash3-1821/draw.mjs draw --out=DIR [--n=200]
 *        the judged frame, in seeded order (looks take the first 90 / 175 that pass the image-set gate)
 *   … draw.mjs cer --out=DIR      the CER panel: latin-flash3 pages with a leaf-checked typed reference, one a book
 *   … draw.mjs pick --out=DIR --n=90 [--from=0]   kept pages after the image-set gate (reads-h4/image-set.json) → kept.json
 *   … draw.mjs packet --out=DIR   the blind judge packet (judge.mjs file format) for kept.json
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { MongoClient } from 'mongodb';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { SKIP_TRANSLATION_PAGE_TYPES } from '../../lib/translate-core.mjs';
import { manuscriptReason } from '../../batch/cli-ocr-lane.mjs';
import { tagOf } from '../router-next-7263/script-type.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const cmd = process.argv[2];
const OUT = arg('out') && path.resolve(arg('out'));
const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const W = (f, v) => fs.writeFileSync(path.join(OUT, f), typeof v === 'string' ? v : JSON.stringify(v, null, 1));
const J = (f) => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8'));
const FLASH3 = ['gemini-3-flash-preview'];
const CELL = 'latin-flash3';
const BLOCK = 4;
const SEED = '1548';
const NOT_TEXT = /<page-type>\s*(blank|plate|image|illustration|cover|binding)/i;
const isPrintPage = (p) => { const t = tagOf(p.ocr?.data); const raw = t || (['printed', 'mixed', 'handwritten'].includes(p.script_type) ? p.script_type : null); return raw === 'printed' || raw === 'mixed'; };
const PAGE_PROJ = { _id: 0, id: 1, page_number: 1, page_type: 1, script_type: 1, translation_withheld: 1, 'ocr.data': 1, 'ocr.model': 1, 'ocr.updated_at': 1, archived_photo: 1, cropped_photo: 1, photo: 1, split_from_spread: 1, enhanced_photo: 1, photo_original: 1 };

/** The block of 4 consecutive scans holding page p (judge.mjs #8632 rule: the page at a seeded position), or null. */
function blockOf(all, p) {
  const nums = all.map((x) => x.page_number).sort((x, y) => x - y), byNum = new Map(all.map((x) => [x.page_number, x.id]));
  const i = nums.indexOf(p.page_number), pos = parseInt(h(`pos-${p.id}`).slice(0, 8), 16) % BLOCK;
  const start = Math.max(0, Math.min(i - pos, nums.length - BLOCK));
  const blk = nums.slice(start, start + BLOCK);
  if (blk.length < BLOCK || blk[BLOCK - 1] - blk[0] !== BLOCK - 1) return null;
  return { block: blk.map((n) => byNum.get(n)), block_pages: blk };
}

function saveStored(rows) {
  fs.mkdirSync(path.join(OUT, 'stored'), { recursive: true });
  for (const m of rows) fs.writeFileSync(path.join(OUT, 'stored', `${m.page_id}.txt`), m._text);
  return rows.map(({ _text, ...m }) => m);
}

async function draw() {
  fs.mkdirSync(OUT, { recursive: true });
  const n = Number(arg('n', 200));
  const c = new MongoClient(process.env.MONGODB_URI, { readPreference: 'secondaryPreferred' }); await c.connect();
  const db = c.db('bookstore');
  const books = await db.collection('books').find({ visible: true, pages_count: { $gte: 20, $lte: 3000 }, language: { $regex: '^(latin|lat|la)$', $options: 'i' }, content_type: { $ne: 'artwork' }, held: { $ne: true }, 'pipeline_auto.hold': { $exists: false }, 'pipeline_auto.status': { $ne: 'held' } },
    { projection: { _id: 0, id: 1, title: 1, pages_count: 1, year: 1 } }).toArray();
  const pool = books.filter((b) => b.id && !manuscriptReason(b)).sort((a, b) => h(`${SEED}:${a.id}`).localeCompare(h(`${SEED}:${b.id}`)));
  const tally = { frame_books: books.length, not_manuscript: pool.length, walked: 0, no_eligible_page: 0, short_block: 0, no_image: 0 };
  const rows = [];
  for (const b of pool) {
    if (rows.length >= n) break;
    tally.walked++;
    const all = await db.collection('pages').find({ book_id: b.id, page_number: { $gt: 0 } }, { projection: PAGE_PROJ }).toArray();
    const lo = Math.ceil(b.pages_count * 0.15), hi = Math.floor(b.pages_count * 0.85);
    const ok = all.filter((p) => p.page_number >= lo && p.page_number <= hi && FLASH3.includes(p.ocr?.model) && typeof p.ocr.data === 'string' && p.ocr.data.length >= 400
      && !SKIP_TRANSLATION_PAGE_TYPES.includes(p.page_type) && !p.translation_withheld && !NOT_TEXT.test(p.ocr.data) && isPrintPage(p))
      .sort((x, y) => h(`${SEED}:${x.id}`).localeCompare(h(`${SEED}:${y.id}`)));
    if (!ok.length) { tally.no_eligible_page++; continue; }
    const p = ok[0], src = getPageSource(p);
    if (!src) { tally.no_image++; continue; }
    const blk = blockOf(all, p);
    if (!blk) { tally.short_block++; continue; }
    rows.push({ order: rows.length, cell: CELL, page_id: p.id, book_id: b.id, page_number: p.page_number, language: 'Latin', title: b.title, year: b.year ?? null, stored_model: p.ocr.model, stored_sha: h(p.ocr.data), stored_updated_at: p.ocr.updated_at ?? null, stored_chars: p.ocr.data.length, image_url: src, ...blk, _text: p.ocr.data });
  }
  await c.close();
  const manifest = saveStored(rows);
  W('manifest.jsonl', manifest.map((m) => JSON.stringify(m)).join('\n') + '\n');
  W('draw.json', { seed: SEED, block: BLOCK, cell: `${CELL}/print`, n, frames: tally, drawn: manifest.length, at: new Date().toISOString(),
    rule: 'visible Latin books, 20-3000 pages, not artwork, no hold, not manuscript (cli-ocr-lane manuscriptReason); books in seeded order (sha256 1548:book_id); the seeded first page 15-85% into the book whose stored read is gemini-3-flash-preview, >= 400 characters, page-tagged print, not a skipped page type, not withheld, no blank/plate/image page-type tag; its block of 4 consecutive scans (page at a seeded position)' });
  console.log(JSON.stringify(tally), 'drawn', manifest.length);
}

/** CER panel: leaf-checked typed references (benchmark/refs) on Latin pages whose stored read is 3 Flash; one page a book. */
async function cerPanel() {
  fs.mkdirSync(OUT, { recursive: true });
  const D = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../benchmark/refs');
  const KINDS = ['same-edition-transcription', 'ocr-same-text'];   // not corrected-served-ocr: built from a served read
  const refs = [];
  for (const f of fs.readdirSync(D).filter((x) => x.endsWith('.json'))) {
    let d; try { d = JSON.parse(fs.readFileSync(path.join(D, f), 'utf8')); } catch { continue; }
    const kind = d.reference_kind || d.kind, txt = path.join(D, f.replace(/\.json$/, '.txt'));
    if (!d.book_id || !d.page_number || !KINDS.includes(kind) || d.leaf_check?.status !== 'ok' || !fs.existsSync(txt) || String(d.canonical) === 'True') continue;
    refs.push({ ref: f, book_id: d.book_id, page_number: Number(d.page_number), kind, source: d.source, memorization_risk: d.memorization_risk ?? null, ref_txt: path.relative(process.cwd(), txt) });
  }
  const c = new MongoClient(process.env.MONGODB_URI, { readPreference: 'secondaryPreferred' }); await c.connect();
  const db = c.db('bookstore');
  const rows = [], seen = new Set(), tally = { refs: refs.length, not_3flash: 0, not_latin: 0, not_print: 0, short_block: 0, no_image: 0, second_in_book: 0 };
  for (const r of refs.sort((a, b) => h(`cer:${a.ref}`).localeCompare(h(`cer:${b.ref}`)))) {
    if (seen.has(r.book_id)) { tally.second_in_book++; continue; }
    const b = await db.collection('books').findOne({ id: r.book_id }, { projection: { _id: 0, id: 1, title: 1, language: 1, visible: 1, pages_count: 1, year: 1 } });
    if (!/^(latin|lat|la)$/i.test(b?.language || '')) { tally.not_latin++; continue; }
    const all = await db.collection('pages').find({ book_id: r.book_id, page_number: { $gt: 0 } }, { projection: PAGE_PROJ }).toArray();
    const p = all.find((x) => x.page_number === r.page_number);
    if (!p || !FLASH3.includes(p.ocr?.model) || typeof p.ocr.data !== 'string') { tally.not_3flash++; continue; }
    if (!isPrintPage(p)) { tally.not_print++; continue; }
    const src = getPageSource(p); if (!src) { tally.no_image++; continue; }
    const blk = blockOf(all, p); if (!blk) { tally.short_block++; continue; }
    seen.add(r.book_id);
    rows.push({ cell: CELL, panel: 'cer', page_id: p.id, book_id: r.book_id, page_number: p.page_number, language: 'Latin', title: b.title, year: b.year ?? null, visible: !!b.visible, stored_model: p.ocr.model, stored_sha: h(p.ocr.data), image_url: src, ...blk, ...r, _text: p.ocr.data });
  }
  await c.close();
  const manifest = saveStored(rows);
  W('cer-manifest.jsonl', manifest.map((m) => JSON.stringify(m)).join('\n') + '\n');
  console.log(JSON.stringify(tally), 'cer panel', manifest.length, 'books; kinds', JSON.stringify(manifest.reduce((a, m) => ({ ...a, [m.kind]: (a[m.kind] || 0) + 1 }), {})));
}

/** The kept pages: the first N in seeded order whose book the image-set gate did not refuse and whose H4 read exists. */
function pick() {
  const n = Number(arg('n', 90));
  const manifest = fs.readFileSync(path.join(OUT, 'manifest.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const gate = fs.existsSync(path.join(OUT, 'reads-h4/image-set.json')) ? J('reads-h4/image-set.json') : {};
  const kept = [], dropped = [];
  for (const m of manifest) {
    if (kept.length >= n) break;
    const v = gate[m.book_id]?.verdict;
    if (['shifted', 'mixed', 'stopped'].includes(v)) { dropped.push({ page_id: m.page_id, book_id: m.book_id, order: m.order, why: `image-set ${v}` }); continue; }
    const f = path.join(OUT, 'reads-h4', `${m.page_id}.txt`);
    if (!fs.existsSync(f)) { dropped.push({ page_id: m.page_id, book_id: m.book_id, order: m.order, why: 'not read yet' }); break; }
    kept.push(m);
  }
  W('kept.json', kept.map((m) => m.page_id));
  W('gated.json', dropped);
  console.log(`kept ${kept.length} (last order ${kept.at(-1)?.order}); dropped ${dropped.length}`, dropped.map((d) => d.why));
}

// ── packet ──
export const ARMS = [
  { name: '3flash', file: (id) => path.join(OUT, 'stored', `${id}.txt`) },
  // correct.mjs: an UNCHANGED answer is the stored text (meta.outcome unchanged); CONTAIN / no-answer is no output
  { name: '3flash>opus', file: (id) => path.join(OUT, 'corr-opus/reads', `${id}.txt`), meta: (id) => path.join(OUT, 'corr-opus/reads', `${id}.meta.json`) },
  { name: 'agy-h4-low@4-read', file: (id) => path.join(OUT, 'reads-h4', `${id}.txt`) },
  { name: '3flash>agy-h4-low', file: (id) => path.join(OUT, 'corr-h4', `${id}.txt`), meta: (id) => path.join(OUT, 'corr-h4', `${id}.meta.json`) },
];
const fold = (s) => String(s || '').replace(/\s+/g, ' ').trim();
/** The arm's output for a page: { text, outcome }. text null = no output (counts as not accepted). */
export function armText(a, id) {
  const stored = fs.readFileSync(path.join(OUT, 'stored', `${id}.txt`), 'utf8');
  if (a.name === '3flash') return { text: stored, outcome: 'stored' };
  let meta = null; try { meta = a.meta ? JSON.parse(fs.readFileSync(a.meta(id), 'utf8')) : null; } catch { /* none */ }
  if (meta?.outcome === 'unchanged') return { text: stored, outcome: 'unchanged' };
  if (meta?.outcome === 'contain') return { text: null, outcome: 'contain', reason: meta.reason };
  const f = a.file(id), t = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  if (!t.trim()) return { text: null, outcome: meta?.outcome || meta?.error_class || 'no read' };
  // cli-ocr.mjs correct mode keeps the model's answer as the text: UNCHANGED is the draft, CONTAIN is no output
  // (judge.mjs correction() reads them the same way)
  if (/^\s*UNCHANGED\s*$/.test(t)) return { text: stored, outcome: 'unchanged' };
  if (/^\s*CONTAIN\b/.test(t)) return { text: null, outcome: 'contain', reason: t.trim().slice(0, 300) };
  return { text: t, outcome: meta?.outcome || 'read' };
}
function plant(text, seed) {
  const lines = text.split('\n'); const content = lines.map((l, i) => [l, i]).filter(([l]) => l.trim().length > 20);
  if (content.length < 8) return null;
  const k = Math.max(3, Math.floor(content.length * 0.2)); const start = Math.floor(content.length * 0.4) + (parseInt(seed.slice(0, 2), 16) % 3);
  const drop = new Set(content.slice(start, start + k).map(([, i]) => i));
  return { text: lines.filter((_, i) => !drop.has(i)).join('\n'), dropped_lines: drop.size };
}
function packet() {
  const keep = new Set(J('kept.json'));
  const manifest = fs.readFileSync(path.join(OUT, 'manifest.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((m) => keep.has(m.page_id));
  const items = [], key = [], skipped = [], outcomes = {};
  const add = (kind, a, m, text, extra = {}) => {
    const id = `i${h(`1821:${kind}:${a.name}:${m.page_id}:${extra.other ?? ''}:${extra.rep ?? ''}`).slice(0, 12)}`;
    items.push({ id, task: 'ocr', lang: m.language, image_url: m.image_url, text, text_sha: h(text) });
    key.push({ id: `k${id.slice(1)}`, judged_as: id, cell: m.cell, route: a.name, kind, page_id: m.page_id, book_id: m.book_id, page_number: m.page_number, order: m.order, ...extra });
    return id;
  };
  let shared = 0;
  for (const m of manifest) {
    const seen = new Map();   // folded text → item id: identical outputs judged once
    for (const a of ARMS) {
      const o = armText(a, m.page_id);
      outcomes[`${a.name}:${o.outcome}`] = (outcomes[`${a.name}:${o.outcome}`] || 0) + 1;
      if (!o.text) { skipped.push({ route: a.name, page_id: m.page_id, book_id: m.book_id, why: o.outcome, reason: o.reason ?? null }); continue; }
      const f = fold(o.text);
      if (seen.has(f)) {
        const first = seen.get(f);
        key.push({ id: `k${h(`1821:shared:${a.name}:${m.page_id}`).slice(0, 12)}`, judged_as: first.id, cell: m.cell, route: a.name, kind: 'item', identical_to: first.route, outcome: o.outcome, page_id: m.page_id, book_id: m.book_id, page_number: m.page_number, order: m.order });
        shared++;
      } else seen.set(f, { id: add('item', a, m, o.text, { outcome: o.outcome }), route: a.name });
    }
  }
  const itemOf = new Map(items.map((it) => [it.id, it]));
  for (const a of ARMS) {
    const mine = key.filter((k) => k.kind === 'item' && k.route === a.name && !k.identical_to).sort((x, y) => h(`ctl:${x.id}`).localeCompare(h(`ctl:${y.id}`)));
    for (let i = 0; i < 2 && i < mine.length; i++) {
      const k = mine[i], other = mine[(i + Math.ceil(mine.length / 2)) % mine.length];
      add('wrong_page', a, manifest.find((x) => x.page_id === k.page_id), itemOf.get(other.judged_as).text, { other: other.page_id });
    }
    let planted = 0;
    for (const k of mine.slice(2)) {
      if (planted >= 2) break;
      const p = plant(itemOf.get(k.judged_as).text, h(k.id));
      if (!p) continue;
      add('planted', a, manifest.find((x) => x.page_id === k.page_id), p.text, { dropped_lines: p.dropped_lines, of: k.judged_as });
      planted++;
    }
    for (const k of mine.slice(6, 9)) add('repeat', a, manifest.find((x) => x.page_id === k.page_id), itemOf.get(k.judged_as).text, { rep: 1, of: k.judged_as });
  }
  const order = items.map((it) => [h(`order:${it.id}`), it]).sort((a, b) => a[0].localeCompare(b[0])).map(([, it]) => it);
  W('packet.json', { items: order });
  W('key.json', key);
  W('packet-skipped.json', skipped);
  const tally = {}; for (const k of key) tally[`${k.route}/${k.kind}`] = (tally[`${k.route}/${k.kind}`] ?? 0) + 1;
  console.log(`packet: ${items.length} judge calls for ${manifest.length} pages (${shared} identical outputs judged once); skipped ${skipped.length}`, tally, outcomes);
}

if (cmd === 'draw') await draw();
else if (cmd === 'cer') await cerPanel();
else if (cmd === 'pick') pick();
else if (cmd === 'packet') packet();
else console.log('usage: draw | cer | pick | packet --out=DIR');
