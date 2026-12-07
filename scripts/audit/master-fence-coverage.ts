/**
 * master-fence-coverage — before the master prefixes on images.sourcelibrary.org are closed to
 * outsiders (#1464 PR 4, workers/archived-fallback FENCE), which reader surfaces of which visible
 * pages would break, and which display copies are themselves the only full-size file (#1661).
 * Read-only on R2, Mongo and Cloudflare: it writes nothing anywhere but --out.
 *
 * PRIOR ART:
 *   scripts/audit/r2-masters-inventory.ts — its `reader` mode ran the page resolver on a sample and
 *     HEADed the keys (#1613 Q4). It answers "does a page load an archived/ key"; it does not run the
 *     cover resolver, does not see deepzoom/, books/ or uploads/, does not tell browser-direct from
 *     proxied loads (the fence breaks only the first), never reads a display's bytes (size, marks),
 *     and its module runs on import, so it cannot be extended without growing a 500-line file into
 *     two jobs. Its stratification and key helpers are copied here in a few lines.
 *   scripts/maintenance/backfill-display-marks.mjs --plan — the census of pages with no marked
 *     display copy (question 4); run it as is, this script does not repeat it.
 *   scripts/audit/refused-host-pages.ts — the pattern for calling the real resolver from an audit.
 *
 * WHAT "BREAKS" MEANS. The fence answers 403 to a caller without the `x-sl-master-key` header that
 * is not one of our boxes. `/api/image` and the Vercel image fetchers send the header (#1650), so a
 * master loaded THROUGH the proxy keeps working. What breaks is a browser handed a fenced URL to
 * load itself: `<img src>`, a deep-zoom tile source, a download link.
 *   fenced now (wrangler routes):     archived/  archive/  books/  uploads/
 *   fenced later (commented routes):  deepzoom/  pages/…-full.jpg
 *
 * MODES (outputs under --out, default $JOB_SCRATCH/fence-coverage)
 *   corpus   every live book (visible: true, pages_count > 0), every page: the site's own resolvers
 *            (getPageImageUrl display/thumb/hires, getBookThumbnailUrl display/thumb) classified by
 *            what a browser would load; deepzoom tile bases; master URLs shipped in the reader
 *            payload (archived_photo, photo_original). Exact counts by provider → corpus.json and
 *            per-book rows in corpus-books.jsonl.gz. Mongo only, through a secondary; no R2 calls.
 *   sample   stratified sample of live books by provider (--books, --pages per book). For each
 *            page: GET the display object (pixel size, sl-v5/6 tag, EXIF edition, keyed hidden mark
 *            by detectWatermark), range-GET the master's JPEG header for its size, HEAD a -marked
 *            sibling. Answers: display size class (1200 / 2000 / scan's own / other), marks, and
 *            whether the display key holds the only full-size copy → sample.json. ~3 R2 calls a page.
 *   stored   reader-facing stored content (collections, rooms, config, social, lists, shortlinks, emails):
 *            every fenced URL with its collection, document and field; HEADs it and the display key that
 *            would replace it (-marked sibling first). Plus gallery_images URL fields by prefix → stored.json.
 *   traffic  seven days of images.sourcelibrary.org requests on the master prefixes from outside
 *            our boxes (Hetzner AS24940) and Vercel's functions (AWS AS16509/AS14618), by referer
 *            host and user-agent class → traffic.json. Token: CLOUDFLARE_API_TOKEN_READ.
 *
 * USAGE (a Hetzner box; never through Vercel)
 *   npx tsx scripts/audit/master-fence-coverage.ts corpus  --env /root/sourcelibrary/.env.production.local [--workers 8]
 *   npx tsx scripts/audit/master-fence-coverage.ts sample  --env … [--books 420] [--pages 4] [--seed 1661]
 *   npx tsx scripts/audit/master-fence-coverage.ts stored  --env … [--collections a,b]
 *   npx tsx scripts/audit/master-fence-coverage.ts traffic --env … [--end 2026-12-03]
 */
import { S3Client, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { MongoClient } from 'mongodb';
import sharp from 'sharp';
import { createGzip } from 'zlib';
import { createWriteStream, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
// @ts-expect-error plain .mjs module
import { readEnvFile } from '../lib/object-copy-helpers.mjs';
// @ts-expect-error plain .mjs module
import { detectWatermark, shouldShowVisibleLogo } from '../lib/provenance-mark.mjs';
import { getPageImageUrl } from '../../src/lib/page-image-url';
import { getBookThumbnailUrl } from '../../src/lib/utils';

const argv = process.argv.slice(2);
const MODE = argv[0];
const arg = (k: string, d?: string) => { const i = argv.indexOf(k); return i > -1 ? argv[i + 1] : d; };
const ENV_FILE = arg('--env');
if (ENV_FILE) for (const [k, v] of Object.entries(readEnvFile(ENV_FILE) as Record<string, string>)) process.env[k] ??= v;
const OUT = arg('--out', join(process.env.JOB_SCRATCH || '/tmp', 'fence-coverage'))!;
mkdirSync(OUT, { recursive: true });
const BUCKET = process.env.R2_BUCKET_NAME || 'sourcelibrary';
const HOST = 'https://images.sourcelibrary.org/';

export const FENCED_NOW = ['archived/', 'archive/', 'books/', 'uploads/'];
export const FENCED_LATER = ['deepzoom/'];

const PAGE_FIELDS = {
  _id: 0, id: 1, book_id: 1, page_number: 1, photo: 1, photo_original: 1, archived_photo: 1, cropped_photo: 1,
  enhanced_photo: 1, display_photo: 1, image_thumb: 1, thumbnail_blob: 1, thumbnail: 1, split_from_spread: 1,
  crop: 1, 'plate_whole.display': 1, deepzoom: 1, image_width: 1, image_height: 1, display_width: 1, display_height: 1,
} as const;

// ── classification ───────────────────────────────────────────────────────────
const keyOf = (url: string | null | undefined) =>
  typeof url === 'string' && url.startsWith(HOST) ? decodeURIComponent(url.slice(HOST.length).split('?')[0]) : null;

/** Which fence (if any) covers this R2 key: 'now', 'later' (deepzoom/, pages/…-full) or null. */
export function fenceOf(key: string): 'now' | 'later' | null {
  if (FENCED_NOW.some((p) => key.startsWith(p))) return 'now';
  if (FENCED_LATER.some((p) => key.startsWith(p))) return 'later';
  if (key.startsWith('pages/') && /-full\.\w+$/.test(key)) return 'later';
  return null;
}

/**
 * What a browser does with a resolver's URL. `direct-fenced-*` breaks under the fence; everything
 * else keeps working (a proxied master is fetched by /api/image, which carries the key).
 */
export function classifyUrl(url: string | null | undefined): string {
  if (!url) return 'none';
  if (url.startsWith('/api/image?') || url.startsWith('/api/crop-image?')) {
    const target = new URLSearchParams(url.split('?')[1]).get('url');
    const k = keyOf(target);
    if (!k) return 'proxy:external';
    const f = fenceOf(k);
    return `proxy:${f ? `fenced-${f}:` : ''}${k.slice(0, k.indexOf('/') + 1)}${/-full\.\w+$/.test(k) ? '-full' : ''}`;
  }
  const k = keyOf(url);
  if (!k) return url.startsWith('http') ? 'direct:external' : 'direct:other';
  const f = fenceOf(k);
  const top = k.slice(0, k.indexOf('/') + 1);
  if (f) return `direct:fenced-${f}:${top}${/-full\.\w+$/.test(k) ? '-full' : ''}`;
  return `direct:r2:${top}${/-marked\.\w+$/.test(k) ? '-marked' : ''}`;
}
const breaks = (kind: string, when: 'now' | 'later') => kind.startsWith(`direct:fenced-${when}`);

function mongo() {
  // A full pass over the pages of every live book: read from a secondary, compressed (request-path-queries.md
  // does not apply, this is not a request path; the book_id index serves every query).
  const uri = process.env.MONGODB_URI!;
  const sep = uri.includes('?') ? '&' : '?';
  return new MongoClient(`${uri}${/readPreference=/.test(uri) ? '' : `${sep}readPreference=secondaryPreferred`}`, { appName: 'master-fence-coverage-1661', compressors: ['zlib'] });
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

type Tally = Record<string, Record<string, number>>; // provider → counter → n
const bump = (t: Tally, prov: string, k: string, n = 1) => { const x = (t[prov] ||= {}); x[k] = (x[k] || 0) + n; const a = (t['(all)'] ||= {}); a[k] = (a[k] || 0) + n; };

// ── corpus ───────────────────────────────────────────────────────────────────
async function modeCorpus() {
  const mc = mongo(); await mc.connect();
  const db = mc.db(process.env.MONGODB_DB || 'bookstore');
  const books = await db.collection('books').find({ visible: true, pages_count: { $gt: 0 } },
    { projection: { _id: 1, id: 1, pages_count: 1, 'image_source.provider': 1, thumbnail: 1, thumbnail_blob: 1, image_display: 1, image_thumb: 1 } }).toArray();
  if (arg('--limit')) { books.sort(() => Math.random() - 0.5); books.splice(parseInt(arg('--limit')!)); }
  console.log(`${books.length} live books`);
  const T: Tally = {};
  const gz = createGzip(); const file = createWriteStream(join(OUT, 'corpus-books.jsonl.gz')); gz.pipe(file);
  const flushed = new Promise((r) => file.on('finish', r));
  let done = 0; const t0 = Date.now();
  await pool(books, parseInt(arg('--workers', '8')!), async (b) => {
    const prov = (b.image_source?.provider as string) || '(none)';
    const bookId = String(b.id ?? b._id);
    const row: Record<string, unknown> = { id: bookId, prov, pages: 0 };
    const c: Record<string, number> = {};
    const inc = (k: string) => { c[k] = (c[k] || 0) + 1; bump(T, prov, k); };
    inc('books');
    for (const size of ['display', 'thumb'] as const) {
      const kind = classifyUrl(getBookThumbnailUrl(b as never, size));
      inc(`cover_${size}:${kind}`);
      if (breaks(kind, 'now')) { inc(`BREAK_now:cover_${size}`); row[`cover_${size}`] = getBookThumbnailUrl(b as never, size); }
    }
    // Look a page set up by the book's `id`, and by `_id` when they differ (16K books carry a re-minted _id).
    const ids = [...new Set([b.id, String(b._id)].filter(Boolean).map(String))];
    const cur = db.collection('pages').find({ book_id: { $in: ids } }, { projection: PAGE_FIELDS }).batchSize(2000);
    for await (const p of cur) {
      inc('pages');
      if (!(p.page_number > 0)) inc('pages_number_le_0');
      const kinds: Record<string, string> = {};
      for (const size of ['display', 'thumb', 'hires'] as const) {
        const kind = classifyUrl(getPageImageUrl(p as never, size));
        kinds[size] = kind;
        inc(`${size}:${kind}`);
        if (breaks(kind, 'now')) inc(`BREAK_now:${size}`);
        if (breaks(kind, 'later')) inc(`BREAK_later:${size}`);
      }
      if (breaks(kinds.display, 'now') || breaks(kinds.thumb, 'now') || breaks(kinds.hires, 'now')) inc('BREAK_now:any_page_surface');
      // display served through the proxy from a master: works under the fence, but every view is a
      // sharp resize of the master, and the page has no stored display copy
      if (kinds.display.startsWith('proxy:fenced')) inc('display_via_proxy_of_master');
      // deep zoom: the tile pyramid loads browser-direct from `${R2}/${deepzoom.prefix}/` (DeepZoomInline)
      const dz = p.deepzoom as { prefix?: string; width?: number } | undefined;
      if (dz) {
        const kind = dz.prefix ? classifyUrl(`${HOST}${dz.prefix}/0/0_0.jpg`) : 'present-no-prefix';
        inc(`deepzoom:${kind}`);
        if (dz.width) inc(`deepzoom_over_1600px:${dz.width > 1600}`);
      }
      // a master URL shipped to the client in the reader payload / page APIs (the leak #1464 PR 2 closes;
      // the fence turns any use of it into a 403)
      for (const f of ['archived_photo', 'photo_original', 'photo'] as const) {
        const k = keyOf(p[f]);
        if (k && fenceOf(k) === 'now') inc(`payload_master:${f}`);
      }
      // the display key IS a pointer target of a source field: the reader's display object is the file
      // the page treats as its source (candidate "display key holds the only full-size copy")
      const dk = keyOf(p.display_photo);
      if (!p.display_photo) inc('no_display_photo');
      else if (!dk) inc('display_photo_not_r2');
      else if (['archived_photo', 'photo', 'photo_original', 'cropped_photo', 'enhanced_photo'].some((f) => keyOf(p[f]) === dk)) inc('display_key_is_a_source');
      if (dk && /-marked\.\w+$/.test(dk)) inc('display_is_marked_sibling');
      if (!keyOf(p.archived_photo) && !keyOf(p.cropped_photo) && dk) inc('display_with_no_archived_master_pointer');
    }
    row.c = c; row.pages = c.pages || 0;
    gz.write(JSON.stringify(row) + '\n');
    if (++done % 2000 === 0) console.log(`  ${done}/${books.length} books, ${((Date.now() - t0) / 60e3).toFixed(1)} min`);
  });
  gz.end(); await flushed;
  await mc.close();
  writeFileSync(join(OUT, 'corpus.json'), JSON.stringify({ at: new Date().toISOString(), books: books.length, tally: T }, null, 1));
  const all = T['(all)'] || {};
  console.log(JSON.stringify(Object.fromEntries(Object.entries(all).sort((a, b) => b[1] - a[1])), null, 1));
}

// ── sample ───────────────────────────────────────────────────────────────────
function r2(): S3Client {
  for (const k of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) if (!process.env[k]) { console.error(`${k} missing (--env)`); process.exit(2); }
  return new S3Client({
    region: 'auto', endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, maxAttempts: 4,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
    requestHandler: new NodeHttpHandler({ connectionTimeout: 10_000, requestTimeout: 90_000 }),
  });
}
const calls = { get: 0, rangeGet: 0, head: 0 };
const status = (e: unknown) => (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode ?? 'err';

async function getObject(c: S3Client, key: string, range?: string) {
  if (range) calls.rangeGet++; else calls.get++;
  try {
    const o = await c.send(new GetObjectCommand({ Bucket: BUCKET, Key: key, ...(range ? { Range: range } : {}) }));
    const chunks: Buffer[] = []; for await (const ch of o.Body as AsyncIterable<Buffer>) chunks.push(ch);
    return { ok: true as const, buf: Buffer.concat(chunks), meta: o.Metadata || {}, size: Number((o.ContentRange || '').split('/')[1]) || o.ContentLength };
  } catch (e) { return { ok: false as const, status: status(e) }; }
}
async function headObject(c: S3Client, key: string) {
  calls.head++;
  try { const r = await c.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key })); return { ok: true, size: r.ContentLength }; }
  catch (e) { return { ok: false, status: status(e) }; }
}

/** Pixel size from a JPEG's first bytes (SOF marker), or null. */
export function jpegSize(buf: Buffer): { w: number; h: number } | null {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if ((m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf)) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }

function sizeClass(w: number, masterW: number | null): string {
  if (masterW && Math.abs(w - masterW) <= 2) return 'scan-own';
  if (Math.abs(w - 1200) <= 2) return '1200';
  if (Math.abs(w - 2000) <= 2) return '2000';
  if (!masterW) return w < 1200 ? 'under-1200-no-master' : 'other-no-master';
  return w < 1200 ? 'under-1200' : 'other';
}

async function modeSample() {
  const c = r2();
  const KEY = process.env.PROVENANCE_SECRET_KEY;
  if (!KEY) { console.error('PROVENANCE_SECRET_KEY missing: the hidden mark cannot be read'); process.exit(2); }
  const nBooks = parseInt(arg('--books', '420')!); const perBook = parseInt(arg('--pages', '4')!);
  const rand = rng(parseInt(arg('--seed', '1661')!));
  const mc = mongo(); await mc.connect();
  const db = mc.db(process.env.MONGODB_DB || 'bookstore');
  const live = await db.collection('books').find({ visible: true, pages_count: { $gt: 0 } }, { projection: { _id: 1, id: 1, 'image_source.provider': 1 } }).toArray();
  const byProv = new Map<string, typeof live>();
  for (const b of live) { const p = (b.image_source?.provider as string) || '(none)'; (byProv.get(p) || byProv.set(p, []).get(p)!).push(b); }
  const provs = [...byProv.entries()].sort((a, b) => b[1].length - a[1].length);
  const strata: [string, typeof live][] = [...provs.filter(([, l]) => l.length >= 300), ['other', provs.filter(([, l]) => l.length < 300).flatMap(([, l]) => l)]];
  const pick: { b: (typeof live)[0]; stratum: string; weight: number }[] = [];
  for (const [name, list] of strata) {
    const k = Math.min(list.length, Math.max(8, Math.round((nBooks * list.length) / live.length)));
    const sh = [...list]; for (let i = sh.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [sh[i], sh[j]] = [sh[j], sh[i]]; }
    for (const b of sh.slice(0, k)) pick.push({ b, stratum: name, weight: list.length / k });
  }
  console.log(`${live.length} live books, ${pick.length} sampled across ${strata.length} strata`);
  const rows: Record<string, unknown>[] = [];
  let n = 0;
  await pool(pick, 8, async ({ b, stratum, weight }) => {
    const ids = [...new Set([b.id, String(b._id)].filter(Boolean).map(String))];
    const total = await db.collection('pages').countDocuments({ book_id: { $in: ids } });
    if (!total) { rows.push({ bookId: ids[0], stratum, weight, pages: 0 }); return; }
    const picks = new Set<number>(); for (let i = 0; i < perBook * 4 && picks.size < Math.min(perBook, total); i++) picks.add(Math.floor(rand() * total));
    for (const skip of picks) {
      const p = await db.collection('pages').find({ book_id: { $in: ids } }, { projection: PAGE_FIELDS }).sort({ page_number: 1 }).skip(skip).limit(1).next();
      if (!p) continue;
      const out: Record<string, unknown> = { bookId: p.book_id, stratum, weight, page: p.page_number };
      for (const size of ['display', 'thumb', 'hires'] as const) out[size] = classifyUrl(getPageImageUrl(p as never, size));
      out.payload_master = ['archived_photo', 'photo_original'].some((f) => { const k = keyOf(p[f]); return !!k && fenceOf(k) === 'now'; });
      // the master: the page's source, when it is an R2 object other than the display
      const displayUrl = getPageImageUrl(p as never, 'display');
      const proxiedSrc = displayUrl?.startsWith('/api/image?') ? new URLSearchParams(displayUrl.split('?')[1]).get('url') : null;
      const dk = keyOf(proxiedSrc ? null : displayUrl);
      // The first 256 KB hold the JPEG header, enough for the pixel size.
      const HEADER_RANGE = `bytes=0-${256 * 1024 - 1}`;
      const srcKey = keyOf(getPageImageUrl(p as never, 'original'));
      let masterW: number | null = null;
      if (srcKey && srcKey !== dk) {
        const m = await getObject(c, srcKey, HEADER_RANGE);
        if (m.ok) {
          const s = jpegSize(m.buf); masterW = s?.w ?? null; out.master = { key: srcKey.split('/')[0], w: s?.w, h: s?.h, bytes: m.size };
          // negative control for the hidden-mark reader: one master in ten, read whole; a master is never marked
          if (rand() < 0.1 && (m.size || 0) < 40e6) {
            const full = await getObject(c, srcKey);
            if (full.ok) out.master_control_mark = (await detectWatermark(full.buf, { editionId: p.book_id, key: KEY }).catch(() => ({ present: null }))).present;
          }
        }
        else out.master = { key: srcKey.split('/')[0], status: m.status };
      }
      if (dk) {
        const d = await getObject(c, dk);
        if (!d.ok) out.display_get = d.status;
        else {
          let w = 0, h = 0;
          try { const md = await sharp(d.buf, { failOn: 'none' }).metadata(); w = md.width || 0; h = md.height || 0; out.exif_edition = !!md.exif && md.exif.toString('latin1').includes('[edition '); } catch { out.display_get = 'undecodable'; }
          const det = w ? await detectWatermark(d.buf, { editionId: p.book_id, key: KEY }).catch(() => ({ present: false, z: 0 })) : { present: false, z: 0 };
          const pageW = typeof p.image_width === 'number' ? p.image_width : null;
          const ownW = masterW ?? pageW;
          Object.assign(out, {
            display: out.display, display_w: w, display_h: h, display_kb: d.buf.length >> 10,
            size_class: w ? sizeClass(w, ownW) : 'undecodable',
            tag: d.meta.provenance || null, hidden_mark: det.present, z: Math.round((det.z || 0) * 10) / 10,
            visible_logo_scheduled: shouldShowVisibleLogo(p.book_id, p.page_number),
            // the display object is the only full-size copy: no R2 master behind it and it is not a resize
            only_full_copy: !masterW && !!w && w > 1200 && (pageW == null || Math.abs(w - pageW) <= 2),
            same_size_as_master: !!masterW && Math.abs(w - masterW) <= 2,
            anon_zoom_gain: w ? Math.round((Math.min(1600, ownW ?? w) / w) * 100) / 100 : null,
          });
          if (!/-marked\./.test(dk)) { const s = await headObject(c, dk.replace(/\.jpe?g$/i, '') + '-marked.jpg'); out.marked_sibling = s.ok; }
        }
      }
      rows.push(out);
    }
    if (++n % 50 === 0) console.log(`  ${n}/${pick.length} books, calls ${JSON.stringify(calls)}`);
  });
  await mc.close();
  writeFileSync(join(OUT, 'sample.json'), JSON.stringify({ at: new Date().toISOString(), live: live.length, strata: strata.map(([s, l]) => [s, l.length]), calls, rows }, null, 1));
  summarizeSample(rows);
  console.log(`R2 calls: ${JSON.stringify(calls)}`);
}

/** Per stratum: share of pages (mean of per-book shares, 95% CI over books) for each property. */
function summarizeSample(rows: Record<string, unknown>[]) {
  const props: [string, (r: Record<string, unknown>) => boolean | null][] = [
    ['display direct R2', (r) => String(r.display).startsWith('direct:r2')],
    ['display via proxy of a master', (r) => String(r.display).startsWith('proxy:fenced')],
    ['display breaks (fenced now)', (r) => breaks(String(r.display), 'now')],
    ['thumb breaks', (r) => breaks(String(r.thumb), 'now')],
    ['zoom breaks', (r) => breaks(String(r.hires), 'now')],
    ['zoom via proxy of a master', (r) => String(r.hires).startsWith('proxy:fenced')],
    ['display 1200', (r) => (r.size_class === undefined ? null : r.size_class === '1200')],
    ['display 2000', (r) => (r.size_class === undefined ? null : r.size_class === '2000')],
    ['display = scan size', (r) => (r.size_class === undefined ? null : r.size_class === 'scan-own')],
    ['display other size', (r) => (r.size_class === undefined ? null : !['1200', '2000', 'scan-own'].includes(String(r.size_class)))],
    ['hidden mark', (r) => (r.hidden_mark === undefined ? null : !!r.hidden_mark)],
    ['EXIF edition', (r) => (r.exif_edition === undefined ? null : !!r.exif_edition)],
    ['display is only full copy', (r) => (r.only_full_copy === undefined ? null : !!r.only_full_copy)],
  ];
  const by = new Map<string, Map<string, Record<string, unknown>[]>>();
  for (const r of rows) {
    if (r.page === undefined) continue;
    const s = by.get(r.stratum as string) || by.set(r.stratum as string, new Map()).get(r.stratum as string)!;
    (s.get(r.bookId as string) || s.set(r.bookId as string, []).get(r.bookId as string)!).push(r);
  }
  const fmt = (v: number[]) => { if (!v.length) return '–'; const m = v.reduce((a, b) => a + b, 0) / v.length; const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, v.length - 1)); return `${(100 * m).toFixed(0)}% ±${((196 * sd) / Math.sqrt(v.length)).toFixed(0)}`; };
  console.log(`\n| stratum | books | pages | ${props.map(([p]) => p).join(' | ')} |\n|---|---:|---:|${props.map(() => '---:').join('|')}|`);
  for (const [s, m] of [...by.entries()].sort()) {
    const books = [...m.values()];
    const cells = props.map(([, f]) => fmt(books.map((pages) => { const v = pages.map(f).filter((x) => x !== null); return v.length ? v.filter(Boolean).length / v.length : null; }).filter((x): x is number => x !== null)));
    console.log(`| ${s} | ${books.length} | ${books.reduce((a, x) => a + x.length, 0)} | ${cells.join(' | ')} |`);
  }
}

// ── traffic ──────────────────────────────────────────────────────────────────
async function cf(query: string, variables: Record<string, unknown>) {
  const tok = process.env.CLOUDFLARE_API_TOKEN_READ;
  if (!tok || !process.env.CLOUDFLARE_ZONE_ID) { console.error('CLOUDFLARE_API_TOKEN_READ / CLOUDFLARE_ZONE_ID missing'); process.exit(2); }
  const r = await fetch('https://api.cloudflare.com/client/v4/graphql', { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  const j = await r.json() as { errors?: unknown; data?: { viewer: { zones: { g: unknown[] }[] } } };
  if (j.errors) throw new Error(JSON.stringify(j.errors).slice(0, 400));
  return j.data!.viewer.zones[0].g as { count: number; sum: { edgeResponseBytes: number }; dimensions: Record<string, string | number> }[];
}

/** User-agent class: a browser, a named bot, a script library, or empty. */
export function uaClass(ua: string): string {
  if (!ua) return 'empty';
  if (/bot|crawl|spider|slurp|facebookexternalhit|embedly|preview|validator/i.test(ua)) return 'bot';
  if (/python|curl|wget|node|axios|go-http|java|okhttp|libwww|httpclient|scrapy|aiohttp|urllib|ruby|php|perl|powershell|httpie/i.test(ua)) return 'script';
  if (/mozilla|safari|chrome|firefox|edg\//i.test(ua)) return 'browser';
  return 'other';
}

async function modeTraffic() {
  const end = new Date(`${arg('--end', new Date().toISOString().slice(0, 10))}T00:00:00Z`);
  const PREFIXES: Record<string, string> = { 'archived/': '/archived/%', 'archive/': '/archive/%', 'books/': '/books/%', 'uploads/': '/uploads/%', 'deepzoom/': '/deepzoom/%', 'pages/-full': '/pages/%-full.%' };
  // ours: Hetzner (our boxes, over v4 and v6) and AWS (Vercel functions: /api/image and the other fetchers)
  const OURS_ASN = [24940, 16509, 14618];
  const Q = `query($z:String!,$f:ZoneHttpRequestsAdaptiveGroupsFilter_InputObject!){viewer{zones(filter:{zoneTag:$z}){
    g: httpRequestsAdaptiveGroups(limit:1000,filter:$f,orderBy:[count_DESC]){count sum{edgeResponseBytes} dimensions{clientRefererHost userAgent clientAsn edgeResponseStatus}}}}}`;
  const out: Record<string, unknown>[] = [];
  for (let d = 7; d >= 1; d--) {
    const a = new Date(end.getTime() - d * 864e5).toISOString(); const b = new Date(end.getTime() - (d - 1) * 864e5).toISOString();
    for (const [name, like] of Object.entries(PREFIXES)) {
      const f = { datetime_geq: a, datetime_lt: b, clientRequestHTTPHost: 'images.sourcelibrary.org', clientRequestPath_like: like, clientAsn_notin: OURS_ASN.map(String) };
      let rows;
      try { rows = await cf(Q, { z: process.env.CLOUDFLARE_ZONE_ID, f }); }
      catch (e) { // older schemas take clientAsn as a number list
        rows = await cf(Q, { z: process.env.CLOUDFLARE_ZONE_ID, f: { ...f, clientAsn_notin: OURS_ASN } }).catch(() => { throw e; });
      }
      const total = await cf(Q.replace('dimensions{clientRefererHost userAgent clientAsn edgeResponseStatus}', 'dimensions{edgeResponseStatus}'),
        { z: process.env.CLOUDFLARE_ZONE_ID, f: { datetime_geq: a, datetime_lt: b, clientRequestHTTPHost: 'images.sourcelibrary.org', clientRequestPath_like: like } });
      out.push({ day: a.slice(0, 10), prefix: name, all: total.reduce((s, r) => s + r.count, 0), outside: rows });
      console.error(a.slice(0, 10), name, 'all', total.reduce((s, r) => s + r.count, 0), 'outside', rows.reduce((s, r) => s + r.count, 0), rows.length === 1000 ? '(1000 groups: truncated)' : '');
    }
  }
  // Which of OUR pages load masters browser-direct, and which keys: referer path and request path, last 7 days
  // in one query each per prefix (top 1000 groups; truncation is reported).
  const a7 = new Date(end.getTime() - 7 * 864e5).toISOString(); const b7 = end.toISOString();
  const byPage: Record<string, unknown> = {};
  for (const [name, like] of Object.entries(PREFIXES)) {
    const f = { datetime_geq: a7, datetime_lt: b7, clientRequestHTTPHost: 'images.sourcelibrary.org', clientRequestPath_like: like, clientAsn_notin: OURS_ASN.map(String) };
    const refs = await cf(Q.replace('dimensions{clientRefererHost userAgent clientAsn edgeResponseStatus}', 'dimensions{clientRefererHost clientRequestReferer}'), { z: process.env.CLOUDFLARE_ZONE_ID, f });
    const paths = await cf(Q.replace('dimensions{clientRefererHost userAgent clientAsn edgeResponseStatus}', 'dimensions{clientRequestPath}'), { z: process.env.CLOUDFLARE_ZONE_ID, f });
    byPage[name] = { refs, paths, truncated: refs.length === 1000 || paths.length === 1000 };
  }
  writeFileSync(join(OUT, 'traffic-pages.json'), JSON.stringify(byPage, null, 1));
  const route = (p: string) => p.replace(/^\/(es|de|fr|it|nl|la)(?=\/)/, '').replace(/\/book\/[^/]+\/page\/[^/]+/, '/book/:id/page/:p').replace(/\/book\/[^/]+/, '/book/:id').replace(/\/gallery\/image\/[^/]+/, '/gallery/image/:id').replace(/\/collections\/[^/]+/, '/collections/:slug').replace(/\/(articles|author|work)\/[^/]+/, '/$1/:slug').replace(/\/p\/[^/]+/, '/p/:short');
  for (const [name, v] of Object.entries(byPage) as [string, { refs: { count: number; dimensions: Record<string, string> }[] }][]) {
    const agg: Record<string, number> = {};
    for (const r of v.refs) { const h = r.dimensions.clientRefererHost || ''; const k = !h ? '(no referer)' : /sourcelibrary\.org$/.test(h) ? `${h.replace(/^www\./, '')} ${route((() => { try { return new URL(r.dimensions.clientRequestReferer).pathname; } catch { return '/'; } })())}` : '(other site)'; agg[k] = (agg[k] || 0) + r.count; }
    console.log(`\n${name} by referring page:`); for (const [k, n] of Object.entries(agg).sort((x, y) => y[1] - x[1]).slice(0, 25)) console.log(`  ${n}\t${k}`);
  }
  writeFileSync(join(OUT, 'traffic.json'), JSON.stringify(out, null, 1));
  // summary: prefix × referer class × UA class
  const S: Record<string, number> = {}; const B: Record<string, number> = {}; const refs: Record<string, number> = {};
  for (const day of out) for (const r of day.outside as { count: number; sum: { edgeResponseBytes: number }; dimensions: Record<string, string> }[]) {
    const ref = r.dimensions.clientRefererHost || '';
    const refCls = !ref ? 'no-referer' : /(^|\.)sourcelibrary\.org$|vercel\.app$|^localhost/.test(ref) ? 'our-site' : 'other-site';
    const k = `${day.prefix}\t${refCls}\t${uaClass(String(r.dimensions.userAgent || ''))}`;
    S[k] = (S[k] || 0) + r.count; B[k] = (B[k] || 0) + r.sum.edgeResponseBytes;
    if (refCls === 'other-site') refs[`${day.prefix}\t${ref}`] = (refs[`${day.prefix}\t${ref}`] || 0) + r.count;
  }
  console.log('| prefix | referer | user agent | requests | GB |\n|---|---|---|---:|---:|');
  for (const [k, v] of Object.entries(S).sort((a, b) => b[1] - a[1])) console.log(`| ${k.replace(/\t/g, ' | ')} | ${v.toLocaleString()} | ${(B[k] / 1e9).toFixed(1)} |`);
  console.log('\nother-site referers:'); for (const [k, v] of Object.entries(refs).sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`  ${k.replace('\t', ' ')} ${v}`);
}


// ── stored ───────────────────────────────────────────────────────────────────
const FENCED_URL = /https:\/\/images\.sourcelibrary\.org\/(?:(?:archived|archive|books|uploads|deepzoom)\/[^\s"'<>)\\]+|pages\/[^\s"'<>)\\]+-full\.jpe?g)/g;

/** The display key that should stand in for a master key, or null when there is no rule for it. */
export function displayCandidates(key: string): string[] {
  let m = key.match(/^archived\/([^/]+)\/(\d+)\.jpe?g$/);
  if (m) { const base = `pages/${m[1]}/${m[2].padStart(4, '0')}`; return [`${base}-marked.jpg`, `${base}.jpg`]; }
  // a PDF/Kloss import's page image (books/<id>/pages/NNNN.jpg): its reader display key, when one was made
  m = key.match(/^books\/([^/]+)\/pages\/(\d+)\.jpe?g$/);
  if (m) { const base = `pages/${m[1]}/${m[2].padStart(4, '0')}`; return [`${base}-marked.jpg`, `${base}.jpg`]; }
  m = key.match(/^(pages\/.+)-full\.jpe?g$/);
  if (m) return [`${m[1]}-marked.jpg`, `${m[1]}.jpg`];
  return [];
}

/** Every string inside a document, with its dotted path. */
function* strings(v: unknown, path = ''): Generator<[string, string]> {
  if (typeof v === 'string') yield [path, v];
  else if (Array.isArray(v)) for (let i = 0; i < v.length; i++) yield* strings(v[i], `${path}[${i}]`);
  else if (v && typeof v === 'object' && !(v as { _bsontype?: string })._bsontype) for (const [k, x] of Object.entries(v)) yield* strings(x, path ? `${path}.${k}` : k);
}

async function modeStored() {
  const c = r2();
  const mc = mongo(); await mc.connect();
  const db = mc.db(process.env.MONGODB_DB || 'bookstore');
  // Reader-facing stored content (collections, rooms, hero/config, social, lists, shortlinks, emails). Not books
  // or pages: the corpus mode runs their resolvers. gallery_images is counted by field below (290K docs).
  const COLLS = (arg('--collections') || 'collections,gallery_collections,system_config,reading_rooms,tenants,embassy_rooms,social_posts,social_config,user_lists,cover_concepts,kdp_publications,highlights,book_highlights,shortlink_redirects,email_sends,authors,curation_drafts,research_notebooks').split(',');
  const hits: { coll: string; doc: string; path: string; url: string; fence: string | null }[] = [];
  for (const name of COLLS) {
    let n = 0, docs = 0;
    for await (const d of db.collection(name).find({}).batchSize(1000)) {
      docs++;
      for (const [path, str] of strings(d)) for (const url of str.match(FENCED_URL) || []) {
        n++; hits.push({ coll: name, doc: String(d.slug ?? d.id ?? d.key ?? d._id), path: path.replace(/\[\d+\]/g, '[]'), url, fence: fenceOf(keyOf(url)!) });
      }
    }
    console.error(`${name}: ${docs} docs, ${n} fenced URLs`);
  }
  // HEAD the master (positive control: it should be there) and each display candidate, once per URL
  const uniq = [...new Set(hits.map((h) => h.url))];
  const heads = new Map<string, { master: unknown; replacement: string | null; candidates: Record<string, unknown> }>();
  await pool(uniq, 8, async (url) => {
    const k = keyOf(url)!;
    const master = await headObject(c, k);
    const cand: Record<string, unknown> = {}; let replacement: string | null = null;
    for (const ck of displayCandidates(k)) { const h = await headObject(c, ck); cand[ck] = h.ok ? 200 : h.status; if (h.ok && !replacement) replacement = `${HOST}${ck}`; }
    heads.set(url, { master: master.ok ? 200 : master.status, replacement, candidates: cand });
  });
  const rows = hits.map((h) => ({ ...h, ...heads.get(h.url) }));
  // gallery_images: which URL fields point at a fenced key, by book visibility (field counts, no HEADs)
  const g: Record<string, number> = {};
  for await (const d of db.collection('gallery_images').find({}, { projection: { image_url: 1, thumbnail_url: 1, extracted_url: 1, book_visible: 1, bbox: 1 } }).batchSize(1000)) {
    for (const f of ['image_url', 'thumbnail_url', 'extracted_url'] as const) {
      const k = keyOf(d[f]); const kind = !d[f] ? 'none' : k ? (fenceOf(k) ? `fenced:${k.slice(0, k.indexOf('/') + 1)}` : `open:${k.slice(0, k.indexOf('/') + 1)}`) : 'external';
      const key = `${f}\t${kind}\tvisible=${d.book_visible === true}\tbbox=${!!d.bbox}`; g[key] = (g[key] || 0) + 1;
    }
  }
  await mc.close();
  writeFileSync(join(OUT, 'stored.json'), JSON.stringify({ at: new Date().toISOString(), rows, gallery_images: g, calls }, null, 1));
  const agg: Record<string, { n: number; urls: Set<string>; repl: number; noRepl: number }> = {};
  for (const r of rows) { const k = `${r.coll}\t${r.path}\t${r.url.match(/org\/([a-z]+)\//)![1]}`; const a = (agg[k] ||= { n: 0, urls: new Set(), repl: 0, noRepl: 0 }); a.n++; if (!a.urls.has(r.url)) { a.urls.add(r.url); if (r.replacement) a.repl++; else a.noRepl++; } }
  console.log('| collection | field | prefix | references | distinct URLs | display copy found | none found |\n|---|---|---|---:|---:|---:|---:|');
  for (const [k, a] of Object.entries(agg).sort((x, y) => y[1].n - x[1].n)) console.log(`| ${k.replace(/\t/g, ' | ')} | ${a.n} | ${a.urls.size} | ${a.repl} | ${a.noRepl} |`);
  console.log('\ngallery_images:'); for (const [k, v] of Object.entries(g).sort()) console.log(`  ${k.replace(/\t/g, ' ')}: ${v}`);
  console.log(`R2 calls: ${JSON.stringify(calls)}`);
}

const modes: Record<string, () => Promise<void>> = { corpus: modeCorpus, sample: modeSample, traffic: modeTraffic, stored: modeStored };
if (!modes[MODE]) { console.error(`usage: master-fence-coverage.ts <${Object.keys(modes).join('|')}> --env <file>`); process.exit(2); }
modes[MODE]().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
