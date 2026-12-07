#!/usr/bin/env node
/**
 * Surname suite (#1755): a reader who types an author's surname should land on
 * a copy they can read. 200 authors with the most live books, each searched by
 * surname alone through `/api/search/unified` (the search page's "All" tab, at
 * the page's own `limit=5`), scored on three counts:
 *
 *   (a) the author has a book readable in English, and none of the author's
 *       readable books is a text-match row (a_links: nor the target of a row's
 *       "Translated edition" link);
 *   (b) a text-match row is not readable while a readable translated edition
 *       of the same work_id exists, and the row carries no link to it;
 *   (c) the author's own page is not among the author suggestions (the
 *       name-matched `/author/` links in `site`, or the "Which X?" chooser).
 *
 * "Readable" is the stored rung (`isReadableInEnglish`, translation-state.md),
 * never a ratio. The sibling eligible for (b) is the one
 * `pickTranslatedEdition` would link (src/lib/search/readable-edition.ts), read
 * from the same fields, so (b) counts exactly the rows the route could fix.
 *
 * PRIOR ART: scripts/eval/search-recall/run.mjs — scores recall against
 * expected.json for /api/search (and nav destinations for the unified route);
 * it has no notion of readability or of an author's own books.
 * scripts/eval/search-quality-eval.mjs — fixed pass/fail assertions, one query
 * per case, no corpus-drawn panel. scripts/audit/search-probe.mjs — latency.
 *
 *   # 1. the panel (Mongo, read-only) → surname-queries.json beside this file
 *   node --env-file=.env.production.local scripts/eval/search-recall/surname.mjs --build
 *   # 2a. production, paced at 1 request/s (the route allows 60/min)
 *   node --env-file=.env.production.local scripts/eval/search-recall/surname.mjs --fetch --out $JOB_SCRATCH/before-raw.json
 *   # 2b. or this checkout's route on production data (writes nothing):
 *   OUT=$JOB_SCRATCH/after-raw.json SUITE=nav QUERIES=surname-queries.json EXTRA='&limit=5' \
 *     node --env-file=.env.production.local node_modules/.bin/vitest run --config scripts/eval/search-recall/local/vitest.config.mts
 *   # 3. score saved responses
 *   node --env-file=.env.production.local scripts/eval/search-recall/surname.mjs --score $JOB_SCRATCH/before-raw.json [--md]
 *
 * Reads Mongo `books` and `authors`; writes nothing to any store.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';

const HERE = dirname(fileURLToPath(import.meta.url));
const PANEL = join(HERE, process.argv.includes('--panel') ? process.argv[process.argv.indexOf('--panel') + 1] : 'surname-queries.json');
const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const has = (name) => args.includes(name);

// Mirrors src/lib/page-counts.ts READABLE_RUNGS and isReadableInEnglish().
const READABLE_RUNGS = ['readable', 'complete'];
const isReadable = (b) => {
  const rung = b?.translation_state?.rung;
  if (!rung) return false;
  if (READABLE_RUNGS.includes(rung)) return true;
  return !!b?.translation_state?.english_original && (rung === 'transcribed' || rung === 'translating');
};
// Mirrors namesOneVolume() in readable-edition.ts: one volume of a set is never linked.
const VOLUME_MARKER = /\b(?:vol(?:ume|umen|\.)?|tom(?:e|us|o|i|\.)?|band|bd\.?|pars|part|t(?:h)?eil|deel)\s*\.?\s*(?:\d+|[ivxlc]+|one|two|three|four|five|six|first|second|third|fourth|prim[a-z]{1,3}|secund[a-z]{1,3}|terti[a-z]{1,3}|quart[a-z]{1,3}|quint[a-z]{1,3})\b/i;
const linkable = (b) => READABLE_RUNGS.includes(b?.translation_state?.rung)
  && b?.translation_state?.english_original !== true
  && !VOLUME_MARKER.test(b.title || '') && !VOLUME_MARKER.test(b.display_title || '');

/** The searches readers reported, kept in the regression set whatever the panel draws. */
const NAMED_CASES = [
  { id: 'leon-battista-alberti', query: 'alberti', author: 'Leon Battista Alberti', issue: 1755 },
];

const LIVE = { visible: true, pages_count: { $gt: 0 } };
// isArtworkRecord() (src/lib/artwork-record.ts) negated: an explicit non-artwork content_type, or no type at all.
const NOT_ARTWORK = { $or: [
  { content_type: { $nin: [null, '', 'artwork'] } },
  { content_type: { $in: [null, ''] }, resource_type: { $in: [null, ''] } },
] };
const TITLES = /^(emperor|king|pope|saint|st|queen|prince|duke|bishop)$/i;
const NON_NAMES = /^(anonymous|anon\.?|unknown|various|unbekannt|anonym|anonymus|n\/a|none)\b/i;

/** The surname a reader would type: before the comma, else the last word. Dates and brackets set aside. */
export function surnameOf(name) {
  const plain = String(name || '').replace(/\([^)]*\)|\[[^\]]*\]|<[^>]*>|&lt;.*?&gt;/g, ' ').replace(/\d{3,4}\??(?:-\d{0,4}\??)?/g, ' ');
  const head = plain.includes(',') ? plain.split(',')[0] : plain;
  const words = head.trim().split(/\s+/).filter(w => /\p{L}{2,}/u.test(w));
  if (words.length === 0) return null;
  return words[words.length - 1].replace(/[^\p{L}\p{M}'’-]/gu, '') || null;
}

async function withDb(fn) {
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  try { return await fn(client.db(process.env.MONGODB_DB || 'bookstore')); } finally { await client.close(); }
}

async function build() {
  await withDb(async (db) => {
    const top = await db.collection('books').aggregate([
      { $match: { ...LIVE, ...NOT_ARTWORK, author_id: { $type: 'string', $ne: '' } } },
      { $group: { _id: '$author_id', n: { $sum: 1 } } },
      { $sort: { n: -1, _id: 1 } },
      { $limit: 400 },
    ], { maxTimeMS: 120000 }).toArray();
    const docs = await db.collection('authors').find(
      { _id: { $in: top.map(t => t._id) } },
      { projection: { canonical_name: 1, is_person: 1, merged_into: 1, variants: 1 } },
    ).toArray();
    const byId = new Map(docs.map(d => [d._id, d]));
    const queries = [];
    for (const t of top) {
      const a = byId.get(t._id);
      if (!a || a.is_person === false || a.merged_into) continue;
      const surname = surnameOf(a.canonical_name);
      // Non-Latin script names: a "surname" split by spaces is not what a reader types.
      if (!surname || NON_NAMES.test(a.canonical_name) || !/^[\p{Script=Latin}\p{M}'’-]+$/u.test(surname)) continue;
      // A romanised Chinese/Japanese name puts the surname FIRST ("Zhu Xi"); a title is no surname.
      if ([a.canonical_name, ...(a.variants || [])].some(v => /\p{Script=Han}/u.test(String(v))) || TITLES.test(surname)) continue;
      queries.push({ id: t._id, query: surname, author: a.canonical_name, live_books: t.n });
      if (queries.length >= 200) break;
    }
    // Named cases from the issue, scored beside the panel and never counted in it.
    for (const extra of NAMED_CASES) queries.push({ ...extra, named_case: true });
    writeFileSync(PANEL, JSON.stringify({ built: new Date().toISOString().slice(0, 10), issue: 1755, queries }, null, 1) + '\n');
    console.log(`${queries.length} authors → ${PANEL}`);
  });
}

async function fetchAll() {
  const out = arg('--out');
  if (!out) throw new Error('--out <file>');
  const base = arg('--base-url') || 'https://sourcelibrary.org';
  const { queries } = JSON.parse(readFileSync(PANEL, 'utf8'));
  const headers = { 'User-Agent': 'Mozilla/5.0 (sl-surname-suite #1755)' };
  // The internal-traffic header goes to our own host only, never to an arbitrary --base-url.
  if (process.env.CRON_SECRET && new URL(base).hostname === 'sourcelibrary.org') headers['X-Warm-Ping'] = process.env.CRON_SECRET;
  const raw = {};
  for (const q of queries) {
    const started = Date.now();
    const res = await fetch(`${base}/api/search/unified?q=${encodeURIComponent(q.query)}&limit=5`, { headers });
    raw[q.id] = res.ok ? await res.json() : { error: res.status };
    process.stdout.write(res.ok ? '.' : `[${res.status}]`);
    const wait = 1000 - (Date.now() - started);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
  }
  writeFileSync(out, JSON.stringify(raw));
  console.log(`\n${Object.keys(raw).length} responses → ${out}`);
}

async function score(file) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  const { queries } = JSON.parse(readFileSync(PANEL, 'utf8'));
  await withDb(async (db) => {
    const authorIds = queries.map(q => q.id);
    const readableByAuthor = new Map();
    for await (const b of db.collection('books').find(
      { ...LIVE, author_id: { $in: authorIds } },
      { projection: { _id: 0, id: 1, author_id: 1, translation_state: 1 } },
    ).batchSize(1000)) {
      if (!isReadable(b)) continue;
      if (!readableByAuthor.has(b.author_id)) readableByAuthor.set(b.author_id, new Set());
      readableByAuthor.get(b.author_id).add(b.id);
    }
    const rowIds = new Set();
    for (const q of queries) for (const r of raw[q.id]?.books?.results || []) if (r.type === 'book') rowIds.add(r.book_id || r.id);
    const rowDocs = new Map();
    for await (const b of db.collection('books').find({ id: { $in: [...rowIds] } }, { projection: { _id: 0, id: 1, work_id: 1, title: 1, translation_state: 1 } }).batchSize(1000)) rowDocs.set(b.id, b);
    const workIds = [...new Set([...rowDocs.values()].map(b => b.work_id).filter(Boolean))];
    const linkableByWork = new Map();
    for await (const b of db.collection('books').find(
      { ...LIVE, work_id: { $in: workIds }, 'translation_state.rung': { $in: READABLE_RUNGS } },
      { projection: { _id: 0, id: 1, work_id: 1, title: 1, display_title: 1, translation_state: 1, content_type: 1, resource_type: 1 } },
    ).batchSize(1000)) {
      if (!linkable(b)) continue;
      if (!linkableByWork.has(b.work_id)) linkableByWork.set(b.work_id, []);
      linkableByWork.get(b.work_id).push(b);
    }

    const rows = [];
    for (const q of queries) {
      const body = raw[q.id];
      if (!body || body.error) { rows.push({ ...q, error: body?.error ?? 'missing' }); continue; }
      const results = (body.books?.results || []).filter(r => r.type === 'book');
      const ids = results.map(r => r.book_id || r.id);
      const linked = results.map(r => r.translated_edition?.book_id).filter(Boolean);
      const readable = readableByAuthor.get(q.id) || new Set();
      const a = readable.size > 0 && !ids.some(id => readable.has(id));
      const aLinks = a && !linked.some(id => readable.has(id));
      const b = results.filter(r => {
        const doc = rowDocs.get(r.book_id || r.id);
        if (!doc || isReadable(doc) || !doc.work_id) return false;
        const sibs = (linkableByWork.get(doc.work_id) || []).filter(s => s.id !== doc.id);
        return sibs.length > 0 && !r.translated_edition;
      }).map(r => (r.display_title || r.title || '').slice(0, 60));
      const slug = `/author/${encodeURIComponent(q.id)}`;
      const suggested = (body.site?.results || []).filter(r => r.page_type === 'author').map(r => r.url)
        .concat((body.people?.choices || []).map(c => c.href));
      const c = !suggested.some(u => u === slug || decodeURIComponent(u) === `/author/${q.id}`);
      rows.push({ ...q, readable_books: readable.size, a, a_links: aLinks, b, c, shown: results.map(r => `${(r.display_title || r.title || '').slice(0, 40)} — ${r.author}`) });
    }
    const named = rows.filter(r => r.named_case);
    const ok = rows.filter(r => !r.error && !r.named_case);
    const count = (k) => ok.filter(r => (k === 'b' ? r.b.length > 0 : r[k])).length;
    const summary = {
      file, authors: ok.length, errors: rows.filter(r => r.error).length,
      with_readable_book: ok.filter(r => r.readable_books > 0).length,
      a: count('a'), a_links: count('a_links'),
      b_searches: count('b'), b_rows: ok.reduce((s, r) => s + r.b.length, 0),
      c: count('c'),
    };
    const outFile = arg('--out') || file.replace(/\.json$/, '') + '.scored.json';
    writeFileSync(outFile, JSON.stringify({ summary, rows }, null, 1));
    console.log(JSON.stringify(summary, null, 1));
    for (const r of named) console.log(r.error ? `named case "${r.query}": error ${r.error}` : `named case "${r.query}" (${r.author}): a=${r.a} b=${r.b.length} c=${r.c}\n  ${(r.shown || []).join('\n  ')}`);
    if (has('--md')) {
      const ex = (pred, fmt) => ok.filter(pred).slice(0, 10).map(fmt).join('; ');
      console.log(`\n(a) examples: ${ex(r => r.a, r => `"${r.query}" (${r.author}, ${r.readable_books} readable)`)}`);
      console.log(`\n(b) examples: ${ex(r => r.b.length > 0, r => `"${r.query}" → ${r.b[0]}`)}`);
      console.log(`\n(c) examples: ${ex(r => r.c, r => `"${r.query}" (${r.author})`)}`);
    }
    console.log(`scored rows → ${outFile}`);
  });
}

if (has('--build')) await build();
else if (has('--fetch')) await fetchAll();
else if (arg('--score')) await score(arg('--score'));
else console.log('usage: --build | --fetch --out <file> | --score <raw.json> [--md]');
