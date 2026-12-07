#!/usr/bin/env node
/**
 * Post one "picture of the day" from Source Library to the OnionPress (Tor) blog on this laptop.
 *
 * What a reader gets: one illustration from a public-domain book, the English translation of the page it sits
 * on (the book's own words, as the library serves them), the book's name and date, and a link to the page.
 *
 * Choice rules, each one a reason a post could mislead or leak:
 *   - the picture: gallery_images with gallery_quality >= 0.85 on a visible book;
 *   - the book: visible, pages_count > 0, a year it was printed of 1929 or earlier (public domain in the US);
 *   - the page: pageExposure() says its translation is `served` on sourcelibrary.org today (not withheld,
 *     not hidden), and the translation, stripped of the model's notes, has at least 60 words of text;
 *   - no book twice in POST_STATE (the last 365 posts).
 * The AI-written picture descriptions are NOT used: they are not the book's words and have been wrong.
 *
 * Usage (needs MONGODB_URI; read-only on Mongo; writes only to the local OnionPress WordPress):
 *   set -a; source .env.production.local; set +a; node scripts/onion/onion-daily-picture.mjs [--dry-run]
 * Scheduled on Derek's laptop by scripts/onion/run-daily-picture.sh from a launchd agent
 * (~/Library/LaunchAgents/org.sourcelibrary.onion-daily.plist, 09:00 local; a missed run fires on wake).
 * State (books already posted) lives in ~/.onion-daily/posted.json.
 *
 * PRIOR ART: src/app/api/feed/gallery/route.ts — the same gallery_images query for an Atom feed; it serves
 * the AI descriptions and is fetched over sourcelibrary.org, which Cloudflare challenges for scripts and Tor.
 * scripts/lib/review-vocabulary.mjs pageExposure() decides "served", getTranslationText() reads the words.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { withMongo } from '../lib/mongo.mjs';
import { getTranslationText } from '../lib/translation-text.mjs';
import { stripMarkupTags } from '../lib/strip-markup-tags.mjs';
import { pageExposure } from '../lib/review-vocabulary.mjs';

const DRY = process.argv.includes('--dry-run');
const HOME = os.homedir();
const STATE_DIR = path.join(HOME, '.onion-daily');
const POST_STATE = path.join(STATE_DIR, 'posted.json');
const env = { ...process.env,
  DOCKER_HOST: process.env.ONIONPRESS_DOCKER_HOST || `unix://${HOME}/.onionpress/colima/default/docker.sock`,
  DOCKER_CONFIG: process.env.ONIONPRESS_DOCKER_CONFIG || `${HOME}/.onionpress/docker-config`,
  PATH: `${process.env.PATH || ''}:/usr/local/bin:/opt/homebrew/bin` };
const C = 'onionpress-wordpress';
const BLOG = process.env.ONIONPRESS_BLOG_URL || 'http://localhost/sourcelibrary/';
const CATEGORY = 'Picture of the day';
const SITE = 'https://sourcelibrary.org';
const PICTURE_TYPES = ['woodcut', 'engraving', 'diagram', 'map', 'emblem', 'frontispiece', 'portrait'];

/**
 * A second, independent read of the same leaf: the page's OCR must itself describe a picture that is not decoration
 * and not small. Without it, a gallery row that points at the wrong leaf posts a page of text with an ornament
 * (seen 2026-11-20: Besson 1582, gallery row on p.106 describing the machine plate on a neighbouring leaf).
 */
function ocrSeesAPicture(page) {
  const tags = String(page?.ocr?.data || '').match(/<image-desc[^>]*>/g) || [];
  return tags.some((t) => /size="(medium|large|full)"/.test(t) && !/type="decorative"/.test(t) && !/significance="low"/.test(t));
}

const docker = (...a) => execFileSync('docker', a, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const wp = (...a) => docker('exec', C, 'wp', '--allow-root', `--url=${BLOG}`, ...a);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function shortTitle(book) {
  const t = String(book.english_title || book.title || '').replace(/\s+/g, ' ').trim();
  const cut = t.split(/\s[:;]\s|[:;]\s|\.\s/)[0];
  return cut.length > 90 ? cut.slice(0, 87).replace(/\s+\S*$/, '') + '…' : cut;
}

function bookYear(book) {
  const m = String(book.year ?? book.published ?? '').match(/\b(1[0-9]{3})\b/);
  return m ? Number(m[1]) : null;
}

/** The page's English as prose: notes and tags out, markdown emphasis out, whitespace folded. */
function pageProse(page) {
  return stripMarkupTags(getTranslationText(page))
    .replace(/[*_#>`]+/g, '')
    .replace(/\[\[[^\]]*\]\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** About 140 words, cut at a sentence end when there is one past 60 words. */
function excerpt(prose) {
  const words = prose.split(' ');
  if (words.length <= 160) return prose;
  const head = words.slice(0, 160).join(' ');
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('? '), head.lastIndexOf('! '));
  return end > 300 ? head.slice(0, end + 1) : head + ' …';
}

function readState() {
  try { return JSON.parse(fs.readFileSync(POST_STATE, 'utf8')); } catch { return { posts: [] }; }
}

async function pick(db, state) {
  const usedBooks = new Set(state.posts.slice(-365).map((p) => p.book_id));
  for (let round = 0; round < 5; round++) {
    const sample = await db.collection('gallery_images').aggregate([
      { $match: { gallery_quality: { $gte: 0.85 }, book_visible: true, extracted_url: { $type: 'string' }, type: { $in: PICTURE_TYPES } } },
      { $sample: { size: 40 } },
    ]).toArray();
    for (const img of sample) {
      if (usedBooks.has(img.book_id)) continue;
      const book = await db.collection('books').findOne({ id: img.book_id },
        { projection: { _id: 0, id: 1, title: 1, english_title: 1, author: 1, year: 1, published: 1, slug: 1, visible: 1, pages_count: 1 } });
      if (!book?.visible || !(book.pages_count > 0) || !book.slug) continue;
      const year = bookYear(book);
      if (!year || year > 1929) continue;
      const [exp] = await pageExposure(db, img.book_id, [img.page_number]);
      if (exp?.exposure !== 'served') continue;
      const page = await db.collection('pages').findOne({ id: img.page_id },
        { projection: { _id: 0, id: 1, page_number: 1, 'ocr.data': 1, translation: 1 } });
      if (!ocrSeesAPicture(page)) continue;
      const prose = page ? pageProse(page) : '';
      if (prose.split(' ').length < 60) continue;
      if ((prose.match(/[a-z][.?!](\s|$)/g) || []).length < 3) continue; // prose, not a table or a list of labels
      return { img, book, year, page, prose };
    }
  }
  return null;
}

async function main() {
  const state = readState();
  let chosen = null;
  await withMongo(async (db) => { chosen = await pick(db, state); });
  if (!chosen) { console.log('no candidate found in 200 sampled pictures; nothing posted'); process.exit(1); }
  const { img, book, year, page, prose } = chosen;
  const slug = `picture-${img.id}`.toLowerCase();
  const pageUrl = `${SITE}/book/${book.slug}/page/${page.id}`;
  const title = `${shortTitle(book)} (${year})`;
  const author = book.author ? String(book.author).replace(/,\s*(ca\.?\s*)?\d{3,4}.*$/, '').trim() : '';
  console.log(`chosen: ${title} — p.${page.page_number} — ${pageUrl}`);
  if (DRY) { console.log(excerpt(prose)); return; }

  if (wp('post', 'list', '--post_type=post', `--name=${slug}`, '--field=ID')) { console.log(`${slug} already posted`); return; }

  const res = await fetch(img.extracted_url);
  if (!res.ok) throw new Error(`image ${res.status} ${img.extracted_url}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onion-daily-'));
  const file = path.join(tmp, `${slug}.jpg`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  docker('exec', C, 'mkdir', '-p', '/tmp/onion-daily');
  docker('cp', file, `${C}:/tmp/onion-daily/${slug}.jpg`);
  const mediaId = wp('media', 'import', `/tmp/onion-daily/${slug}.jpg`, `--title=${title}`, '--porcelain');
  const src = new URL(wp('post', 'get', mediaId, '--field=guid')).pathname;

  const caption = `${author ? esc(author) + ', ' : ''}<em>${esc(shortTitle(book))}</em> (${year}), page ${page.page_number}.`;
  const html = [
    `<figure class="wp-block-image"><img src="${src}" alt="${esc(`Illustration from ${shortTitle(book)}, ${year}`)}"><figcaption>${caption}</figcaption></figure>`,
    `<p>The text on this page, in English:</p>`,
    `<blockquote class="wp-block-quote"><p>${esc(excerpt(prose))}</p></blockquote>`,
    `<p>Read the whole page, with the scan and the original text, on Source Library: <a href="${pageUrl}">${esc(pageUrl.replace('https://', ''))}</a>.</p>`,
    `<p><em>The English is Source Library's machine translation and may contain errors.</em></p>`,
  ].join('\n');
  const body = path.join(tmp, 'body.html');
  fs.writeFileSync(body, html);
  docker('cp', body, `${C}:/tmp/onion-daily/${slug}.html`);
  try { wp('term', 'create', 'category', CATEGORY); } catch { /* exists */ }
  const postId = wp('post', 'create', `/tmp/onion-daily/${slug}.html`, `--post_title=${title}`, `--post_name=${slug}`,
    '--post_status=publish', `--post_category=${CATEGORY}`, `--meta_input={"_thumbnail_id":"${mediaId}"}`, '--porcelain');
  docker('exec', C, 'rm', '-f', `/tmp/onion-daily/${slug}.jpg`, `/tmp/onion-daily/${slug}.html`);
  fs.rmSync(tmp, { recursive: true });

  fs.mkdirSync(STATE_DIR, { recursive: true });
  state.posts.push({ at: new Date().toISOString(), post_id: postId, book_id: book.id, page_id: page.id, image: img.id });
  fs.writeFileSync(POST_STATE, JSON.stringify(state, null, 1));
  console.log(`posted ${postId}: ${title}`);
}

main().catch((e) => { console.error(e.stderr?.toString?.() || e.message || e); process.exit(1); });
