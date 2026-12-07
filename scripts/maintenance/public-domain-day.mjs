#!/usr/bin/env node
/**
 * PRIOR ART: scripts/maintenance/publish-held-chinese-8053.mjs (setPublicationMany over a stated list, one-off, no
 * date), unhide-best-partners.mjs (partner unhide, no rights handling). Neither releases a book on the date its
 * copyright ends, and nothing in scripts/ schedules one.
 *
 * public-domain-day — publish rights-withheld books on the day they enter the public domain (#557).
 *
 * The list is scripts/maintenance/public-domain-day.json: [{ id, release_on: 'YYYY-MM-DD', why }].
 * `release_on` is the first day the edition we hold is public domain in BOTH the US and the EU (life+70, the rule
 * of the shorter term for non-EU works, URAA restoration for foreign works published 1931+). Each entry was read
 * from the book's own title page; the evidence is in the private ops repo (rights/2026-11-19-pd-verdicts*).
 *
 * Each run publishes every entry whose date has arrived, if the book is still withheld ONLY for rights:
 *   - never a Kloss Collection book (Derek, 2026-11-19), whatever the list says;
 *   - never a book whose withholding reason is not rights-class (duplicate, quality, ...): that is a curator's call;
 *   - a book already public is left alone (the run is idempotent, so the cron can fire every 1 January);
 *   - a book withdrawn by anyone else after its entry was decided (`decided_on`, default 2026-11-19) is skipped:
 *     a later takedown or curator's hide outranks a verdict made before it.
 * It writes through setPublicationMany with { override: 'rights-cleared', issue: 557 }, which records one
 * publication_event per book and evicts the cached 404s.
 *
 *   node --env-file=.env.production.local scripts/maintenance/public-domain-day.mjs              dry run, today
 *   ... --date=2027-01-01                                                                        dry run as of a date
 *   ... --apply                                                                                  publish (today only)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient, ObjectId } from 'mongodb';
import { setPublicationMany, legacyPublication, mapLegacyReason } from '../lib/publication.mjs';
import { ntfyPost, ntfyUrl } from '../lib/ntfy-send.mjs';

const ISSUE = 557;
const BY = 'script:public-domain-day';
const LIST = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public-domain-day.json');
const KLOSS = /Kloss/i;
const DEFAULT_DECIDED_ON = '2026-11-19';

const APPLY = process.argv.includes('--apply');
const dateArg = process.argv.find((a) => a.startsWith('--date='))?.slice(7);
const today = new Date().toISOString().slice(0, 10);
const asOf = dateArg ?? today;
if (APPLY && asOf > today) {
  console.error(`refusing --apply as of ${asOf}: that date has not arrived (today ${today})`);
  process.exit(2);
}

/** Withheld for rights and nothing else, judged from the current publication (or its legacy fields). */
function withheldOnlyForRights(book) {
  const pub = legacyPublication(book);
  if (book.duplicate_of) return false;
  // publication says public but the book is not served: judge by the legacy reason it is actually held under.
  if (pub.state === 'public') return /rights|copyright/i.test(book.hidden_reason ?? '');
  if (pub.state === 'takedown') return true;
  if (pub.reason === 'rights') return true;
  return mapLegacyReason(book.hidden_reason).reason === 'rights' || /rights|copyright/i.test(book.hidden_reason ?? '');
}

const list = JSON.parse(fs.readFileSync(LIST, 'utf8'));
const due = list.filter((e) => e.release_on <= asOf);
console.log(`${list.length} listed, ${due.length} due as of ${asOf}${APPLY ? '' : ' (dry run)'}`);
if (!due.length) process.exit(0);

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
try {
  const db = client.db('bookstore');
  const ids = due.map((e) => e.id);
  const books = await db.collection('books')
    .find({ $or: [{ id: { $in: ids } }, { _id: { $in: ids.filter((i) => /^[0-9a-f]{24}$/.test(i)).map((i) => new ObjectId(i)) } }] },
      { projection: { id: 1, title: 1, visible: 1, hidden: 1, hidden_reason: 1, publication: 1, duplicate_of: 1, contributing_library: 1, pages_count: 1 } })
    .toArray();
  const byId = new Map(books.map((b) => [b.id ?? String(b._id), b]));

  // A book someone withdrew AFTER its entry was decided (a holder's complaint, a curator's hide) is not ours to
  // undo: the list's verdict predates that decision. `decided_on` defaults to the day the list was first written.
  const lastWithdrawal = new Map();
  for (const ev of await db.collection('publication_events')
    .find({ book_id: { $in: ids }, to: { $ne: 'public' }, by: { $ne: BY } }, { projection: { book_id: 1, at: 1 } }).toArray()) {
    if (!lastWithdrawal.has(ev.book_id) || ev.at > lastWithdrawal.get(ev.book_id)) lastWithdrawal.set(ev.book_id, ev.at);
  }

  // Page images we serve ourselves (R2). A provider copy is not enough: Internet Archive lending scans answer 403
  // for every page image, so publishing one shows readers empty pages (three of the first 25 did, 2026-11-20).
  const ownImages = new Map();
  for (const r of await db.collection('pages').aggregate([
    { $match: { book_id: { $in: ids }, $or: [{ display_photo: { $exists: true } }, { archived_photo: { $exists: true } }] } },
    { $group: { _id: '$book_id', n: { $sum: 1 } } },
  ]).toArray()) ownImages.set(r._id, r.n);

  const go = [];
  const skip = { missing: [], kloss: [], already_public: [], not_rights_only: [], withdrawn_after_decision: [], no_own_images: [] };
  for (const e of due) {
    const b = byId.get(e.id);
    if (!b) { skip.missing.push(e.id); continue; }
    if (KLOSS.test(b.contributing_library ?? '')) { skip.kloss.push(e.id); continue; }
    // Served means `visible: true` — what the reader gate reads. A `publication.state` of public on a book with
    // `visible: false` is a stale copy, not a published book (two Loebs were, 2026-11-20).
    if (b.visible === true) { skip.already_public.push(e.id); continue; }
    const decidedEnd = new Date(`${e.decided_on ?? DEFAULT_DECIDED_ON}T23:59:59Z`);
    if (lastWithdrawal.get(e.id) > decidedEnd) { skip.withdrawn_after_decision.push(e.id); continue; }
    if (!withheldOnlyForRights(b)) { skip.not_rights_only.push(`${e.id} (${b.hidden_reason ?? b.publication?.reason})`); continue; }
    if ((ownImages.get(e.id) ?? 0) < 0.9 * (b.pages_count ?? 0) || !b.pages_count) {
      skip.no_own_images.push(`${e.id} (${ownImages.get(e.id) ?? 0}/${b.pages_count ?? 0})`); continue;
    }
    go.push(e);
  }
  for (const e of go) console.log(`  publish ${e.id}  ${e.release_on}  ${(byId.get(e.id).title ?? '').slice(0, 60)} — ${e.why}`);
  for (const [k, v] of Object.entries(skip)) if (v.length) console.log(`  skip ${k}: ${v.length}${v.length <= 10 ? ' ' + v.join(', ') : ''}`);

  if (!APPLY || !go.length) { console.log(APPLY ? 'nothing to publish' : `dry run: would publish ${go.length}`); process.exit(0); }

  // One call per release date so each book's note names its own date.
  const result = { written: [], unchanged: [], skipped: [], refused: [], not_found: [] };
  let evictionFailed = null;
  for (const date of [...new Set(go.map((e) => e.release_on))].sort()) {
    const batch = go.filter((e) => e.release_on === date).map((e) => e.id);
    const r = await setPublicationMany(db, batch, {
      state: 'public', by: BY, issue: ISSUE, override: 'rights-cleared',
      note: `public domain in the US and EU from ${date} (#${ISSUE})`,
    });
    for (const k of Object.keys(result)) result[k].push(...r[k]);
    if (r.eviction && !r.eviction.ok) evictionFailed = r.eviction.followUp;
  }
  console.log(`written ${result.written.length}, unchanged ${result.unchanged.length}, refused ${result.refused.length}, not_found ${result.not_found.length}`);
  if (evictionFailed) console.error(`eviction failed; run:\n${evictionFailed}`);

  try {
    await ntfyPost(ntfyUrl(), {
      method: 'POST',
      headers: { Title: `Public domain day: ${result.written.length} book(s) published`, Tags: 'books', Priority: '2' },
      body: `public-domain-day ${asOf}: published ${result.written.length}, refused ${result.refused.length}${evictionFailed ? ', EVICTION FAILED' : ''}. #${ISSUE}`,
    }, { src: 'public-domain-day' });
  } catch { /* the publish already happened; the log above is the record */ }
  if (result.refused.length || evictionFailed) process.exitCode = 1;
} finally {
  await client.close();
}
