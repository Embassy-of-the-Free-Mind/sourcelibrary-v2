#!/usr/bin/env node
/**
 * How often does a search end in opening a book a reader cannot read in English? Read-only.
 * One command for the re-read #1777 asks for, a week after the search rows started saying what
 * a reader will get; the baseline it reproduces is the #1755 table (2026-11-24 13:07 to
 * 2026-12-03 19:58 UTC: 105 of 665 clicks, All tab 87 of 480, Books tab 18 of 185, 144 of 1,264
 * searching visits).
 *
 * Two instruments, which should agree:
 *   A. The click beacon on the search page (`analytics_events` event `search_result_click`): each
 *      click is joined to the clicked book by slug, then id, then _id. "Not readable in English"
 *      is the stored rung (`isReadableInEnglish`, never recomputed); picture records (`no_pages`)
 *      and unstamped books are left out of the share and counted by state. Per click it also
 *      reads what the reader did in the next 30 minutes (pages read in that book, another result
 *      picked). Split by tab (`view`: all, books) and by link (book or page).
 *   B. `book_read` rows within 30 minutes of a "searching visit"'s first search: visits with a
 *      human `search_query` row (sources global and unified) and any stored pageview. The search log alone
 *      cannot be the denominator: most of its human rows come from visits that never rendered a
 *      page (#1755). This join also covers the homepage dropdown, which has no click beacon.
 *   C. The corpus: live books (visible, pages > 0) readable in English, for context.
 *
 * Caveats: the translation state is TODAY's, not the state at the click, so a book translated
 * inside the window counts as readable. Click rows carry a traffic class and a visit key only
 * from 2026-11-24 13:07 UTC (CLICK_KEYS_FROM); a window that starts earlier undercounts visits.
 *
 * PRIOR ART: scripts/audit/in-book-search-outcomes.mjs — the nearest; it reads `search_query`
 * rows from the box INSIDE a book and whether they listed pages, not which book a site search
 * opened. scripts/lib/reader-state.mjs and scripts/lib/page-counts.mjs give the per-book state
 * this uses; they count the corpus, not clicks. This file is the scratch script behind the #1755
 * comment, cleaned (it imported from a laptop path and wrote to a fixed scratch directory).
 *
 *   node --env-file=.env.production.local scripts/audit/search-open-outcomes.mjs
 *     [--days 7]                        window ending now (default 7)
 *     [--since <ISO>] [--until <ISO>]   an exact window instead
 *     [--json]                          one JSON object instead of the text report
 *     [--clicks <file>]                 also write one row per click (JSON) to this file
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ObjectId } from 'mongodb';
import { getScriptClient } from '../lib/mongo.mjs';
import { isReadableInEnglish } from '../lib/page-counts.mjs';

/** The first click row with a traffic class and a visit key. */
export const CLICK_KEYS_FROM = new Date('2026-11-24T13:07:00Z');
const MIN = 60_000;
const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-');
const frac = (a, b) => ({ n: a, of: b, pct: b ? +((100 * a) / b).toFixed(1) : null });
const isHex24 = (s) => /^[0-9a-f]{24}$/.test(s);

/** true / false from the stored rung; null when unstamped or a picture record (`no_pages`). */
export function readable(book) {
  const rung = book?.translation_state?.rung;
  if (!rung || rung === 'no_pages') return null;
  return isReadableInEnglish(book.translation_state);
}

/** The state a click is tallied under. */
export function bucket(book) {
  if (!book) return 'unresolved';
  const ts = book.translation_state;
  const rung = ts?.rung;
  if (!rung) return 'unstamped';
  if (rung === 'no_pages') return 'no_pages';
  if (readable(book)) return ts.english_original && rung !== 'readable' && rung !== 'complete' ? 'readable:english_original' : `readable:${rung}`;
  return `not:${rung}`;
}

const BOOK_PROJ = { id: 1, slug: 1, title: 1, language: 1, work_id: 1, 'translation_state.rung': 1, 'translation_state.english_original': 1 };
const tally = (list, f) => Object.entries(Object.groupBy(list, f)).map(([k, v]) => [k, v.length]).sort((a, b) => b[1] - a[1]);
const groupPush = (map, key, value) => { if (!map.has(key)) map.set(key, []); map.get(key).push(value); };

export async function measure(db, { since, until }) {
  const ev = db.collection('analytics_events');
  const pv = db.collection('analytics_pageviews');
  const books = db.collection('books');
  const T = { $gte: since, $lt: until };
  const days = (until - since) / 864e5;

  // ---------- A. the click beacon on /search ----------
  const clicks = await ev.find({ event: 'search_result_click', timestamp: T })
    .project({ query: 1, slug: 1, rank: 1, view: 1, page_number: 1, visit_key: 1, traffic_class: 1, timestamp: 1 })
    .sort({ timestamp: 1 }).toArray();
  const slugs = [...new Set(clicks.map((c) => c.slug).filter(Boolean))];
  const bySlug = new Map();
  for (const b of await books.find({ slug: { $in: slugs } }).project(BOOK_PROJ).toArray()) bySlug.set(b.slug.toLowerCase(), b);
  const rest = slugs.filter((s) => !bySlug.has(s));
  for (const b of await books.find({ id: { $in: rest } }).project(BOOK_PROJ).toArray()) bySlug.set(String(b.id).toLowerCase(), b);
  const rest2 = rest.filter((s) => !bySlug.has(s) && isHex24(s));
  for (const b of await books.find({ _id: { $in: rest2.map((s) => new ObjectId(s)) } }).project(BOOK_PROJ).toArray()) bySlug.set(String(b._id), b);
  const unresolved = slugs.filter((s) => !bySlug.has(s));

  // A live readable edition of the same work as an unreadable clicked book.
  const workIds = [...new Set(clicks.map((c) => bySlug.get(c.slug)).filter((b) => b && readable(b) === false && b.work_id).map((b) => b.work_id))];
  const sibs = await books.find({ work_id: { $in: workIds }, visible: true, pages_count: { $gt: 0 } })
    .project({ id: 1, slug: 1, work_id: 1, 'translation_state.rung': 1, 'translation_state.english_original': 1 }).toArray();
  const readableSib = new Map();
  for (const s of sibs) if (readable(s)) groupPush(readableSib, s.work_id, s.slug || s.id);

  // What the reader did next: pages read in the clicked book.
  const clickedIds = [...new Set([...bySlug.values()].flatMap((b) => [String(b.id), String(b._id)]))];
  const reads = await ev.find({ event: { $in: ['page_read', 'book_read'] }, book_id: { $in: clickedIds }, timestamp: T })
    .project({ event: 1, book_id: 1, page_id: 1, visit_key: 1, timestamp: 1 }).toArray();
  const readsByKey = new Map();
  for (const r of reads) groupPush(readsByKey, `${r.visit_key}|${r.book_id}`, r);
  const clicksByVisit = new Map();
  for (const c of clicks) groupPush(clicksByVisit, c.visit_key, c);

  const rows = clicks.map((c) => {
    const b = bySlug.get(c.slug);
    const t = +c.timestamp;
    const mine = b
      ? [...(readsByKey.get(`${c.visit_key}|${b.id}`) || []), ...(readsByKey.get(`${c.visit_key}|${b._id}`) || [])]
        .filter((r) => +r.timestamp >= t - 5000 && +r.timestamp <= t + 30 * MIN)
      : [];
    const later = (clicksByVisit.get(c.visit_key) || []).filter((o) => +o.timestamp > t && +o.timestamp <= t + 30 * MIN && o.slug !== c.slug);
    return {
      ts: c.timestamp.toISOString(), visit: c.visit_key, cls: c.traffic_class, view: c.view, rank: c.rank ?? null,
      page_link: c.page_number != null, query: c.query, slug: c.slug, title: b?.title?.slice(0, 70), language: b?.language,
      bucket: bucket(b), english_original: !!b?.translation_state?.english_original,
      readable: b ? readable(b) : null, work_id: b?.work_id || null,
      readable_sibling: b && readable(b) === false && b.work_id ? (readableSib.get(b.work_id) || []).filter((s) => s !== b.slug) : [],
      pages_read_30m: new Set(mine.filter((r) => r.event === 'page_read').map((r) => String(r.page_id))).size,
      book_read_seen: mine.some((r) => r.event === 'book_read' && +r.timestamp <= t + 2 * MIN),
      picked_another_30m: later.length > 0,
    };
  });

  const known = rows.filter((r) => r.readable === true || r.readable === false);
  const not = known.filter((r) => r.readable === false);
  const visitsKnown = new Set(known.map((r) => r.visit));
  const visitsNot = new Set(not.map((r) => r.visit));
  const onlyNot = [...visitsKnown].filter((v) => known.filter((r) => r.visit === v).every((r) => r.readable === false));
  const next = (list) => {
    const n = list.length; const g = (f) => list.filter(f).length;
    return {
      n,
      pages_0: frac(g((r) => r.pages_read_30m === 0), n), pages_1: frac(g((r) => r.pages_read_30m === 1), n),
      pages_2_4: frac(g((r) => r.pages_read_30m >= 2 && r.pages_read_30m <= 4), n), pages_5_plus: frac(g((r) => r.pages_read_30m >= 5), n),
      picked_another: frac(g((r) => r.picked_another_30m), n),
    };
  };
  const bookLinks = rows.filter((r) => !r.page_link && r.bucket !== 'unresolved');
  const firstClicks = [...clicksByVisit.values()]
    .map((l) => rows.find((r) => r.visit === l[0].visit_key && r.ts === l[0].timestamp.toISOString()))
    .filter((r) => r && (r.readable === true || r.readable === false));
  const top3 = known.filter((r) => r.rank && r.rank <= 3);

  const clicksReport = {
    clicks: rows.length,
    by_traffic_class: Object.fromEntries(tally(rows, (r) => r.cls)),
    visits: clicksByVisit.size, books: slugs.length, unresolved_slugs: unresolved,
    by_state: Object.fromEntries(tally(rows, (r) => r.bucket)),
    not_readable: frac(not.length, known.length),
    visits_any_not_readable: frac(visitsNot.size, visitsKnown.size),
    visits_only_not_readable: frac(onlyNot.length, visitsKnown.size),
    by_tab: Object.fromEntries(['all', 'books'].map((v) => { const k = known.filter((r) => r.view === v); return [v, frac(k.filter((r) => !r.readable).length, k.length)]; })),
    by_link: Object.fromEntries([['book', false], ['page', true]].map(([name, pl]) => { const k = known.filter((r) => r.page_link === pl); return [name, frac(k.filter((r) => !r.readable).length, k.length)]; })),
    readable_sibling: { clicks: not.filter((r) => r.readable_sibling.length).length, of: not.length, with_work_id: not.filter((r) => r.work_id).length },
    readable_sibling_examples: not.filter((r) => r.readable_sibling.length).slice(0, 15).map((r) => ({ ts: r.ts, query: r.query, slug: r.slug, bucket: r.bucket, readable: r.readable_sibling.slice(0, 2) })),
    book_read_within_2m: frac(rows.filter((r) => r.book_read_seen).length, rows.filter((r) => r.bucket !== 'unresolved').length),
    book_links_with_book_read_2m: frac(bookLinks.filter((r) => r.book_read_seen).length, bookLinks.length),
    next_30m: { readable: next(known.filter((r) => r.readable)), not_readable: next(not) },
    not_readable_by_language: Object.fromEntries(tally(not, (r) => r.language || '?').slice(0, 10)),
    not_readable_by_state: Object.fromEntries(tally(not, (r) => `${r.bucket}${r.english_original ? ' (English original)' : ''}`)),
    first_click_not_readable: frac(firstClicks.filter((r) => !r.readable).length, firstClicks.length),
    rank_1_3_not_readable: frac(top3.filter((r) => !r.readable).length, top3.length),
    no_rank_recorded: known.filter((r) => !r.rank).length,
    per_day: { clicks: +(not.length / days).toFixed(1), visits: +(visitsNot.size / days).toFixed(1) },
  };

  // ---------- B. visits that searched, then book_read ----------
  const sq = await ev.find({ event: 'search_query', timestamp: T, 'filters.source': { $in: ['global', 'unified'] }, traffic_class: 'human', visit_key: { $type: 'string' } })
    .project({ visit_key: 1, timestamp: 1, 'filters.source': 1 }).toArray();
  const firstSearch = new Map(); const nSearch = new Map();
  for (const s of sq) {
    const t = +s.timestamp;
    if (!firstSearch.has(s.visit_key) || t < firstSearch.get(s.visit_key)) firstSearch.set(s.visit_key, t);
    nSearch.set(s.visit_key, (nSearch.get(s.visit_key) || 0) + 1);
  }
  const spv = await pv.find({ path: { $in: ['/search', '/es/search'] }, timestamp: T }).project({ visit_key: 1 }).toArray();
  const searchPageVisits = new Set(spv.map((p) => p.visit_key).filter(Boolean));
  // A searching visit is one that rendered any page: most human search rows come from visits
  // with no stored pageview at all (#1755), which no reader saw.
  const pageVisits = new Set(await pv.distinct('visit_key', { timestamp: T, visit_key: { $type: 'string' } }, { maxTimeMS: 120000 }));
  const confirmed = [...firstSearch.keys()].filter((k) => pageVisits.has(k));
  const confSet = new Set(confirmed);
  const clickVisits = new Set(rows.map((r) => r.visit));

  const br = await ev.find({ event: 'book_read', timestamp: T, traffic_class: 'human', visit_key: { $type: 'string' } })
    .project({ visit_key: 1, book_id: 1, timestamp: 1 }).toArray();
  const allIds = [...new Set(br.map((r) => String(r.book_id)))];
  const byId = new Map();
  for (let i = 0; i < allIds.length; i += 2000) {
    const chunk = allIds.slice(i, i + 2000);
    const or = [{ id: { $in: chunk } }, { _id: { $in: chunk.filter(isHex24).map((s) => new ObjectId(s)) } }];
    for (const b of await books.find({ $or: or }).project({ id: 1, 'translation_state.rung': 1, 'translation_state.english_original': 1 }).toArray()) {
      byId.set(String(b.id), b); byId.set(String(b._id), b);
    }
  }
  const opens = (list) => {
    const k = list.map((r) => readable(byId.get(String(r.book_id)))).filter((x) => x === true || x === false);
    return { ...frac(k.filter((x) => x === false).length, k.length), no_stamped_book: list.length - k.length };
  };
  const after = br.filter((r) => confSet.has(r.visit_key) && +r.timestamp >= firstSearch.get(r.visit_key));
  const after30 = after.filter((r) => +r.timestamp <= firstSearch.get(r.visit_key) + 30 * MIN);
  const av = new Set(after30.map((r) => r.visit_key));
  const avNot = new Set(after30.filter((r) => readable(byId.get(String(r.book_id))) === false).map((r) => r.visit_key));
  const rowsBySource = {};
  for (const s of sq) { const k = `${s.filters?.source}/${confSet.has(s.visit_key) ? 'page_seen' : 'no_page'}`; rowsBySource[k] = (rowsBySource[k] || 0) + 1; }

  const visitsReport = {
    search_rows: sq.length, search_row_visits: firstSearch.size,
    search_pageviews: spv.length, search_page_visits: searchPageVisits.size,
    searching_visits: confirmed.length,
    searching_visits_on_search_page: confirmed.filter((k) => searchPageVisits.has(k)).length,
    visits_with_one_search_row: [...nSearch.values()].filter((n) => n === 1).length,
    search_rows_from_visits_without_page: sq.filter((s) => !confSet.has(s.visit_key)).length,
    search_rows_by_source: rowsBySource,
    searching_visits_that_clicked: confirmed.filter((k) => clickVisits.has(k)).length,
    clicking_visits_not_searching: [...clickVisits].filter((k) => !confSet.has(k)).length,
    searching_visits_clicked_not_readable: frac(confirmed.filter((k) => visitsNot.has(k)).length, confirmed.length),
    book_opens_all_human: { rows: br.length, ...opens(br) },
    book_opens_after_first_search: opens(after),
    book_opens_within_30m_of_first_search: opens(after30),
    book_opens_never_searched: opens(br.filter((r) => !firstSearch.has(r.visit_key))),
    searching_visits_opened_any: av.size,
    searching_visits_opened_not_readable: { n: avNot.size, of_searching: frac(avNot.size, confirmed.length), of_opening: frac(avNot.size, av.size) },
  };

  // ---------- C. the corpus ----------
  const live = await books.aggregate([
    { $match: { visible: true, pages_count: { $gt: 0 } } },
    { $group: { _id: { r: '$translation_state.rung', e: '$translation_state.english_original' }, n: { $sum: 1 } } },
  ], { maxTimeMS: 120000 }).toArray();
  let L = 0, R = 0, A = 0;
  for (const g of live) {
    if (g._id.r === 'no_pages') { A += g.n; continue; }
    L += g.n;
    if (readable({ translation_state: { rung: g._id.r, english_original: g._id.e } })) R += g.n;
  }

  return {
    since: since.toISOString(), until: until.toISOString(), days: +days.toFixed(1),
    starts_before_click_keys: since < CLICK_KEYS_FROM,
    clicks: clicksReport, visits: visitsReport,
    corpus: { live_books: L, readable_in_english: frac(R, L), not_readable: frac(L - R, L), no_pages: A },
    _rows: rows,
  };
}

const f = (x) => `${x.n} of ${x.of} = ${pct(x.n, x.of)}`;

function printReport(r) {
  const c = r.clicks, v = r.visits;
  console.log(`Search opens, ${r.since.slice(0, 16)}Z to ${r.until.slice(0, 16)}Z (${r.days} days)`);
  if (r.starts_before_click_keys) console.log(`Note: click rows carry a visit key only from ${CLICK_KEYS_FROM.toISOString().slice(0, 16)}Z; this window starts earlier, so visit counts are short.`);
  console.log(`\nA. Clicks on a book from the search page: ${c.clicks}; by traffic class ${JSON.stringify(c.by_traffic_class)}`);
  console.log(`   visits ${c.visits}; books ${c.books}; slugs that match no book ${c.unresolved_slugs.length} ${JSON.stringify(c.unresolved_slugs.slice(0, 8))}`);
  console.log('   by state of the clicked book:');
  for (const [k, n] of Object.entries(c.by_state)) console.log(`     ${k.padEnd(28)} ${String(n).padStart(4)}  ${pct(n, c.clicks)}`);
  console.log(`   NOT readable in English: ${f(c.not_readable)} clicks on a stamped book`);
  console.log(`   clicking visits that opened at least one: ${f(c.visits_any_not_readable)}; that opened only such books: ${f(c.visits_only_not_readable)}`);
  for (const [tab, x] of Object.entries(c.by_tab)) console.log(`   tab ${tab}: ${f(x)}`);
  for (const [link, x] of Object.entries(c.by_link)) console.log(`   link to a ${link}: ${f(x)}`);
  console.log(`   unreadable clicks where we hold a readable edition of the same work: ${c.readable_sibling.clicks} of ${c.readable_sibling.of} (${c.readable_sibling.with_work_id} carry a work_id)`);
  for (const e of c.readable_sibling_examples) console.log(`     ${e.ts.slice(5, 16)} "${e.query}" -> ${e.slug} [${e.bucket}] ; readable: ${e.readable.join(', ')}`);
  console.log(`   instrument: clicks followed by a book_read row for that book within 2 min: ${f(c.book_read_within_2m)}; book links only: ${f(c.book_links_with_book_read_2m)}`);
  console.log('   in the 30 min after the click:');
  for (const [name, x] of Object.entries(c.next_30m)) {
    console.log(`     ${name.padEnd(13)} n=${x.n}  0 pages ${pct(x.pages_0.n, x.n)} | 1 ${pct(x.pages_1.n, x.n)} | 2-4 ${pct(x.pages_2_4.n, x.n)} | 5+ ${pct(x.pages_5_plus.n, x.n)} | picked another result ${pct(x.picked_another.n, x.n)}`);
  }
  console.log(`   unreadable clicks by language: ${JSON.stringify(c.not_readable_by_language)}`);
  console.log(`   unreadable clicks by state: ${JSON.stringify(c.not_readable_by_state)}`);
  console.log(`   first click of each visit unreadable: ${f(c.first_click_not_readable)}; rank 1-3: ${f(c.rank_1_3_not_readable)}; no rank recorded: ${c.no_rank_recorded}`);
  console.log(`   per day: ${c.per_day.clicks} unreadable clicks, ${c.per_day.visits} visits`);

  console.log(`\nB. Human search rows (global + unified, with a visit key): ${v.search_rows} from ${v.search_row_visits} visits; ${v.visits_with_one_search_row} visits made exactly one`);
  console.log(`   searching visits (a search row and any stored pageview): ${v.searching_visits}; of them on /search itself: ${v.searching_visits_on_search_page} (/search pageviews ${v.search_pageviews} from ${v.search_page_visits} visits)`);
  console.log(`   search rows from visits with no stored pageview: ${v.search_rows_from_visits_without_page}; by source ${JSON.stringify(v.search_rows_by_source)}`);
  console.log(`   searching visits that clicked a result: ${v.searching_visits_that_clicked}; clicking visits not among them: ${v.clicking_visits_not_searching}`);
  console.log(`   searching visits that clicked an unreadable book: ${f(v.searching_visits_clicked_not_readable)}`);
  const o = (x) => `${f(x)} (no stamped book for ${x.no_stamped_book})`;
  console.log(`   book opens by all human visits: ${v.book_opens_all_human.rows}; unreadable ${o(v.book_opens_all_human)}`);
  console.log(`   book opens by searching visits after their first search: unreadable ${o(v.book_opens_after_first_search)}`);
  console.log(`   ... within 30 min of the first search: unreadable ${o(v.book_opens_within_30m_of_first_search)}`);
  console.log(`   book opens by visits that never searched: unreadable ${o(v.book_opens_never_searched)}`);
  const s = v.searching_visits_opened_not_readable;
  console.log(`   searching visits that opened a book within 30 min of searching: ${v.searching_visits_opened_any}; an unreadable one: ${s.n} = ${pct(s.n, s.of_searching.of)} of searching visits, ${pct(s.n, s.of_opening.of)} of those that opened a book`);

  const k = r.corpus;
  console.log(`\nC. Live books (visible, pages > 0, not no_pages): ${k.live_books}; readable in English ${f(k.readable_in_english)}; not ${f(k.not_readable)}; no_pages ${k.no_pages}`);
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
  const until = opt('until') ? new Date(opt('until')) : new Date();
  const since = opt('since') ? new Date(opt('since')) : new Date(until.getTime() - Number(opt('days', 7)) * 864e5);
  if (Number.isNaN(since.getTime()) || Number.isNaN(until.getTime()) || since >= until) {
    console.error('Give --since and --until as ISO times with since before until, or --days N.');
    process.exit(2);
  }
  const { client, db } = await getScriptClient();
  try {
    const { _rows, ...report } = await measure(db, { since, until });
    if (opt('clicks')) writeFileSync(opt('clicks'), JSON.stringify(_rows, null, 1));
    if (argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
    else printReport(report);
  } finally {
    await client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
}
