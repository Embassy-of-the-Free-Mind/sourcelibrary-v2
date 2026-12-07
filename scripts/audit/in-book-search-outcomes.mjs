#!/usr/bin/env node
/**
 * What happened to the searches people typed inside a book: how many listed pages, how many
 * ended on "No results", and (with --printed) how many of those asked for a word the book prints.
 * Read-only. One command for the reading that #990, #1034 and #1117 each close on.
 *
 * Why: the share of in-book searches that end on nothing was read three times by hand in
 * November 2026, and each reading was wrong in a new way until a filter was added: rows written
 * by a local server counted as readers, a scanner's shell-injection strings counted as people,
 * and "No results" was taken as "not in the book" when 143 of 478 such searches asked for words
 * the book prints (#1117). The filters live here so the next reading starts from them.
 *
 * Method (#990): rows of `analytics_events` with event `search_query`, source `book_search`,
 * traffic_class `human`. The box searches as you type, so one search is the LAST row before a
 * pause of 3 s or more from the same browser (address + user agent). Only rows whose book
 * reference resolves to a real book count. Every row left out is counted in "left out".
 *
 * `filters.absent` (the route answered "not in this book" with only pages found by meaning, #1034)
 * is recorded from the release of 2026-11-26 02:15 UTC. A window that starts earlier undercounts it.
 *
 * --printed asks Mongo, for each search that ended on nothing, whether a page of that book prints
 * the words as a whole word in the text a reader is shown (the transcription with the model's own
 * blocks removed; the translation's words through getTranslationText, notes left out), and
 * separately whether it prints them only with accents (Pranayama / Prânâyâma). One bounded
 * regex read per distinct book and query; a lookup that fails is counted, never skipped silently.
 *
 * PRIOR ART: scripts/audit/search-probe.mjs — sends its own fixed queries and times the answers;
 * it does not read what readers typed. scripts/lib/standard-metrics.mjs — page views and key
 * events (it counts `book_search_open`), not search outcomes. No script read `search_query` rows
 * (git grep "search_query" -- scripts: an index definition and two result files).
 *
 *   node --env-file=.env.production.local scripts/audit/in-book-search-outcomes.mjs
 *     [--days 7]                 window ending now (default 7)
 *     [--since <ISO>] [--until <ISO>]   an exact window instead
 *     [--printed]                check each empty search against the book's page text
 *     [--list 30]                with --printed, print this many of the searches found
 *     [--json]                   one JSON object instead of the tables
 */
import { pathToFileURL } from 'node:url';
import { ObjectId } from 'mongodb';
import { getScriptClient } from '../lib/mongo.mjs';
import { pageWordsForSnippet } from '../lib/strip-editorial-wrappers.mjs';
import { getTranslationText } from '../lib/translation-text.mjs';

/** The first release that wrote `filters.absent`. */
export const ABSENT_RECORDED_FROM = new Date('2026-11-26T02:15:00Z');
/** The words our own production checks search for (#1034). */
const OUR_CHECK_WORDS = /^(zzqxvwk|kull[uū]ka)$/i;
/** Shell, path, script and SQL test strings a scanner sends through the search box or the MCP tools. */
const PROBE = /\$\(\(|\$\{IFS\}|\|\|?\s*echo|;\s*echo|\/tmp\/|\/etc\/passwd|<script|\.\.\/\.\.\/|union\s+select|sleep\(\d|\$\{jndi/i;
export const isProbe = (q) => PROBE.test(String(q));

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** NFD, combining marks dropped, lower case: "Prânâyâma" → "pranayama". */
export const foldAccents = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Whether `text` holds `words` with no letter or digit touching either end. */
export const printsWholeWord = (text, words) =>
  new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escapeRegex(words)}(?![\\p{L}\\p{M}\\p{N}])`, 'iu').test(text);

const ACCENTED = { a: 'aàáâãäåāăą', e: 'eèéêëēĕėęě', i: 'iìíîïĩīĭį', o: 'oòóôõöøōŏő', u: 'uùúûüũūŭůű', y: 'yýÿ', c: 'cçćč', n: 'nñńňṇṅ', s: 'sśšşṣ', z: 'zźżž', t: 'tṭţť', d: 'dḍď', r: 'rṛř', l: 'lḷł', h: 'hḥ', m: 'mṃṁ', g: 'gğ' };
/**
 * A pattern for Mongo that finds `q` with or without accents. The combining-mark range is put
 * in as the characters themselves: Mongo's regex engine rejects a "̀" escape, and the first
 * version of this check lost every lookup to that error inside a bare `catch`.
 */
export const accentLoosePattern = (q) =>
  [...foldAccents(q)].map((ch) => (ACCENTED[ch] ? `[${ACCENTED[ch]}][̀-ͯ]*` : escapeRegex(ch))).join('');

/**
 * One search per pause: of each browser's rows in time order, the last before a gap of `pauseMs`
 * or more (or before the browser's last row). Rows need `t` (ms) and `browser`.
 */
export function settle(rows, pauseMs = 3000) {
  const sorted = [...rows].sort((a, b) => (a.browser < b.browser ? -1 : a.browser > b.browser ? 1 : a.t - b.t));
  return sorted.filter((r, i) => {
    const next = sorted[i + 1];
    return !next || next.browser !== r.browser || next.t - r.t >= pauseMs;
  });
}

/** Wilson 95% interval for k of n, as percentages. */
export function wilson(k, n) {
  if (!n) return [0, 0];
  const z = 1.96, p = k / n, d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [100 * Math.max(0, mid - half), 100 * Math.min(1, mid + half)];
}

const pct = (k, n) => (n ? `${((100 * k) / n).toFixed(1)}%` : '-');
const share = (k, n) => { const [lo, hi] = wilson(k, n); return `${String(k).padStart(5)} ${pct(k, n).padStart(6)}  (95% ${lo.toFixed(1)} to ${hi.toFixed(1)}%)`; };

async function main() {
  const argv = process.argv.slice(2);
  const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
  const flag = (n) => argv.includes(`--${n}`);
  const until = opt('until') ? new Date(opt('until')) : new Date();
  const since = opt('since') ? new Date(opt('since')) : new Date(until.getTime() - Number(opt('days', 7)) * 864e5);
  if (Number.isNaN(since.getTime()) || Number.isNaN(until.getTime()) || since >= until) {
    console.error('Give --since and --until as ISO times with since before until, or --days N.');
    process.exit(1);
  }
  const { client, db } = await getScriptClient({ timeoutMs: 900_000, socketTimeoutMs: 120_000 });
  try {
    // `timestamp` is a Date on most rows and an ISO string on some: ask for both.
    const rows = await db.collection('analytics_events').find({
      event: 'search_query', source: 'book_search',
      $or: [{ timestamp: { $gte: since, $lt: until } }, { timestamp: { $gte: since.toISOString(), $lt: until.toISOString() } }],
    }).project({ timestamp: 1, traffic_class: 1, results_count: 1, filters: 1, query: 1, ip: 1, user_agent: 1 }).toArray();

    const refs = [...new Set(rows.map((r) => r.filters?.book_id).filter((v) => typeof v === 'string'))];
    const oids = refs.filter((s) => /^[0-9a-f]{24}$/.test(s)).map((s) => new ObjectId(s));
    // A book is looked up by id, _id and slug: a re-minted _id makes an _id-only lookup miss it.
    const books = refs.length ? await db.collection('books').find({ $or: [{ id: { $in: refs } }, { _id: { $in: oids } }, { slug: { $in: refs } }] })
      .project({ id: 1, slug: 1, title: 1, language: 1, 'translation_state.english_original': 1 }).toArray() : [];
    const byRef = new Map();
    for (const b of books) { byRef.set(b.id, b); byRef.set(String(b._id), b); if (b.slug) byRef.set(b.slug, b); }

    const leftOut = { 'not classed as a person': 0, 'our own check words': 0, 'scanner test strings': 0, 'typed before a pause under 3 s': 0, 'book reference matches no book': 0 };
    const people = [];
    for (const r of rows) {
      const q = String(r.query ?? '').trim();
      if (r.traffic_class !== 'human') leftOut['not classed as a person'] += 1;
      else if (OUR_CHECK_WORDS.test(q)) leftOut['our own check words'] += 1;
      else if (isProbe(q)) leftOut['scanner test strings'] += 1;
      else people.push({ ...r, q, t: new Date(r.timestamp).getTime(), browser: `${r.ip}|${r.user_agent}`, book: byRef.get(r.filters?.book_id) });
    }
    const settled = settle(people);
    leftOut['typed before a pause under 3 s'] = people.length - settled.length;
    const real = settled.filter((r) => r.book);
    leftOut['book reference matches no book'] = settled.length - real.length;

    const isZero = (r) => r.results_count === 0;
    const isAbsent = (r) => r.filters?.absent === true;
    const nothing = (r) => isZero(r) || isAbsent(r);
    const groups = [
      ['all books', real],
      ['English-original books', real.filter((r) => r.book.translation_state?.english_original === true)],
      ['all other books', real.filter((r) => r.book.translation_state?.english_original !== true)],
      ...[...new Set(real.map((r) => r.filters?.keyword_lane ?? '(no lane logged)'))].sort().map((lane) => [`lane: ${lane}`, real.filter((r) => (r.filters?.keyword_lane ?? '(no lane logged)') === lane)]),
    ];
    const table = groups.map(([label, g]) => ({
      label, searches: g.length, browsers: new Set(g.map((r) => r.browser)).size, books: new Set(g.map((r) => r.book.id)).size,
      no_page: g.filter(isZero).length, absent: g.filter(isAbsent).length, ended_on_nothing: g.filter(nothing).length,
    }));

    let printed = null;
    if (flag('printed')) {
      const cache = new Map();
      let failed = 0, firstFailure = '';
      // An English-original book's stored "translation" is a model's rewording that readers are
      // never shown (#7100), so only its transcription counts as what the book prints. Taken per
      // book here; the route decides per leaf, so a foreign-language leaf in such a book is missed.
      const lookup = async (bookId, q, ocrOnly) => {
        const key = `${bookId}|${q.toLowerCase()}`;
        if (cache.has(key)) return cache.get(key);
        // Candidate pages are picked by a regex over the stored fields, then each is checked
        // below against the words a reader is shown. The raw translation is named only in this
        // filter and the projection getTranslationText needs: it is the one field every
        // translated page has, so filtering on it cannot miss a page (the reason this file is
        // in the translation-data-readers baseline).
        const pattern = accentLoosePattern(q);
        const inOcr = { 'ocr.data': { $regex: pattern, $options: 'i' } };
        const inTranslation = { 'translation.data': { $regex: pattern, $options: 'i' } };
        const docs = await db.collection('pages').find(
          { book_id: bookId, page_number: { $gt: 0 }, ...(ocrOnly ? inOcr : { $or: [inOcr, inTranslation] }) },
          { projection: { 'ocr.data': 1, 'translation.data': 1, 'translation.text': 1, 'translation.text_from': 1 }, maxTimeMS: 60_000 },
        ).limit(400).toArray();
        let exact = 0, accentsOnly = 0;
        const folded = foldAccents(q);
        for (const d of docs) {
          const texts = [pageWordsForSnippet(d.ocr?.data || ''), ocrOnly ? '' : getTranslationText(d)];
          if (texts.some((t) => printsWholeWord(t, q))) exact += 1;
          else if (texts.some((t) => printsWholeWord(foldAccents(t), folded))) accentsOnly += 1;
        }
        const out = { exact, accentsOnly };
        cache.set(key, out);
        return out;
      };
      const found = [];
      const empties = real.filter(nothing);
      for (const r of empties) {
        const q = r.q.replace(/^"(.*)"$/, '$1');
        if (!q) continue;
        try { found.push({ r, q, ...(await lookup(r.book.id, q, r.book.translation_state?.english_original === true)) }); }
        catch (e) { failed += 1; firstFailure ||= e instanceof Error ? e.message : String(e); }
      }
      const exact = found.filter((f) => f.exact > 0);
      const accents = found.filter((f) => f.exact === 0 && f.accentsOnly > 0);
      const sum = (list) => ({ searches: list.length, books: new Set(list.map((f) => f.r.book.id)).size, browsers: new Set(list.map((f) => f.r.browser)).size });
      printed = {
        checked: found.length, lookups_failed: failed, first_failure: firstFailure || undefined,
        prints_the_words: { ...sum(exact), english_original: exact.filter((f) => f.r.book.translation_state?.english_original === true).length },
        prints_them_only_with_accents: sum(accents),
        examples: [...exact, ...accents].sort((a, b) => b.r.t - a.r.t).slice(0, Number(opt('list', 30))).map((f) => ({
          at: new Date(f.r.t).toISOString().slice(0, 16), query: f.q.slice(0, 60), pages: f.exact || f.accentsOnly, accents_only: f.exact === 0,
          english_original: f.r.book.translation_state?.english_original === true, book_id: f.r.book.id, title: String(f.r.book.title).slice(0, 50),
        })),
      };
    }

    const report = { since: since.toISOString(), until: until.toISOString(), rows: rows.length, left_out: leftOut, outcomes: table, printed };
    if (flag('json')) { console.log(JSON.stringify(report, null, 2)); return; }

    console.log(`In-book searches, ${since.toISOString().slice(0, 16)}Z to ${until.toISOString().slice(0, 16)}Z`);
    console.log(`Rows in the log: ${rows.length}. Left out: ${Object.entries(leftOut).map(([k, v]) => `${k} ${v}`).join('; ')}.`);
    if (since < ABSENT_RECORDED_FROM) console.log(`Note: "only pages found by meaning" is recorded from ${ABSENT_RECORDED_FROM.toISOString().slice(0, 16)}Z. This window starts earlier, so that column is an undercount.`);
    for (const t of table) {
      console.log(`\n${t.label}: ${t.searches} searches, ${t.browsers} browsers, ${t.books} books`);
      console.log(`   listed no page at all           ${share(t.no_page, t.searches)}`);
      console.log(`   only pages found by meaning     ${share(t.absent, t.searches)}`);
      console.log(`   ended on "No results"           ${share(t.ended_on_nothing, t.searches)}`);
    }
    if (printed) {
      const p = printed;
      console.log(`\nOf the ${p.checked} searches that ended on "No results" and were checked against the book's page text:`);
      console.log(`   the book prints the words as typed        ${share(p.prints_the_words.searches, p.checked)}  in ${p.prints_the_words.books} books, ${p.prints_the_words.browsers} browsers; ${p.prints_the_words.english_original} in English-original books`);
      console.log(`   the book prints them only with accents    ${share(p.prints_them_only_with_accents.searches, p.checked)}  in ${p.prints_them_only_with_accents.books} books`);
      console.log(`   lookups that failed: ${p.lookups_failed}${p.first_failure ? ` (first: ${p.first_failure})` : ''}`);
      console.log('   A page can print the words and still be rightly left out: a title page or an illustration page is not searched.');
      for (const e of p.examples) console.log(`   ${e.at} ${JSON.stringify(e.query).padEnd(30)} ${String(e.pages).padStart(3)} pages${e.accents_only ? ' (accents)' : ''}${e.english_original ? ' english' : ''}  ${e.book_id} ${e.title}`);
    }
  } finally {
    await client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
}
