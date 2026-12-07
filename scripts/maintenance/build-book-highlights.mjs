#!/usr/bin/env node
/**
 * build-book-highlights.mjs — the evidence that a page of a book is one readers look for or quote (#1187, #1158).
 *
 * PRIOR ART: scripts/maintenance/curate-collection-highlights.mjs — picks gallery images for a collection page,
 * not pages of a book, and by a model's rating, which #1158 rules out as evidence. scripts/maintenance/summary-quote-spread.mjs
 * — spreads quotes through a book summary, no evidence. src/lib/shortlink-visit-log.ts and src/lib/mcp-usage.ts write two of
 * the logs read here; neither keeps a per-page tally. Nothing stored "why this page" with a source and a date.
 *
 * WHAT IT WRITES. One collection, `book_highlights`, one document per (book_id, page_id), never a field on books or
 * pages (field-sprawl.md). Each document carries `evidence[]`, one entry per kind of evidence, each with its source
 * and the date it was measured, and `confirmed` when a person or a model has read the page image (Wikiquote matches
 * must carry it; src/lib/book-highlights.ts refuses them without it). The book front page reads this collection
 * (src/app/book/[id]/page.tsx → pickBookPassages): writing here CHANGES WHAT THE FRONT PAGE QUOTES FIRST, at the
 * page's next render (ISR), for every book written. It is not a notebook.
 *
 * THE EVIDENCE, strongest first (#1158):
 *   search_landing — a reader arrived on the page from a search engine (analytics_pageviews, last DAYS days).
 *       The page-view beacon keeps the search referrer across in-app page turns, so only the FIRST page of a
 *       visitor's day in a book counts as a landing; a visitor (IP /24, as stored) that "lands" in more than
 *       FLEET_BOOKS books from search is a fleet, not a reader, and is dropped; bot user agents are dropped, and so
 *       is desktop Linux (`X11; Linux`), the reader rule of scripts/analytics/snapshot-metrics.mjs: a fleet of desktop
 *       Chrome on Linux sent google.com as its referrer from 12 to 25 November 2026 (#1158 step 1).
 *       Kept when at least MIN_VISITORS visitors on at least MIN_DAYS days landed there (--min-visitors, --min-days).
 *       For #1158 the crawler list must keep every page readers reached from search in the last 90 days, so that
 *       run uses --min-visitors 1 --min-days 1.
 *   article — an article on the site quotes the page (<SourceQuote book=… page=…> in src/app/articles/**).
 *   shortlink — readers opened a /q/ citation link to the page (analytics_events shortlink_visit, human, at
 *       least MIN_SHORTLINK_VISITORS visitors, at least one from another site: a link someone shared).
 *   get_quote — assistants quoted the page through the MCP get_quote tool (mcp_tool_calls, ok, at least
 *       MIN_GETQUOTE_CALLERS distinct hashed callers).
 *   wikiquote — Wikiquote quotes the passage with a source, and the page prints it: read from a JSONL file of
 *       matches confirmed against the page image (--wikiquote <file>; the line format is in the file comment of
 *       src/lib/book-highlights.ts).
 *
 * Dry run by default; --apply writes. Re-running replaces the measured kinds and keeps wikiquote entries.
 *
 *   node --env-file=.env.production.local scripts/maintenance/build-book-highlights.mjs [--apply] [--days 90]
 *        [--min-visitors 2] [--min-days 2] [--wikiquote file.jsonl ...] [--out report.json]
 *
 * After an --apply, rebuild the crawler list the proxy, robots.txt, the sitemap and the page metadata read
 * (scripts/seo/build-highlight-page-list.mjs → src/generated/highlight-pages.json, #1158) and open a PR with it.
 * scripts/seo/flag-indexable-pages.mjs Arm 5 (run by .github/workflows/articles-cited-pages.yml) also opens
 * every evidenced page to signed-out readers: count the pages it would newly open before you --apply.
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const optAll = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));

export const COLLECTION = 'book_highlights';
const APPLY = flag('--apply');
const DAYS = Number(opt('--days', 90));
const MIN_VISITORS = Number(opt('--min-visitors', 2));
const MIN_DAYS = Number(opt('--min-days', 2));
const FLEET_BOOKS = 5;
const MIN_SHORTLINK_VISITORS = 3;
const MIN_GETQUOTE_CALLERS = 3;
const MEASURED_KINDS = ['search_landing', 'article', 'shortlink', 'get_quote'];

const SEARCH_REFERRER = /^(?:www\.)?(?:google\.[a-z.]+|(?:[a-z]{2}\.)?search\.yahoo\.com|(?:cn\.)?bing\.com|duckduckgo\.com|yandex\.[a-z]+|search\.brave\.com|qwant\.com|ecosia\.org|baidu\.com|com\.google\.android\.googlequicksearchbox|startpage\.com|search\.naver\.com|seznam\.cz)$/;
const BOT_UA = /bot|crawl|spider|headless|python|curl|wget|preview|scrap/i;
// Desktop Linux: not a reader landing (see the file comment). Android sends "Linux; Android", not "X11; Linux".
const DESKTOP_LINUX_UA = /X11; Linux/;
const OWN_HOST = /(^|\.)sourcelibrary\.org$|vercel\.app$|^localhost/;
const PAGE_PATH = /^\/(?:[a-z]{2}\/)?book\/([^/?#]+)\/page\/([^/?#]+)/;

const today = new Date().toISOString().slice(0, 10);

/** Search-engine landings on single pages: Map pageId → { slug, visitors, days, referrers }. */
async function searchLandings(db, since) {
  const refs = (await db.collection('analytics_pageviews').distinct('referrer', { timestamp: { $gte: since } }, { maxTimeMS: 300000 }))
    .filter((r) => typeof r === 'string' && SEARCH_REFERRER.test(r));
  const rows = await db.collection('analytics_pageviews').find(
    { timestamp: { $gte: since }, referrer: { $in: refs }, path: { $regex: '^/(?:[a-z]{2}/)?book/[^/]+/page/' } },
    { projection: { _id: 0, path: 1, referrer: 1, ip: 1, timestamp: 1, userAgent: 1 } },
  ).sort({ timestamp: 1 }).maxTimeMS(600000).toArray();
  const booksPerIp = new Map();
  for (const r of rows) {
    const m = r.path.match(PAGE_PATH);
    if (!m) continue;
    const s = booksPerIp.get(r.ip) || new Set();
    s.add(m[1]);
    booksPerIp.set(r.ip, s);
  }
  const seen = new Set();
  const out = new Map();
  for (const r of rows) {
    const m = r.path.match(PAGE_PATH);
    if (!m || BOT_UA.test(r.userAgent || '') || DESKTOP_LINUX_UA.test(r.userAgent || '')) continue;
    if ((booksPerIp.get(r.ip)?.size || 0) > FLEET_BOOKS) continue;
    const day = r.timestamp.toISOString().slice(0, 10);
    const visit = `${r.ip}|${day}|${m[1]}`;
    if (seen.has(visit)) continue; // a page turned to after the landing
    seen.add(visit);
    const e = out.get(m[2]) || { slug: m[1], ips: new Set(), days: new Set(), refs: new Set() };
    e.ips.add(r.ip); e.days.add(day); e.refs.add(r.referrer);
    out.set(m[2], e);
  }
  const kept = new Map();
  for (const [pageId, e] of out) {
    if (e.ips.size >= MIN_VISITORS && e.days.size >= MIN_DAYS) {
      kept.set(pageId, { slug: e.slug, visitors: e.ips.size, days: e.days.size, referrers: [...e.refs].sort() });
    }
  }
  return { kept, landingsSeen: out.size, rows: rows.length };
}

/** <SourceQuote book="…" page={N}> in the articles: [{ book, page, article }]. */
function articleQuotes(repoRoot) {
  const files = execSync('git ls-files "src/app/articles/**/*.tsx"', { cwd: repoRoot, encoding: 'utf8' }).split('\n').filter(Boolean);
  const out = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(repoRoot, f), 'utf8');
    const article = '/' + path.dirname(f).replace(/^src\/app\//, '').replace(/\/\([^)]*\)/g, '');
    // Most articles name the book once, in a constant: `const IAMB = 'slug'` or `const SLUG = { plato: 'slug' }`.
    const consts = new Map();
    for (const c of src.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*["'`]([^"'`\n]+)["'`]/g)) consts.set(c[1], c[2]);
    for (const c of src.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*\{([^}]*)\}/g)) {
      for (const kv of c[2].matchAll(/([\w$]+|["'][^"']+["'])\s*:\s*["'`]([^"'`\n]+)["'`]/g)) consts.set(`${c[1]}.${kv[1].replace(/["']/g, '')}`, kv[2]);
    }
    for (const m of src.matchAll(/<SourceQuote\b([\s\S]*?)>/g)) {
      const ref = m[1].match(/\bbook=\{\s*([\w$.]+)\s*\}/)?.[1];
      const book = m[1].match(/\bbook=(?:\{\s*)?["'`]([^"'`]+)["'`]/)?.[1] ?? (ref ? consts.get(ref) : undefined);
      const page = Number(m[1].match(/\bpage=\{\s*(\d+)\s*\}/)?.[1] ?? m[1].match(/\bpage=["'](\d+)["']/)?.[1]);
      if (book && Number.isInteger(page) && page > 0) out.push({ book, page, article });
    }
  }
  return out;
}

async function main() {
  const repoRoot = execSync('git rev-parse --show-toplevel', { encoding: 'utf8' }).trim();
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db('bookstore');
  const since = new Date(Date.now() - DAYS * 864e5);
  const window = `${since.toISOString().slice(0, 10)}..${today}`;

  // key `${book_id}|${page_number}` or page id → evidence entries
  const byPageId = new Map(); // pageId → [entry]
  const byBookPage = new Map(); // `${bookIdOrSlug}|${n}` → [entry]
  const push = (map, k, e) => { const l = map.get(k) || []; l.push(e); map.set(k, l); };

  const sl = await searchLandings(db, since);
  for (const [pageId, e] of sl.kept) {
    push(byPageId, pageId, {
      type: 'search_landing',
      source: `analytics_pageviews ${window}: first page of a visit, referrer ${e.referrers.join(', ')}; at least ${MIN_VISITORS} visitors on ${MIN_DAYS} days, no desktop Linux`,
      visitors: e.visitors, days: e.days, date: today,
    });
  }
  console.error(`search landings: ${sl.rows} rows, ${sl.landingsSeen} pages landed on, ${sl.kept.size} kept`);

  const aq = articleQuotes(repoRoot);
  for (const q of aq) push(byBookPage, `${q.book}|${q.page}`, { type: 'article', source: `https://sourcelibrary.org${q.article}`, date: today });
  console.error(`article quotes: ${aq.length}`);

  const sv = await db.collection('analytics_events').aggregate([
    { $match: { event: 'shortlink_visit', traffic_class: 'human', timestamp: { $gte: since } } },
    { $group: { _id: { b: '$book_id', p: '$page_number' }, ips: { $addToSet: '$ip' }, refs: { $addToSet: '$referrer' }, codes: { $addToSet: '$code' } } },
  ], { maxTimeMS: 600000, allowDiskUse: true }).toArray();
  let svKept = 0;
  for (const g of sv) {
    const external = (g.refs || []).filter((r) => r && r !== 'direct' && !OWN_HOST.test(r));
    if (!g._id.b || !Number.isInteger(g._id.p) || g.ips.length < MIN_SHORTLINK_VISITORS || external.length === 0) continue;
    svKept++;
    push(byBookPage, `${g._id.b}|${g._id.p}`, {
      type: 'shortlink',
      source: `https://sourcelibrary.org/q/${g.codes[0]} (analytics_events ${window}; shared from ${external.slice(0, 5).join(', ')})`,
      visitors: g.ips.length, date: today,
    });
  }
  console.error(`shortlinks: ${sv.length} groups, ${svKept} kept`);

  const gq = await db.collection('mcp_tool_calls').aggregate([
    { $match: { tool: 'get_quote', ok: true, ts: { $gte: since } } },
    { $group: { _id: { b: '$args.book_id', p: '$args.page' }, callers: { $addToSet: '$ip_hash' }, n: { $sum: 1 } } },
  ], { maxTimeMS: 300000, allowDiskUse: true }).toArray();
  let gqKept = 0;
  for (const g of gq) {
    if (typeof g._id.b !== 'string' || !Number.isInteger(g._id.p) || g.callers.length < MIN_GETQUOTE_CALLERS) continue;
    gqKept++;
    push(byBookPage, `${g._id.b}|${g._id.p}`, {
      type: 'get_quote', source: `mcp_tool_calls ${window}: get_quote(book_id=${g._id.b}, page=${g._id.p})`,
      visitors: g.callers.length, calls: g.n, date: today,
    });
  }
  console.error(`get_quote: ${gq.length} groups, ${gqKept} kept`);

  const wiki = [];
  for (const file of optAll('--wikiquote')) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const w = JSON.parse(line);
      if (w.none || !w.book_id || !Number.isInteger(w.page) || w.confirmed !== 'by eye' || !w.confirmed_by) continue;
      wiki.push(w);
      push(byBookPage, `${w.book_id}|${w.page}`, {
        type: 'wikiquote', source: w.wikiquote_url, quote: String(w.wikiquote_text || '').slice(0, 400),
        quote_source: w.wikiquote_source || null, our_text: String(w.our_text || '').slice(0, 400),
        date: w.date || today, confirmed: { by: w.confirmed_by, at: w.date || today, method: 'by eye', seen: w.original_seen || null },
      });
    }
  }
  console.error(`wikiquote matches confirmed by eye: ${wiki.length}`);

  // Resolve everything to (book id, page id, page number). A book is named by id or slug.
  const bookKeys = new Set([...byBookPage.keys()].map((k) => k.split('|')[0]));
  const slugsFromLandings = new Set([...sl.kept.values()].map((e) => e.slug));
  const books = await db.collection('books').find(
    { $or: [{ id: { $in: [...bookKeys] } }, { slug: { $in: [...bookKeys, ...slugsFromLandings] } }] },
    { projection: { _id: 0, id: 1, slug: 1, pages_count: 1, visible: 1 } },
  ).toArray();
  const bookBy = new Map();
  for (const b of books) { bookBy.set(b.id, b); if (b.slug) bookBy.set(b.slug, b); }

  const docs = new Map(); // `${book_id}|${page_id}` → doc
  const addDoc = (book, page, entries) => {
    const k = `${book.id}|${page.id}`;
    const d = docs.get(k) || { book_id: book.id, page_id: page.id, page_number: page.page_number, evidence: [] };
    d.evidence.push(...entries);
    docs.set(k, d);
  };
  const unresolved = [];
  const landingPages = await db.collection('pages').find(
    { id: { $in: [...byPageId.keys()] } }, { projection: { _id: 0, id: 1, book_id: 1, page_number: 1 } },
  ).toArray();
  const missingBooks = [...new Set(landingPages.map((p) => p.book_id).filter((id) => !bookBy.has(id)))];
  if (missingBooks.length) {
    for (const b of await db.collection('books').find({ id: { $in: missingBooks } }, { projection: { _id: 0, id: 1, slug: 1, pages_count: 1, visible: 1 } }).toArray()) bookBy.set(b.id, b);
  }
  for (const p of landingPages) {
    const book = bookBy.get(p.book_id);
    if (book) addDoc(book, p, byPageId.get(p.id)); else unresolved.push({ page_id: p.id, why: 'book not found' });
  }
  for (const id of byPageId.keys()) if (!landingPages.some((p) => p.id === id)) unresolved.push({ page_id: id, why: 'page not found' });
  for (const [k, entries] of byBookPage) {
    const [ref, n] = k.split('|');
    const book = bookBy.get(ref);
    if (!book) { unresolved.push({ ref: k, why: 'book not found', types: entries.map((e) => e.type) }); continue; }
    const page = await db.collection('pages').findOne({ book_id: book.id, page_number: Number(n) }, { projection: { _id: 0, id: 1, page_number: 1 } });
    if (!page) { unresolved.push({ ref: k, why: 'page not found', types: entries.map((e) => e.type) }); continue; }
    addDoc(book, page, entries);
  }

  const list = [...docs.values()];
  const counts = {};
  for (const d of list) for (const e of d.evidence) counts[e.type] = (counts[e.type] || 0) + 1;
  const summary = { window, pages: list.length, books: new Set(list.map((d) => d.book_id)).size, evidence: counts, unresolved: unresolved.length };
  console.log(JSON.stringify(summary));
  const out = opt('--out');
  if (out) fs.writeFileSync(out, JSON.stringify({ summary, docs: list, unresolved }, null, 1));

  if (APPLY) {
    const col = db.collection(COLLECTION);
    await col.createIndex({ book_id: 1, page_id: 1 }, { unique: true });
    // A measured kind is replaced on each run: a page readers stopped arriving at loses that evidence.
    await col.updateMany({}, { $pull: { evidence: { type: { $in: MEASURED_KINDS } } } });
    let written = 0;
    for (const d of list) {
      const fresh = d.evidence;
      const keepWiki = fresh.some((e) => e.type === 'wikiquote');
      await col.updateOne(
        { book_id: d.book_id, page_id: d.page_id },
        {
          ...(keepWiki ? { $pull: { evidence: { type: 'wikiquote' } } } : {}),
          $setOnInsert: { created_at: new Date() },
          $set: { page_number: d.page_number, updated_at: new Date(), updated_by: 'scripts/maintenance/build-book-highlights.mjs' },
        },
        { upsert: true },
      );
      await col.updateOne({ book_id: d.book_id, page_id: d.page_id }, { $push: { evidence: { $each: fresh } } });
      written++;
    }
    const emptied = await col.deleteMany({ evidence: { $size: 0 } });
    console.log(`wrote ${written} pages to ${COLLECTION}; removed ${emptied.deletedCount} with no evidence left`);
  } else {
    console.log('dry run: nothing written (--apply to write)');
  }
  await client.close();
}

main().catch((err) => { console.error(err); process.exit(1); });
