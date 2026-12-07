#!/usr/bin/env node
/**
 * PRIOR ART: none for R2 — scripts/maintenance/cold-copy (Scaleway Glacier, #7708) reads its governance
 * lock back through Scaleway's API; no script reads an R2 bucket lock. The R2 lock API needs an account
 * token with R2 admin rights, which no box holds (2026-11-21: 403 with CLOUDFLARE_API_TOKEN), so this
 * proves the lock by behaviour with the ordinary R2 S3 keys. Looked in scripts/audit, scripts/maintenance,
 * `git grep r2/buckets`.
 *
 * frozen-lock-check — is `frozen/` in the R2 bucket really undeletable? (v2#4406)
 *
 * scripts/lib/master-freeze.mjs keeps every replaced page master under frozen/<book>/<sha256>.<ext>. That
 * is only a permanent copy if a bucket lock rule (prefix `frozen/`, retention Indefinite) refuses deletes
 * there. The rule is set in the Cloudflare dashboard (R2 → bucket → Settings → Bucket lock rules).
 *
 * The check: put a canary at frozen/_canary/<sha256 of its text>.txt (content-named, so every run uses
 * the same 48-byte object), try to DELETE it, and HEAD it again.
 *   LOCKED      the delete was refused and the canary is still there. exit 0
 *   NOT LOCKED  the delete went through (the canary is put back next run). exit 1
 * Under a lock the canary is itself kept forever; it is 48 bytes.
 *
 * Usage: node --env-file=.env.production.local scripts/audit/frozen-lock-check.mjs [--json]
 */
import { createHash } from 'node:crypto';
import { S3Client, PutObjectCommand, DeleteObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';

const TEXT = 'frozen/ bucket-lock canary (v2#4406). Keep.\n';
export const CANARY_KEY = `frozen/_canary/${createHash('sha256').update(TEXT).digest('hex')}.txt`;

const st = (e) => e?.$metadata?.httpStatusCode;

/** { locked, detail } for a client and bucket. */
export async function checkFrozenLock(client, bucket) {
  try {
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: CANARY_KEY, Body: TEXT, ContentType: 'text/plain', IfNoneMatch: '*' }));
  } catch (e) {
    if (st(e) !== 412) throw e; // 412: the canary is already there
  }
  let delErr = null;
  try { await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: CANARY_KEY })); } catch (e) { delErr = e; }
  let present = true;
  try { await client.send(new HeadObjectCommand({ Bucket: bucket, Key: CANARY_KEY })); } catch (e) {
    if (st(e) === 404 || e?.name === 'NotFound') present = false; else throw e;
  }
  if (present && delErr) return { locked: true, detail: `delete refused (${st(delErr)} ${delErr.name}); canary still there` };
  if (present) return { locked: false, detail: 'delete answered OK but the canary is still there (eventual consistency?); run again' };
  return { locked: false, detail: 'delete went through: frozen/ has no bucket lock rule' };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = process.env;
  const bucket = process.env.R2_BUCKET_NAME || 'sourcelibrary-images';
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) { console.error('R2_* not set'); process.exit(2); }
  const client = new S3Client({ region: 'auto', endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY } });
  const r = await checkFrozenLock(client, bucket);
  const out = { at: new Date().toISOString(), bucket, canary: CANARY_KEY, ...r };
  console.log(process.argv.includes('--json') ? JSON.stringify(out) : `${r.locked ? 'LOCKED' : 'NOT LOCKED'}  ${bucket}/frozen/  ${r.detail}`);
  process.exit(r.locked ? 0 : 1);
}
