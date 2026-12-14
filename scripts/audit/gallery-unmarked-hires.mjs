#!/usr/bin/env node
/**
 * READ-ONLY: count gallery detections whose hires_url is an old UNMARKED file
 * (`…-hires.jpg`, up to ~5000 px) rather than `…-hires-marked.jpg`.
 * #1470 finding 5, image policy #1464. Prints the count and the first 20 keys,
 * for gallery_images (materialised rows) and pages.detected_images (source).
 * No writes, no deletes. Deleting the objects is a separate decision for the owner.
 *
 * PRIOR ART: none — searched scripts/audit and scripts/maintenance for hires_url;
 * only scripts/workers/backfill-hires-gallery.mjs (the writer) touches it.
 *
 * Run on a box with secrets (not from a worktree):
 *   set -a; source .env.production.local; set +a; node scripts/audit/gallery-unmarked-hires.mjs
 */
import { MongoClient } from 'mongodb';

// Unmarked = ends -hires.jpg; `-hires-marked.jpg` does not match.
export const UNMARKED_RE = /-hires\.jpg(\?.*)?$/;

export function keyOf(url) {
  try { return new URL(url).pathname.replace(/^\//, ''); } catch { return String(url); }
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) { console.error('MONGODB_URI not set'); process.exit(2); }
  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db(process.env.MONGODB_DB || 'bookstore');
    const rx = { $regex: UNMARKED_RE.source };

    const gallery = db.collection('gallery_images');
    const gFilter = { hires_url: rx };
    console.log(`gallery_images with unmarked hires_url: ${await gallery.countDocuments(gFilter)}`);
    for (const d of await gallery.find(gFilter, { projection: { hires_url: 1 } }).limit(20).toArray()) {
      console.log('  ' + keyOf(d.hires_url));
    }

    const pages = db.collection('pages');
    const pFilter = { detected_images: { $elemMatch: { hires_url: rx } } };
    console.log(`pages with a detection holding an unmarked hires_url: ${await pages.countDocuments(pFilter)}`);
  } finally {
    await client.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
