#!/usr/bin/env node
/**
 * Suspend (or restore) the free API keys of named accounts, and optionally write
 * to each holder (#2037). A suspended key is refused at once: the key lookup in
 * src/lib/dataset/api-keys.ts serves only status 'active'. The account cannot
 * make a new free key while it holds a suspended one (POST /api/dataset/v1/keys).
 *
 * PRIOR ART: scripts/maintenance/api-terms-notice.mjs — same shape (dry run by
 * default, one Resend call per holder, a stamp after each send so a re-run never
 * double-sends). It emails holders about the terms; it changes no key's status.
 * The admin route's revoke (src/app/api/admin/api-keys) sets 'revoked', which the
 * holder can replace with a new key in one click, so it is not a suspension.
 *
 * Usage (dry run unless --go):
 *   node --env-file=.env.production.local scripts/maintenance/suspend-api-keys.mjs \
 *     --emails=a@example.org,b@example.org --reason="eight keys from one address (#2037)" \
 *     [--message-file=notice.txt] [--bcc=team@sourcelibrary.org] [--go]
 *   node --env-file=.env.production.local scripts/maintenance/suspend-api-keys.mjs \
 *     --emails=a@example.org --undo [--go]
 *
 * --message-file: plain text. The first line is "Subject: ...", then a blank
 * line, then the body. The copy stays outside this repository on purpose: a
 * notice names a person's conduct, and this code is mirrored publicly.
 *
 * Limits, known and left as they are:
 * - A suspension is per key. A key the account made BEFORE the refusal at key
 *   creation was released keeps working: run this script again to catch it.
 * - --undo restores every suspended key on the account, whatever it was
 *   suspended for.
 * - suspension_notice_sent_at is a record only. Nothing reads it, so a notice
 *   that failed is sent again by hand, not by a re-run.
 * - --reason is stored on the key and the holder can read it (GET
 *   /api/dataset/v1/keys returns the record to its own account).
 * - Not covered: a key minted by a reviewer from a key request
 *   (src/lib/dataset/api-key-review.ts) and the admin route's revoke, which has
 *   no status filter. Both are a person's act.
 *
 * Writes: api_keys.status ('active' <-> 'suspended'), suspended_at,
 * suspended_reason, suspension_notice_sent_at, suspension_lifted_at.
 * Env: MONGODB_URI; RESEND_API_KEY and EMAIL_FROM (optional) when sending.
 */
import { readFileSync } from 'node:fs';
import { MongoClient, ObjectId } from 'mongodb';

const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').slice(name.length + 3) || null;
const GO = process.argv.includes('--go');
const UNDO = process.argv.includes('--undo');
const emails = (arg('emails') || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
const reason = arg('reason');
const messageFile = arg('message-file');
const bcc = arg('bcc');

if (!emails.length) { console.error('Give --emails=a@x,b@y'); process.exit(1); }
if (!UNDO && !reason) { console.error('Give --reason="..." (it is stored on each key)'); process.exit(1); }

/** Split a notice file into its subject and body. */
function parseNotice(raw) {
  const [first, ...rest] = raw.replace(/\r\n/g, '\n').split('\n');
  const m = /^Subject:\s*(.+)$/.exec(first || '');
  if (!m) throw new Error('The message file must start with "Subject: ..."');
  const body = rest.join('\n').replace(/^\n+/, '').trimEnd();
  if (!body) throw new Error('The message file has no body');
  return { subject: m[1].trim(), text: body };
}

let notice = null;
if (messageFile && !UNDO) notice = parseNotice(readFileSync(messageFile, 'utf8'));
const html = (text) => text
  .split('\n\n')
  .map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/https:\/\/[^\s]+[^\s.,)]/g, (u) => `<a href="${u}">${u}</a>`).replace(/\n/g, '<br>')}</p>`)
  .join('');

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const db = client.db('bookstore');
const keys = db.collection('api_keys');

const users = await db.collection('users').find({ email: { $in: emails } }, { projection: { email: 1, id: 1 } }).toArray();
const found = new Set(users.map((u) => String(u.email).toLowerCase()));
for (const e of emails) if (!found.has(e)) console.log(`  no account for ${e}`);

const from = process.env.EMAIL_FROM || 'Source Library <noreply@sourcelibrary.org>';
let resend = null;
if (GO && notice) {
  if (!process.env.RESEND_API_KEY) { console.error('RESEND_API_KEY not set: cannot send'); await client.close(); process.exit(1); }
  const { Resend } = await import('resend');
  resend = new Resend(process.env.RESEND_API_KEY);
}

let changed = 0, sent = 0, failed = 0;
for (const u of users) {
  // user_id on a key is the account id for self-serve keys, an email for keys minted from a reviewed request.
  const holderIds = [String(u._id), u.id, u.email].filter(Boolean).map(String);
  const filter = {
    key_hash: { $exists: true },
    user_id: { $in: [...holderIds, ...holderIds.filter((h) => ObjectId.isValid(h)).map((h) => new ObjectId(h))] },
    status: UNDO ? 'suspended' : 'active',
    // Free keys only: a paid or partner key is under an agreement and is handled by hand.
    ...(UNDO ? {} : { $or: [{ tier: 'explorer' }, { tier: null }, { tier: { $exists: false } }] }),
  };
  const mine = await keys.find(filter, { projection: { key_hash: 0 } }).toArray();
  console.log(`  ${u.email}: ${mine.length} key(s) to ${UNDO ? 'restore' : 'suspend'} ${mine.map((k) => k.key_prefix || String(k._id)).join(', ')}`);
  if (!mine.length || !GO) continue;

  const ids = mine.map((k) => k._id);
  const res = UNDO
    ? await keys.updateMany({ _id: { $in: ids }, status: 'suspended' }, { $set: { status: 'active', suspension_lifted_at: new Date() } })
    : await keys.updateMany({ _id: { $in: ids }, status: 'active' }, { $set: { status: 'suspended', suspended_at: new Date(), suspended_reason: reason } });
  changed += res.modifiedCount;
  console.log(`    ${UNDO ? 'restored' : 'suspended'} ${res.modifiedCount} of ${ids.length}`);

  if (!resend) continue;
  try {
    const r = await resend.emails.send({
      from, to: u.email, replyTo: 'team@sourcelibrary.org', ...(bcc ? { bcc } : {}),
      subject: notice.subject, text: notice.text, html: html(notice.text),
    });
    if (r.error) { console.error(`    Resend error: ${JSON.stringify(r.error).slice(0, 160)}`); failed++; continue; }
    await keys.updateMany({ _id: { $in: ids } }, { $set: { suspension_notice_sent_at: new Date() } });
    console.log(`    notice sent (id ${r.data?.id})`);
    sent++;
    await new Promise((done) => setTimeout(done, 600)); // stay under Resend's 2 requests a second
  } catch (e) { console.error(`    send failed: ${String(e.message).slice(0, 120)}`); failed++; }
}

console.log(GO
  ? `\n${UNDO ? 'Restored' : 'Suspended'} ${changed} key(s)${notice ? `; notices sent ${sent}, failed ${failed}` : ''}.`
  : `\n(dry run: nothing written${notice ? `, nothing sent; subject "${notice.subject}"` : ''}. Re-run with --go.)`);
await client.close();
process.exit(failed ? 1 : 0);
