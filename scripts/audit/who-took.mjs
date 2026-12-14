#!/usr/bin/env node
/**
 * PRIOR ART: scripts/audit/decode-provenance.ts (names the key from the zero-width mark, which one
 * regex strips), scripts/audit/match-passage.mjs (says a stripped passage is ours and which page,
 * never who took it), scripts/maintenance/api-key-usage-monitor.mjs and src/lib/dataset/key-report.ts
 * (pages per key, never which books, so they cannot be compared with a found copy). None answers
 * "this set of books has turned up somewhere else: which holder took it?" For #2037 it was done by hand.
 *
 * who-took — rank the holders whose own takes best match a found set of books (#2223).
 *
 * Why the log and not the mark: the mark names the key while it is there, and a copier who cleans the
 * text removes it. What cleaning cannot remove is the selection: which books a holder took is on our
 * side, in the logs. A copy made of 700 books was taken by whoever took those 700.
 *
 * Input, one of:
 *   --books <file|->      one book per line: an id, a slug, or a /book/<slug> URL
 *   --passages <file|->   found text, passages separated by blank lines; each goes through
 *                         matchPassage (is it our translation, which book), up to --max-passages
 *
 * Reads (nothing is written anywhere):
 *   api_usage            keyed and signed-in calls whose path names a book (/text, /quote, /read)
 *   dataset_access_log   the bulk pages door, by key (not the catalogue listing, which serves no text)
 *   download_events      whole-book downloads, by account
 *
 * A holder is an ACCOUNT: every key under one `api_keys.user_id` is pooled, as the page allowance is.
 * For each holder: `of_found` = share of the found books it took; `of_own` = share of all the books it
 * took that are in the found set. A partner who took everything scores high on the first and low on
 * the second; the holder to look at scores high on both. Accounts that share an address are also
 * shown as one group, because #2037 was one person on eight accounts.
 *
 * What it cannot see, stated: keyed connector calls made before their rows carried the book (`book_ref`,
 * #2223 item B: get_quote, get_quotes, and get_book_text on an uncapped key), the
 * reader's page routes (rows name a page, not a book), and anonymous callers unless --anon. A
 * ranking is a lead for a person to check against dates and volumes, not proof.
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/audit/who-took.mjs --books found-books.txt
 *   node --env-file=.env.production.local scripts/audit/who-took.mjs --passages found.txt --top 10
 *   options: --since YYYY-MM-DD --until YYYY-MM-DD --top N --max-passages N --anon --emails --json
 *   --emails prints account addresses: keep that output out of GitHub (ops repo only).
 */
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { pathToFileURL } from 'url';
import { MongoClient, ObjectId } from 'mongodb';

const ID_SHAPED = /^(?:[a-f0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const ZERO_WIDTH = /[​-‏⁠-⁤﻿]/;
/** A path that names a book: /api/books/<ref>/…, /api/<tenant>/books/<ref>/…, /book/<ref>/… */
const BOOK_PATH = '^/(?:api/(?:[A-Za-z0-9_-]+/)?books|book)/([^/]+)';
/** The `endpoint` a dataset_access_log row carries for the bulk pages door (src/app/api/dataset/v1/pages/route.ts). */
export const BULK_PAGES_ENDPOINT = '/api/dataset/v1/pages';
/** Pages served at or above this share of a book's pages count as the whole book. */
export const WHOLE_BOOK_SHARE = 0.9;
/** Below this many found books, many holders took all of them by chance and the ranking says little. */
export const FEW_BOOKS = 20;
/** How many of the best-ranked holders have their addresses compared, whatever --top prints. */
export const GROUP_POOL = 50;

/** The book reference in a logged path, or null. */
export function bookRefFromPath(path) {
  const m = new RegExp(BOOK_PATH).exec(String(path || ''));
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}

/** The book reference on one line of a --books file: an id, a slug, or a URL holding /book/<ref>. */
export function bookRefFromLine(line) {
  const s = String(line || '').trim();
  if (!s || s.startsWith('#')) return null;
  const url = /\/book\/([^/?#\s]+)/.exec(s);
  if (url) { try { return decodeURIComponent(url[1]); } catch { return url[1]; } }
  return s.split(/[\s,]+/)[0];
}

/**
 * Rank holders against the found set.
 * @param {Set<string>} found book ids
 * @param {Map<string, Map<string, {pages: number, whole: boolean}>>} takes holder -> book id -> what it took
 * @returns {{holder: string, covered: number, whole: number, own: number, of_found: number, of_own: number}[]}
 */
export function rankHolders(found, takes) {
  const out = [];
  for (const [holder, books] of takes) {
    let covered = 0, whole = 0;
    for (const [id, t] of books) if (found.has(id)) { covered++; if (t.whole) whole++; }
    if (!covered) continue;
    out.push({
      holder, covered, whole, own: books.size,
      of_found: round(covered / found.size), of_own: round(covered / books.size),
    });
  }
  return out.sort((a, b) => matchScore(b) - matchScore(a) || b.covered - a.covered);
}

/** Both shares matter, so holders and groups are ordered by their harmonic mean. */
export function matchScore(r) {
  return r.of_found + r.of_own ? (2 * r.of_found * r.of_own) / (r.of_found + r.of_own) : 0;
}

/** A group is worth showing when pooling its members explains much more than its best member does. */
export const GROUP_GAIN = 1.5;

/**
 * The name a holder is printed under. `api_keys.user_id` is an account id for a self-made key, but a
 * hand-made key can carry an email address there, so anything that is not id-shaped prints as a digest
 * unless the caller asked for names (--emails).
 */
export function holderLabel(holder, showNames = false) {
  const at = holder.indexOf(':');
  const kind = holder.slice(0, at), id = holder.slice(at + 1);
  if (showNames || kind !== 'account' || ID_SHAPED.test(id)) return holder;
  return `account:~${createHash('sha256').update(id).digest('hex').slice(0, 10)}`;
}

const ipv4Int = (ip) => { const p = String(ip).split('.').map(Number); return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0 : null; };
/**
 * Ranges larger than this are not listed address by address. The largest published on 2026-12-13 is a
 * /16, exactly this size. A larger one would still be matched for a `net:` entry, but not for an
 * ip_hash: raise this if a published list ever needs it.
 */
const MAX_ENUMERATED = 1 << 16;

/**
 * Addresses that many unrelated people share: the published ranges the assistants' connectors call
 * from (src/lib/assistant-fetcher-ranges.json). Two key holders who both reach us through Claude's
 * connector arrive from the same few addresses and share nothing else, so these must not pool them:
 * four unrelated accounts came out as one group on 2026-12-13. An `ip_hash` is the first 16 hex of
 * sha256(address) (src/lib/api-usage.ts), unsalted, so the hashes of a published range can be listed.
 * IPv6 ranges cannot be listed and are not covered.
 * @param {Record<string, {prefixes?: string[]}>} [ranges]
 * @returns {{has: (address: string) => boolean}} address = an ip_hash, or `net:<a.b.c.0>` from the bulk log
 */
export function sharedAddresses(ranges = JSON.parse(readFileSync(new URL('../../src/lib/assistant-fetcher-ranges.json', import.meta.url), 'utf8'))) {
  const hashes = new Set(), spans = [];
  for (const group of Object.values(ranges)) for (const prefix of group?.prefixes || []) {
    const [ip, bitsRaw] = String(prefix).split('/');
    const base = ipv4Int(ip);
    if (base === null) continue;
    const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
    const size = 2 ** (32 - bits);
    const start = size >= 2 ** 32 ? 0 : (base - (base % size));
    spans.push([start, start + size - 1]);
    if (size > MAX_ENUMERATED) continue;
    for (let n = start; n < start + size; n++) {
      hashes.add(createHash('sha256').update(`${n >>> 24}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`).digest('hex').slice(0, 16));
    }
  }
  return {
    has(address) {
      const a = String(address || '');
      if (!a.startsWith('net:')) return hashes.has(a);
      // The bulk log keeps a /24: shared when any published range overlaps it.
      const lo = ipv4Int(a.slice(4));
      return lo !== null && spans.some(([s, e]) => s <= lo + 255 && e >= lo);
    },
  };
}

/** Groups of holders that share at least one address. @param {Map<string, Set<string>>} addresses */
export function groupByAddress(addresses) {
  const parent = new Map([...addresses.keys()].map((h) => [h, h]));
  const find = (h) => { while (parent.get(h) !== h) h = parent.get(h); return h; };
  const owner = new Map();
  for (const [holder, set] of addresses) {
    for (const a of set) {
      if (owner.has(a)) parent.set(find(holder), find(owner.get(a)));
      else owner.set(a, holder);
    }
  }
  const groups = new Map();
  for (const h of addresses.keys()) {
    const r = find(h);
    groups.set(r, [...(groups.get(r) || []), h]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

const round = (n) => Math.round(n * 1000) / 1000;
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

/** Turn whatever the logs or the caller used to name books into `books.id`. Unknown names are dropped. */
export async function resolveRefs(db, refs) {
  const books = db.collection('books');
  const map = new Map();
  const proj = { projection: { _id: 1, id: 1, slug: 1, slug_aliases: 1 } };
  const put = (ref, b) => { if (b?.id && !map.has(ref)) map.set(ref, String(b.id)); };
  const idShaped = refs.filter((r) => ID_SHAPED.test(r));
  const named = refs.filter((r) => !ID_SHAPED.test(r));
  for (const part of chunk(idShaped, 2000)) {
    for (const b of await books.find({ id: { $in: part } }, proj).toArray()) put(String(b.id), b);
    // A book's _id can differ from its id (book-deletion-and-identity.md): try the rest as _id.
    const rest = part.filter((r) => !map.has(r) && /^[a-f0-9]{24}$/i.test(r));
    if (rest.length) {
      for (const b of await books.find({ _id: { $in: rest.map((r) => new ObjectId(r)) } }, proj).toArray()) put(String(b._id), b);
    }
  }
  for (const part of chunk(named, 2000)) {
    const wanted = new Set(part);
    for (const b of await books.find({ $or: [{ slug: { $in: part } }, { slug_aliases: { $in: part } }] }, proj).toArray()) {
      for (const name of [b.slug, ...(Array.isArray(b.slug_aliases) ? b.slug_aliases : [])]) if (wanted.has(name)) put(name, b);
    }
  }
  return map;
}

/**
 * What every holder took, straight from the logs: holder -> book reference -> { pages, bulk, download,
 * first, last }. A reference is whatever the log holds (an id or a slug): pass the keys to resolveRefs.
 * A holder is `account:<api_keys.user_id>`, `key:<id>` for a key with no account, or `address:<hash>`
 * with anon. A row names its book in its path, or in `book_ref` for a keyed connector call (#2223).
 * @param {{window?: {$gte?: Date, $lt?: Date} | null, anon?: boolean, note?: (...a: unknown[]) => void}} [o]
 */
export async function loadTakesRaw(db, { window = null, anon = false, note = () => {} } = {}) {
  // Who holds which key. Dataset keys only: editor keys share the collection and carry no key_hash.
  const keys = await db.collection('api_keys').find({ key_hash: { $exists: true } }).project({ key_hash: 0 }).toArray();
  const keyById = new Map(keys.map((k) => [String(k._id), k]));
  const holderOfKey = (id) => (keyById.get(id)?.user_id ? `account:${keyById.get(id).user_id}` : `key:${id}`);

  // What each holder took. takesRaw: holder -> book ref -> { pages, bulk, download, first, last }.
  const takesRaw = new Map();
  const add = (holder, ref, t) => {
    if (!ref) return;
    const books = takesRaw.get(holder) || takesRaw.set(holder, new Map()).get(holder);
    const cur = books.get(ref) || books.set(ref, { pages: 0, bulk: false, download: false, first: null, last: null }).get(ref);
    cur.pages += t.pages || 0;
    cur.bulk ||= !!t.bulk;
    cur.download ||= !!t.download;
    if (t.first && (!cur.first || t.first < cur.first)) cur.first = t.first;
    if (t.last && (!cur.last || t.last > cur.last)) cur.last = t.last;
  };

  // A reservation is a positive row and its release a negative one (#855), so the net sum is what was served.
  const usage = db.collection('api_usage');
  const perBook = (match) => usage.aggregate([
    { $match: { ...match, pages_served: { $ne: 0 }, $or: [{ path: { $regex: BOOK_PATH } }, { book_ref: { $gt: '' } }], ...(window ? { ts: window } : {}) } },
    { $group: { _id: { key: '$api_key_id', user: '$user_id', ip: match.identity_kind === 'anon' ? '$ip_hash' : null, path: '$path', ref: '$book_ref' }, pages: { $sum: '$pages_served' }, first: { $min: '$ts' }, last: { $max: '$ts' } } },
    { $match: { pages: { $gt: 0 } } },
  ], { allowDiskUse: true, maxTimeMS: 600_000 });
  const lanes = [
    ['keyed calls', { api_key_id: { $in: [...keyById.keys()] } }],
    ['signed-in calls', { user_id: { $gt: '' }, api_key_id: null }],
    ...(anon ? [['anonymous calls (slow: a full scan)', { identity_kind: 'anon' }]] : []),
  ];
  for (const [label, match] of lanes) {
    let rows = 0;
    for await (const r of perBook(match)) {
      rows++;
      const holder = r._id.key ? holderOfKey(String(r._id.key)) : r._id.user ? `account:${r._id.user}` : `address:${r._id.ip}`;
      add(holder, r._id.ref || bookRefFromPath(r._id.path), { pages: r.pages, first: r.first, last: r.last });
    }
    note(`api_usage, ${label}: ${rows} holder-book rows`);
  }

  // The pages door only. The same log holds the catalogue listing (endpoint 'books'), which returns
  // titles and no text: counted as takes, a key that listed the catalogue once "took" 29,305 books.
  const bulk = await db.collection('dataset_access_log').aggregate([
    { $match: { endpoint: BULK_PAGES_ENDPOINT, ...(window ? { timestamp: window } : {}) } },
    { $unwind: '$book_ids' },
    { $group: { _id: { key: '$api_key_id', book: '$book_ids' }, first: { $min: '$timestamp' }, last: { $max: '$timestamp' } } },
  ], { allowDiskUse: true, maxTimeMS: 300_000 }).toArray();
  for (const r of bulk) add(holderOfKey(String(r._id.key)), String(r._id.book), { bulk: true, first: r.first, last: r.last });
  note(`dataset_access_log: ${bulk.length} key-book rows`);

  const downloads = await db.collection('download_events').aggregate([
    { $match: window ? { ts: window } : {} },
    { $group: { _id: { user: '$user_id', book: '$book_id' }, first: { $min: '$ts' }, last: { $max: '$ts' } } },
  ], { allowDiskUse: true, maxTimeMS: 300_000 }).toArray();
  for (const r of downloads) if (r._id.user) add(`account:${r._id.user}`, String(r._id.book), { download: true, first: r.first, last: r.last });
  note(`download_events: ${downloads.length} account-book rows`);
  return { keys, keyById, takesRaw };
}

/** Passages spread evenly through the text, each long enough for the matcher to judge. */
function pickPassages(text, max) {
  const all = text.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p.split(/\s+/).length >= 12);
  if (all.length <= max) return all;
  return Array.from({ length: max }, (_, i) => all[Math.floor((i * all.length) / max)]);
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const flag = (name) => argv.includes(name);
  const booksArg = opt('--books'), passagesArg = opt('--passages');
  if (!booksArg === !passagesArg) {
    console.error('usage: who-took.mjs (--books <file|-> | --passages <file|->) [--since D] [--until D] [--top N] [--max-passages N] [--anon] [--emails] [--json]');
    process.exit(2);
  }
  const top = Number(opt('--top')) || 15;
  const window = {};
  if (opt('--since')) window.$gte = new Date(opt('--since'));
  if (opt('--until')) window.$lt = new Date(opt('--until'));
  const hasWindow = Object.keys(window).length > 0;
  const note = (...a) => console.error(...a);

  // The log scans are long reads: keep them off the primary that serves readers.
  const client = await MongoClient.connect(process.env.MONGODB_URI, { readPreference: 'secondaryPreferred' });
  try {
    const db = client.db(process.env.MONGODB_DB || 'bookstore');
    const input = readFileSync((booksArg || passagesArg) === '-' ? 0 : booksArg || passagesArg, 'utf8');

    // 1. The found set.
    let foundRefs = [];
    const passageReport = { read: 0, ours: 0 };
    if (booksArg) {
      foundRefs = input.split('\n').map(bookRefFromLine).filter(Boolean);
    } else {
      if (ZERO_WIDTH.test(input)) {
        note('This text still carries zero-width characters. Run scripts/audit/decode-provenance.ts on it first: if the mark verifies it names the key directly.');
      }
      const { matchPassage } = await import('./match-passage.mjs');
      for (const p of pickPassages(input, Number(opt('--max-passages')) || 40)) {
        passageReport.read++;
        const v = await matchPassage(db, p);
        if (v.ours && v.book_id) { passageReport.ours++; foundRefs.push(v.book_id); }
      }
      note(`passages: ${passageReport.read} read, ${passageReport.ours} are our translation`);
    }
    const foundMap = await resolveRefs(db, [...new Set(foundRefs)]);
    const found = new Set(foundMap.values());
    const unknown = [...new Set(foundRefs)].filter((r) => !foundMap.has(r));
    if (!found.size) { console.error('No book in the input matched a book we hold: nothing to rank.'); process.exit(1); }

    // 2-3. Who holds which key, and what each holder took.
    const { keys, takesRaw } = await loadTakesRaw(db, { window: hasWindow ? window : null, anon: flag('--anon'), note });
    const usage = db.collection('api_usage');

    // 4. Name every logged reference as a book id, then rank.
    const allRefs = new Set();
    for (const books of takesRaw.values()) for (const ref of books.keys()) allRefs.add(ref);
    const refMap = await resolveRefs(db, [...allRefs]);
    const pagesCount = new Map();
    for (const part of chunk([...found], 2000)) {
      for (const b of await db.collection('books').find({ id: { $in: part } }, { projection: { id: 1, pages_count: 1 } }).toArray()) pagesCount.set(String(b.id), b.pages_count || 0);
    }
    const takes = new Map();
    for (const [holder, books] of takesRaw) {
      const byId = new Map();
      for (const [ref, t] of books) {
        const id = refMap.get(ref);
        if (!id) continue;
        const cur = byId.get(id) || byId.set(id, { pages: 0, whole: false, first: null, last: null }).get(id);
        cur.pages += t.pages;
        cur.whole ||= t.bulk || t.download;
        if (t.first && (!cur.first || t.first < cur.first)) cur.first = t.first;
        if (t.last && (!cur.last || t.last > cur.last)) cur.last = t.last;
      }
      for (const [id, t] of byId) {
        const n = pagesCount.get(id);
        if (n && t.pages >= n * WHOLE_BOOK_SHARE) t.whole = true;
      }
      if (byId.size) takes.set(holder, byId);
    }
    // Addresses are read for more holders than are printed: a ring splits its take across accounts,
    // so its members rank low one by one and only the group shows the whole.
    const allRanked = rankHolders(found, takes);
    const pool = allRanked.slice(0, Math.max(top, GROUP_POOL));

    // 5. Describe the top holders, and group the ones that share an address.
    const emails = new Map();
    if (flag('--emails')) {
      const ids = pool.slice(0, top).map((r) => r.holder).filter((h) => /^account:[a-f0-9]{24}$/i.test(h)).map((h) => new ObjectId(h.slice(8)));
      for (const u of await db.collection('users').find({ _id: { $in: ids } }, { projection: { email: 1 } }).toArray()) emails.set(`account:${u._id}`, u.email);
    }
    const addresses = new Map();
    const shared = sharedAddresses();
    for (const r of pool) {
      const account = r.holder.startsWith('account:') ? r.holder.slice(8) : null;
      const holderKeys = keys.filter((k) => (account ? String(k.user_id) === account : `key:${k._id}` === r.holder));
      const match = { $or: [{ api_key_id: { $in: holderKeys.map((k) => String(k._id)) } }, ...(account ? [{ user_id: account }] : [])], ...(hasWindow ? { ts: window } : {}) };
      addresses.set(r.holder, new Set(r.holder.startsWith('address:') ? [r.holder.slice(8)] : (await usage.distinct('ip_hash', match, { maxTimeMS: 120_000 })).filter((a) => a && !shared.has(a))));
      let first = null, last = null, pages = 0;
      for (const [id, t] of takes.get(r.holder)) if (found.has(id)) {
        pages += t.pages;
        if (t.first && (!first || t.first < first)) first = t.first;
        if (t.last && (!last || t.last > last)) last = t.last;
      }
      Object.assign(r, {
        pages_of_found: pages,
        first: first?.toISOString().slice(0, 10) ?? null,
        last: last?.toISOString().slice(0, 10) ?? null,
        keys: holderKeys.map((k) => ({ id: String(k._id), prefix: k.key_prefix, tier: k.tier, status: k.status, purpose: k.purpose ?? null, contact: k.contact ?? null })),
        ...(emails.has(r.holder) ? { email: emails.get(r.holder) } : {}),
      });
    }
    const allGroups = groupByAddress(addresses).map((members) => {
      const union = new Set();
      for (const h of members) for (const id of takes.get(h).keys()) union.add(id);
      const covered = [...union].filter((id) => found.has(id)).length;
      const best = Math.max(...members.map((h) => matchScore(pool.find((r) => r.holder === h))));
      return { members, covered, own: union.size, of_found: round(covered / found.size), of_own: round(covered / union.size), best_member_score: round(best) };
    });
    const groups = allGroups.filter((g) => matchScore(g) > 0 && matchScore(g) >= GROUP_GAIN * g.best_member_score).sort((a, b) => matchScore(b) - matchScore(a));
    const ranked = pool.slice(0, top);
    // Labels last: everything above keys on the raw holder.
    const label = (h) => holderLabel(h, flag('--emails'));
    for (const g of groups) g.members = g.members.map(label);
    for (const r of ranked) r.holder = label(r.holder);

    const result = {
      found_books: found.size, unknown_refs: unknown.length, ...(passagesArg ? { passages: passageReport } : {}),
      holders_with_any: allRanked.length, ranked, groups, groups_not_shown: allGroups.length - groups.length,
      not_seen: ['keyed connector calls made before their rows carried the book (book_ref, #2223 item B)', "the reader's page routes", ...(flag('--anon') ? [] : ['anonymous callers (--anon)'])],
    };
    if (flag('--json')) { console.log(JSON.stringify(result, null, 2)); return; }
    console.log(`\nFound set: ${found.size} books we hold${unknown.length ? ` (${unknown.length} names matched no book)` : ''}. ${result.holders_with_any} holders took at least one.`);
    for (const g of groups) console.log(`\nShare an address (${g.members.length} holders, among the best ${pool.length}): together ${g.covered} of the found books (of_found ${g.of_found}, of_own ${g.of_own})\n  ${g.members.join('\n  ')}`);
    console.log('\nrank  of_found  of_own  books  whole  pages    first       last        holder');
    ranked.forEach((r, i) => {
      console.log(`${String(i + 1).padStart(4)}  ${String(r.of_found).padEnd(8)}  ${String(r.of_own).padEnd(6)}  ${String(r.covered).padStart(5)}  ${String(r.whole).padStart(5)}  ${String(r.pages_of_found).padStart(7)}  ${r.first ?? '          '}  ${r.last ?? '          '}  ${r.holder}${r.email ? ` <${r.email}>` : ''}`);
      for (const k of r.keys) console.log(`${' '.repeat(70)}key ${k.prefix ?? k.id} ${k.tier ?? ''} ${k.status ?? ''}${k.purpose ? ` · ${k.purpose}` : ''}${k.contact ? ` · ${k.contact}` : ''}`);
    });
    if (result.groups_not_shown) console.log(`\n${result.groups_not_shown} other group(s) share an address but pooling them explains no more than their best member.`);
    if (found.size < FEW_BOOKS) console.log(`\nOnly ${found.size} found books: too few to tell holders apart. Give it more of the copy.`);
    console.log(`\nNot seen by this read: ${result.not_seen.join('; ')}.`);
    console.log('of_found = share of the found books this holder took. of_own = share of everything it took that is in the found set. A lead to check, not proof.');
  } finally { await client.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await main();
