#!/usr/bin/env node
/**
 * Weekly catalog CSV snapshot.
 *
 * Queries Supabase books_catalog, generates a CSV, and uploads it to R2
 * at a stable public URL: https://images.sourcelibrary.org/exports/catalog.csv
 *
 * Also writes exports/mixnmatch.tsv (#1653): one line per live book in the shape Wikidata's
 * Mix'n'match tool imports (id, name, description, url), so volunteers can match our editions to
 * Wikidata items. The outside ids (Internet Archive, USTC, Wikidata edition item) are not in
 * books_catalog, so they are read from Mongo `books` in one projected query and added as the last
 * columns of catalog.csv (appended, so existing readers of the first twelve columns are unaffected).
 *
 * Run via Hetzner cron (weekly, Sunday 4am):
 *   cd /root/sourcelibrary && flock -n /tmp/sl-catalog-csv.lock bash -c \
 *     'set -a; source .env.production.local; set +a; node scripts/workers/catalog-csv-snapshot.mjs'
 * Dry run (writes the files locally, uploads nothing): add --out-dir <dir>.
 */

import { createClient } from '@supabase/supabase-js';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { MongoClient } from 'mongodb';

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error('Missing SUPABASE env vars');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseKey);

const r2 = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

const BUCKET = process.env.R2_BUCKET_NAME || 'sourcelibrary';
const PUBLIC_URL = process.env.R2_PUBLIC_URL || 'https://images.sourcelibrary.org';

const CSV_COLUMNS = [
  'title', 'author', 'language', 'year', 'pages',
  'pages_transcribed', 'pages_translated', 'translation_pct',
  'is_first_english_translation',
  'categories', 'collections', 'url',
  'id', 'ia_identifier', 'ustc_id', 'wikidata_id',
];

function csvEscape(val) {
  if (!val) return '';
  val = String(val);
  if (val.includes(',') || val.includes('"') || val.includes('\n')) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

async function fetchAllBooks() {
  const PAGE_SIZE = 1000;
  const allRows = [];
  let offset = 0;

  while (true) {
    const { data, error } = await supabase
      .from('books_catalog')
      .select('id, slug, title, display_title, author, language, year, pages_count, pages_ocr, pages_translated, pages_blank, is_first_translation, categories, collections')
      .eq('visible', true)
      .gt('pages_count', 0)
      .order('sort_title', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) throw new Error(`Supabase query failed: ${error.message}`);
    if (!data || data.length === 0) break;

    allRows.push(...data);
    if (data.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return allRows;
}

/** book id -> { ia_identifier, ustc_id, wikidata_id } for live books, from Mongo (one query). */
async function fetchOutsideIds() {
  if (!process.env.MONGODB_URI) throw new Error('Missing MONGODB_URI');
  const mc = new MongoClient(process.env.MONGODB_URI);
  await mc.connect();
  try {
    const rows = await mc.db('bookstore').collection('books')
      .find({ visible: true, pages_count: { $gt: 0 } }, { projection: { _id: 0, id: 1, ia_identifier: 1, ustc_id: 1, 'edition_external_ids.ustc': 1, 'edition_external_ids.ustc_scope': 1, wikidata_id: 1 } })
      .toArray();
    const out = new Map();
    for (const r of rows) if (r.id) out.set(r.id, r);
    return out;
  } finally { await mc.close(); }
}

const tsvField = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
const cleanTitle = (b) => tsvField(b.display_title || b.title || '');
/**
 * Only a USTC number the book page also prints: the rule of citableUstcId() in src/lib/ustc-citation.ts
 * (scope 'edition' and the stamped number equal to ustc_id). An `unverified` number can name another
 * printing or another work (#1685); this file is a public export (#1804).
 */
const citableUstc = (ids) => {
  const id = String(ids?.ustc_id ?? '').trim(), ext = ids?.edition_external_ids;
  return /^\d+$/.test(id) && ext?.ustc_scope === 'edition' && String(ext.ustc ?? '').trim() === id ? id : '';
};
/** Only an id the book page also renders (see editionSameAs in SchemaOrgMetadata.tsx). */
const editionQid = (ids) => (ids?.wikidata_id && /^Q\d+$/.test(ids.wikidata_id) ? ids.wikidata_id : '');

/** Mix'n'match "import from file" shape: id, name, description, url — tab-separated, no header. */
function buildMixnmatch(books) {
  const lines = [];
  for (const b of books) {
    const name = cleanTitle(b);
    if (!b.id || !name) continue;
    const desc = [b.author, b.year, b.language].map(tsvField).filter(Boolean).join(', ');
    lines.push([b.id, name, desc, `https://sourcelibrary.org/book/${b.slug || b.id}`].map(tsvField).join('\t'));
  }
  return lines.join('\n') + '\n';
}

function buildCsv(books, outsideIds = new Map()) {
  const lines = [CSV_COLUMNS.join(',')];

  for (const book of books) {
    const pagesOcr = book.pages_ocr || 0;
    const pagesBlank = book.pages_blank || 0;
    const pagesTranslated = book.pages_translated || 0;
    const denominator = pagesOcr - pagesBlank;
    const translationPct = denominator > 0
      ? Math.round((pagesTranslated / denominator) * 100)
      : 0;

    const slug = book.slug || book.id;
    const url = `https://sourcelibrary.org/book/${slug}`;

    lines.push([
      csvEscape(book.display_title || book.title || ''),
      csvEscape(book.author || ''),
      csvEscape(book.language || ''),
      String(book.year || ''),
      String(book.pages_count || 0),
      String(pagesOcr),
      String(pagesTranslated),
      String(translationPct),
      book.is_first_translation ? 'yes' : 'no',
      csvEscape((book.categories || []).join('; ')),
      csvEscape((book.collections || []).join('; ')),
      csvEscape(url),
      csvEscape(book.id || ''),
      csvEscape(outsideIds.get(book.id)?.ia_identifier || ''),
      csvEscape(citableUstc(outsideIds.get(book.id))),
      editionQid(outsideIds.get(book.id)),
    ].join(','));
  }

  return lines.join('\n');
}

// --out-dir <dir>: write the files there instead of uploading (a dry run you can read).
const OUT_DIR = (() => { const i = process.argv.indexOf('--out-dir'); return i >= 0 ? process.argv[i + 1] : ''; })();

async function uploadToR2(csv, key, { contentType = 'text/csv; charset=utf-8', filename = 'sourcelibrary-catalog.csv' } = {}) {
  if (OUT_DIR) {
    const { writeFileSync } = await import('node:fs');
    const path = `${OUT_DIR}/${key.split('/').pop()}`;
    writeFileSync(path, csv);
    return path;
  }
  await r2.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: Buffer.from(csv, 'utf-8'),
    ContentType: contentType,
    ContentDisposition: `attachment; filename="${filename}"`,
    CacheControl: 'public, max-age=604800',
  }));
  return `${PUBLIC_URL}/${key}`;
}

async function main() {
  console.log('[catalog-csv] Fetching books from Supabase...');
  const books = await fetchAllBooks();
  console.log(`[catalog-csv] ${books.length} books fetched`);

  const outsideIds = await fetchOutsideIds();
  const withWd = books.filter((b) => editionQid(outsideIds.get(b.id))).length;
  console.log(`[catalog-csv] outside ids for ${outsideIds.size} live books in Mongo; ${withWd} rows carry a Wikidata edition id`);

  const csv = buildCsv(books, outsideIds);
  console.log(`[catalog-csv] CSV generated: ${csv.length} bytes, ${books.length} rows`);

  // Upload to stable path (always overwritten)
  const url = await uploadToR2(csv, 'exports/catalog.csv');
  console.log(`[catalog-csv] Uploaded to ${url}`);

  // Also upload a dated snapshot for historical record
  const date = new Date().toISOString().slice(0, 10);
  const snapshotUrl = await uploadToR2(csv, `exports/catalog-${date}.csv`);
  console.log(`[catalog-csv] Snapshot: ${snapshotUrl}`);

  const tsv = buildMixnmatch(books);
  const mnmUrl = await uploadToR2(tsv, 'exports/mixnmatch.tsv', { contentType: 'text/tab-separated-values; charset=utf-8', filename: 'sourcelibrary-mixnmatch.tsv' });
  console.log(`[catalog-csv] Mix'n'match file: ${mnmUrl} (${tsv.split('\n').length - 1} rows)`);

  console.log('[catalog-csv] Done');
}

main().catch(err => {
  console.error('[catalog-csv] Fatal:', err);
  process.exit(1);
});
