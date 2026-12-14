#!/usr/bin/env node
/**
 * find-our-page: a list of quotations in, our page for each one out (#2328).
 *
 * PRIOR ART: scripts/audit/match-passage.mjs — asks whether a passage is OUR translation, by Atlas phrase search on
 * translations only; it cannot find an original-language quotation. scripts/audit/progress-sourcebook-quotes.mjs —
 * re-checks quotations whose page is already known. src/app/api/books/[id]/quote — serves one known page.
 * None goes from the words to the page for a whole list.
 *
 * Why: The Household Book linked 229 of 449 quotations to other sites. The words of 89 of them are on pages we serve
 * (often in a later book that quotes them); the brief said "only texts not on SL" and nothing checked.
 *
 *   node scripts/articles/find-our-page.mjs --in quotes.json --out sl-lookups.jsonl [--works works.json] [--all]
 *   node scripts/articles/find-our-page.mjs "Non dubito quin citius patrem imitatus sit quam Platonem"
 *   node scripts/articles/find-our-page.mjs --author Seneca --work "De ira" --aka "On Anger" "Non dubito quin ..."
 *
 * Input: a JSON array (or JSONL) of { url, orig, en } (`quote` is read as `orig`). Rows already linking to
 * sourcelibrary.org are skipped unless --all. Output: one JSONL row per quotation, keyed by `key` (see quoteKey):
 *   verdict  found  = the words are on at least one page in `ours` (match >= 0.75; up to five pages, best first)
 *            near   = a likely page whose words differ (0.5 to 0.75): spelling, edition or a misread. Open it.
 *            missed = not found. NOT proof we lack the book: it may be held and not transcribed yet.
 *            error  = a request failed or the text came back shortened, so nothing was learned; run again.
 * A list run first looks up one quotation we certainly hold, and stops if that is not found.
 * A page in `ours` is often a DIFFERENT book quoting the passage (a Lucretius line found in Seneca, 2026-12-13), so
 * read each `author` and `title` and choose; never swap links by script.
 *
 * Say WHICH WORK the quotation is from and the finder looks in that work first (#2382). A row may carry `author`,
 * `work`, `aka` (other titles: give the original AND the English one) and `locator`; or pass --works, a JSON object
 * keyed by the row's `source` with { a: author, w: work, aka }. The known-item lookup (GET /api/works/find,
 * src/lib/known-item.ts) names the held books that ARE the work, and the quotation is looked for inside them, in
 * the original and then in English. The row then also carries:
 *   lookup        held_with_text | held_without_text | held_not_public | related_only | not_held: do we hold the
 *                 work at all. `unavailable` = the lookup did not answer, so only the words were searched.
 *   same_work     true when the first page in `ours` is in a book that is the work (each page says so too).
 *   work_editions the first three held editions (book_id, title, text, url, starts_at), so that a "missed" on a
 *                 work we hold still names the book to open. With held_without_text a "missed" says nothing
 *                 about holdings: the book is there, and most or all of its pages are not transcribed.
 * A same-work page that prints the words is listed before another book that quotes them.
 *
 * Uses the public API only. Key: SL_API_KEY, or the file named by SL_KEY_FILE (default ~/.sl-internal-key, then
 * /root/.sl-internal-key). At most 3 requests in flight. Writes nothing but --out.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

const SITE = 'https://sourcelibrary.org';
export const FOUND = 0.75;
export const NEAR = 0.5;
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Tibetan}]/u;

/** Letters and digits only, with the spellings an old printer varies (long s, u/v, i/j, accents) made one. */
export function fold(s) {
  return String(s ?? '')
    .replace(/<[^>]{1,200}>/g, ' ')
    .normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/ſ/g, 's').replace(/ς/g, 'σ').replace(/v/g, 'u').replace(/j/g, 'i')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/** Share of the quotation's character runs that the page prints. 1 = every run. */
export function containment(quote, page) {
  const q = fold(quote);
  const n = Math.min(UNSPACED.test(quote) ? 2 : 5, q.length);
  if (!n) return 0;
  const runs = new Set();
  for (let i = 0; i + n <= q.length; i++) runs.add(q.slice(i, i + n));
  const p = fold(page);
  let hit = 0;
  for (const r of runs) if (p.includes(r)) hit++;
  return hit / runs.size;
}

/** Stable name for a quotation, so a lookup is void the moment its words change. */
export function quoteKey(words) {
  return createHash('sha256').update(fold(words)).digest('hex').slice(0, 16);
}

/** What to ask search: a few short stretches of the quotation, because one misread word sinks a long phrase. */
export function probes(words) {
  if (UNSPACED.test(words)) {
    return [...new Set(words.split(/[^\p{L}\p{N}]+/u).filter((x) => x.length >= 4)
      .sort((a, b) => b.length - a.length).slice(0, 3).map((x) => x.slice(0, 16)))];
  }
  const w = words.split(/\s+/).filter(Boolean);
  if (w.length <= 10) return [w.join(' ')];
  const mid = Math.floor(w.length / 2) - 4;
  return [...new Set([w.slice(0, 9), w.slice(mid, mid + 9), w.slice(-9)].map((x) => x.join(' ')))];
}

function apiKey() {
  if (process.env.SL_API_KEY) return process.env.SL_API_KEY;
  for (const f of [process.env.SL_KEY_FILE, `${homedir()}/.sl-internal-key`, '/root/.sl-internal-key']) {
    if (f && existsSync(f)) return readFileSync(f, 'utf8').trim();
  }
  throw new Error('find-our-page: no key. Set SL_API_KEY or SL_KEY_FILE (without one, page text comes back shortened).');
}

async function getJson(path, headers, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(SITE + path, { headers, signal: AbortSignal.timeout(30_000) });
      const body = await r.json().catch(() => null);
      if (body && (r.ok || r.status === 404)) return body;
      last = new Error(`${r.status}${body ? '' : ' without JSON'} ${path.slice(0, 80)}`);
      // A 404 that is not ours (no JSON) is a route that does not exist: asking again changes nothing.
      if (r.status === 404) { last.status = 404; break; }
    } catch (e) { last = e; }
    await new Promise((ok) => setTimeout(ok, 1000 * (i + 1)));
  }
  throw last;
}

/** Our text of one page in both languages, and its short link. */
async function readPage(book, page, headers, cache) {
  const id = `${book}/${page}`;
  if (!cache.has(id)) {
    cache.set(id, (async () => {
      let j = await getJson(`/api/books/${book}/quote?page=${page}`, headers);
      // An untranslated page answers 404 and names the language to ask for.
      if (j.error && j.has_original && j.original_lang) {
        j = await getJson(`/api/books/${book}/quote?page=${page}&lang=${j.original_lang}`, headers);
      }
      // A key the site does not accept still gets a 200, with an excerpt. Reading that as the page would say "missed".
      if (j.truncated) throw new Error(`page text came back shortened for ${id}: the key was not accepted`);
      const q = j.quote ?? {};
      const short = JSON.stringify(j).match(/https:\/\/sourcelibrary\.org\/q\/\w+/)?.[0] ?? null;
      return { text: [q.original, q.translation, q.text].filter(Boolean).join('\n'), short };
    })());
  }
  return cache.get(id);
}

/** Titles as a list: `aka` may be one string, a list, or "a; b". */
function titles(aka) {
  return (Array.isArray(aka) ? aka : String(aka ?? '').split(/\s*[;|]\s*/)).map((t) => String(t).trim()).filter(Boolean).slice(0, 5);
}

/**
 * Ask the known-item lookup which held books ARE the work, and where `words` sits inside them.
 * Returns null when the lookup is not there to ask (a 404 without a verdict, or a failure): the caller then
 * searches the words alone and says `lookup: 'unavailable'`, never "not held".
 */
export async function lookupWork({ author, work, aka, locator }, words, headers, cache = new Map()) {
  if (cache.get('works-find-absent')) return null;
  const p = new URLSearchParams({ work });
  if (author) p.set('author', author);
  for (const t of titles(aka)) p.append('aka', t);
  if (locator) p.set('locator', locator);
  if (words) p.set('quote', words.slice(0, 600));
  let j;
  try { j = await getJson(`/api/works/find?${p}`, headers); } catch (e) {
    // The route not deployed where we are asking: do not ask it again for every row.
    if (e?.status === 404) cache.set('works-find-absent', true);
    return null;
  }
  return j && typeof j.verdict === 'string' ? j : null;
}

/** Same-work pages that print the words come first; then the closest match. */
export function orderPages(pages) {
  const lead = (p) => (p.same_work && p.match >= FOUND ? 1 : 0);
  return [...pages].sort((x, y) => lead(y) - lead(x) || y.match - x.match);
}

export async function findPage({ orig, en, author, work, aka, locator }, headers, cache = new Map()) {
  // The original first; an English quotation is looked for only where there is no original to compare.
  const words = orig || en;
  if (!words) return { verdict: 'missed', match: 0 };
  const seen = new Set();
  const pages = [];
  const push = (match, p, r, same_work) => pages.push({ match, same_work, url: p.short ?? `${SITE}/book/${r.book_id}?page=${r.page}`,
    book_id: r.book_id, page: r.page, title: r.title, author: r.author, published: r.published });

  // 1. The work itself, when the caller named it. Our best edition is often an English translation, which never
  //    prints the original words, so the English is tried there as well.
  let known = null;
  const inWork = new Map();
  if (work) {
    const asked = [...new Set([orig, en].filter(Boolean))];
    for (const q of asked) {
      const j = await lookupWork({ author, work, aka, locator }, q, headers, cache);
      if (!j) { if (!known) break; continue; }
      known ??= j;
      for (const e of j.editions ?? []) inWork.set(e.book_id, e);
      const hit = j.passage;
      if (hit && !seen.has(`${hit.book_id}/${hit.page}`)) {
        // Read the page ourselves: the lookup's score is not taken on trust.
        const p = await readPage(hit.book_id, hit.page, headers, cache);
        const match = +containment(q, p.text).toFixed(2);
        const e = inWork.get(hit.book_id);
        // Marked seen only when kept: a page that fails in one language may still print the other.
        if (match >= NEAR) {
          seen.add(`${hit.book_id}/${hit.page}`);
          push(match, p, { book_id: hit.book_id, page: hit.page, title: e?.title ?? hit.title, author: e?.author ?? null, published: e?.year ?? null }, true);
        }
      }
      if (pages.some((x) => x.match >= FOUND)) break;
      // No edition with any transcribed page: a second question cannot find one. A partly transcribed copy is
      // still searched by the lookup, whatever the verdict says.
      if (!(j.editions ?? []).some((e) => e.text && e.text !== 'images_only')) break;
    }
  }

  // 2. The words anywhere in the library. Skipped once the work itself prints them.
  if (!pages.some((x) => x.same_work && x.match >= 0.9)) {
    for (const probe of probes(words)) {
      // Quoted asks for the exact run, unquoted survives a misread word; each finds pages the other does not.
      for (const q of [`"${probe.replace(/["“”]/g, '')}"`, probe]) {
        const j = await getJson(`/api/search?pages_only=true&limit=20&q=${encodeURIComponent(q)}`, headers);
        const hits = (j.results ?? []).filter((r) => r.type === 'page' && r.book_id && r.page_number)
          .map((r, rank) => ({ ...r, rank, s: containment(probe, r.snippet) }))
          // The snippet may show another part of the page, so the top three are opened whatever it shows.
          .filter((r) => r.s >= 0.5 || r.rank < 3)
          .sort((x, y) => y.s - x.s || x.rank - y.rank).slice(0, 6);
        for (const h of hits) {
          const id = `${h.book_id}/${h.page_number}`;
          if (seen.has(id)) continue;
          seen.add(id);
          const p = await readPage(h.book_id, h.page_number, headers, cache);
          const match = +containment(words, p.text).toFixed(2);
          if (match >= NEAR) {
            push(match, p, { book_id: h.book_id, page: h.page_number, title: h.display_title || h.title, author: h.author, published: h.published }, inWork.has(h.book_id));
          }
        }
      }
      if (pages.filter((x) => x.match >= 0.9).length >= 3) break;
    }
  }
  const ours = orderPages(pages).slice(0, 5);
  const match = ours[0]?.match ?? 0;
  const out = { verdict: match >= FOUND ? 'found' : match >= NEAR ? 'near' : 'missed', match, ours };
  if (!work) {
    // Without a work named, nothing can say which book is the work.
    for (const p of ours) delete p.same_work;
    return out;
  }
  return {
    ...out,
    lookup: known ? known.verdict : 'unavailable',
    same_work: ours[0]?.same_work === true,
    work_editions: (known?.editions ?? []).slice(0, 3).map((e) => ({ book_id: e.book_id, title: e.title, text: e.text, url: e.url, ...(e.starts_at ? { starts_at: e.starts_at } : {}) })),
    ...(known?.summary ? { lookup_summary: known.summary } : {}),
  };
}

const CONTROL = 'Non dubito quin citius patrem imitatus sit quam Platonem'; // Seneca, De ira 2.21

function readRows(file) {
  const t = readFileSync(file, 'utf8').trim();
  return t.startsWith('[') ? JSON.parse(t) : t.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

async function main() {
  const a = process.argv.slice(2);
  const opt = (n) => (a.includes(n) ? a[a.indexOf(n) + 1] : null);
  const headers = { Authorization: `Bearer ${apiKey()}`, 'User-Agent': 'sourcelibrary-find-our-page/1.0' };
  if (!opt('--in')) {
    const valued = ['--author', '--work', '--aka', '--locator'];
    const words = a.filter((x, i) => !x.startsWith('--') && !valued.includes(a[i - 1])).join(' ');
    if (!opt('--work') && valued.some((f) => a.includes(f))) console.error('find-our-page: --author, --aka and --locator do nothing without --work "<title>"; searching the words alone.');
    if (!words) { console.error('Usage: find-our-page.mjs [--author A --work W --aka T --locator L] "words" | --in quotes.json --out lookups.jsonl [--works works.json] [--all]'); process.exit(2); }
    console.log(JSON.stringify(await findPage({ orig: words, author: opt('--author'), work: opt('--work'), aka: opt('--aka'), locator: opt('--locator') }, headers), null, 2));
    return;
  }
  const works = opt('--works') ? JSON.parse(readFileSync(opt('--works'), 'utf8')) : {};
  const rows = readRows(opt('--in')).map((r) => {
    const w = works[r.source] ?? {};
    return { url: r.url, orig: r.orig ?? r.quote ?? null, en: r.en ?? null, author: r.author ?? w.a ?? w.author ?? null,
      work: r.work ?? w.w ?? w.work ?? null, aka: r.aka ?? w.aka ?? null, locator: r.locator ?? null };
  })
    .filter((r) => (r.orig || r.en) && (a.includes('--all') || !/^https?:\/\/(\w+\.)?sourcelibrary\.org\//.test(r.url ?? '')));
  const control = await findPage({ orig: CONTROL }, headers);
  if (control.verdict !== 'found') throw new Error(`find-our-page: the control quotation came back "${control.verdict}", so a "missed" would mean nothing. Nothing written.`);
  const out = new Array(rows.length);
  const cache = new Map();
  const t0 = Date.now();
  let next = 0;
  await Promise.all([0, 1, 2].map(async () => {
    while (next < rows.length) {
      const i = next++;
      const r = rows[i];
      const base = { key: quoteKey(r.orig || r.en), outside: r.url, words: (r.orig || r.en).slice(0, 80) };
      try { out[i] = { ...base, ...(await findPage(r, headers, cache)) }; }
      catch (e) { out[i] = { ...base, verdict: 'error', error: String(e.message ?? e) }; }
      out[i].looked = new Date().toISOString().slice(0, 10);
    }
  }));
  if (opt('--out')) writeFileSync(opt('--out'), out.map((o) => JSON.stringify(o)).join('\n') + '\n');
  const n = (v) => out.filter((o) => o.verdict === v).length;
  console.log(`${rows.length} quotations in ${Math.round((Date.now() - t0) / 1000)} s: ${n('found')} on our pages, ${n('near')} near, ${n('missed')} missed, ${n('error')} errors`);
  const named = out.filter((o) => o.lookup);
  if (named.length) {
    const l = (v) => named.filter((o) => o.lookup === v).length;
    console.log(`${named.length} with the work named: ${named.filter((o) => o.same_work).length} found in the work itself; the work is held with text for ${l('held_with_text')}, held without text for ${l('held_without_text')}, not public for ${l('held_not_public')}, not held for ${l('not_held') + l('related_only')}, lookup unavailable for ${l('unavailable')}`);
  }
  if (n('error')) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
