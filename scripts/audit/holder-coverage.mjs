#!/usr/bin/env node
/**
 * PRIOR ART: scripts/audit/who-took.mjs (starts from a found copy and ranks holders against it; this
 * starts from the holders and needs no found copy. Its log loader, reference resolver, address grouping
 * and label masking are reused here), src/lib/dataset/key-report.ts and
 * scripts/maintenance/api-key-usage-monitor.mjs (pages per KEY, never books, never pooled by account or
 * address, and run only when someone opens the page). #2037 planned this view and nobody built it.
 *
 * holder-coverage — how much of the library each holder has taken lately (#2223 item E).
 *
 * Why: a daily page cap is not a library cap. A free key at 2,000 pages a day is 730,000 pages a year,
 * and the eight accounts of #2037 took 728 books in three weeks while every key stayed under its cap.
 * What tells a reader from a copier is not the rate but the total: how many books, and how many of
 * them whole.
 *
 * For each holder over the last --days (90): `books` = distinct books it took any page of; `whole` =
 * books it took at least 90% of, or took through the bulk door or as a download; `pages`. A holder is
 * an ACCOUNT (every key under one `api_keys.user_id` is pooled). Accounts that share an address are
 * also counted as one group, because #2037 was one person on eight accounts.
 *
 * A holder or group is OVER THE LINE at --whole-line whole books or --books-line books. With --alert,
 * one message a run goes to the quiet alarm topic: the week's summary, and any holder newly over a
 * line or grown to twice what it was when last reported. It stops nobody. A run that cannot measure
 * says so on the same topic and exits 2.
 *
 * What it cannot see, stated: the reader's page routes (rows name a page, not a book), anonymous
 * callers, and keyed connector calls made before their rows carried the book (`book_ref`).
 * Where it is rough, stated: the bulk log names the books in a call, not the pages of each, so every
 * book in a bulk call counts as whole; that log keeps a network, not an address, so two unrelated
 * holders in one cloud network can be pooled; and a hand-made key whose account is recorded as an
 * email address is a different holder from the same person's signed-in downloads. A group is a lead
 * for a person to check, not a finding. A key's purpose is printed only with --emails.
 *
 * Reads: api_usage, dataset_access_log, download_events, api_keys, books (secondary preferred).
 * Writes: nothing in a database. With --alert: the state file HOLDER_COVERAGE_STATE (default
 * /var/lib/sourcelibrary/holder-coverage.json) and one ntfy message. Holder names never leave the
 * machine: the message carries account ids or digests, and --emails is for a person at a terminal.
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/audit/holder-coverage.mjs           # table only
 *   node --env-file=.env.production.local scripts/audit/holder-coverage.mjs --alert   # cron
 *   node --env-file=.env.production.local scripts/audit/holder-coverage.mjs --alert --dry-run   # print the message, send nothing, keep the state
 *   options: --days N --whole-line N --books-line N --top N --emails --json
 *   --emails prints account addresses: keep that output out of GitHub (ops repo only).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MongoClient, ObjectId } from 'mongodb';
import { BULK_PAGES_ENDPOINT, WHOLE_BOOK_SHARE, groupByAddress, holderLabel, loadTakesRaw, resolveRefs, sharedAddresses } from './who-took.mjs';

/**
 * Whole books in the window that put a holder over the line. Measured 2026-12-13: of 2,340 holders in
 * 90 days, 168 had 10 whole books or more, 70 had 50, 16 had 100, 3 had 200. A free account may
 * download 20 books a day, so a reader can pass 50 in a season; 100 whole books is past reading.
 */
export const WHOLE_LINE = 100;
/** Distinct books touched in the window that put a holder over the line. Same measurement: 22 holders at 100 or more, 3 at 1,000. */
export const BOOKS_LINE = 1000;
/** A holder already reported is reported again when it reaches this many times its last reported count. */
export const REGROW = 2;
/** How many of the widest holders have their addresses compared. */
export const GROUP_POOL = 100;
export const DEFAULT_DAYS = 90;
const STATE_FILE = process.env.HOLDER_COVERAGE_STATE || '/var/lib/sourcelibrary/holder-coverage.json';

const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const pct = (n, of) => (of ? `${((100 * n) / of).toFixed(n / of < 0.01 ? 2 : 1)}%` : '?');

/**
 * One row per holder from its takes.
 * @param {Map<string, Map<string, {pages: number, whole: boolean, first: Date|null, last: Date|null}>>} takes holder -> book id -> take
 * @param {Map<string, number>} [bulkPages] holder -> pages from the bulk door, whose log names books per call, not pages per book
 * @returns {{holder: string, books: number, whole: number, pages: number, first: string|null, last: string|null}[]} widest first
 */
export function coverageRows(takes, bulkPages = new Map()) {
  const rows = [];
  for (const [holder, books] of takes) {
    let whole = 0, pages = bulkPages.get(holder) || 0, first = null, last = null;
    for (const t of books.values()) {
      if (t.whole) whole++;
      pages += t.pages || 0;
      if (t.first && (!first || t.first < first)) first = t.first;
      if (t.last && (!last || t.last > last)) last = t.last;
    }
    rows.push({ holder, books: books.size, whole, pages, first: first?.toISOString().slice(0, 10) ?? null, last: last?.toISOString().slice(0, 10) ?? null });
  }
  return rows.sort((a, b) => b.whole - a.whole || b.books - a.books);
}

/** Which line a row is over, or null. */
export function overLine(row, lines) {
  if (row.whole >= lines.whole) return 'whole';
  if (row.books >= lines.books) return 'books';
  return null;
}

/** The name a group is remembered under: the same members give the same name, in any order. */
export function groupId(members) {
  return `group:${createHash('sha256').update([...members].sort().join('|')).digest('hex').slice(0, 12)}`;
}

/**
 * Pool holders that share an address. A group is kept only when it is over a line and tells us
 * something its widest member does not: no member is over a line alone, or the union is much larger.
 * @param {Map<string, Set<string>>} addresses holder -> address hashes (and `net:` networks from the bulk log)
 * @param {Map<string, Map<string, {pages: number, whole: boolean}>>} takes
 * @param {{whole: number, books: number}} lines
 * @param {Map<string, number>} [bulkPages] as for coverageRows
 */
export function groupRows(addresses, takes, lines, bulkPages = new Map()) {
  const out = [];
  for (const members of groupByAddress(addresses)) {
    const union = new Map();
    for (const h of members) for (const [id, t] of takes.get(h) || []) {
      const cur = union.get(id) || union.set(id, { pages: 0, whole: false }).get(id);
      cur.pages += t.pages || 0;
      cur.whole ||= !!t.whole;
    }
    const whole = [...union.values()].filter((t) => t.whole).length;
    const pages = [...union.values()].reduce((n, t) => n + t.pages, 0) + members.reduce((n, h) => n + (bulkPages.get(h) || 0), 0);
    const row = { holder: groupId(members), members, books: union.size, whole, pages };
    if (!overLine(row, lines)) continue;
    const alone = members.map((h) => coverageRows(new Map([[h, takes.get(h) || new Map()]]))[0]);
    const bestWhole = Math.max(...alone.map((r) => r.whole)), bestBooks = Math.max(...alone.map((r) => r.books));
    const anyAlone = alone.some((r) => overLine(r, lines));
    if (!anyAlone || whole >= 1.5 * bestWhole || union.size >= 1.5 * bestBooks) out.push(row);
  }
  return out.sort((a, b) => b.whole - a.whole || b.books - a.books);
}

/**
 * The group in the last state that this one continues, if any. A group's name is a hash of its exact
 * members, and membership moves from week to week (a member's takes age out of the window, a new
 * address joins two holders), so the same ring would come back under a new name and be reported as
 * new every week. Two groups are the same ring when they share at least half of the smaller one.
 */
export function sameGroup(prev, members) {
  const mine = new Set(members);
  let best = null, bestShared = 0;
  for (const p of Object.values(prev)) {
    if (!Array.isArray(p?.members)) continue;
    const shared = p.members.filter((m) => mine.has(m)).length;
    if (shared > bestShared && shared * 2 >= Math.min(mine.size, p.members.length)) { best = p; bestShared = shared; }
  }
  return best;
}

/**
 * What is new since the last run, and the state to keep.
 * State: holder -> { whole, books, at, members? } as last REPORTED. A holder that fell back under both
 * lines is forgotten, so crossing again reports again. A group is matched to last time's by its
 * members (sameGroup), not by its name. Give it rows whose labels are already masked: the state is a
 * file on the box.
 * @param {{holder: string, books: number, whole: number, members?: string[]}[]} over rows over a line (holders and groups)
 */
export function newCrossings(over, prev, now = new Date()) {
  const state = {}, fresh = [];
  for (const r of over) {
    const p = prev[r.holder] ?? (r.members ? sameGroup(prev, r.members) : null);
    const grown = p && (r.whole >= Math.max(1, p.whole) * REGROW || r.books >= Math.max(1, p.books) * REGROW);
    const members = r.members ? { members: r.members } : {};
    if (!p || grown) {
      fresh.push({ ...r, was: p ? { whole: p.whole, books: p.books } : null });
      state[r.holder] = { whole: r.whole, books: r.books, at: now.toISOString().slice(0, 10), ...members };
    } else state[r.holder] = { whole: p.whole, books: p.books, at: p.at, ...members };
  }
  return { fresh, state };
}

/**
 * The rows as they may leave the machine: a holder whose account is recorded as an email address (a
 * hand-made key) becomes a digest, in the row's own name and in a group's members.
 */
export function maskRows(rows) {
  const mask = (h) => (h.startsWith('group:') ? h : holderLabel(h, false));
  return rows.map((r) => ({ ...r, holder: mask(r.holder), ...(r.members ? { members: r.members.map(mask) } : {}) }));
}

/** The one message of a run. Labels must already be masked. */
export function alertMessage({ days, library, holders, over, fresh, lines }) {
  const line = (r) => `${r.holder}${r.members ? ` (${r.members.length} accounts, one address or network)` : ''}: ${r.whole} whole books, ${r.books} books (${pct(r.books, library)} of the library), ${r.pages.toLocaleString('en-US')} pages${r.was ? `; was ${r.was.whole} whole, ${r.was.books} books` : ''}`;
  const title = fresh.length
    ? `Key holders: ${fresh.length} newly over the line`
    : `Key holders, last ${days} days: ${over.length} over the line, none new`;
  const body = [
    `${holders} holders took text in ${days} days. Over the line (${lines.whole} whole books or ${lines.books} books): ${over.length}.`,
    ...(fresh.length ? ['New or doubled since last reported:', ...fresh.slice(0, 8).map((r) => `- ${line(r)}`), ...(fresh.length > 8 ? [`- and ${fresh.length - 8} more`] : [])] : []),
    ...(over.length && !fresh.length ? [`Widest: ${line(over[0])}`] : []),
    'Nobody was stopped. Names: run scripts/audit/holder-coverage.mjs --emails.',
  ].join('\n');
  return { title, body, priority: fresh.length ? 'default' : 'low' };
}

function readState() { try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { return {}; } }
function writeState(st) { mkdirSync(dirname(STATE_FILE), { recursive: true }); writeFileSync(STATE_FILE, JSON.stringify(st, null, 1)); }

async function send({ title, body, priority }) {
  const { ntfyPost } = await import('../lib/ntfy-send.mjs');
  // No wake class: this goes to the quiet topic, which the morning digest reads (#1431).
  const res = await ntfyPost(null, { method: 'POST', headers: { Title: title, Priority: priority, Tags: 'books' }, body, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`ntfy HTTP ${res.status}`);
}

async function measure(db, { days, lines, note }) {
  const since = new Date(Date.now() - days * 864e5);
  const { keys, keyById, takesRaw } = await loadTakesRaw(db, { window: { $gte: since }, note });
  const holderOfKey = (id) => (keyById.get(id)?.user_id ? `account:${keyById.get(id).user_id}` : `key:${id}`);

  // Name every logged reference as a book id, and mark the books taken whole.
  const allRefs = new Set();
  for (const books of takesRaw.values()) for (const ref of books.keys()) allRefs.add(ref);
  const refMap = await resolveRefs(db, [...allRefs]);
  const ids = [...new Set(refMap.values())];
  const pagesCount = new Map();
  for (const part of chunk(ids, 2000)) {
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
  // The bulk door's pages are in its own log, with the network each call came from (the address cut
  // to its network, as that log stores it).
  const bulkPages = new Map(), bulkNets = new Map();
  for (const r of await db.collection('dataset_access_log').aggregate([
    { $match: { endpoint: BULK_PAGES_ENDPOINT, timestamp: { $gte: since } } },
    { $group: { _id: '$api_key_id', rows: { $sum: '$records_returned' }, nets: { $addToSet: '$ip_address' } } },
  ], { allowDiskUse: true, maxTimeMS: 300_000 }).toArray()) {
    const holder = holderOfKey(String(r._id));
    bulkPages.set(holder, (bulkPages.get(holder) || 0) + (r.rows || 0));
    const nets = bulkNets.get(holder) || bulkNets.set(holder, new Set()).get(holder);
    for (const n of r.nets || []) if (n) nets.add(`net:${n}`);
  }
  const rows = coverageRows(takes, bulkPages);

  // Addresses of the widest holders, by either measure, then the groups that share one.
  const pool = new Set([...rows.slice(0, GROUP_POOL), ...[...rows].sort((a, b) => b.books - a.books).slice(0, GROUP_POOL)].map((r) => r.holder));
  const usage = db.collection('api_usage');
  const addresses = new Map();
  const shared = sharedAddresses();
  for (const holder of pool) {
    const account = holder.startsWith('account:') ? holder.slice(8) : null;
    const holderKeys = keys.filter((k) => (account ? String(k.user_id) === account : `key:${k._id}` === holder));
    const match = { $or: [{ api_key_id: { $in: holderKeys.map((k) => String(k._id)) } }, ...(account ? [{ user_id: account }] : [])], ts: { $gte: since } };
    // An assistant's connector address is shared by everyone who uses that assistant: never a reason to pool.
    addresses.set(holder, new Set([...(await usage.distinct('ip_hash', match, { maxTimeMS: 120_000 })), ...(bulkNets.get(holder) || [])].filter((a) => a && !shared.has(a))));
  }
  const groups = groupRows(addresses, takes, lines, bulkPages);
  // The canonical "live" filter (visibility-and-stats.md): what a reader can open.
  const library = await db.collection('books').countDocuments({ visible: true, pages_count: { $gt: 0 } });
  if (!library) throw new Error('the library counted as 0 books: refusing to report shares of nothing');
  return { rows, groups, library, keys, since };
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const flag = (name) => argv.includes(name);
  const days = Number(opt('--days')) || DEFAULT_DAYS;
  const lines = { whole: Number(opt('--whole-line')) || WHOLE_LINE, books: Number(opt('--books-line')) || BOOKS_LINE };
  const top = Number(opt('--top')) || 20;
  const alert = flag('--alert');
  const note = (...a) => console.error(...a);
  const stamp = new Date().toISOString();

  let client;
  try {
    // Long log scans: keep them off the primary that serves readers.
    client = await MongoClient.connect(process.env.MONGODB_URI, { readPreference: 'secondaryPreferred' });
    const db = client.db(process.env.MONGODB_DB || 'bookstore');
    const { rows, groups, library, keys } = await measure(db, { days, lines, note });

    const emails = new Map();
    if (flag('--emails')) {
      const accountIds = rows.slice(0, top).map((r) => r.holder).filter((h) => /^account:[a-f0-9]{24}$/i.test(h)).map((h) => new ObjectId(h.slice(8)));
      for (const u of await db.collection('users').find({ _id: { $in: accountIds } }, { projection: { email: 1 } }).toArray()) emails.set(`account:${u._id}`, u.email);
    }
    const label = (h) => (h.startsWith('group:') ? h : holderLabel(h, flag('--emails')));
    const keysOf = (h) => {
      const account = h.startsWith('account:') ? h.slice(8) : null;
      return keys.filter((k) => (account ? String(k.user_id) === account : `key:${k._id}` === h))
        .map((k) => ({ tier: k.tier ?? null, status: k.status ?? null, capped: (k.rate_limit?.pages_per_day ?? 0) > 0 || k.tier === 'explorer', purpose: (flag('--emails') && k.purpose) || null }));
    };
    const over = [...rows, ...groups].filter((r) => overLine(r, lines)).sort((a, b) => b.whole - a.whole || b.books - a.books);
    const result = {
      at: stamp, days, lines, library, holders: rows.length,
      over: over.map((r) => ({ ...r, holder: label(r.holder), over: overLine(r, lines), ...(r.members ? { members: r.members.map(label) } : { keys: keysOf(r.holder) }) })),
      top: rows.slice(0, top).map((r) => ({ ...r, holder: label(r.holder), ...(emails.has(r.holder) ? { email: emails.get(r.holder) } : {}), keys: keysOf(r.holder) })),
      not_seen: ["the reader's page routes", 'anonymous callers', 'keyed connector calls made before their rows carried the book (book_ref)'],
    };

    if (flag('--json')) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`\n${stamp} · last ${days} days · ${rows.length} holders took text · library ${library.toLocaleString('en-US')} books · line: ${lines.whole} whole books or ${lines.books} books`);
      console.log('\n whole   books  of library     pages  first       last        holder');
      for (const r of result.top) {
        console.log(`${String(r.whole).padStart(6)}  ${String(r.books).padStart(6)}  ${pct(r.books, library).padStart(10)}  ${String(r.pages).padStart(8)}  ${r.first ?? '          '}  ${r.last ?? '          '}  ${r.holder}${r.email ? ` <${r.email}>` : ''}${overLine(r, lines) ? '  OVER' : ''}`);
        for (const k of r.keys) console.log(`${' '.repeat(62)}key ${k.tier ?? ''} ${k.status ?? ''} ${k.capped ? 'capped' : 'NO CAP'}${k.purpose ? ` · ${k.purpose}` : ''}`);
      }
      for (const g of groups) console.log(`\nShare an address or network (${g.members.length} accounts): together ${g.whole} whole books, ${g.books} books, ${g.pages} pages  OVER\n  ${g.members.map(label).join('\n  ')}`);
      console.log(`\n${over.length} over the line. Not seen by this read: ${result.not_seen.join('; ')}.`);
    }

    if (alert) {
      // Labels are masked here whatever --emails says: this text goes to a topic other people can read,
      // and the state to a file on the box.
      const masked = maskRows(over);
      const { fresh, state } = newCrossings(masked, readState());
      const message = alertMessage({ days, library, holders: rows.length, over: masked, fresh, lines });
      if (flag('--dry-run')) console.log(`\n--dry-run, not sent (priority ${message.priority}):\n${message.title}\n${message.body}`);
      else {
        try { await send(message); } catch (e) {
          // Measured, but nobody was told: say so and leave the state, so the next run reports the same holders.
          console.error(`${stamp} holder-coverage measured (${fresh.length} new, ${over.length} over the line) but the message could not be sent: ${e.message}`);
          process.exitCode = 2;
          return;
        }
        // A state that cannot be written is its own failure, not a failed measurement: the message went,
        // and the next run will report the same holders again.
        try { writeState(state); } catch (e) {
          console.error(`${stamp} holder-coverage sent its message but could not write ${STATE_FILE}: ${e.message}. The next run repeats it.`);
          process.exitCode = 2;
          return;
        }
        console.log(`${stamp} sent: ${fresh.length} new, ${over.length} over the line`);
      }
    }
  } catch (e) {
    console.error(`${stamp} holder-coverage could not measure: ${e?.stack || e}`);
    if (alert && !flag('--dry-run')) {
      // "Could not measure" is as loud as a finding (alarms-and-probes.md).
      await send({ title: 'Key holders: the weekly count could not be made', body: `holder-coverage failed: ${String(e?.message || e).split('\n')[0].slice(0, 300)}. Nothing is known about this week until it runs.`, priority: 'default' }).catch((err) => console.error(`and the message could not be sent: ${err.message}`));
    }
    process.exitCode = 2;
  } finally { await client?.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await main();
