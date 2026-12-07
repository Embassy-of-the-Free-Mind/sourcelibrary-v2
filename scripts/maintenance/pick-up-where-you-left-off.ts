/**
 * "Pick up where you left off" (#77 item 2): one note to a reader who opened a
 * book 7 to 14 days ago and has not read since. It names the book and the page
 * they stopped at and two books related to it.
 *
 * PRIOR ART: scripts/maintenance/apologize-welcome-loop-2026-07.mjs — the
 * one-at-a-time Resend send with a dry-run default and a double-send stamp;
 * this copies its shape, but that script mails a frozen list about one incident.
 * scripts/send-user-broadcast.mjs — cohorts by sign-up date into a Resend
 * audience and a broadcast; a broadcast cannot carry a per-reader book and page.
 * scripts/feedback/notify-addressed-feedback.mjs — replies to feedback.
 * None builds a list from reading history.
 *
 * NOTHING IS SENT BY DEFAULT. With no flag this prints counts and five sample
 * rows with the address redacted, and writes nothing anywhere.
 *
 *   npx tsx --env-file=.env.production.local scripts/maintenance/pick-up-where-you-left-off.ts
 *   ... --show-copy                 # also print one rendered letter (sample 1, no address)
 *   ... --test you@example.org      # send sample 1's letter to that one address, subject prefixed [TEST]
 *   ... --send --limit 5            # send to at most 5 readers (irreversible)
 *   ... --send                      # send to everyone on the list (irreversible)
 *
 * There is NO crontab line for this and none should be added until Derek has
 * read the copy (src/lib/email-templates.ts, renderPickUpEmail) and a small
 * `--send --limit 5` has gone out and been looked at.
 *
 * WHO IS SKIPPED, in this order (each is counted in the dry run):
 *   - read again more than 24h after the first read       (src/lib/pick-up-cohort.ts)
 *   - only read inside a partner reading room             (tenant-lockdown.md)
 *   - no account, or an address that is a test artifact
 *   - `users.email_prefs.digest === false`                (src/lib/email-prefs.ts)
 *   - unsubscribed in any Resend audience                 (the daily job copies that to the account only once a day)
 *   - already sent this note                              (`email_sends`, below)
 *   - the book is no longer public, has no pages, or belongs to a reading room
 *   - fewer than two related books that are public, readable in English, and a different work
 *
 * RELATED BOOKS come from getRelatedBooks() (src/lib/related-books.ts), the
 * ranker behind the rail on every book page. This script only filters its
 * output (public, readable in English, not another scan of the same work); it
 * does not rank.
 *
 * LEDGER: `email_sends` { user_id, kind: 'pick-up', book_id, page, status,
 * claimed_at, sent_at, resend_id }, unique on (user_id, kind). A reader gets
 * this note once, ever. The row is CLAIMED before the send (the unique index is
 * the gate, so two runs at once cannot both mail the same reader) and marked
 * sent after Resend accepts it; a refused send releases the claim. A crash in
 * between leaves a 'claimed' row and that reader is not mailed again. The
 * collection and its index are created on the first --send, never in a dry run.
 *
 * The unsubscribe link is signed with AUTH_SECRET. It must be PRODUCTION's
 * secret or the link will not verify on the site; --send refuses without one.
 *
 * Env: MONGODB_URI, SUPABASE_URL + key (related books), RESEND_API_KEY and
 * AUTH_SECRET (required for --send and --test).
 */
import { MongoClient, ObjectId, type Db } from 'mongodb';
import { pickUpCandidate, isSendableAddress, PICK_UP_WINDOW, type ReadingRow, type PickUpSkip } from '../../src/lib/pick-up-cohort';
import { getRelatedBooks } from '../../src/lib/related-books';
import { renderPickUpEmail, type PickUpBook, type RenderedEmail } from '../../src/lib/email-templates';
import { wantsDigest, unsubscribeUrl, oneClickUnsubscribeUrl, listResendUnsubscribed } from '../../src/lib/email-prefs';
import { tagEmailLinks } from '../../src/lib/email-utm';

const KIND = 'pick-up';
const SITE = 'https://sourcelibrary.org';
const FROM = process.env.EMAIL_FROM || 'Derek at Source Library <derek@sourcelibrary.org>';
const REPLY_TO = process.env.EMAIL_REPLY_TO || 'derek@sourcelibrary.org';
const DAY = 24 * 60 * 60 * 1000;

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const doSend = args.includes('--send');
const showCopy = args.includes('--show-copy');
const testTo = flag('--test');
const limit = flag('--limit') ? parseInt(flag('--limit') as string, 10) : Infinity;

type Skip = PickUpSkip | 'no-account' | 'bad-address' | 'opted-out' | 'resend-unsubscribed' | 'already-sent' | 'book-not-public' | 'too-few-related';

interface Item {
  userId: string;
  email: string;
  firstName: string;
  book: PickUpBook & { id: string };
  page: number;
  firstReadAt: Date;
  related: PickUpBook[];
}

const bookPath = (b: { slug?: string | null; id: string }) => `${SITE}/book/${b.slug || b.id}`;
const yearOf = (b: { published?: unknown; year?: unknown }): number | null =>
  Number(String(b.published ?? '').match(/\d{3,4}/)?.[0]) || (typeof b.year === 'number' ? b.year : null) || null;

/** A title reduced to its first words, so two scans of one book compare equal. */
const foldTitle = (t: unknown) =>
  String(t || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').slice(0, 5).join(' ');

/** Public, has pages, and not a reading room's book: the canonical "live" filter plus the tenant rule. */
const LIVE = { visible: true, pages_count: { $gt: 0 }, tenantId: { $in: [null, ''] } } as const;

async function buildList(db: Db, now: Date) {
  const skips: Partial<Record<Skip, number>> = {};
  const skip = (s: Skip) => { skips[s] = (skips[s] || 0) + 1; };

  // 1) Accounts whose first read falls in the window. reading_history is small
  //    (about 21K rows) and has only the _id index; one grouped pass is fine.
  const inWindow = await db.collection('reading_history').aggregate<{ _id: string }>([
    { $group: { _id: '$user_id', first: { $min: '$started_at' } } },
    { $match: { first: { $gte: new Date(now.getTime() - PICK_UP_WINDOW.maxDays * DAY), $lt: new Date(now.getTime() - PICK_UP_WINDOW.minDays * DAY) } } },
  ]).toArray();
  const userIds = inWindow.map((x) => x._id).filter((x) => typeof x === 'string' && x);

  // 2) Every row of those accounts, then the pure rule.
  const rowsBy = new Map<string, ReadingRow[]>();
  const rows = await db.collection('reading_history')
    .find({ user_id: { $in: userIds } }, { projection: { user_id: 1, book_id: 1, last_page_number: 1, started_at: 1, updated_at: 1, tenantId: 1 } })
    .toArray();
  for (const r of rows as unknown as ReadingRow[]) {
    if (!rowsBy.has(r.user_id)) rowsBy.set(r.user_id, []);
    rowsBy.get(r.user_id)!.push(r);
  }
  const picked: Array<{ userId: string; book_id: string; page: number; first: Date }> = [];
  for (const [userId, rs] of rowsBy) {
    const c = pickUpCandidate(rs, now);
    if (c.ok) picked.push({ userId, book_id: c.book_id, page: c.page, first: c.first_read_at });
    else skip(c.skip);
  }
  const noReturn = picked.length;

  // 3) The account: exists, has a usable address, has not said no.
  const oids = picked.filter((p) => ObjectId.isValid(p.userId)).map((p) => new ObjectId(p.userId));
  const users = await db.collection('users')
    .find({ _id: { $in: oids } }, { projection: { email: 1, name: 1, email_prefs: 1 } })
    .toArray();
  const userBy = new Map(users.map((u) => [String(u._id), u]));

  // Unsubscribes made through a broadcast link reach the account once a day.
  // Read Resend directly so that gap cannot reach a reader. Without a key the
  // dry run says so; a send refuses (see main).
  let resendUnsub: Set<string> | null = null;
  if (process.env.RESEND_API_KEY) resendUnsub = await listResendUnsubscribed();

  // The ledger. Absent collection reads as empty, which is the truth before the first send.
  const sentIds = new Set(
    (await db.collection('email_sends').find({ kind: KIND, user_id: { $in: picked.map((p) => p.userId) } }, { projection: { user_id: 1 } }).toArray())
      .map((r) => String(r.user_id)),
  );

  const eligible: Array<(typeof picked)[number] & { email: string; firstName: string }> = [];
  for (const p of picked) {
    const u = userBy.get(p.userId);
    if (!u) { skip('no-account'); continue; }
    const email = String(u.email || '').trim().toLowerCase();
    if (!isSendableAddress(email)) { skip('bad-address'); continue; }
    if (!wantsDigest(u)) { skip('opted-out'); continue; }
    if (resendUnsub?.has(email)) { skip('resend-unsubscribed'); continue; }
    if (sentIds.has(p.userId)) { skip('already-sent'); continue; }
    eligible.push({ ...p, email, firstName: String(u.name || '').trim().split(/\s+/)[0] || '' });
  }

  // 4) The book, and two related ones. Related lookups are cached per book:
  //    several readers stop in the same book.
  const bookIds = [...new Set(eligible.map((p) => p.book_id))];
  const books = await db.collection('books')
    .find({ id: { $in: bookIds }, ...LIVE }, { projection: { id: 1, slug: 1, title: 1, display_title: 1, author: 1, published: 1, year: 1, categories: 1, collections: 1, language: 1, place_published: 1, work_id: 1 } })
    .toArray();
  const bookBy = new Map(books.map((b) => [String(b.id), b]));

  const relatedCache = new Map<string, PickUpBook[]>();
  const relatedFor = async (b: (typeof books)[number]): Promise<PickUpBook[]> => {
    const id = String(b.id);
    if (relatedCache.has(id)) return relatedCache.get(id)!;
    const ranked = await getRelatedBooks(
      { id, author: b.author, categories: b.categories, collections: b.collections, language: b.language, year: yearOf(b), place: b.place_published },
      () => true, // the cover test is for the on-page rail; the note shows no covers
      12,
    );
    // Keep the ranker's order. Drop what this reader could not read in English,
    // then confirm against Mongo that each is still public (the catalog is a
    // synced copy) and not a reading room's book.
    const readable = ranked.filter((r) => (r.pages_translated || 0) > 0 || /^english$/i.test(r.language || ''));
    const liveDocs = await db.collection('books')
      .find({ id: { $in: readable.map((r) => r.id) }, ...LIVE }, { projection: { id: 1, work_id: 1 } })
      .toArray();
    const workOf = new Map(liveDocs.map((x) => [String(x.id), x.work_id ? String(x.work_id) : null]));
    // "Two others" must be two OTHER books: not another scan of the one they
    // were reading, and not two scans of the same work (work-identity.md).
    // Same work_id, or the same title once folded, counts as the same book.
    const seenWorks = new Set<string>(b.work_id ? [String(b.work_id)] : []);
    const seenTitles = new Set<string>([foldTitle(b.display_title || b.title)]);
    const distinct = readable.filter((r) => {
      if (!workOf.has(r.id)) return false;
      const w = workOf.get(r.id);
      const t = foldTitle(r.display_title || r.title);
      if ((w && seenWorks.has(w)) || seenTitles.has(t)) return false;
      if (w) seenWorks.add(w);
      seenTitles.add(t);
      return true;
    });
    const out = distinct.slice(0, 2).map((r) => ({
      title: r.display_title || r.title,
      author: r.author,
      year: r.year,
      url: bookPath(r),
    }));
    relatedCache.set(id, out);
    return out;
  };

  const items: Item[] = [];
  for (const p of eligible) {
    const b = bookBy.get(p.book_id);
    if (!b) { skip('book-not-public'); continue; }
    const related = await relatedFor(b);
    if (related.length < 2) { skip('too-few-related'); continue; }
    items.push({
      userId: p.userId,
      email: p.email,
      firstName: p.firstName,
      book: {
        id: String(b.id),
        title: b.display_title || b.title,
        author: b.author,
        year: yearOf(b),
        // /page-number/N resolves to the nearest page if the exact one has gone.
        url: `${bookPath(b as { slug?: string; id: string })}/page-number/${p.page}`,
      },
      page: p.page,
      firstReadAt: p.first,
      related,
    });
  }

  return { inWindow: userIds.length, noReturn, items, skips, resendChecked: resendUnsub !== null };
}

function letter(item: Item, base = SITE): RenderedEmail {
  const unsub = unsubscribeUrl(item.userId, base);
  if (!unsub) throw new Error('AUTH_SECRET not set: cannot sign the unsubscribe link');
  const r = renderPickUpEmail({
    firstName: item.firstName,
    book: item.book,
    page: item.page,
    firstReadAt: item.firstReadAt,
    related: item.related,
    unsubscribeUrl: unsub,
  });
  // Tag our own links so the clicks are countable (src/lib/email-utm.ts). The
  // unsubscribe link is left clean: it is already tagged by its own path.
  const [body, footer] = r.html.split('<p style="margin:24px 0 0');
  return { ...r, html: tagEmailLinks(body, 'pick-up') + (footer !== undefined ? `<p style="margin:24px 0 0${footer}` : '') };
}

async function main() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI not set');
  const sending = doSend || !!testTo;
  if (sending) {
    if (!process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY not set: refusing to send without the Resend unsubscribe check');
    if (!process.env.AUTH_SECRET && !process.env.NEXTAUTH_SECRET) throw new Error('AUTH_SECRET not set: the unsubscribe link could not be signed');
  }
  if (doSend && testTo) throw new Error('--send and --test together: pick one');
  if (flag('--limit') && !(limit >= 1)) throw new Error('--limit needs a positive number');

  const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2 });
  await client.connect();
  const db = client.db('bookstore'); // prod DB; the connection-string default is not it
  try {
    const now = new Date();
    const { inWindow, noReturn, items, skips, resendChecked } = await buildList(db, now);

    console.log(`first read ${PICK_UP_WINDOW.minDays}-${PICK_UP_WINDOW.maxDays} days ago : ${inWindow} accounts`);
    console.log(`  read again later (returned)   : ${skips.returned || 0}`);
    console.log(`  did not return                : ${noReturn}`);
    for (const k of ['reading-room-only', 'no-page', 'no-account', 'bad-address', 'opted-out', 'resend-unsubscribed', 'already-sent', 'book-not-public', 'too-few-related'] as Skip[]) {
      if (skips[k]) console.log(`    skipped, ${k.padEnd(22)}: ${skips[k]}`);
    }
    if (!resendChecked) console.log('    (Resend unsubscribes NOT checked: no RESEND_API_KEY. A send would refuse.)');
    console.log(`  WOULD RECEIVE THE NOTE        : ${items.length}`);
    console.log(`  distinct books named          : ${new Set(items.map((i) => i.book.id)).size}\n`);

    console.log('five sample rows (address redacted):');
    for (const i of items.slice(0, 5)) {
      console.log(`  [redacted] first read ${i.firstReadAt.toISOString().slice(0, 10)} | ${i.book.url} | related: ${i.related.map((r) => r.url.replace(`${SITE}/book/`, '')).join(', ')}`);
    }

    if (showCopy && items[0]) {
      const haveSecret = !!(process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET);
      const r = haveSecret
        ? letter({ ...items[0], firstName: 'Ada' })
        : renderPickUpEmail({ ...items[0], firstName: 'Ada', unsubscribeUrl: `${SITE}/email/unsubscribe?u=…&t=…` });
      console.log(`\n===== the letter (sample 1, name replaced, unsubscribe link elided) =====\nSubject: ${r.subject}\n\n${r.text.replace(/\/email\/unsubscribe\?\S+/, '/email/unsubscribe?u=…&t=…')}`);
    }

    if (!sending) {
      console.log('\nDRY RUN: nobody emailed, nothing written. --send is required to send.');
      return;
    }

    const { Resend } = await import('resend');
    const resend = new Resend(process.env.RESEND_API_KEY);

    if (testTo) {
      if (!items[0]) throw new Error('no sample to send');
      const r = letter(items[0]);
      const res = await resend.emails.send({ from: FROM, replyTo: REPLY_TO, to: testTo, subject: `[TEST] ${r.subject}`, text: r.text, html: r.html });
      console.log(`\ntest send: ${res.error ? `FAILED ${JSON.stringify(res.error)}` : `ok id=${res.data?.id}`} (the unsubscribe link in it belongs to the sampled reader: do not click it)`);
      return;
    }

    const ledger = db.collection('email_sends');
    await ledger.createIndex({ user_id: 1, kind: 1 }, { unique: true });
    const batch = items.slice(0, limit);
    console.log(`\nSENDING to ${batch.length}${batch.length < items.length ? ` of ${items.length} (--limit)` : ''}`);
    let sent = 0, failed = 0, raced = 0;
    for (const i of batch) {
      // Claim first. The unique index is the gate, not the read in buildList.
      try {
        await ledger.insertOne({ user_id: i.userId, kind: KIND, book_id: i.book.id, page: i.page, status: 'claimed', claimed_at: new Date() });
      } catch (e) {
        if ((e as { code?: number }).code === 11000) { raced++; continue; }
        throw e;
      }
      const r = letter(i);
      const oneClick = oneClickUnsubscribeUrl(i.userId);
      const res = await resend.emails.send({
        from: FROM, replyTo: REPLY_TO, to: i.email, subject: r.subject, text: r.text, html: r.html,
        headers: oneClick ? { 'List-Unsubscribe': `<${oneClick}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : undefined,
      });
      if (res.error) {
        failed++;
        await ledger.deleteOne({ user_id: i.userId, kind: KIND, status: 'claimed' }); // release: Resend refused it, nothing went out
        console.error(`  FAIL …${i.userId.slice(-6)}: ${JSON.stringify(res.error)}`);
      } else {
        sent++;
        await ledger.updateOne({ user_id: i.userId, kind: KIND }, { $set: { status: 'sent', sent_at: new Date(), resend_id: res.data?.id || null } });
        console.log(`  sent …${i.userId.slice(-6)} (${res.data?.id})`);
      }
      await new Promise((res2) => setTimeout(res2, 600)); // Resend allows two requests a second
    }
    console.log(`\ndone: ${sent} sent, ${failed} failed, ${raced} already claimed by another run`);
  } finally {
    await client.close();
  }
}

main().then(() => process.exit(0)).catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
