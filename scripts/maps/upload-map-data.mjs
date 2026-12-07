#!/usr/bin/env node
// Upload a built map's data folder to R2 under a versioned prefix, served at
// https://images.sourcelibrary.org/<prefix>/ (e.g. book-map/v1).
//
// PRIOR ART: the Picture Map's data (picture-map/v1) went up with a one-off scratchpad script
// (upload-map.cjs, never committed); scripts/lib/hash-snapshot.mjs shows the R2 client pattern.
// This is the committed version so the next build can be published by anyone.
//
// Refuses to overwrite an existing object: a new build goes to a new version (v2, v3...) and the
// engine's DATA constant moves with it, so a cached page never mixes old labels with a new layout.
//
//   node --env-file=.env.production.local scripts/maps/upload-map-data.mjs <dir> <prefix> [--dry-run]
//
// Two more modes for a map rebuilt on a schedule (the Book Map, scripts/maps/book-map-weekly.sh):
//   --point <name>/v<N> [--meta <meta.json>]   write <name>/latest.json = {"version":"vN", ...meta}: the one
//                                              object that is overwritten, cached 5 minutes, so the page
//                                              picks up a new version without a deploy
//   --prune <name> --keep 3 --from 4           delete <name>/vK/ for every K >= --from except the newest
//                                              --keep (versions below --from were built by hand: never touched)
//   --latest <name>                            print latest.json (or {} when there is none) and, on a second
//                                              line, the next free version number
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { validateR2Key } from '../lib/r2-key.mjs';

const argv = process.argv.slice(2);
const opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const mode = argv.includes('--point') ? 'point' : argv.includes('--prune') ? 'prune' : argv.includes('--latest') ? 'latest' : 'upload';
const [dir, prefix] = mode === 'upload' ? argv.filter(a => !a.startsWith('--')) : [];
const dryRun = argv.includes('--dry-run');
if (mode === 'upload' && (!dir || !prefix || !/^[a-z0-9-]+\/v\d+$/.test(prefix))) {
  console.error('usage: upload-map-data.mjs <dir> <name>/v<N> [--dry-run] | --point <name>/v<N> [--meta f] | --prune <name> --keep N --from N | --latest <name>');
  process.exit(1);
}
const TYPES = { '.bin': 'application/octet-stream', '.json': 'application/json' };

async function walk(d) {
  const out = [];
  for (const e of await readdir(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) out.push(...await walk(p));
    else if (TYPES[path.extname(e.name)]) out.push(p);
  }
  return out;
}

const s3 = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY },
});
const Bucket = process.env.R2_BUCKET_NAME;
if (!Bucket || !process.env.R2_ACCESS_KEY_ID) { console.error('R2 credentials missing from the environment'); process.exit(1); }

if (mode === 'latest') {
  const name = opt('--latest');
  let pointer = {};
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket, Key: `${name}/latest.json` }));
    pointer = JSON.parse(await r.Body.transformToString());
  } catch (e) { if (e.$metadata?.httpStatusCode !== 404 && e.name !== 'NoSuchKey') throw e; }
  const lst = await s3.send(new ListObjectsV2Command({ Bucket, Prefix: `${name}/`, Delimiter: '/' }));
  const top = Math.max(0, ...(lst.CommonPrefixes || []).map(p => Number(p.Prefix.match(/\/v(\d+)\/$/)?.[1])).filter(Number.isInteger));
  console.log(JSON.stringify(pointer)); console.log(top + 1);
  process.exit(0);
}
if (mode === 'point') {
  const target = opt('--point');
  if (!/^[a-z0-9-]+\/v\d+$/.test(target || '')) { console.error('--point needs <name>/v<N>'); process.exit(1); }
  const [name, version] = target.split('/');
  // Never point at a version that is not all there.
  for (const f of ['map.bin', 'meta.json', 'regions.json', 'labels/0.json']) {
    await s3.send(new HeadObjectCommand({ Bucket, Key: `${target}/${f}` })).catch(() => { console.error(`refusing to point at ${target}: ${f} missing`); process.exit(2); });
  }
  const meta = opt('--meta') ? JSON.parse(await readFile(opt('--meta'), 'utf8')) : {};
  const body = JSON.stringify({ version, books: meta.books, built: meta.built, regions: meta.regions, sub_regions: meta.sub_regions, measures: meta.measures });
  const Key = `${name}/latest.json`;
  validateR2Key(Key, 'upload-map-data');
  if (!dryRun) await s3.send(new PutObjectCommand({ Bucket, Key, Body: body, ContentType: 'application/json', CacheControl: 'public, max-age=300' }));
  console.log(`${dryRun ? 'would point' : 'pointed'} ${Bucket}/${Key} at ${version}: ${body}`);
  process.exit(0);
}
if (mode === 'prune') {
  const name = opt('--prune'), keep = Number(opt('--keep') || 3), from = Number(opt('--from'));
  if (!/^[a-z0-9-]+$/.test(name || '') || !Number.isInteger(from) || from < 1 || keep < 2) {
    console.error('--prune <name> --keep N (>= 2) --from N'); process.exit(1);
  }
  const lst = await s3.send(new ListObjectsV2Command({ Bucket, Prefix: `${name}/`, Delimiter: '/' }));
  const versions = (lst.CommonPrefixes || []).map(p => Number(p.Prefix.match(/\/v(\d+)\/$/)?.[1])).filter(Number.isInteger).sort((a, b) => a - b);
  let current = '';
  try { current = JSON.parse(await (await s3.send(new GetObjectCommand({ Bucket, Key: `${name}/latest.json` }))).Body.transformToString()).version; } catch {}
  const scheduled = versions.filter(v => v >= from);
  const drop = scheduled.slice(0, Math.max(0, scheduled.length - keep)).filter(v => `v${v}` !== current);
  for (const v of drop) {
    let token, n = 0;
    do {
      const page = await s3.send(new ListObjectsV2Command({ Bucket, Prefix: `${name}/v${v}/`, ContinuationToken: token }));
      const objs = (page.Contents || []).map(o => ({ Key: o.Key }));
      if (objs.length && !dryRun) await s3.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: objs } }));
      n += objs.length; token = page.NextContinuationToken;
    } while (token);
    console.log(`${dryRun ? 'would delete' : 'deleted'} ${name}/v${v}/ (${n} files)`);
  }
  console.log(`versions on R2: ${versions.map(v => 'v' + v).join(' ')}; kept the newest ${keep} from v${from}; current ${current || '-'}`);
  process.exit(0);
}

const files = await walk(dir);
let put = 0, bytes = 0;
for (const f of files) {
  const Key = `${prefix}/${path.relative(dir, f).split(path.sep).join('/')}`;
  validateR2Key(Key, 'upload-map-data');
  const exists = await s3.send(new HeadObjectCommand({ Bucket, Key })).then(() => true, e => (e.$metadata?.httpStatusCode === 404 ? false : Promise.reject(e)));
  if (exists) { console.error(`refusing to overwrite ${Key}: publish a new version instead`); process.exit(2); }
  const size = (await stat(f)).size;
  if (!dryRun) {
    await s3.send(new PutObjectCommand({ Bucket, Key, Body: await readFile(f), ContentType: TYPES[path.extname(f)],
      CacheControl: 'public, max-age=604800, immutable' }));
  }
  put++; bytes += size;
}
console.log(`${dryRun ? 'would upload' : 'uploaded'} ${put} files, ${(bytes / 1e6).toFixed(1)} MB, to ${Bucket}/${prefix}/`);
