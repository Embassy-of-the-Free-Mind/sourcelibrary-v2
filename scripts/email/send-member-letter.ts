/**
 * Send a newsletter body to members ONE AT A TIME, in random batches, with the
 * site's own unsubscribe link. Dry run by default.
 *
 * WHY THIS EXISTS. A Resend broadcast is refused while the account holds more
 * contacts than the plan allows ("Your team has 11,822 contacts, above your
 * plan's limit of 10,000", 2026-12-12), and a letter to ten thousand members is
 * better sent in batches over days than in one go. Resend allows a newsletter
 * through the ordinary /emails API when the sender carries its own visible
 * unsubscribe link and the List-Unsubscribe headers (resend.com/pricing, FAQ),
 * and the site already has both (src/lib/email-prefs.ts, built for the
 * pick-up reminder). This is that path for an authored letter.
 *
 * Prior art read first: scripts/maintenance/pick-up-where-you-left-off.ts (the
 * claim-then-send ledger and the unsubscribe headers, copied here; it sends a
 * generated reminder, not a body file) and scripts/email/send-test.mjs (one
 * proof to one address through the broadcast shell; it cannot reach a member).
 *
 *   npx tsx --env-file=.env.production.local scripts/email/send-member-letter.ts \
 *     --body scripts/email/year-end-2026-1.body.html \
 *     --subject "Help us keep Source Library free!" --batch 1
 *
 *   add  --test you@example.org   one [TEST] copy to one address, nothing recorded
 *   add  --send                   send the batch
 *   add  --new-campaign           needed with --send when this campaign has sent nothing yet
 *   add  --only FILE              send only to the accounts listed in FILE (one account id per line,
 *                                 `#` comments allowed): a letter for one group of readers. The
 *                                 same file must be passed on every batch of the campaign.
 *   or   --report                 what has gone out, and what readers did next
 *   or   --readings               store each letter's day 1, 3 and 7 result (hourly cron; needs no --campaign)
 *
 * A SECOND VERSION OF THE SAME LETTER keeps the first one's --campaign, or everyone who had
 * the first is mailed again (see THE KIND below):
 *
 *   … --body scripts/email/year-end-2026-1-story.body.html --campaign year-end-2026-1 --subject "…" --batch 2
 *
 * The version is the body file's name (or --version), kept on each ledger row and sent as
 * utm_content, so --report compares versions at the same age.
 *
 * WHO GETS IT. Every account (`users`) with a real address, minus:
 *   - `email_prefs.digest === false`              (said no on /account or by a link)
 *   - flagged unsubscribed on any Resend contact  (said no in a broadcast)
 *   - test addresses (example.com, .test, .invalid)
 *   - an earlier letter bounced, was suppressed or was marked as spam (its timed readings)
 *   - already sent this letter                    (the ledger, below)
 *
 * BATCHES. An address belongs to bucket
 *   parseInt(sha256(`${campaign}|${email}`).hex.slice(0, 8), 16) % of
 * and `--batch N` is bucket N-1 (`--of` defaults to 10). The rule is fixed by
 * the address, so batches never overlap and someone who joins later falls into
 * a bucket like everyone else. Several accounts with one address count as one
 * member: a no from any of them is a no, and a letter to any of them is sent.
 *
 * LEDGER. `email_sends` { user_id, kind: `letter:<campaign>`, batch, status,
 * claimed_at, sent_at, resend_id }, unique on (user_id, kind): the same
 * collection and index the pick-up reminder uses. The claim is inserted BEFORE
 * the send, so two runs cannot both mail one member. A send the mail service
 * REFUSED (a 4xx) releases its claim, and a re-run sends it. A send with no
 * clear answer (a 5xx, a dropped connection, a crash) keeps its claim as
 * `claimed`: the letter may have gone, so a re-run does not send it again. The
 * dry run counts those separately; settle them by hand.
 * THE KIND IS THE CAMPAIGN NAME, taken from the body file's name. Rename the
 * file or pass another --campaign and the ledger is a new, empty one: everyone
 * would be mailed again. So --send refuses a campaign with an empty ledger while another
 * letter has one, unless --new-campaign says it is meant, and refuses to finish a batch
 * with a different version than it was begun with (sendRefusal in letter-readings.ts).
 * The reminder reads only its own kind; scripts/audit/master-fence-coverage.ts
 * scans the collection for URLs, and these rows hold none.
 *
 * It prints counts and the last six characters of an account id, never an address.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { wantsDigest, unsubscribeUrl, oneClickUnsubscribeUrl } from '../../src/lib/email-prefs';
import { wrapInEmailShell } from '../../src/lib/email-templates';
import { tagEmailLinks, campaignSlug } from '../../src/lib/email-utm';
import { READING_DAYS, LATE_HOURS, dueReading, isUndeliverable, sendRefusal, tallyLetters, type LetterRow } from '../../src/lib/letter-readings';

const FROM = process.env.EMAIL_FROM || 'Derek at Source Library <derek@sourcelibrary.org>';
const REPLY_TO = process.env.EMAIL_REPLY_TO || 'derek@sourcelibrary.org';
const UNSUB_TAG = '{{{RESEND_UNSUBSCRIBE_URL}}}';
const RESEND = 'https://api.resend.com';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
const flag = (name: string) => argv.includes(name);

const bodyPath = arg('--body');
const subject = arg('--subject');
const campaign = campaignSlug(arg('--campaign') || path.basename(bodyPath || '').replace(/\.body\.html$|\.html$/, ''));
const version = campaignSlug(arg('--version') || path.basename(bodyPath || '').replace(/\.body\.html$|\.html$/, '')) || campaign;
const OF = Number(arg('--of') || 10);
const BATCH = arg('--batch') ? Number(arg('--batch')) : null;
const KIND = `letter:${campaign}`;
const ONLY_FILE = arg('--only');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tail = (id: string) => `…${id.slice(-6)}`;

/** --only: the account ids a letter for one group is limited to. Throws on an empty or malformed list. */
function readOnlyList(file: string): Set<string> {
  const ids = readFileSync(file, 'utf8').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
  const bad = ids.filter((id) => !/^[a-f0-9]{24}$/.test(id));
  if (bad.length) throw new Error(`--only: ${bad.length} lines are not account ids (first: ${bad[0].slice(0, 30)})`);
  if (!ids.length) throw new Error('--only: the file lists no accounts');
  return new Set(ids);
}

// Same test as scripts/workers/refresh-newsletter-audience.mjs.
const validAddress = (e: string) =>
  /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && !/@(?:[^@\s]+\.)?example\.com$|\.(?:test|invalid|localhost)$/.test(e);

const bucketOf = (email: string) =>
  parseInt(createHash('sha256').update(`${campaign}|${email}`).digest('hex').slice(0, 8), 16) % OF;

async function resend(method: string, p: string, body?: unknown, idempotencyKey?: string): Promise<{ status: number; json: any }> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const r = await fetch(`${RESEND}${p}`, {
      method,
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        // Resend returns the first answer for a repeated key (for 24 hours) instead of sending again.
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 429) { await sleep(1200); continue; }
    const text = await r.text();
    let json: any;
    try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 200) }; }
    return { status: r.status, json };
  }
  return { status: 429, json: {} };
}

/**
 * Every address flagged unsubscribed on a Resend contact, in any list. The
 * segments endpoint is paged (100 a call). Throws if a list cannot be read,
 * because "could not check" must not be taken for "nobody said no".
 */
async function resendUnsubscribed(): Promise<Set<string>> {
  const out = new Set<string>();
  const segs = await resend('GET', '/segments?limit=100');
  if (segs.status !== 200 || !Array.isArray(segs.json.data)) throw new Error(`Resend /segments ${segs.status}`);
  for (const s of segs.json.data) {
    let after: string | undefined;
    for (;;) {
      const r = await resend('GET', `/segments/${s.id}/contacts?limit=100${after ? `&after=${after}` : ''}`);
      if (r.status !== 200 || !Array.isArray(r.json.data)) throw new Error(`Resend contacts of ${s.name}: ${r.status}`);
      for (const c of r.json.data) if (c.unsubscribed && c.email) out.add(String(c.email).trim().toLowerCase());
      if (!r.json.has_more || !r.json.data.length) break;
      after = r.json.data[r.json.data.length - 1].id;
      await sleep(120);
    }
  }
  return out;
}

function render(): string {
  // The comment block at the top of a body file is for its editors.
  const body = readFileSync(bodyPath!, 'utf8').replace(/^\s*<!--[\s\S]*?-->\s*/, '');
  const html = tagEmailLinks(wrapInEmailShell(subject!, body), campaign, version);
  if (html.split(UNSUB_TAG).length !== 2) throw new Error('the shell must carry exactly one unsubscribe link');
  return html;
}

function letterFor(html: string, userId: string): { html: string; headers: Record<string, string> } {
  const page = unsubscribeUrl(userId);
  const oneClick = oneClickUnsubscribeUrl(userId);
  // No secret, no link: a letter with a dead unsubscribe link must not go out.
  if (!page || !oneClick) throw new Error('AUTH_SECRET is not set: cannot mint an unsubscribe link');
  return {
    html: html.replace(UNSUB_TAG, page),
    headers: { 'List-Unsubscribe': `<${oneClick}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
}

/**
 * The last event of every letter in `rows`, by mail-service id. The service's list of sent
 * mail comes newest first, 100 a call, so a batch takes a dozen calls; asking for each letter
 * by id takes minutes. Any letter the list does not show is then asked for by id.
 * A letter with no answer is absent from the map.
 */
async function lastEvents(rows: LetterRow[]): Promise<Map<string, string>> {
  const wanted = new Set(rows.filter((r) => r.resend_id).map((r) => String(r.resend_id)));
  const out = new Map<string, string>();
  let after: string | undefined;
  // The list holds all our mail, so stop at the last letter found, or after ten times the pages needed.
  for (let page = 0; page < 20 + wanted.size / 10 && out.size < wanted.size; page++) {
    const r = await resend('GET', `/emails?limit=100${after ? `&after=${after}` : ''}`);
    if (r.status !== 200 || !Array.isArray(r.json.data) || !r.json.data.length) break;
    for (const e of r.json.data) if (wanted.has(String(e.id)) && e.last_event) out.set(String(e.id), String(e.last_event));
    if (!r.json.has_more) break;
    after = r.json.data[r.json.data.length - 1].id;
    await sleep(220);
  }
  const missing = [...wanted].filter((id) => !out.has(id));
  if (missing.length) console.log(`  ${missing.length} letters were not in the list and are asked for one by one`);
  for (const id of missing) {
    const e = await resend('GET', `/emails/${id}`);
    if (e.status === 200 && e.json.last_event) out.set(id, String(e.json.last_event));
    await sleep(220);
  }
  return out;
}

/**
 * Take every reading that is due, for every letter. Hourly from cron. A letter whose reading
 * fails is left for the next hour; past LATE_HOURS it is never taken (letter-readings.ts).
 */
async function takeReadings(db: import('mongodb').Db) {
  const ledger = db.collection('email_sends');
  const oldest = new Date(Date.now() - (Math.max(...READING_DAYS) * 24 + LATE_HOURS) * 3_600_000);
  const rows = await ledger.find(
    { kind: { $regex: '^letter:' }, status: 'sent', sent_at: { $gte: oldest } },
    { projection: { kind: 1, sent_at: 1, resend_id: 1, readings: 1 } },
  ).toArray();
  const taken = new Map<string, number>();
  let due = 0, failed = 0, matched = 0;
  const now = new Date();
  const dueRows = rows.filter((row) => dueReading(row as LetterRow, now));
  const events = dueRows.length ? await lastEvents(dueRows as LetterRow[]) : new Map<string, string>();
  for (const row of dueRows) {
    const day = dueReading(row as LetterRow, now);
    due++;
    const event = events.get(String(row.resend_id));
    if (!event) { failed++; continue; }
    const w = await ledger.updateOne({ _id: row._id }, { $set: { [`readings.d${day}`]: { event, at: new Date() } } });
    matched += w.modifiedCount;
    taken.set(`${row.kind} day ${day}`, (taken.get(`${row.kind} day ${day}`) || 0) + 1);
  }
  console.log(`${new Date().toISOString()} letters in window ${rows.length} | due ${due} | stored ${matched} | unreadable ${failed}`);
  for (const [k, n] of taken) console.log(`  ${k}: ${n}`);
  if (due > 0 && matched === 0) throw new Error('readings were due and none could be stored');
}

const pct = (n: number, of: number) => (of ? `${n} (${((100 * n) / of).toFixed(1)}%)` : '-');

function printTally(title: string, rows: LetterRow[], eventOf: (row: LetterRow) => string | undefined) {
  const lines = tallyLetters(rows, campaign, eventOf).filter((t) => t.read);
  if (!lines.length) { console.log(`${title}: none yet`); return; }
  console.log(`${title}:`);
  for (const t of lines) {
    console.log(`  batch ${t.batch}, ${t.version}: sent ${t.sent}, read ${t.read} | opened ${pct(t.opened, t.read)} | clicked ${pct(t.clicked, t.read)} | not delivered ${pct(t.undeliverable, t.read)}`);
  }
}

async function report(db: import('mongodb').Db) {
  const rows = await db.collection('email_sends').find({ kind: KIND }).toArray();
  const byBatch = new Map<string, number>();
  for (const r of rows) byBatch.set(`batch ${r.batch} ${r.status}`, (byBatch.get(`batch ${r.batch} ${r.status}`) || 0) + 1);
  console.log(`ledger ${KIND}: ${rows.length} rows`);
  for (const [k, n] of [...byBatch].sort()) console.log(`  ${k}: ${n}`);

  // Compare versions on these: every letter in a line was read at the same age.
  for (const day of READING_DAYS) printTally(`day ${day}`, rows as LetterRow[], (r) => r.readings?.[`d${day}`]?.event);

  // And where each stands now. The service keeps only the last event, so "opened" counts
  // the clicked too. Neither is a count of people: mail apps open letters by themselves and
  // mail scanners follow every link. The visits to the site, below, are the number to trust.
  if (!flag('--quick')) {
    const live = await lastEvents(rows as LetterRow[]);
    printTally('now (batches of different ages: do not compare)', rows as LetterRow[], (r) => live.get(String(r.resend_id)));
    const events = new Map<string, number>();
    for (const v of live.values()) events.set(v, (events.get(v) || 0) + 1);
    console.log(`last event: ${[...events].sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  }

  console.log('(opened and clicked include mail apps and scanners, not only readers)');

  // Who has said no since their letter. The plan's limit is 1%: look before sending more.
  const sentAt = new Map(rows.filter((r) => r.sent_at).map((r) => [String(r.user_id), { at: new Date(r.sent_at), r }]));
  const out = await db.collection('users').find({ 'email_prefs.digest': false }, { projection: { email_prefs: 1 } }).toArray();
  const left = out.filter((u) => {
    const sent = sentAt.get(String(u._id));
    return sent && u.email_prefs?.updated_at && new Date(u.email_prefs.updated_at) >= sent.at;
  });
  const leftBy = new Map<string, number>();
  for (const u of left) {
    const { r } = sentAt.get(String(u._id))!;
    const k = `batch ${r.batch}, ${r.version || campaign}`;
    leftBy.set(k, (leftBy.get(k) || 0) + 1);
  }
  console.log(`unsubscribed since their letter: ${pct(left.length, sentAt.size)}${leftBy.size ? ` | ${[...leftBy].map(([k, n]) => `${k}: ${n}`).join(' | ')}` : ''}`);

  // What readers did on the site. A pageview carries the letter's campaign tag;
  // a press of the Donate button is joined to it by the visit it happened in.
  // Counted from the first send: proofs and their clicks carry the same campaign tag.
  const firstSent = rows.map((r) => r.sent_at).filter(Boolean).sort((x, y) => +x - +y)[0];
  const tagged = await db.collection('analytics_pageviews')
    .find({ 'utm.campaign': campaign }, { projection: { path: 1, visit_key: 1, traffic_class: 1, timestamp: 1 } }).toArray();
  const views = firstSent ? tagged.filter((v) => new Date(v.timestamp) >= new Date(firstSent)) : tagged;
  if (tagged.length !== views.length) console.log(`(${tagged.length - views.length} tagged pageviews before the first send are proofs, left out)`);
  const visits = new Set(views.map((v) => v.visit_key).filter(Boolean));
  // Mail scanners open the links in a letter before its reader does, so say who the visits were.
  const classes = new Map<string, number>();
  for (const v of views) classes.set(String(v.traffic_class || 'unclassified'), (classes.get(String(v.traffic_class || 'unclassified')) || 0) + 1);
  const paths = new Map<string, number>();
  for (const v of views) {
    const p = String(v.path || '?').split('?')[0];
    paths.set(p, (paths.get(p) || 0) + 1);
  }
  console.log(`site: ${views.length} pageviews tagged ${campaign}, in ${visits.size} visits (${[...classes].map(([k, n]) => `${k} ${n}`).join(', ') || 'none'})`);
  for (const [k, n] of [...paths].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`  ${k}: ${n}`);
  // A press carries the letter's tag itself since 2026-12-13; the visit joins the older ones.
  const giving = firstSent
    ? await db.collection('analytics_events').find(
      {
        event: { $in: ['give_step', 'donate_click', 'give_thanks_view'] },
        timestamp: { $gte: new Date(firstSent) },
        traffic_class: 'human',
        $or: [{ campaign }, { visit_key: { $in: [...visits] } }],
      },
      { projection: { event: 1, step: 1, amount: 1, frequency: 1, channel: 1, content: 1, visit_key: 1 } },
    ).toArray()
    : [];
  const visitsWith = (test: (e: (typeof giving)[number]) => boolean) => new Set(giving.filter(test).map((e) => e.visit_key || String(e._id))).size;
  console.log(`on the giving pages, in visits: saw the button ${visitsWith((e) => e.step === 'button_seen')} | chose an amount ${visitsWith((e) => e.step === 'amount')} | went to pay ${visitsWith((e) => e.event === 'donate_click' && e.channel !== 'email')} | came back to the thank-you page ${visitsWith((e) => e.event === 'give_thanks_view')}`);
  for (const c of giving.filter((e) => e.event === 'donate_click')) console.log(`  ${c.amount ?? ''} ${c.frequency || ''} via ${c.channel || '?'}${c.content ? `, ${c.content}` : ''}`);
  console.log('These are floors: the tag lasts for one visit, and a donor may not return to the thank-you page. Gifts are counted from the charities\' own lists.');
}

async function main() {
  if (!process.env.MONGODB_URI || !process.env.RESEND_API_KEY) throw new Error('MONGODB_URI and RESEND_API_KEY are required');
  if (!campaign && !flag('--readings')) throw new Error('--campaign or --body is required');

  const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2 });
  await client.connect();
  try {
    const db = client.db('bookstore'); // the production database; the connection string's default is not it
    if (flag('--readings')) return await takeReadings(db);
    if (flag('--report')) return await report(db);

    if (!bodyPath || !subject) throw new Error('--body and --subject are required');
    if (!BATCH || BATCH < 1 || BATCH > OF) throw new Error(`--batch must be 1 to ${OF}`);
    const html = render();

    const testTo = arg('--test');
    const users = await db.collection('users')
      .find({ email: { $type: 'string', $ne: '' } }, { projection: { email: 1, email_prefs: 1 } }).toArray();

    if (testTo) {
      if (/[,;\s]/.test(testTo) || testTo.split('@').length !== 2) throw new Error('--test takes one address');
      const own = users.find((u) => String(u.email).trim().toLowerCase() === testTo.toLowerCase());
      if (!own) throw new Error('--test must be the address of an account, so the unsubscribe link in the proof is its own');
      const l = letterFor(html, String(own._id));
      const r = await resend('POST', '/emails', {
        from: FROM, reply_to: REPLY_TO, to: [testTo], subject: `[TEST] ${subject}`, html: l.html, headers: l.headers,
        tags: [{ name: 'campaign', value: campaign }, { name: 'version', value: version }, { name: 'batch', value: 'test' }],
      });
      console.log(r.status === 200 ? `test sent, id=${r.json.id} (its unsubscribe link is real and belongs to that account)` : `test FAILED ${r.status} ${JSON.stringify(r.json)}`);
      return;
    }

    const only = ONLY_FILE ? readOnlyList(ONLY_FILE) : null;
    const unsubscribed = await resendUnsubscribed();
    const ledger = db.collection('email_sends');
    const ledgerRows = await ledger.find({ kind: KIND }, { projection: { user_id: 1, status: 1, batch: 1, version: 1 } }).toArray();
    const done = new Set(ledgerRows.map((r) => String(r.user_id)));
    const strandedIds = new Set(ledgerRows.filter((r) => r.status !== 'sent').map((r) => String(r.user_id)));
    const otherLetters = await ledger.aggregate<{ _id: string; n: number }>([
      { $match: { kind: { $regex: '^letter:' } } }, { $group: { _id: '$kind', n: { $sum: 1 } } },
    ]).toArray();

    const undeliverable = new Set(
      (await ledger.find({ kind: { $regex: '^letter:' }, readings: { $exists: true } }, { projection: { user_id: 1, readings: 1 } }).toArray())
        .filter((r) => isUndeliverable(r as LetterRow)).map((r) => String(r.user_id)),
    );

    // One member per address. Accounts are read oldest first so the account a
    // letter is tied to does not change between runs, and every account with
    // the address is asked: one "no" is a no, one ledger row is "already sent".
    const byAddress = new Map<string, typeof users>();
    const skipped = { notListed: 0, invalid: 0, duplicate: 0, optedOut: 0, unsubscribed: 0, alreadySent: 0, stranded: 0, undeliverable: 0 };
    for (const u of [...users].sort((x, y) => String(x._id).localeCompare(String(y._id)))) {
      const email = String(u.email).trim().toLowerCase();
      if (!validAddress(email)) { skipped.invalid++; continue; }
      const held = byAddress.get(email);
      if (held) { held.push(u); skipped.duplicate++; } else byAddress.set(email, [u]);
    }
    const sizes = Array.from({ length: OF }, () => 0);
    const batch: Array<{ userId: string; email: string }> = [];
    for (const [email, accounts] of byAddress) {
      if (only && !accounts.some((u) => only.has(String(u._id)))) { skipped.notListed++; continue; }
      if (accounts.some((u) => !wantsDigest(u))) { skipped.optedOut++; continue; }
      if (unsubscribed.has(email)) { skipped.unsubscribed++; continue; }
      if (accounts.some((u) => undeliverable.has(String(u._id)) && !done.has(String(u._id)))) { skipped.undeliverable++; continue; }
      const b = bucketOf(email);
      sizes[b]++;
      if (b !== BATCH - 1) continue;
      if (accounts.some((u) => done.has(String(u._id)))) {
        if (accounts.some((u) => strandedIds.has(String(u._id)))) skipped.stranded++; else skipped.alreadySent++;
        continue;
      }
      batch.push({ userId: String(accounts[0]._id), email });
    }
    console.log(`accounts ${users.length} | test or malformed ${skipped.invalid} | duplicate address ${skipped.duplicate} | said no on the account ${skipped.optedOut} | unsubscribed at the mail service and not yet marked on the account ${skipped.unsubscribed} (of ${unsubscribed.size} unsubscribed there) | an earlier letter did not arrive ${skipped.undeliverable}`);
    if (only) console.log(`--only ${path.basename(ONLY_FILE!)}: ${only.size} accounts listed | addresses outside the list ${skipped.notListed}`);
    console.log(`may be sent: ${sizes.reduce((a, b) => a + b, 0)} | batch sizes ${sizes.join(' ')}`);
    console.log(`batch ${BATCH} of ${OF}: ${sizes[BATCH - 1]} members | already sent ${skipped.alreadySent} | claimed with no clear answer, not retried ${skipped.stranded} | to send ${batch.length}`);
    console.log(`letter ledgers: ${otherLetters.map((k) => `${k._id} ${k.n}`).join(', ') || 'none yet'} | this run writes ${KIND}`);
    console.log(`letter: "${subject}" | ${html.length} bytes | campaign ${campaign} | version ${version} | from ${FROM.replace(/<.*>/, '<…>')}`);

    const refusal = sendRefusal({
      campaign, version, batch: BATCH, rows: ledgerRows as LetterRow[],
      otherLetters: otherLetters.filter((k) => k._id !== KIND).map((k) => k._id), newCampaign: flag('--new-campaign'),
    });
    if (refusal && flag('--send')) throw new Error(`NOT SENT: ${refusal}`);
    if (!flag('--send')) { console.log(refusal ? `\nDry run. --send would be refused: ${refusal}` : '\nDry run. Add --send to send this batch.'); return; }

    await ledger.createIndex({ user_id: 1, kind: 1 }, { unique: true });
    letterFor(html, '000000000000000000000000'); // throws now, before any claim, if no link can be minted
    const limit = arg('--limit') ? Number(arg('--limit')) : batch.length;
    const label = String(BATCH).padStart(2, '0');
    let sent = 0, failed = 0, unclear = 0, raced = 0, streak = 0;
    console.log(`\nSENDING to ${Math.min(limit, batch.length)}`);
    for (const m of batch.slice(0, limit)) {
      // Claim first. The unique index is the gate, not the read above.
      try {
        await ledger.insertOne({ user_id: m.userId, kind: KIND, batch: BATCH, version, status: 'claimed', claimed_at: new Date() });
      } catch (e) {
        if ((e as { code?: number }).code === 11000) { raced++; continue; }
        throw e;
      }
      const l = letterFor(html, m.userId);
      let r: { status: number; json: any };
      try {
        r = await resend('POST', '/emails', {
          from: FROM, reply_to: REPLY_TO, to: [m.email], subject, html: l.html, headers: l.headers,
          tags: [{ name: 'campaign', value: campaign }, { name: 'version', value: version }, { name: 'batch', value: label }],
        }, `${KIND}/${m.userId}`);
      } catch (e) {
        r = { status: 0, json: { error: e instanceof Error ? e.message : String(e) } };
      }
      if (r.status === 200 && r.json.id) {
        sent++; streak = 0;
        await ledger.updateOne({ user_id: m.userId, kind: KIND }, { $set: { status: 'sent', sent_at: new Date(), resend_id: r.json.id } });
        if (sent % 50 === 0) console.log(`  ${sent} sent`);
      } else {
        streak++;
        const why = `${r.status} ${JSON.stringify(r.json).replace(/[\w.+-]+@[\w.-]+/g, '…').slice(0, 200)}`;
        if (r.status >= 400 && r.status < 500) {
          // Refused: nothing went out, so the claim is released and a re-run sends it.
          failed++;
          await ledger.deleteOne({ user_id: m.userId, kind: KIND, status: 'claimed' });
          console.error(`  REFUSED ${tail(m.userId)}: ${why}`);
        } else {
          // No clear answer: the letter may have gone. The claim stays, so no run sends it again.
          unclear++;
          console.error(`  NO CLEAR ANSWER ${tail(m.userId)} (claim kept, not retried): ${why}`);
        }
        // A quota or a suspended key fails every send the same way: stop, do not grind through the batch.
        if (streak >= 5) { console.error('five in a row without a send: stopping'); break; }
      }
      await sleep(350);
    }
    console.log(`\ndone: ${sent} sent, ${failed} refused, ${unclear} with no clear answer, ${raced} already claimed by another run`);
  } finally {
    await client.close();
  }
}

main().then(() => process.exit(0)).catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
