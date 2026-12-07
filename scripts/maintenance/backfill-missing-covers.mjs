#!/usr/bin/env node
/**
 * PRIOR ART: smart-cover-selection.mjs — the same scorer and the same four-field write, but it skips any book whose
 * best page scores under 30, which is every Tibetan pecha and most Japanese books (no "title page" in the OCR), so it
 * cannot give a cover to a book that has none; and run by provider it re-picks covers on books that already have one.
 * This script touches ONLY books with no cover in any of the four fields. Earlier version (2026-09-22) wrote the legacy
 * `thumbnail` alone, the partial write cover-fields.ts exists to prevent.
 *
 * Give a live book a cover when it has page images and simply never had one set.
 *
 * Found by scripts/audit/book-completeness.mjs (2026-11-22): 264 live text books with no cover in any field. 111 of
 * them (ETCSL, ORAEC, Wikisource editions) hold no page image at all: they are transliterations, and no cover is
 * correct; manufacturing one would invent an artefact. The rest (BDRC Derge Kangyur/Tengyur volumes, NDL Japan) hold
 * images and render the typographic placeholder on every card.
 *
 * The pick: the cover scorer's best page among the first 20 when it scores >= 30 (a real title page or frontispiece);
 * otherwise the first non-junk page (selectFallbackCoverPage: no blank leaf, colour card, bookplate, binding, hand in
 * frame). An image our CSP will not load, or a `-marked` overlay image (boxes drawn on the scan), is never chosen.
 * Any page image beats a typographic placeholder; a better pick later overwrites it (thumbnail_source names this run).
 *
 *   node --env-file=.env.production.local scripts/maintenance/backfill-missing-covers.mjs              # dry run
 *   ... --commit [--log=FILE.jsonl]   # write; each write is guarded on the book STILL having no cover
 *   ... --book=<id>                   # one book
 *   ... --ids=FILE                    # only these book ids (one per line)
 *   ... --start-page=N                # never pick a page before N. The Library of Congress Derge Kangyur set (BDRC)
 *                                     #   has a labelled wrapper board as page 1 and the illuminated opening folio as
 *                                     #   page 2: 12/12 page 1s and 14/14 page 2s checked by eye, 2026-11-22.
 * Undo: every written book carries thumbnail_source 'backfill_coverless' and the log lists its id; the prior value
 * of every cover field was empty, so undo is an $unset of COVER_WRITE_FIELDS plus `field_provenance.thumbnail` for
 * those ids (buildCoverUpdate writes both). Run log of 2026-11-22: /root/jobs/book-completeness/covers-2026-11-22.jsonl on main.
 */
import fs from 'node:fs';
import { MongoClient } from 'mongodb';
import { scorePageForCover } from '../lib/cover-scoring.mjs';
import { buildCoverUpdate, resolvePageCoverUrl, isRenderableCoverUrl, selectFallbackCoverPage } from '../lib/cover-write.mjs';

const COMMIT = process.argv.includes('--commit');
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const BOOK = arg('book');
const LOG = arg('log');
const IDS = arg('ids') ? fs.readFileSync(arg('ids'), 'utf8').split('\n').map((s) => s.trim()).filter(Boolean) : null;
const START_PAGE = Math.max(1, Number(arg('start-page') || 1));
const SOURCE = 'backfill_coverless';
const SCAN_PAGES = 20;
const MIN_TITLE_SCORE = 30; // smart-cover-selection's bar for a real title page

const EMPTY = { $in: [null, ''] };
const NO_COVER = { image_display: EMPTY, thumbnail: EMPTY, thumbnail_blob: EMPTY, image_thumb: EMPTY };

const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 5 });
await client.connect();
const db = client.db('bookstore');
const log = LOG ? fs.createWriteStream(LOG, { flags: 'a' }) : null;

const books = await db.collection('books')
  .find(BOOK ? { id: BOOK, ...NO_COVER } : { ...(IDS ? { id: { $in: IDS } } : {}), visible: true, pages_count: { $gt: 0 }, content_type: { $ne: 'artwork' }, ...NO_COVER })
  .project({ _id: 0, id: 1, title: 1, author: 1, 'image_source.provider': 1 })
  .toArray();
console.log(`${COMMIT ? 'WRITING' : 'DRY RUN'}: ${books.length} live books with no cover in any field\n`);

const usableImage = (p) => {
  const url = resolvePageCoverUrl(p);
  return !!url && isRenderableCoverUrl(url) && !/-marked\.\w+$/.test(url);
};

let written = 0; let textOnly = 0; let unusable = 0; let raced = 0; const byMode = { title: 0, fallback: 0 };
for (const b of books) {
  const pages = await db.collection('pages')
    .find({ book_id: b.id, page_number: { $gte: START_PAGE, $lt: START_PAGE + SCAN_PAGES }, hidden: { $ne: true } }, {
      projection: {
        book_id: 1, page_number: 1, page_type: 1, photo: 1, photo_original: 1, archived_photo: 1, cropped_photo: 1,
        enhanced_photo: 1, split_from_spread: 1, crop: 1, image_thumb: 1, thumbnail_blob: 1, display_photo: 1, 'ocr.data': 1,
      },
    })
    .sort({ page_number: 1 })
    .toArray();
  const hasAnyImage = pages.some((p) => p.photo || p.archived_photo || p.display_photo || p.cropped_photo); // image-pick-ok: existence test, the pick is resolvePageCoverUrl
  if (!hasAnyImage) { textOnly++; continue; }

  const candidates = pages.filter(usableImage).map((p) => ({ ...p, ocr_head: String(p.ocr?.data ?? '').slice(0, 600) }));
  if (!candidates.length) { unusable++; console.log(`  no usable image  ${b.id}  ${String(b.title).slice(0, 60)}`); continue; }

  const scored = candidates
    .map((p) => ({ p, ...scorePageForCover(p, { bookTitle: b.title, bookAuthor: b.author }) }))
    .sort((x, y) => y.score - x.score);
  const mode = scored[0].score >= MIN_TITLE_SCORE ? 'title' : 'fallback';
  const page = mode === 'title' ? scored[0].p : selectFallbackCoverPage(candidates);
  const update = buildCoverUpdate(page, {
    source: SOURCE, method: 'backfill-missing-covers', actor: 'script', confidence: mode === 'title' ? 0.7 : 0.4,
    detail: mode === 'title' ? `${scored[0].reason} (score ${scored[0].score})` : 'first non-junk page; book had no cover',
  });
  if (!update) { unusable++; continue; }
  byMode[mode]++;
  console.log(`  ${String(b.image_source?.provider || '-').padEnd(12)} p${String(page.page_number).padEnd(3)} ${mode.padEnd(8)} ${String(b.title).slice(0, 48).padEnd(50)} ${update.image_display.slice(-40)}`);
  if (COMMIT) {
    const r = await db.collection('books').updateOne({ id: b.id, ...NO_COVER }, { $set: { ...update, updated_at: new Date() } });
    if (r.modifiedCount === 1) { written++; log?.write(`${JSON.stringify({ id: b.id, page: page.page_number, url: update.image_display, mode, at: new Date() })}\n`); } else raced++;
  }
}
console.log(`\n${COMMIT ? `written ${written}` : `would write ${byMode.title + byMode.fallback}`} (title page ${byMode.title}, first usable page ${byMode.fallback})`);
console.log(`${textOnly} hold no page image at all (text-only editions, correctly coverless) · ${unusable} have images but none usable${COMMIT ? ` · ${raced} gained a cover meanwhile, left alone` : ''}`);
if (!COMMIT) console.log('\nDRY RUN: pass --commit to write.');
log?.end();
await client.close();
