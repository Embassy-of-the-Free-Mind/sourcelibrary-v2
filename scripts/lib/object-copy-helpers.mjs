/**
 * object-copy-helpers — the store-agnostic pieces of an S3-to-S3 copy: read
 * credentials from a FILE, list a prefix completely, fingerprint a listing,
 * run a bounded pool.
 *
 * PRIOR ART: scripts/maintenance/cold-copy-r2.mjs — these five functions were
 * written there (#7708) and are MOVED here unchanged, so that
 * scripts/maintenance/copy-r2-to-e2.mjs (v2#5989) imports them instead of
 * keeping a second copy. cold-copy-r2.mjs runs its copy at import time, so
 * nothing could be imported from it directly. scripts/lib/r2-key.mjs guards key
 * shape and lists nothing.
 */
import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';

/**
 * KEY=value lines (optionally `export KEY=value`, optionally quoted) → object.
 * Credentials for a second store are read from a file, never the process env:
 * restic-hetzner.env exports AWS_* for a different store on the same boxes.
 */
export function readEnvFile(file) {
  const out = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

/** Every object (and, with a delimiter, every common prefix) under `prefix`. `src` = { client, bucket }. */
export async function listAll(src, prefix, delimiter) {
  const objects = [], prefixes = [];
  let token;
  do {
    const r = await src.client.send(new ListObjectsV2Command({ Bucket: src.bucket, Prefix: prefix, Delimiter: delimiter, ContinuationToken: token }));
    for (const o of r.Contents || []) objects.push({ key: o.Key, size: o.Size, etag: o.ETag, last_modified: o.LastModified?.toISOString() });
    for (const p of r.CommonPrefixes || []) prefixes.push(p.Prefix);
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return { objects, prefixes };
}

// Array.push(...xs) overflows the stack past ~100K items (archived/ has ~500K book folders).
export const pushAll = (arr, xs) => { for (const x of xs) arr.push(x); return arr; };

/** sha256 over the "key size etag" lines of a listing, in the order given (callers sort by key). */
export const fingerprintOf = (objs) => createHash('sha256').update(objs.map((o) => `${o.key} ${o.size} ${o.etag}`).join('\n')).digest('hex');

/** Run fn over items, n at a time. */
export async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}
