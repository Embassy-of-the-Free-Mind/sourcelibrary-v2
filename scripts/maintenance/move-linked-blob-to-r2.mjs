#!/usr/bin/env node
/**
 * Move Vercel Blob objects that something still LINKS to into R2, rewrite the links, then delete
 * the Blob copies (#1448, after the #1378 delete list).
 *
 * PRIOR ART: scripts/maintenance/repoint-blob-url-pages.mjs (#3645) — repoints the top-level image
 * fields of live `pages` only, reusing the Blob key as the R2 key; it cannot reach
 * `archive_metadata.source_url`, `duplicate_pages`, `deleted_books[].pages[]` or the Supabase mirror,
 * and cannot reuse a byte-identical R2 object under another key. delete-verified-blob-residue.mjs
 * deletes only unreferenced keys. rehost-source-blob-urls-to-r2.mjs handles `books` source fields.
 * This one takes the #1378 `referenced-excluded.tsv` (key, size, md5, r2_key, sources) as its universe.
 *
 * Phases (each resumable; state lives in --out DIR):
 *   links   find every live link to a Blob URL: `pages` by _id (--page-ids FILE, one id per line),
 *           the small Mongo collections in LINK_COLLS walked whole, Supabase pages / pages_images.
 *           -> DIR/links.jsonl (exact field path per link)
 *   plan    per (blob key, owning book): the R2 target. Reuse the input's r2_key when it is
 *           book-scoped for that book (assertBookScopedKey); else the Blob key itself when it is;
 *           else uploads/<book>/blob-<md5>.<ext>.                                 -> DIR/plan.tsv
 *   copy    HEAD the target: same MD5 + size -> verified. Absent -> GET Blob (identity encoding),
 *           check MD5 + size against the input, PUT (If-None-Match: *), HEAD again. A target that
 *           holds other bytes is never overwritten; the row falls back to the blob-<md5> key.
 *                                                                               -> DIR/verified.tsv
 *   apply   rewrite each link whose key is verified, conditional on the field still holding the
 *           old value. Old -> new goes to DIR/manifest.jsonl and to `sweep_log` (recordSweepActions).
 *           --limit N, --dry-run (prints the diff, writes nothing).
 *   delete  for keys in verified.tsv with no remaining link in a fresh links.jsonl: re-HEAD the R2
 *           target (MD5 + size), then del() from Blob, 100 per call, one at a time, 0.7 s apart,
 *           waiting out BlobServiceRateLimited.                                  -> DIR/deleted.tsv
 *
 * History is not rewritten: changelog / usage / report collections are listed in HISTORY and only
 * counted. Nothing here deletes from Mongo, Postgres or R2.
 *
 * Usage: node --env-file=.env.production.local scripts/maintenance/move-linked-blob-to-r2.mjs \
 *          <links|plan|copy|apply|delete> --out DIR [--input referenced-excluded.tsv]
 *          [--page-ids FILE] [--limit N] [--dry-run]
 */

import { MongoClient, ObjectId } from 'mongodb';
import { S3Client, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { createHash } from 'crypto';
import fs from 'fs';
import { newPgClient } from '../lib/pg-client.mjs';
import { del } from '@vercel/blob';
import { assertBookScopedKey, validateR2Key } from '../lib/r2-key.mjs';
import { isMasterKey } from '../lib/master-freeze.mjs';
import { recordSweepActions } from '../lib/sweep-log.mjs';

const argv = process.argv.slice(2);
const PHASE = argv[0];
const arg = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
const OUT = arg('--out');
const INPUT = arg('--input');
const LIMIT = Number(arg('--limit', Infinity));
const DRY = argv.includes('--dry-run');
if (!OUT) throw new Error('--out DIR is required');
fs.mkdirSync(OUT, { recursive: true });

const SWEEP = 'blob-linked-1448';
const R2_PUBLIC = (process.env.R2_PUBLIC_URL || 'https://images.sourcelibrary.org').trim().replace(/\/+$/, '');
const BUCKET = process.env.R2_BUCKET_NAME || 'sourcelibrary';
const LINK_COLLS = ['duplicate_pages', 'deleted_books', 'collections', 'books', 'gallery_images', 'curation_drafts'];
// Walked and counted, never rewritten: these rows record what happened, they do not serve images.
const HISTORY = new Set(['book_metadata_changelog', 'broken_image_reports', 'curator_sessions',
  'gemini_usage_daily', 'social_posts']);
const PG_COLS = { pages_images: ['archived_photo', 'display_photo', 'thumbnail_blob'],
  pages: ['photo', 'photo_original', 'archived_photo', 'cropped_photo'] };
const URL_RE = /https?:\/\/([a-z0-9]+)\.public\.blob\.vercel-storage\.com\/([^\s"'<>?#&\\)\]]+)/g;
const ENC_RE = /https?%3A%2F%2F([a-z0-9]+)\.public\.blob\.vercel-storage\.com%2F([^\s"'<>?#&\\)\]]+?)(?=%3F|%26|%23|[&"'\s]|$)/gi;

const log = (...a) => { const s = `${new Date().toISOString()} ${a.join(' ')}`; console.log(s); fs.appendFileSync(`${OUT}/${PHASE}.log`, s + '\n'); };
const readTsv = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t')) : []);
const readJsonl = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const unq = (e) => (e || '').replace(/^W\//, '').replace(/"/g, '');
const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Every Blob URL inside a string: { url (as written), key (decoded), enc }. */
function blobUrls(value) {
  const out = [];
  for (const m of value.matchAll(URL_RE)) out.push({ url: m[0], key: safeDecode(m[2]), enc: false });
  for (const m of value.matchAll(ENC_RE)) out.push({ url: m[0], key: safeDecode(safeDecode(m[2])), enc: true });
  return out;
}
const scoped = (key, book) => { try { assertBookScopedKey(key, book); return true; } catch { return false; } };

const r2 = new S3Client({ region: 'auto', endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY }, maxAttempts: 6 });
async function r2Head(key) {
  try { const o = await r2.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key })); return { md5: unq(o.ETag), size: Number(o.ContentLength) }; }
  catch (e) { if (e?.$metadata?.httpStatusCode === 404 || e?.name === 'NotFound') return null; throw e; }
}
async function pool(items, n, fn) {
  let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const it = items[i++]; await fn(it); } }));
}
function loadInput() {
  if (!INPUT) throw new Error('--input referenced-excluded.tsv is required');
  const m = new Map();
  for (const [key, size, md5, r2key] of readTsv(INPUT)) m.set(key, { key, size: Number(size), md5, r2key });
  return m;
}

// ---------------------------------------------------------------- links
async function phaseLinks() {
  const mc = new MongoClient(process.env.MONGODB_URI, { readPreference: 'secondary', compressors: ['zlib'] });
  await mc.connect(); const db = mc.db(process.env.MONGODB_DB || 'bookstore');
  const tmp = `${OUT}/links.jsonl.tmp`; const fd = fs.openSync(tmp, 'w'); const counts = {};
  const emit = (row) => { const ck = `${row.store}:${row.coll}`; counts[ck] = (counts[ck] || 0) + 1; fs.writeSync(fd, JSON.stringify(row) + '\n'); };
  const walk = (o, path, cb) => {
    if (typeof o === 'string') { if (o.includes('vercel-storage')) cb(path, o); }
    else if (o && typeof o === 'object' && !(o instanceof Date) && !o._bsontype) for (const [k, v] of Object.entries(o)) walk(v, path ? `${path}.${k}` : k, cb);
  };
  const docLinks = (coll, d) => {
    const idType = d._id instanceof ObjectId ? 'oid' : 'str';
    const books = coll === 'deleted_books' ? [d.id, String(d._id), d.original_id].filter(Boolean).map(String)
      : d.book_id ? [String(d.book_id)] : [];
    walk(d, '', (path, value) => {
      const urls = blobUrls(value);
      emit({ store: 'mongo', coll, id: String(d._id), idType, path, books, value, keys: urls.map((u) => u.key), history: HISTORY.has(coll) });
    });
  };
  const ids = arg('--page-ids') ? fs.readFileSync(arg('--page-ids'), 'utf8').split('\n').map((s) => s.trim()).filter(Boolean) : [];
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000).flatMap((x) => (/^[0-9a-f]{24}$/.test(x) ? [new ObjectId(x), x] : [x]));
    for (const d of await db.collection('pages').find({ _id: { $in: chunk } }).toArray()) docLinks('pages', d);
    if (i % 50000 === 0) log(`pages ${i}/${ids.length}`);
  }
  for (const coll of [...LINK_COLLS, ...HISTORY]) {
    for await (const d of db.collection(coll).find({}).batchSize(1000)) docLinks(coll, d);
  }
  await mc.close();
  const pc = newPgClient(); await pc.connect();
  await pc.query("set statement_timeout='30min'");
  for (const [table, cols] of Object.entries(PG_COLS)) {
    const where = cols.map((c) => `${c} like '%vercel-storage%'`).join(' or ');
    const r = await pc.query(`select id, book_id, ${cols.join(', ')} from public.${table} where ${where}`);
    for (const row of r.rows) for (const c of cols) {
      if (typeof row[c] !== 'string' || !row[c].includes('vercel-storage')) continue;
      emit({ store: 'pg', coll: table, id: row.id, path: c, books: row.book_id ? [row.book_id] : [], value: row[c], keys: blobUrls(row[c]).map((u) => u.key), history: false });
    }
  }
  await pc.end();
  fs.closeSync(fd); fs.renameSync(tmp, `${OUT}/links.jsonl`);
  log('links', JSON.stringify(counts));
}

// ---------------------------------------------------------------- plan
function phasePlan() {
  const input = loadInput();
  const byKey = new Map();
  for (const l of readJsonl(`${OUT}/links.jsonl`)) {
    if (l.history) continue;
    for (const k of l.keys) {
      if (!input.has(k)) continue;
      const keyBook = k.split('/')[1];
      // the owning book: the linking record's book; for deleted_books, the id the key is scoped to
      const book = l.books.find((b) => scoped(k, b)) || l.books[0] || keyBook;
      if (!byKey.has(k)) byKey.set(k, new Set());
      byKey.get(k).add(book);
    }
  }
  const rows = []; let unlinked = 0;
  for (const [k, r] of input) {
    let books = byKey.get(k);
    if (!books) { unlinked++; books = new Set([k.split('/')[1]]); }
    for (const book of books) {
      const ext = (/\.([a-z0-9]+)$/i.exec(k)?.[1] || 'jpg').toLowerCase();
      const fallback = `uploads/${book}/blob-${r.md5}.${ext}`;
      let target, how;
      if (r.r2key && scoped(r.r2key, book)) { target = r.r2key; how = 'reuse'; }
      else if (scoped(k, book)) { target = k; how = 'same-key'; }
      else { target = fallback; how = 'fallback'; }
      assertBookScopedKey(target, book, 'plan'); assertBookScopedKey(fallback, book, 'plan');
      rows.push([k, book, target, how, fallback, r.md5, r.size].join('\t'));
    }
  }
  fs.writeFileSync(`${OUT}/plan.tsv`, rows.join('\n') + '\n');
  const c = {}; for (const l of rows) { const h = l.split('\t')[3]; c[h] = (c[h] || 0) + 1; }
  log(`plan rows=${rows.length} keys=${input.size} unlinked=${unlinked}`, JSON.stringify(c));
}

// ---------------------------------------------------------------- copy
async function blobGet(key) {
  const url = `https://3kwioilsplnmnkv8.public.blob.vercel-storage.com/${key.split('/').map(encodeURIComponent).join('/')}`;
  for (let a = 0; ; a++) {
    const r = await fetch(url, { headers: { 'accept-encoding': 'identity' } });
    if (r.ok) return { buf: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') || 'image/jpeg' };
    if (r.status === 404 || a >= 4) throw new Error(`blob GET ${r.status}`);
    await sleep(2000 * 2 ** a);
  }
}
async function phaseCopy() {
  const done = new Set([...readTsv(`${OUT}/verified.tsv`), ...readTsv(`${OUT}/copy-failed.tsv`)].map((r) => `${r[0]}\t${r[1]}`));
  const rows = readTsv(`${OUT}/plan.tsv`).filter((r) => !done.has(`${r[0]}\t${r[1]}`)).slice(0, LIMIT);
  const vfd = fs.openSync(`${OUT}/verified.tsv`, 'a'), ffd = fs.openSync(`${OUT}/copy-failed.tsv`, 'a');
  const st = {}; let n = 0;
  await pool(rows, 8, async ([key, book, target, how, fallback, md5, size]) => {
    size = Number(size);
    const tryTarget = async (t) => {
      assertBookScopedKey(t, book, 'copy');
      const h = await r2Head(t);
      if (h) return h.md5 === md5 && h.size === size ? 'present' : null; // other bytes: never overwrite
      if (DRY) return 'would-copy';
      const { buf, type } = await blobGet(key);
      const got = createHash('md5').update(buf).digest('hex');
      if (got !== md5 || buf.length !== size) throw new Error(`blob bytes ${got}/${buf.length} != ${md5}/${size}`);
      validateR2Key(t);
      await r2.send(new PutObjectCommand({ Bucket: BUCKET, Key: t, Body: buf, ContentType: type,
        ...(isMasterKey(t) ? {} : { IfNoneMatch: '*' }) }));
      const h2 = await r2Head(t);
      if (!h2 || h2.md5 !== md5 || h2.size !== size) throw new Error(`r2 after put ${h2?.md5}/${h2?.size}`);
      return 'copied';
    };
    try {
      let t = target, res = await tryTarget(t);
      if (!res && t !== fallback) { t = fallback; res = await tryTarget(t); }
      if (!res) throw new Error('fallback key holds other bytes');
      st[res] = (st[res] || 0) + 1;
      if (res !== 'would-copy') fs.writeSync(vfd, [key, book, t, md5, size, res, new Date().toISOString()].join('\t') + '\n');
    } catch (e) { st.failed = (st.failed || 0) + 1; fs.writeSync(ffd, [key, book, e.message].join('\t') + '\n'); }
    if (++n % 1000 === 0) log(`copy ${n}/${rows.length}`, JSON.stringify(st));
  });
  log(`copy done ${n}`, JSON.stringify(st));
}

// ---------------------------------------------------------------- apply
async function phaseApply() {
  const target = new Map(); // `${key}\t${book}` -> r2 key
  for (const [key, book, t] of readTsv(`${OUT}/verified.tsv`)) target.set(`${key}\t${book}`, t);
  const links = readJsonl(`${OUT}/links.jsonl`).filter((l) => !l.history);
  const mc = new MongoClient(process.env.MONGODB_URI); await mc.connect(); const db = mc.db(process.env.MONGODB_DB || 'bookstore');
  const pc = newPgClient(); await pc.connect();
  const mfd = fs.openSync(`${OUT}/${DRY ? 'dry-run' : 'manifest'}.jsonl`, 'a');
  const st = { changed: 0, raced: 0, nothing: 0, partial: 0 }; let n = 0; const sweepRows = [];
  for (const l of links) {
    if (n >= LIMIT) break;
    let value = l.value, replaced = 0, left = 0;
    for (const u of blobUrls(l.value)) {
      const book = l.books.find((b) => target.has(`${u.key}\t${b}`)) ?? u.key.split('/')[1];
      const t = target.get(`${u.key}\t${book}`);
      if (!t) { left++; continue; }
      const nu = `${R2_PUBLIC}/${t}`;
      value = value.split(u.url).join(u.enc ? encodeURIComponent(nu) : nu); replaced++;
    }
    if (!replaced) { st.nothing++; continue; }
    if (left) st.partial++;
    n++;
    const rec = { at: new Date().toISOString(), store: l.store, coll: l.coll, id: l.id, path: l.path, book: l.books[0] || null, old: l.value, new: value };
    if (DRY) { fs.writeSync(mfd, JSON.stringify(rec) + '\n'); st.changed++; continue; }
    let ok;
    if (l.store === 'mongo') {
      const _id = l.idType === 'oid' ? new ObjectId(l.id) : l.id;
      const r = await db.collection(l.coll).updateOne({ _id, [l.path]: l.value }, { $set: { [l.path]: value } });
      ok = r.modifiedCount === 1;
    } else {
      if (!PG_COLS[l.coll]?.includes(l.path)) throw new Error(`unexpected pg column ${l.coll}.${l.path}`);
      const r = await pc.query(`update public.${l.coll} set ${l.path} = $1 where id = $2 and ${l.path} = $3`, [value, l.id, l.value]);
      ok = r.rowCount === 1;
    }
    if (!ok) { st.raced++; continue; }
    st.changed++;
    fs.writeSync(mfd, JSON.stringify(rec) + '\n');
    sweepRows.push({ sweep: SWEEP, book_id: rec.book, action: 'repoint-blob-url-to-r2', detail: { store: l.store, coll: l.coll, doc_id: l.id, path: l.path, old: l.value, new: value } });
    if (sweepRows.length >= 500) await recordSweepActions(db, sweepRows.splice(0));
    if (n % 2000 === 0) log(`apply ${n}`, JSON.stringify(st));
  }
  if (sweepRows.length) await recordSweepActions(db, sweepRows.splice(0));
  await mc.close(); await pc.end();
  log(`apply ${DRY ? 'DRY ' : ''}done`, JSON.stringify(st));
}

// ---------------------------------------------------------------- delete
async function phaseDelete() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) throw new Error('BLOB_READ_WRITE_TOKEN missing');
  const linked = new Set(readJsonl(`${OUT}/links.jsonl`).flatMap((l) => l.history ? [] : l.keys));
  const ver = new Map(); // key -> [[target, md5, size]...] (all books)
  for (const [key, , t, md5, size] of readTsv(`${OUT}/verified.tsv`)) { if (!ver.has(key)) ver.set(key, []); ver.get(key).push([t, md5, Number(size)]); }
  const planBooks = new Map(); for (const [key, book] of readTsv(`${OUT}/plan.tsv`)) planBooks.set(key, (planBooks.get(key) || 0) + 1);
  const done = new Set([...readTsv(`${OUT}/deleted.tsv`), ...readTsv(`${OUT}/delete-skipped.tsv`)].map((r) => r[0]));
  const pre = DRY ? 'dry-' : ''; // a dry run must not mark keys done for the real one
  const dfd = fs.openSync(`${OUT}/${pre}deleted.tsv`, 'a'), sfd = fs.openSync(`${OUT}/${pre}delete-skipped.tsv`, 'a');
  const keys = [...planBooks.keys()].filter((k) => !done.has(k)).slice(0, LIMIT);
  const st = { deleted: 0, skipped: 0 };
  const skip = (k, why) => { st.skipped++; fs.writeSync(sfd, `${k}\t${why}\n`); };
  for (let i = 0; i < keys.length; i += 100) {
    const ok = [];
    await pool(keys.slice(i, i + 100), 8, async (k) => {
      if (linked.has(k)) return skip(k, 'still-linked');
      const v = ver.get(k) || [];
      if (v.length < planBooks.get(k)) return skip(k, 'not-verified-for-every-book');
      for (const [t, md5, size] of v) {
        const h = await r2Head(t);
        if (!h || h.md5 !== md5 || h.size !== size) return skip(k, `r2-now ${t} ${h?.md5}/${h?.size}`);
      }
      ok.push(k);
    });
    if (ok.length && !DRY) {
      for (let a = 0; ; a++) {
        try { await del(ok.map((k) => `https://3kwioilsplnmnkv8.public.blob.vercel-storage.com/${k}`)); break; }
        catch (e) {
          const wait = e?.name === 'BlobServiceRateLimited' || /rate/i.test(e?.message) ? ((e.retryAfter || 30) + 5) * 1000 : 5000 * 2 ** a;
          if (a >= 8) throw e; log(`del retry ${a} ${e?.name} wait ${wait}`); await sleep(wait);
        }
      }
    }
    for (const k of ok) fs.writeSync(dfd, `${k}\t${DRY ? 'dry' : new Date().toISOString()}\n`);
    st.deleted += ok.length;
    if ((i / 100) % 20 === 0) log(`delete ${i + ok.length}/${keys.length}`, JSON.stringify(st));
    await sleep(700);
  }
  log(`delete ${DRY ? 'DRY ' : ''}done`, JSON.stringify(st));
}

const phases = { links: phaseLinks, plan: phasePlan, copy: phaseCopy, apply: phaseApply, delete: phaseDelete };
if (!phases[PHASE]) throw new Error(`phase must be one of ${Object.keys(phases).join('|')}`);
await phases[PHASE]();
