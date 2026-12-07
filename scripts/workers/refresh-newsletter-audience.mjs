/**
 * refresh-newsletter-audience.mjs
 *
 * Keeps the standing "Source Library Newsletter" Resend audience current by
 * syncing in every email address we legitimately hold, deduped, and never
 * re-adding anyone who has unsubscribed.
 *
 * This is the ONE general "everyone" list (distinct from the one-off
 * "Cohort N" send-batches). It is the deduped union of:
 *   users · signup_interest · verification_tokens (incomplete sign-ups) ·
 *   beta_subscribers · volunteers · memberships
 *
 * Contacts are pulled from Mongo at runtime — no addresses are stored in this
 * file. The script is diff-based: it fetches the audience's current contacts
 * and only POSTs the ones that are missing, so a daily run is cheap and
 * idempotent. Anyone marked unsubscribed (in any Resend audience) is excluded.
 *
 * It also keeps the two records of "do not write to me" in step (#77 item 4):
 *   - DOWN: an address unsubscribed in any Resend audience whose account does
 *     not already say no gets `users.email_prefs = { digest: false, source:
 *     'resend' }`. Resend audiences get deleted (eight were, 2026-08-10); the
 *     account is the copy that lasts.
 *   - UP: an account with `email_prefs.digest === false` is flagged
 *     `unsubscribed` in every audience that holds its address, and is never
 *     added to the standing list. Broadcasts skip flagged contacts.
 * This job never sets `unsubscribed: false` and never turns a preference ON.
 * Only the reader does that, on /account (src/app/api/me/email-prefs).
 *
 * Env: MONGODB_URI, RESEND_API_KEY. Optional: NEWSLETTER_AUDIENCE_NAME
 * (default "Source Library Newsletter").
 *
 * Run: node scripts/workers/refresh-newsletter-audience.mjs [--dry-run]
 *      (cron on the Hetzner box; see crontab)
 *      --dry-run reads everything and prints the counts; it writes nothing to
 *      Resend or Mongo.
 */
import { MongoClient } from 'mongodb';

const MONGODB_URI = process.env.MONGODB_URI;
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const AUDIENCE_NAME = process.env.NEWSLETTER_AUDIENCE_NAME || 'Source Library Newsletter';
const H = { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' };

const DRY_RUN = process.argv.includes('--dry-run');
// A preference the reader changed on /account this recently is left alone by
// the DOWN pass: this run may have listed the Resend contacts before the
// account page cleared their flag.
const RECENT_MS = 60 * 60 * 1000;

const norm = (e) => (e || '').trim().toLowerCase();
// example.com/.test/.invalid are test artifacts; Resend refuses to send a
// broadcast if the audience contains ANY such address (422), so never sync them.
const valid = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && !/@(?:[^@\s]+\.)?example\.com$|\.(?:test|invalid|localhost)$/.test(e);

if (!MONGODB_URI || !RESEND_API_KEY) {
  console.error('Missing MONGODB_URI or RESEND_API_KEY in env. Aborting.');
  process.exit(1);
}

async function resend(path, init) {
  const r = await fetch(`https://api.resend.com${path}`, { headers: H, ...init });
  return r;
}

async function main() {
  // 1) Resolve the audience by name (create if somehow missing).
  const audList = (await (await resend('/audiences')).json()).data || [];
  let audience = audList.find((a) => a.name === AUDIENCE_NAME);
  if (!audience) {
    if (DRY_RUN) { console.log(`[dry-run] audience "${AUDIENCE_NAME}" does not exist; a real run would create it`); return; }
    const r = await resend('/audiences', { method: 'POST', body: JSON.stringify({ name: AUDIENCE_NAME }) });
    audience = await r.json();
    console.log(`Created audience "${AUDIENCE_NAME}" (${audience.id})`);
  }

  // 2) Build the global unsubscribe set + the target audience's current emails.
  const unsubscribed = new Set();
  let existing = new Set();
  const subscribedIn = new Map(); // audience id -> emails held there and NOT flagged unsubscribed
  const startedAt = Date.now();
  for (const a of audList) {
    const cj = await (await resend(`/audiences/${a.id}/contacts`)).json();
    const live = [];
    for (const c of cj.data || []) {
      const e = norm(c.email);
      if (c.unsubscribed) unsubscribed.add(e);
      else if (e) live.push(e);
      if (a.id === audience.id && e) existing.add(e);
    }
    subscribedIn.set(a.id, live);
  }

  // 3) Build the deduped union of every Mongo email source (+ first names).
  const client = new MongoClient(MONGODB_URI, { maxPoolSize: 2 });
  await client.connect();
  const db = client.db('bookstore'); // prod DB — the connection-string default is not it
  const union = new Map(); // email -> firstName|null
  const addFrom = async (coll, field = 'email') => {
    try {
      const docs = await db.collection(coll).find({}, { projection: { [field]: 1, name: 1 } }).toArray();
      let n = 0;
      for (const d of docs) {
        const e = norm(d[field]);
        if (!valid(e)) continue;
        if (!union.has(e)) union.set(e, d.name ? String(d.name).trim().split(/\s+/)[0] : null);
        n++;
      }
      return n;
    } catch { return 0; }
  };
  await addFrom('users');

  // Preferences (#77). Read the accounts once: who has said no, and which
  // Resend unsubscribes the account does not know about yet.
  const users = db.collection('users');
  const optedOut = new Set();
  const toMarkDown = []; // { _id } of accounts to set digest:false from a Resend unsubscribe
  for await (const u of users.find({}, { projection: { email: 1, email_prefs: 1 } }).batchSize(1000)) {
    const e = norm(u.email);
    if (!e) continue;
    if (u.email_prefs?.digest === false) { optedOut.add(e); continue; }
    if (!unsubscribed.has(e)) continue;
    const at = u.email_prefs?.updated_at ? new Date(u.email_prefs.updated_at).getTime() : 0;
    if (at > startedAt - RECENT_MS) continue;
    toMarkDown.push(u._id);
  }
  let markedDown = 0;
  if (!DRY_RUN) {
    const cutoff = new Date(startedAt - RECENT_MS);
    for (const _id of toMarkDown) {
      // Re-checked in the filter: a reader who changed the setting while this
      // loop ran keeps their own answer.
      const r = await users.updateOne(
        { _id, 'email_prefs.digest': { $ne: false }, $or: [{ email_prefs: { $exists: false } }, { 'email_prefs.updated_at': { $lt: cutoff } }] },
        { $set: { email_prefs: { digest: false, updated_at: new Date(), source: 'resend' } } },
      );
      markedDown += r.modifiedCount;
    }
  }
  console.log(`prefs DOWN (Resend unsubscribe -> users.email_prefs): ${DRY_RUN ? `would mark ${toMarkDown.length}` : `marked ${markedDown} of ${toMarkDown.length}`}; accounts already opted out: ${optedOut.size}`);
  await addFrom('signup_interest');
  await addFrom('beta_subscribers');
  await addFrom('volunteers');
  await addFrom('memberships');
  // incomplete sign-ups: verification_tokens.identifier
  try {
    for (const id of await db.collection('verification_tokens').distinct('identifier')) {
      const e = norm(id);
      if (valid(e) && !union.has(e)) union.set(e, null);
    }
  } catch {}
  await client.close();

  // 3b) prefs UP: flag opted-out accounts in every audience that still holds
  // them as subscribed, so a broadcast to any of them skips these readers.
  const toFlag = [];
  for (const [aid, live] of subscribedIn) for (const e of live) if (optedOut.has(e)) toFlag.push([aid, e]);
  let flagged = 0, flagFail = 0;
  if (!DRY_RUN) {
    for (const [aid, e] of toFlag) {
      try {
        const r = await resend(`/audiences/${aid}/contacts/${encodeURIComponent(e)}`, { method: 'PATCH', body: JSON.stringify({ unsubscribed: true }) });
        if (r.ok) flagged++; else flagFail++;
      } catch { flagFail++; }
      await new Promise((r) => setTimeout(r, 550));
    }
  }
  console.log(`prefs UP (users.email_prefs -> Resend unsubscribed): ${DRY_RUN ? `would flag ${toFlag.length} contact rows` : `flagged ${flagged}, failed ${flagFail}`}`);

  // 4) Diff: add only emails not already in the audience, not unsubscribed, and not opted out on the account.
  const toAdd = [...union.keys()].filter((e) => !existing.has(e) && !unsubscribed.has(e) && !optedOut.has(e));
  console.log(`union=${union.size} existing=${existing.size} unsubscribed=${unsubscribed.size} → adding ${toAdd.length}`);
  if (DRY_RUN) { console.log('[dry-run] nothing written'); return; }

  let ok = 0, fail = 0;
  for (const email of toAdd) {
    const first = union.get(email) || undefined;
    try {
      const r = await resend(`/audiences/${audience.id}/contacts`, {
        method: 'POST',
        body: JSON.stringify({ email, first_name: first, unsubscribed: false }),
      });
      if (r.ok) ok++;
      else { const t = await r.text(); if (/already|exist/i.test(t)) ok++; else { fail++; if (fail <= 5) console.error(`FAIL ${email}: ${t.slice(0, 80)}`); } }
    } catch (e) { fail++; }
    await new Promise((r) => setTimeout(r, 60));
  }
  console.log(`DONE "${AUDIENCE_NAME}": added=${ok} failed=${fail} | audience total ≈ ${existing.size + ok}`);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
