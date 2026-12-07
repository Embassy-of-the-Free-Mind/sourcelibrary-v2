/**
 * r2-masters-inventory — what is in the R2 bucket `sourcelibrary`, by prefix, book state
 * and role; which of it is already held in IDrive e2; and whether a visible book's reader
 * page loads the master itself (#1613). Read-only on R2, e2 and Mongo.
 *
 * PRIOR ART:
 *   scripts/maintenance/copy-r2-to-e2.mjs + scripts/lib/e2-copy-plan.mjs — the folder
 *     classifier (`groupForKey`, `buildBookIndex`) is IMPORTED here, not rewritten; that
 *     script lists only archive/, archived/ and pages/, and only to copy.
 *   scripts/storage-stats.mjs — the bucket TOTAL from Cloudflare analytics (no prefixes).
 *   scripts/workers/r2-coverage-snapshot.mjs — HEADs pages/ and archived/ variants per book
 *     for serving coverage; it does not ask what the reader's resolver requests, and it
 *     does not size anything.
 *   scripts/audit/archive-coverage.mjs — the RECORD/FILE/MASTER tiers over page docs;
 *     it never lists the bucket.
 *   scripts/audit/refused-host-pages.ts — the pattern for calling the real resolver
 *     (src/lib/page-image-url.ts) from an audit.
 *   none of them answers "how many bytes of R2 are masters of which book state, and how
 *   much of that is in e2", which step 5 of #1613 re-runs after the deletes.
 *
 * MODES (one at a time; outputs go under --out, default $JOB_SCRATCH or /tmp)
 *   list      full ListObjectsV2 of the bucket, sharded by book folder, aggregated per
 *             folder → <out>/folders.jsonl.gz. ~1 list call per 1,000 objects (~111K
 *             calls for 111M objects ≈ $0.50 at R2 Class A).
 *   report    joins folders.jsonl.gz with Mongo `books` (by `id` OR `_id`), `deleted_books`
 *             and the e2 ledger → <out>/report.json and a markdown summary on stdout.
 *   reader    stratified sample of live books (visible, pages_count > 0) by provider; for
 *             --pages pages per book runs the reader's own resolver (getPageImageUrl,
 *             display + thumb + hires) and HEADs the R2 keys it names. Answers: on what share
 *             of pages does the reader load an archived/ (or other master) object.
 *   e2check   samples objects from the e2 object ledger across groups; HEADs each on R2 and
 *             on e2 and compares size and ETag.
 *
 * USAGE (on a Hetzner box; bulk listing never through Vercel)
 *   npx tsx scripts/audit/r2-masters-inventory.ts list   --env /root/sourcelibrary/.env.production.local [--concurrency 48] [--tops a/,b/] [--serial-tops artwork/,hero-mosaic/]
 *   npx tsx scripts/audit/r2-masters-inventory.ts report --env … [--e2-ledger /path/ledger.jsonl]
 *   npx tsx scripts/audit/r2-masters-inventory.ts reader --env … [--books 320] [--pages 4] [--seed 1613]
 *   npx tsx scripts/audit/r2-masters-inventory.ts e2check --env … [--n 300]
 *
 * ROLES (from the key alone; see archive-coverage.md: a key shape is a guess about size)
 *   master        archive/*, archived/<id>/<N>.<ext>, pages/…-full.*, books/<id>/…, uploads/<id>/…,
 *                 page-masters/, masters/
 *   display-key   pages/<id>/NNNN.jpg, sp….jpg (the reader's display key; on some books it
 *                 holds the full-resolution file — #4406)
 *   display       …-marked.*, …-card.*, cropped/ bare
 *   thumb         …-thumb.*
 *   other         everything else
 */
import { S3Client, ListObjectsV2Command, HeadObjectCommand } from '@aws-sdk/client-s3';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { MongoClient } from 'mongodb';
import { createGzip, createGunzip } from 'zlib';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { createInterface } from 'readline';
import { join } from 'path';
// @ts-expect-error plain .mjs module
import { buildBookIndex, groupForKey } from '../lib/e2-copy-plan.mjs';
// @ts-expect-error plain .mjs module
import { readEnvFile } from '../lib/object-copy-helpers.mjs';
import { getPageImageUrl } from '../../src/lib/page-image-url';

const argv = process.argv.slice(2);
const MODE = argv[0];
const arg = (k: string, d?: string) => { const i = argv.indexOf(k); return i > -1 ? argv[i + 1] : d; };
const ENV_FILE = arg('--env');
if (ENV_FILE) Object.assign(process.env, readEnvFile(ENV_FILE));
const OUT = arg('--out', join(process.env.JOB_SCRATCH || '/tmp', 'r2-inventory'))!;
mkdirSync(OUT, { recursive: true });
const BUCKET = process.env.R2_BUCKET_NAME || 'sourcelibrary';
const HOST = 'https://images.sourcelibrary.org/';
const USD_PER_TB = 15;

function r2(): S3Client {
  for (const k of ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) if (!process.env[k]) { console.error(`${k} missing (--env)`); process.exit(2); }
  return new S3Client({
    region: 'auto', endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
    maxAttempts: 6,
    // Without a timeout one hung socket stalls a range for good (seen 2026-12-02 at 64 parallel lists).
    requestHandler: new NodeHttpHandler({ connectionTimeout: 10_000, requestTimeout: 60_000 }),
  });
}

let calls = { list: 0, head: 0 };
async function listPage(c: S3Client, input: Record<string, unknown>) {
  calls.list++;
  return c.send(new ListObjectsV2Command({ Bucket: BUCKET, ...input } as never));
}

async function pool<T>(items: T[], n: number, fn: (x: T, i: number) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

export function roleOf(key: string): string {
  const top = key.slice(0, key.indexOf('/') + 1);
  const name = key.slice(key.lastIndexOf('/') + 1);
  if (/-thumb\.\w+$/.test(name)) return 'thumb';
  if (/-full\.\w+$/.test(name)) return 'master';
  if (/-(marked|card)\.\w+$/.test(name)) return 'display';
  switch (top) {
    case 'archive/': case 'books/': case 'uploads/': case 'page-masters/': case 'masters/': return 'master';
    case 'archived/': return /^\d+\.\w+$/.test(name) ? 'master' : 'other';
    case 'pages/': return /^(sp[0-9a-z-]*)?\d{4,}\.jpe?g$|^sp[0-9a-f]{16,}\.jpe?g$/.test(name) ? 'display-key' : 'other';
    case 'cropped/': return 'display';
    default: return 'other';
  }
}

// ── list ─────────────────────────────────────────────────────────────────────
type Agg = { n: number; b: number; r: Record<string, [number, number]>; lm: string };
async function modeList() {
  const c = r2();
  const conc = parseInt(arg('--concurrency', '48')!);
  const out = createGzip();
  const file = createWriteStream(join(OUT, 'folders.jsonl.gz'));
  out.pipe(file);
  // Wait for the FILE, not the gzip stream: 2026-12-02 a fixed 3 s sleep after out.end() let the
  // process exit with 58,831 of 350,965 folder lines on disk, after 222K list calls.
  const flushed = new Promise((r) => file.on('finish', r));
  const emit = (p: string, f: string | null, a: Agg) => out.write(JSON.stringify({ p, f, ...a }) + '\n');
  const add = (a: Agg, key: string, size: number, lm?: Date) => {
    a.n++; a.b += size;
    const r = roleOf(key); const x = (a.r[r] ||= [0, 0]); x[0]++; x[1] += size;
    const t = lm?.toISOString() || ''; if (t > a.lm) a.lm = t;
  };
  const fresh = (): Agg => ({ n: 0, b: 0, r: {}, lm: '' });

  // level 1
  const tops: string[] = []; const root = fresh();
  let tok: string | undefined;
  do {
    const r = await listPage(c, { Delimiter: '/', ContinuationToken: tok });
    for (const p of r.CommonPrefixes || []) tops.push(p.Prefix!);
    for (const o of r.Contents || []) add(root, o.Key!, o.Size || 0, o.LastModified);
    tok = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (tok);
  emit('', null, root);
  if (arg('--tops')) { const only = new Set(arg('--tops')!.split(',')); tops.splice(0, tops.length, ...tops.filter((t) => only.has(t))); }
  console.log(`${tops.length} top-level prefixes`);

  // Level 2: list OBJECTS (no delimiter) in disjoint key ranges and aggregate per book folder.
  // Measured 2026-12-02: a delimiter listing costs ~20 s per 1,000 folders on archived/ and
  // pages/ (R2 scans the objects under them), a plain page of 1,000 objects ~0.4 s. Folder ids
  // are mostly ObjectIds, which cluster in 68–6b (2025–26), so those get 4-hex-char ranges.
  // A folder can never straddle two ranges (bounds contain no '/'), so the per-range sums are exact.
  // StartAfter = top + bound can skip only an object whose key is exactly top + bound; the run's
  // total is checked against Cloudflare's object count (list-meta.json and the report).
  // Do not put a '/' after the prefix in a StartAfter on R2 with a Delimiter: R2 then skips folders
  // (measured: StartAfter 'thumbnails/4/ÿ' skipped 'thumbnails/40124…/').
  const byteSort = (x: string, y: string) => Buffer.compare(Buffer.from(x), Buffer.from(y));
  const H = '0123456789abcdef'.split('');
  const fine = [
    ...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz'.split(''),
    ...H.flatMap((x) => H.map((y) => x + y)),
    ...H.map((y) => '6' + y).flatMap((xy) => H.map((z) => xy + z)),
    ...['68', '69', '6a', '6b'].flatMap((xy) => H.flatMap((z) => H.map((w) => xy + z + w))),
  ];
  const bounds = [...new Set(fine)].sort(byteSort);
  // base: the hex prefix whose 16 children are the next split level (undefined = never split)
  const serial = new Set((arg('--serial-tops') || '').split(',').filter(Boolean));
  const jobs: { top: string; from?: string; to?: string; base?: string }[] = [];
  const hexBase = (s?: string) => (s !== undefined && /^[0-9a-f]+$/.test(s) && s.length < 20 ? s : undefined);
  await pool(tops, 8, async (top) => {
    const r = await listPage(c, { Prefix: top, MaxKeys: 1000 });
    // --serial-tops: prefixes with few folders (artwork/, hero-mosaic/) gain nothing from ~1,600
    // ranges that each cost a call; list them as one job
    if (!r.IsTruncated || serial.has(top)) { jobs.push({ top }); return; }
    jobs.push({ top, to: bounds[0] });
    for (let i = 0; i < bounds.length; i++) jobs.push({ top, from: bounds[i], to: bounds[i + 1], base: hexBase(bounds[i]) });
  });
  console.log(`${jobs.length} key ranges over ${tops.length} prefixes; listing with concurrency ${conc}`);
  const aggs = new Map<string, Agg>(); // `${top}\u0000${folder|''}`
  let done = 0, objs = 0, splits = 0; const t0 = Date.now();
  // A range that is still going after SPLIT_PAGES pages (a bulk import minted many ObjectIds in one
  // window) is split, one more hex character deep, WITHOUT throwing its pages away: every folder
  // before the one the last page ended in is complete (keys are sorted) and is committed; that
  // folder is dropped and re-listed by the sub-range that starts at it; sub-ranges wholly before it
  // are skipped. (The first version abandoned the range and re-listed it: ~50K wasted calls.)
  const SPLIT_PAGES = 20;
  let active = 0;
  const work = async () => {
    while (true) {
      const j = jobs.shift();
      if (!j) { if (active === 0) return; await new Promise((r) => setTimeout(r, 200)); continue; }
      active++;
      try {
        const lim = j.to !== undefined ? Buffer.from(j.top + j.to) : null;
        const local = new Map<string, Agg>(); let n = 0;
        let t: string | undefined; let pages = 0; let split = false; let lastKey = ''; let firstFolder: string | null = null;
        outer: while (true) {
          const r = await listPage(c, t ? { Prefix: j.top, ContinuationToken: t } : { Prefix: j.top, ...(j.from !== undefined ? { StartAfter: j.top + j.from } : {}) });
          for (const o of r.Contents || []) {
            const k = o.Key!;
            if (lim && Buffer.compare(Buffer.from(k), lim) >= 0) break outer;
            const slash = k.indexOf('/', j.top.length);
            const folder = slash > -1 ? k.slice(j.top.length, slash) : '';
            const id = `${j.top}\u0000${folder}`;
            if (firstFolder === null) firstFolder = folder;
            let a = local.get(id); if (!a) local.set(id, (a = fresh()));
            add(a, k, o.Size || 0, o.LastModified); n++; lastKey = k;
          }
          if (!r.IsTruncated) break;
          t = r.NextContinuationToken;
          // only a range whose bound is a plain hex string can be split by appending hex
          // never split inside the folder the range started in (a folder over 20K objects would
          // otherwise resume at itself forever): keep listing until it ends
          if (++pages >= SPLIT_PAGES && j.base !== undefined && lastKey) {
            const nm = lastKey.slice(j.top.length); const sl = nm.indexOf('/');
            if (sl === -1 || nm.slice(0, sl) !== firstFolder) { split = true; break; }
          }
        }
        if (split) {
          splits++;
          const name = lastKey.slice(j.top.length);
          const slash = name.indexOf('/');
          const F = slash > -1 ? name.slice(0, slash) : '';
          // resume point: StartAfter top+F re-lists all of folder F; for a flat key, after the key itself
          const S = F !== '' ? F : name;
          if (F !== '') { const id = `${j.top}\u0000${F}`; n -= local.get(id)?.n || 0; local.delete(id); }
          const b0 = j.base!;
          const pieces: [string, string | undefined, string | undefined][] = [[b0, b0 + '0', undefined], ...H.map((x, i): [string, string | undefined, string | undefined] => [b0 + x, i < 15 ? b0 + H[i + 1] : j.to, b0 + x])];
          for (const [a, b, base] of pieces) {
            if (b !== undefined && byteSort(b, S) <= 0) continue; // wholly before the resume point: done
            if (byteSort(a, S) <= 0) jobs.push({ top: j.top, from: S, to: b, base: hexBase(base) });
            else jobs.push({ top: j.top, from: a, to: b, base: hexBase(base) });
          }
        }
        for (const [id, a] of local) {
          const g = aggs.get(id);
          if (!g) { aggs.set(id, a); continue; }
          g.n += a.n; g.b += a.b; if (a.lm > g.lm) g.lm = a.lm;
          for (const [role, [x, y]] of Object.entries(a.r)) { const z = (g.r[role] ||= [0, 0]); z[0] += x; z[1] += y; }
        }
        objs += n;
        if (++done % 500 === 0) console.log(`  ${done} ranges done, ${jobs.length} queued, ${splits} split, ${objs.toLocaleString()} objects, ${calls.list} list calls, ${((Date.now() - t0) / 60e3).toFixed(1)} min`);
      } finally { active--; }
    }
  };
  await Promise.all(Array.from({ length: conc }, work));
  for (const [id, a] of aggs) { const [top, folder] = id.split('\u0000'); emit(top, folder || null, a); }
  out.end();
  await flushed;
  writeFileSync(join(OUT, 'list-meta.json'), JSON.stringify({ at: new Date().toISOString(), objects: objs + root.n, folders: aggs.size, list_calls: calls.list, bucket: BUCKET }, null, 1));
  console.log(`done: ${(objs + root.n).toLocaleString()} objects, ${aggs.size} folders, ${calls.list} list calls`);
}

// ── shared: Mongo book index ─────────────────────────────────────────────────
type BookRec = { state: string; provider: string; bph: boolean };
async function loadBooks(db: import('mongodb').Db) {
  const byKey = new Map<string, BookRec>();
  const raw: { _id: unknown; id?: unknown; visible?: unknown; image_source?: { provider?: string } }[] = [];
  const cur = db.collection('books').find({}, { projection: { id: 1, visible: 1, pages_count: 1, 'image_source.provider': 1 } }).batchSize(5000);
  for await (const b of cur) {
    const provider = (b.image_source?.provider as string) || '(none)';
    const state = b.visible === true ? ((b.pages_count || 0) > 0 ? 'live' : 'visible-no-pages') : 'hidden';
    const rec = { state, provider, bph: provider === 'bph' };
    for (const k of [b.id, b._id]) if (k != null && k !== '') {
      const prev = byKey.get(String(k));
      // a key claimed twice: live beats hidden (its display copies are what readers load)
      if (!prev || (prev.state !== 'live' && state === 'live')) byKey.set(String(k), rec);
    }
    raw.push(b as never);
  }
  const deleted = new Set<string>(); const deletedBph: string[] = [];
  for await (const d of db.collection('deleted_books').find({}, { projection: { id: 1, original_id: 1, 'image_source.provider': 1, 'book.image_source.provider': 1 } }).batchSize(5000)) {
    for (const k of [d.id, d._id, d.original_id]) if (k != null) deleted.add(String(k));
    if ((d.image_source?.provider || d.book?.image_source?.provider) === 'bph') for (const k of [d.id, d._id, d.original_id]) if (k != null) deletedBph.push(String(k));
  }
  const planIndex = buildBookIndex(raw, deletedBph);
  return { byKey, deleted, planIndex };
}

function bookState(id: string | null, books: Awaited<ReturnType<typeof loadBooks>>): BookRec {
  if (!id) return { state: 'no-folder', provider: '-', bph: false };
  const b = books.byKey.get(id);
  if (b) return b;
  if (books.deleted.has(id)) return { state: 'deleted', provider: '?', bph: false };
  return { state: 'no-record', provider: '-', bph: false };
}

async function* readJsonlGz(file: string) {
  const rl = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
  for await (const line of rl) if (line.trim()) yield JSON.parse(line);
}

// ── report ───────────────────────────────────────────────────────────────────
async function modeReport() {
  const mc = new MongoClient(process.env.MONGODB_URI!); await mc.connect();
  const books = await loadBooks(mc.db('bookstore'));
  await mc.close();
  // e2 ledger: last line per unit wins
  const e2File = arg('--e2-ledger', '/mnt/HC_Volume_105839809/jobs/e2-copy-163/ledger.jsonl')!;
  const e2 = new Map<string, { status: string; objects: number; bytes: number; group: string; ts: string }>();
  if (existsSync(e2File)) for (const line of readFileSync(e2File, 'utf8').split('\n')) {
    if (!line.trim()) continue; let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.unit) e2.set(e.unit, e);
  }
  // Glacier (v2#7708): per-unit TSV (unit, group, status, objects, bytes, ts), summarized on gex45 from
  // /root/jobs/cold-copy/ledger.jsonl (last line per unit). Optional: --glacier-units <dir of *.tsv>.
  const glacier = new Map<string, { status: string; objects: number; bytes: number }>();
  const gDir = arg('--glacier-units');
  if (gDir && existsSync(gDir)) for (const f of readdirSync(gDir).filter((x) => x.endsWith('.tsv'))) {
    for (const line of readFileSync(join(gDir, f), 'utf8').split('\n')) {
      const [unit, , status, objects, bytes] = line.split('\t'); if (!unit || !status) continue;
      glacier.set(unit, { status, objects: +objects, bytes: +bytes });
    }
  }
  const T: Record<string, Record<string, number>> = {};
  const bump = (table: string, key: string, n: number, b: number) => {
    const t = (T[table] ||= {}); t[`${key}\tn`] = (t[`${key}\tn`] || 0) + n; t[`${key}\tb`] = (t[`${key}\tb`] || 0) + b;
  };
  const live = new Map<string, { archivedMasters: number; pagesDisplay: number; pagesThumb: number; pagesFull: number }>();
  for await (const row of readJsonlGz(join(OUT, 'folders.jsonl.gz'))) {
    const top = row.p || '(root)';
    bump('top', top, row.n, row.b);
    for (const [role, [n, b]] of Object.entries(row.r as Record<string, [number, number]>)) bump('top_role', `${top}\t${role}`, n, b);
    const inScope = ['archived/', 'pages/', 'archive/', 'books/', 'uploads/', 'cropped/', 'gallery/', 'deepzoom/', 'artwork/'].includes(row.p);
    const st = bookState(row.f, books);
    const stKey = st.bph ? `${st.state}+bph` : st.state;
    if (inScope) {
      for (const [role, [n, b]] of Object.entries(row.r as Record<string, [number, number]>)) bump('state_role', `${top}\t${stKey}\t${role}`, n, b);
    }
    // e2 group, by the copy tool's own rule
    if (row.f && ['archived/', 'pages/', 'archive/'].includes(row.p)) {
      const unit = `${row.p}${row.f}/`;
      const g = groupForKey(`${unit}x.jpg`, books.planIndex);
      const led = e2.get(unit);
      const e2state = !led ? 'not-in-e2' : led.status !== 'done' ? `e2-${led.status}`
        : led.objects === row.n && led.bytes === row.b ? 'e2-done-same' : row.lm > led.ts ? 'e2-done-changed-since' : 'e2-done-differs';
      bump('e2', `${g.group ?? 'stays:' + g.reason}\t${stKey}\t${e2state}`, row.n, row.b);
      if (led?.status === 'done') bump('e2_ledger_bytes', `${g.group ?? 'stays:' + g.reason}`, led.objects, led.bytes);
    }
    // tier-0 (BPH, Kloss, Allard Pierson): object counts in R2, e2 and Glacier, per prefix
    const TIER0 = ['bph', 'cmc_kloss', 'allard_pierson'];
    const t0 = row.p === 'archive/' ? 'bph' : TIER0.includes(st.provider) ? st.provider : null;
    if (row.f && t0) {
      const unit = `${row.p}${row.f}/`;
      bump('tier0_r2', `${t0}\t${top}`, row.n, row.b);
      const led = e2.get(unit); if (led?.status === 'done') bump('tier0_e2', `${t0}\t${top}`, led.objects, led.bytes);
      const gl = glacier.get(unit); if (gl?.status === 'done') bump('tier0_glacier', `${t0}\t${top}`, gl.objects, gl.bytes);
      const both = led?.status === 'done' && led.objects === row.n && led.bytes === row.b && gl?.status === 'done' && gl.objects === row.n && gl.bytes === row.b;
      bump('tier0_same_in_all_three', `${t0}\t${top}\t${both ? 'yes' : 'no'}`, row.n, row.b);
    }
    if (row.f && glacier.size) {
      const gl = glacier.get(`${row.p}${row.f}/`);
      const gstate = !gl ? 'not-in-glacier' : gl.status !== 'done' ? `glacier-${gl.status}` : gl.objects === row.n && gl.bytes === row.b ? 'glacier-same' : 'glacier-older-copy';
      bump('glacier', `${top}\t${stKey}\t${gstate}`, row.n, row.b);
    }
    if (st.state === 'live' && row.f && (row.p === 'archived/' || row.p === 'pages/')) {
      const x = live.get(row.f) || { archivedMasters: 0, pagesDisplay: 0, pagesThumb: 0, pagesFull: 0 };
      if (row.p === 'archived/') x.archivedMasters += row.r.master?.[0] || 0;
      else { x.pagesDisplay += (row.r['display-key']?.[0] || 0) + (row.r.display?.[0] || 0); x.pagesThumb += row.r.thumb?.[0] || 0; x.pagesFull += row.r.master?.[0] || 0; }
      live.set(row.f, x);
    }
  }
  // live books whose archived/ masters have no pages/ display sibling folder (folder-level, not page-level)
  let liveWithArchived = 0, liveArchivedNoDisplay = 0, liveArchivedFewerDisplay = 0;
  for (const x of live.values()) {
    if (!x.archivedMasters) continue; liveWithArchived++;
    if (!x.pagesDisplay) liveArchivedNoDisplay++; else if (x.pagesDisplay < x.archivedMasters * 0.9) liveArchivedFewerDisplay++;
  }
  const report = { at: new Date().toISOString(), tables: T, live_folder_check: { liveWithArchived, liveArchivedNoDisplay, liveArchivedFewerDisplay } };
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  const tb = (b: number) => (b / 1e12).toFixed(3);
  for (const [name, t] of Object.entries(T)) {
    console.log(`\n## ${name}\n| key | objects | TB | $/mo |\n|---|---:|---:|---:|`);
    const keys = [...new Set(Object.keys(t).map((k) => k.slice(0, k.lastIndexOf('\t'))))].sort((a, b) => t[`${b}\tb`] - t[`${a}\tb`]);
    for (const k of keys) console.log(`| ${k.replace(/\t/g, ' · ')} | ${t[`${k}\tn`].toLocaleString()} | ${tb(t[`${k}\tb`])} | ${Math.round((t[`${k}\tb`] / 1e12) * USD_PER_TB)} |`);
  }
  console.log('\nlive folder check', JSON.stringify(report.live_folder_check));
}

// ── reader ───────────────────────────────────────────────────────────────────
function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }
const keyOf = (url: string | null) => (url && url.startsWith(HOST) ? decodeURIComponent(url.slice(HOST.length).split('?')[0]) : null);
const proxied = (url: string | null) => { if (!url?.startsWith('/api/image?')) return null; return new URLSearchParams(url.split('?')[1]).get('url'); };

function classifyReaderUrl(url: string | null) {
  if (!url) return { kind: 'none', key: null as string | null };
  const viaProxy = proxied(url);
  const target = viaProxy ?? url;
  const key = keyOf(target);
  if (!key) return { kind: viaProxy ? 'proxy-external' : 'external', key: null };
  const role = roleOf(key);
  const top = key.slice(0, key.indexOf('/') + 1);
  return { kind: `${viaProxy ? 'proxy-of-' : ''}${top}${role}`, key };
}

async function head(c: S3Client, key: string) {
  calls.head++;
  try { const r = await c.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key })); return { ok: true, size: r.ContentLength, etag: r.ETag }; }
  catch (e) { const s = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode; return { ok: false, status: s ?? 'err' }; }
}

async function modeReader() {
  const c = r2();
  const nBooks = parseInt(arg('--books', '320')!); const perBook = parseInt(arg('--pages', '4')!);
  const rand = rng(parseInt(arg('--seed', '1613')!));
  const mc = new MongoClient(process.env.MONGODB_URI!); await mc.connect();
  const db = mc.db('bookstore');
  const live = await db.collection('books').find({ visible: true, pages_count: { $gt: 0 } }, { projection: { id: 1, 'image_source.provider': 1, pages_count: 1 } }).toArray();
  const byProv = new Map<string, typeof live>();
  for (const b of live) { const p = b.image_source?.provider || '(none)'; (byProv.get(p) || byProv.set(p, []).get(p)!).push(b); }
  // stratify: top providers get a proportional share with a floor of 8; the long tail is pooled as "other"
  const provs = [...byProv.entries()].sort((a, b) => b[1].length - a[1].length);
  const major = provs.filter(([, l]) => l.length >= 300);
  const tail = provs.filter(([, l]) => l.length < 300).flatMap(([, l]) => l);
  const strata: [string, typeof live][] = [...major, ['other', tail]];
  const pick: { b: (typeof live)[0]; stratum: string; weight: number }[] = [];
  for (const [name, list] of strata) {
    const k = Math.max(8, Math.round((nBooks * list.length) / live.length));
    const sh = [...list]; for (let i = sh.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [sh[i], sh[j]] = [sh[j], sh[i]]; }
    for (const b of sh.slice(0, k)) pick.push({ b, stratum: name, weight: list.length / Math.min(k, list.length) });
  }
  console.log(`${live.length} live books, ${pick.length} sampled across ${strata.length} strata`);
  const rows: Record<string, unknown>[] = [];
  await pool(pick, 12, async ({ b, stratum, weight }) => {
    const bookId = String(b.id ?? b._id);
    const total = await db.collection('pages').countDocuments({ book_id: bookId });
    if (!total) { rows.push({ bookId, stratum, weight, pages: 0 }); return; }
    const pageNums = new Set<number>(); for (let i = 0; i < perBook * 3 && pageNums.size < Math.min(perBook, total); i++) pageNums.add(Math.floor(rand() * total));
    const pages = [];
    for (const skip of pageNums) {
      const p = await db.collection('pages').find({ book_id: bookId }).sort({ page_number: 1 }).skip(skip).limit(1)
        .project({ photo: 1, photo_original: 1, archived_photo: 1, cropped_photo: 1, display_photo: 1, image_thumb: 1, thumbnail_blob: 1, thumbnail: 1, enhanced_photo: 1, split_from_spread: 1, crop: 1, plate_whole: 1, page_number: 1 }).next();
      if (p) pages.push(p);
    }
    for (const p of pages) {
      const out: Record<string, unknown> = { bookId, stratum, weight, page: p.page_number };
      for (const size of ['display', 'thumb', 'hires', 'original'] as const) {
        const url = getPageImageUrl(p as never, size);
        const cl = classifyReaderUrl(url);
        out[size] = cl.kind;
        if (cl.key && size !== 'original') { const h = await head(c, cl.key); out[`${size}_head`] = h.ok ? 200 : h.status; }
      }
      rows.push(out);
    }
  });
  await mc.close();
  writeFileSync(join(OUT, 'reader-sample.json'), JSON.stringify(rows, null, 1));
  // by stratum: share of pages whose DISPLAY resolves to an archived/ (or other master) object, and share whose display HEAD fails
  const byS = new Map<string, Map<string, { pages: number; masterDisplay: number; masterThumb: number; displayMissing: number; masterHires: number }>>();
  for (const r of rows) {
    if (!r.page && r.page !== 0) continue;
    const s = byS.get(r.stratum as string) || byS.set(r.stratum as string, new Map()).get(r.stratum as string)!;
    const x = s.get(r.bookId as string) || { pages: 0, masterDisplay: 0, masterThumb: 0, displayMissing: 0, masterHires: 0 };
    x.pages++;
    const isMaster = (k: unknown) => typeof k === 'string' && /master$/.test(k);
    if (isMaster(r.display)) x.masterDisplay++;
    if (isMaster(r.thumb)) x.masterThumb++;
    if (isMaster(r.hires)) x.masterHires++;
    if (r.display_head !== undefined && r.display_head !== 200) x.displayMissing++;
    s.set(r.bookId as string, x);
  }
  console.log('\n| stratum | books | pages | display reads a master | thumb reads a master | zoom reads a master | display key missing |\n|---|---:|---:|---:|---:|---:|---:|');
  const fmt = (v: number[]) => { const m = v.reduce((a, b) => a + b, 0) / v.length; const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, v.length - 1)); const h = 1.96 * sd / Math.sqrt(v.length); return `${(100 * m).toFixed(1)}% (±${(100 * h).toFixed(1)})`; };
  for (const [s, m] of byS) {
    const bs = [...m.values()];
    console.log(`| ${s} | ${bs.length} | ${bs.reduce((a, x) => a + x.pages, 0)} | ${fmt(bs.map((x) => x.masterDisplay / x.pages))} | ${fmt(bs.map((x) => x.masterThumb / x.pages))} | ${fmt(bs.map((x) => x.masterHires / x.pages))} | ${fmt(bs.map((x) => x.displayMissing / x.pages))} |`);
  }
  const kinds: Record<string, number> = {};
  for (const r of rows) for (const s of ['display', 'thumb', 'hires', 'original']) if (r[s]) kinds[`${s}:${r[s]}`] = (kinds[`${s}:${r[s]}`] || 0) + 1;
  console.log('\nresolver kinds (pages):', JSON.stringify(kinds, null, 1));
  console.log(`HEAD calls: ${calls.head}`);
}

// ── e2check ──────────────────────────────────────────────────────────────────
async function modeE2check() {
  const c = r2();
  const e2env = readEnvFile(arg('--e2-env', '/root/.config/idrive-e2.env'));
  const e2 = new S3Client({ region: e2env.E2_REGION || 'us-east-1', endpoint: e2env.E2_ENDPOINT.startsWith('http') ? e2env.E2_ENDPOINT : `https://${e2env.E2_ENDPOINT}`, forcePathStyle: true, credentials: { accessKeyId: e2env.AWS_ACCESS_KEY_ID, secretAccessKey: e2env.AWS_SECRET_ACCESS_KEY } });
  const objFile = arg('--e2-objects', '/mnt/HC_Volume_105839809/jobs/e2-copy-163/ledger.jsonl.objects')!;
  const unitFile = objFile.replace(/\.objects$/, '');
  const groupOf = new Map<string, string>();
  for (const line of readFileSync(unitFile, 'utf8').split('\n')) { if (!line) continue; try { const e = JSON.parse(line); if (e.unit) groupOf.set(e.unit, e.group); } catch { /* torn */ } }
  // reservoir sample per group by streaming the 8.6 GB object ledger once
  const n = parseInt(arg('--n', '300')!); const per = Math.ceil(n / 3);
  const rand = rng(parseInt(arg('--seed', '1613')!));
  const res: Record<string, { key: string; size: number; md5: string }[]> = { bph: [], 'visible-masters': [], hidden: [] };
  const seen: Record<string, number> = { bph: 0, 'visible-masters': 0, hidden: 0 };
  const rl = createInterface({ input: createReadStream(objFile), crlfDelay: Infinity });
  for await (const line of rl) {
    const m = line.match(/"key":"([^"]+)","size":(\d+),"md5":"([0-9a-f]*)"/); if (!m) continue;
    const parts = m[1].split('/'); const g = groupOf.get(`${parts[0]}/${parts[1]}/`); if (!g || !res[g]) continue;
    const k = seen[g]++;
    if (res[g].length < per) res[g].push({ key: m[1], size: +m[2], md5: m[3] });
    else { const j = Math.floor(rand() * (k + 1)); if (j < per) res[g][j] = { key: m[1], size: +m[2], md5: m[3] }; }
  }
  const rows: Record<string, unknown>[] = [];
  for (const [g, list] of Object.entries(res)) {
    await pool(list, 6, async (o) => {
      const a = await head(c, o.key);
      let b: { ok: boolean; size?: number; etag?: string; status?: unknown };
      try { const r = await e2.send(new HeadObjectCommand({ Bucket: e2env.E2_BUCKET, Key: o.key })); b = { ok: true, size: r.ContentLength, etag: r.ETag }; }
      catch (e) { b = { ok: false, status: (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode ?? 'err' }; }
      const clean = (s?: string) => (s || '').replace(/"/g, '');
      rows.push({ group: g, key: o.key, ledger_size: o.size, ledger_md5: o.md5, r2: a.ok ? { size: a.size, etag: clean(a.etag) } : { status: a.status }, e2: b.ok ? { size: b.size, etag: clean(b.etag) } : { status: b.status },
        verdict: !b.ok ? 'missing-in-e2' : !a.ok ? 'gone-from-r2' : a.size === b.size && clean(a.etag) === clean(b.etag) ? 'match' : clean(a.etag).includes('-') && a.size === b.size ? 'size-match-multipart-etag' : 'differs' });
    });
  }
  writeFileSync(join(OUT, 'e2-sample.json'), JSON.stringify(rows, null, 1));
  const t: Record<string, number> = {};
  for (const r of rows) t[`${r.group}\t${r.verdict}`] = (t[`${r.group}\t${r.verdict}`] || 0) + 1;
  console.log('ledger objects seen per group', JSON.stringify(seen));
  console.log('| group | verdict | n |\n|---|---|---:|'); for (const [k, v] of Object.entries(t)) console.log(`| ${k.replace('\t', ' | ')} | ${v} |`);
  console.log(`R2 HEAD calls: ${calls.head}`);
}

const modes: Record<string, () => Promise<void>> = { list: modeList, report: modeReport, reader: modeReader, e2check: modeE2check };
if (!modes[MODE]) { console.error(`usage: r2-masters-inventory.ts <${Object.keys(modes).join('|')}> --env <file>`); process.exit(2); }
modes[MODE]().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
