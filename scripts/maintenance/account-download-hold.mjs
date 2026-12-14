#!/usr/bin/env node
/**
 * Put one account's downloads on hold, or lift the hold (#2041).
 *
 * A held account is refused at every download door that goes through
 * checkAndRecordDownload (src/lib/download-cap.ts): whole books, and page
 * packages. It is told "Downloads are paused for this account" and where to write
 * about bulk or research access. Reading on the site is not affected, and the
 * account is not signed out or deleted.
 *
 * PRIOR ART: scripts/maintenance/suspend-api-keys.mjs — the same act for an
 * account's free API keys (dry run unless --go, --undo to restore). It changes
 * api_keys.status and touches no download. scripts/lib/pipeline-hold.mjs holds
 * BOOKS out of pipeline lanes, not accounts.
 *
 * Usage (dry run unless --go):
 *   node --env-file=.env.production.local scripts/maintenance/account-download-hold.mjs \
 *     --user=<24-hex account id> --reason="bulk downloading, 1,875 books (#2041)" [--go]
 *   node --env-file=.env.production.local scripts/maintenance/account-download-hold.mjs \
 *     --user=<24-hex account id> --undo [--go]
 *   node --env-file=.env.production.local scripts/maintenance/account-download-hold.mjs --list
 *
 * Limits, known and left as they are:
 * - A hold stops downloads, not reading: the account can still read on the site
 *   and use the signed-in text routes (/api/books/<id>/text) under their page budgets.
 * - Members, purchasers and staff never reach the cap helper, so a hold does not
 *   stop an account that is, or later becomes, one of those.
 * - The hold is on the account. A person who makes a second account starts
 *   again under the daily and weekly caps; the hourly traffic alarm
 *   (download_account_*) is what finds that.
 * - --reason is stored on the user record. No page shows it to the holder today.
 *
 * Writes: users.download_hold ({ at, reason, by }) and one entry appended to
 * users.download_hold_history per hold and per lift. Nothing else.
 * Read by: src/lib/download-cap.ts isDownloadHeld(), on every capped download,
 * so a hold or a lift takes effect on the account's next request.
 * Env: MONGODB_URI.
 */
import { MongoClient, ObjectId } from 'mongodb';

const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').slice(name.length + 3) || null;
const flag = (name) => process.argv.includes(`--${name}`);
const GO = flag('go');
const UNDO = flag('undo');
const LIST = flag('list');
const userId = (arg('user') || '').toLowerCase() || null; // download_events.user_id is the lowercase hex string
const reason = arg('reason');
const by = arg('by') || 'account-download-hold.mjs';

function fail(msg) { console.error(msg); process.exit(1); }
if (!process.env.MONGODB_URI) fail('MONGODB_URI not set');
if (!LIST && !/^[0-9a-f]{24}$/i.test(userId || '')) fail('--user=<24-hex account id> is required (or --list)');
if (!LIST && !UNDO && !reason) fail('--reason="..." is required to place a hold');

const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
await client.connect();
const db = client.db('bookstore');
const users = db.collection('users');
const tail = (id) => `…${String(id).slice(-8)}`;

try {
  if (LIST) {
    const held = await users.find({ 'download_hold.at': { $exists: true } }, { projection: { download_hold: 1 } }).toArray();
    console.log(`${held.length} account(s) with downloads on hold`);
    for (const u of held) console.log(`  ${u._id}  since ${new Date(u.download_hold.at).toISOString()}  ${u.download_hold.reason}`);
    process.exitCode = 0;
  } else {
    const _id = new ObjectId(userId);
    const user = await users.findOne({ _id }, { projection: { download_hold: 1, 'membership.active': 1, 'membership.student.expiresAt': 1 } });
    if (!user) fail(`no account ${userId}`);

    // What the account has been doing, so the person running this sees who they are holding. No email, no name.
    const since = new Date(Date.now() - 7 * 86_400_000);
    const [week, all] = await Promise.all([
      db.collection('download_events').distinct('book_id', { user_id: userId, ts: { $gte: since } }),
      db.collection('download_events').distinct('book_id', { user_id: userId }),
    ]);
    console.log(`account ${tail(userId)}: made ${_id.getTimestamp().toISOString().slice(0, 10)}, ${all.length} distinct books downloaded in all, ${week.length} in the last 7 days`);
    if (user.membership?.active || user.membership?.student?.expiresAt) console.log('  NOTE: this account has a membership record. Members do not pass through the cap helper, so a hold may not stop it.');
    console.log(`  hold now: ${user.download_hold?.at ? `yes, since ${new Date(user.download_hold.at).toISOString()} (${user.download_hold.reason})` : 'no'}`);

    const at = new Date();
    if (UNDO) {
      if (!user.download_hold?.at) {
        console.log('  nothing to lift');
      } else if (!GO) {
        console.log('  DRY RUN: would lift the hold. Add --go to write.');
      } else {
        const r = await users.updateOne({ _id, 'download_hold.at': { $exists: true } }, {
          $unset: { download_hold: '' },
          $push: { download_hold_history: { action: 'lift', at, by, was: user.download_hold } },
        });
        console.log(`  lifted: matched ${r.matchedCount}, modified ${r.modifiedCount}`);
        if (r.modifiedCount !== 1) process.exitCode = 1;
        const check = await users.findOne({ _id }, { projection: { download_hold: 1 } });
        console.log(`  read back: download_hold = ${check?.download_hold ? 'STILL SET' : 'absent'}`);
      }
    } else if (user.download_hold?.at) {
      console.log('  already on hold: nothing written');
    } else if (!GO) {
      console.log(`  DRY RUN: would place a hold with reason "${reason}". Add --go to write.`);
    } else {
      const hold = { at, reason, by };
      // The filter repeats "no hold yet", so two runs at once write one hold, not two history entries.
      const r = await users.updateOne({ _id, 'download_hold.at': { $exists: false } }, {
        $set: { download_hold: hold },
        $push: { download_hold_history: { action: 'hold', ...hold } },
      });
      console.log(`  held: matched ${r.matchedCount}, modified ${r.modifiedCount}`);
      if (r.modifiedCount !== 1) process.exitCode = 1;
      const check = await users.findOne({ _id }, { projection: { download_hold: 1 } });
      console.log(`  read back: download_hold.at = ${check?.download_hold?.at ? new Date(check.download_hold.at).toISOString() : 'MISSING'}`);
    }
  }
} finally {
  await client.close();
}
