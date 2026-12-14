import { describe, it, expect, beforeEach } from 'vitest';
import { ObjectId } from 'mongodb';
import { getTestDb, cleanDb } from '../setup';
import {
  beginAuthentication,
  beginRegistration,
  CHALLENGE_TTL_MS,
  ensurePasskeyIndexes,
  finishAuthentication,
  finishRegistration,
  listPasskeys,
  MAX_PASSKEYS_PER_ACCOUNT,
  PASSKEY_CHALLENGES_COLLECTION,
  PASSKEYS_COLLECTION,
  redeemSignInTicket,
  removePasskey,
  type PasskeyUser,
  type RelyingParty,
} from '@/lib/passkeys';
import { SoftAuthenticator } from './helpers/soft-authenticator';

/**
 * Passkeys (#1763): the store and both ceremonies against a real (in-memory)
 * Mongo and the real @simplewebauthn/server verification, with a software
 * authenticator. Each test fails if the property it names is removed.
 */

const RP: RelyingParty = { rpID: 'localhost', origin: 'http://localhost:3000' };
const anyone = () => true;

async function seedUser(email: string): Promise<PasskeyUser> {
  const _id = new ObjectId();
  await getTestDb().collection('users').insertOne({ _id, email, name: email.split('@')[0] });
  return { id: String(_id), email, name: email.split('@')[0], image: null };
}

async function addPasskey(user: PasskeyUser, auth = new SoftAuthenticator()) {
  const db = getTestDb();
  const begun = await beginRegistration(db, user, RP);
  if (!begun.ok) throw new Error('limit');
  const res = await finishRegistration(db, user, RP, begun.nonce, auth.register(begun.options, RP.origin), 'Chrome on Mac');
  if (!res.ok) throw new Error(`register failed: ${res.reason}`);
  return { auth, passkey: res.passkey };
}

async function signIn(auth: SoftAuthenticator, rp = RP, opts: { counter?: number; origin?: string; rpIDInData?: string } = {}) {
  const db = getTestDb();
  const { options, nonce } = await beginAuthentication(db, rp);
  const response = auth.assert(options.challenge, opts.rpIDInData ?? rp.rpID, opts.origin ?? rp.origin, { counter: opts.counter });
  return { nonce, response, result: await finishAuthentication(db, rp, nonce, response, anyone) };
}

beforeEach(async () => {
  await cleanDb();
  await ensurePasskeyIndexes(getTestDb(), true);
});

describe('registration', () => {
  it('stores one row with the documented shape and lists it for its owner only', async () => {
    const alice = await seedUser('alice@example.org');
    const bob = await seedUser('bob@example.org');
    const { auth } = await addPasskey(alice);
    const rows = await getTestDb().collection(PASSKEYS_COLLECTION).find().toArray();
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['_id', 'user_id', 'credential_id', 'public_key', 'counter', 'transports', 'device_label', 'backed_up', 'rp_id', 'created_at', 'last_used_at'].sort(),
    );
    expect(rows[0].user_id).toBe(alice.id);
    expect(rows[0].credential_id).toBe(auth.id);
    expect(rows[0].rp_id).toBe('localhost');
    const list = await listPasskeys(getTestDb(), alice.id);
    expect(list).toHaveLength(1);
    expect(list[0].label).toBe('Chrome on Mac');
    expect(JSON.stringify(list)).not.toContain(auth.id);
    expect(await listPasskeys(getTestDb(), bob.id)).toEqual([]);
  });

  it('the credential id is unique: the same authenticator cannot be stored twice', async () => {
    const alice = await seedUser('alice@example.org');
    const { auth } = await addPasskey(alice);
    const db = getTestDb();
    const begun = await beginRegistration(db, alice, RP);
    if (!begun.ok) throw new Error('limit');
    expect(begun.options.excludeCredentials?.map((c) => c.id)).toEqual([auth.id]);
    const res = await finishRegistration(db, alice, RP, begun.nonce, auth.register(begun.options, RP.origin), 'x');
    expect(res).toEqual({ ok: false, reason: 'duplicate' });
    expect(await db.collection(PASSKEYS_COLLECTION).countDocuments()).toBe(1);
  });

  it('asks for a discoverable credential with user verification required', async () => {
    const alice = await seedUser('alice@example.org');
    const begun = await beginRegistration(getTestDb(), alice, RP);
    if (!begun.ok) throw new Error('limit');
    expect(begun.options.authenticatorSelection).toMatchObject({ residentKey: 'required', userVerification: 'required' });
    expect(begun.options.attestation).toBe('none');
    expect(begun.options.rp.id).toBe('localhost');
  });

  it('caps an account at ten passkeys', async () => {
    const alice = await seedUser('alice@example.org');
    for (let i = 0; i < MAX_PASSKEYS_PER_ACCOUNT; i++) await addPasskey(alice);
    expect(await beginRegistration(getTestDb(), alice, RP)).toEqual({ ok: false, reason: 'limit' });
  });

  it('a registration challenge is single use and bound to the account that asked', async () => {
    const alice = await seedUser('alice@example.org');
    const bob = await seedUser('bob@example.org');
    const db = getTestDb();
    const begun = await beginRegistration(db, alice, RP);
    if (!begun.ok) throw new Error('limit');
    const auth = new SoftAuthenticator();
    // Bob's session answering Alice's challenge: refused, and the challenge is gone.
    expect(await finishRegistration(db, bob, RP, begun.nonce, auth.register(begun.options, RP.origin), 'x')).toEqual({ ok: false, reason: 'no_challenge' });
    expect(await finishRegistration(db, alice, RP, begun.nonce, auth.register(begun.options, RP.origin), 'x')).toEqual({ ok: false, reason: 'no_challenge' });
    expect(await db.collection(PASSKEYS_COLLECTION).countDocuments()).toBe(0);
  });

  it('refuses a wrong origin and a wrong RP ID', async () => {
    const alice = await seedUser('alice@example.org');
    const db = getTestDb();
    for (const bad of [{ origin: 'https://evil.example', rpID: undefined }, { origin: RP.origin, rpID: 'evil.example' }]) {
      const begun = await beginRegistration(db, alice, RP);
      if (!begun.ok) throw new Error('limit');
      const res = await finishRegistration(db, alice, RP, begun.nonce, new SoftAuthenticator().register(begun.options, bad.origin, { rpID: bad.rpID }), 'x');
      expect(res).toEqual({ ok: false, reason: 'not_verified' });
    }
    expect(await db.collection(PASSKEYS_COLLECTION).countDocuments()).toBe(0);
  });

  it('refuses any attestation format but none (no certificate path, no network)', async () => {
    const alice = await seedUser('alice@example.org');
    const db = getTestDb();
    const begun = await beginRegistration(db, alice, RP);
    if (!begun.ok) throw new Error('limit');
    const res = await finishRegistration(db, alice, RP, begun.nonce, new SoftAuthenticator().register(begun.options, RP.origin, { fmt: 'packed' }), 'x');
    expect(res).toEqual({ ok: false, reason: 'attestation' });
  });

  it('a challenge older than five minutes is refused', async () => {
    const alice = await seedUser('alice@example.org');
    const db = getTestDb();
    const then = new Date(Date.now() - CHALLENGE_TTL_MS - 1000);
    const begun = await beginRegistration(db, alice, RP, then);
    if (!begun.ok) throw new Error('limit');
    const res = await finishRegistration(db, alice, RP, begun.nonce, new SoftAuthenticator().register(begun.options, RP.origin), 'x');
    expect(res).toEqual({ ok: false, reason: 'no_challenge' });
  });

  it('removing works for the owner only; removing the last one is allowed', async () => {
    const alice = await seedUser('alice@example.org');
    const bob = await seedUser('bob@example.org');
    const { passkey } = await addPasskey(alice);
    expect(await removePasskey(getTestDb(), bob.id, passkey.id)).toEqual({ removed: false });
    expect(await getTestDb().collection(PASSKEYS_COLLECTION).countDocuments()).toBe(1);
    expect(await removePasskey(getTestDb(), alice.id, passkey.id)).toEqual({ removed: true, label: 'Chrome on Mac' });
    expect(await getTestDb().collection(PASSKEYS_COLLECTION).countDocuments()).toBe(0);
  });
});

describe('signing in', () => {
  it('a good assertion gives a ticket, updates last_used_at, and deletes the challenge', async () => {
    const alice = await seedUser('alice@example.org');
    const { auth } = await addPasskey(alice);
    const { nonce, result } = await signIn(auth);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.userId).toBe(alice.id);
    const row = await getTestDb().collection(PASSKEYS_COLLECTION).findOne({ user_id: alice.id });
    expect(row?.last_used_at).toBeInstanceOf(Date);
    // Only the ticket remains; the answered challenge is gone.
    const left = await getTestDb().collection(PASSKEY_CHALLENGES_COLLECTION).find().toArray();
    expect(left.map((r) => r.kind)).toEqual(['ticket']);
    const user = await redeemSignInTicket(getTestDb(), result.ticket, nonce, RP.rpID, anyone);
    expect(user?.email).toBe('alice@example.org');
  });

  it('a replayed assertion is refused', async () => {
    const alice = await seedUser('alice@example.org');
    const { auth } = await addPasskey(alice);
    const { nonce, response, result } = await signIn(auth);
    expect(result.ok).toBe(true);
    const again = await finishAuthentication(getTestDb(), RP, nonce, response, anyone);
    expect(again).toMatchObject({ ok: false, reason: 'no_challenge' });
    // The same assertion against a NEW challenge fails the challenge check.
    const { nonce: fresh } = await beginAuthentication(getTestDb(), RP);
    expect(await finishAuthentication(getTestDb(), RP, fresh, response, anyone)).toMatchObject({ ok: false, reason: 'not_verified' });
  });

  it('refuses a wrong origin and a wrong RP ID', async () => {
    const alice = await seedUser('alice@example.org');
    const { auth } = await addPasskey(alice);
    expect((await signIn(auth, RP, { origin: 'https://evil.example' })).result).toMatchObject({ ok: false, reason: 'not_verified' });
    expect((await signIn(auth, RP, { rpIDInData: 'evil.example' })).result).toMatchObject({ ok: false, reason: 'not_verified' });
    // A passkey made for one RP is not accepted by another, even with a matching assertion.
    const other: RelyingParty = { rpID: 'sourcelibrary.org', origin: 'https://sourcelibrary.org' };
    expect((await signIn(auth, other)).result).toMatchObject({ ok: false, reason: 'wrong_rp' });
  });

  it('an unknown credential is refused', async () => {
    await seedUser('alice@example.org');
    expect((await signIn(new SoftAuthenticator())).result).toMatchObject({ ok: false, reason: 'unknown_credential' });
  });

  it('a counter that goes backwards is refused and the passkey is kept', async () => {
    const alice = await seedUser('alice@example.org');
    const { auth } = await addPasskey(alice, new SoftAuthenticator({ counter: 5 }));
    expect((await signIn(auth)).result.ok).toBe(true); // counter 6
    const res = (await signIn(auth, RP, { counter: 3 })).result;
    expect(res).toMatchObject({ ok: false, reason: 'counter' });
    expect(await getTestDb().collection(PASSKEYS_COLLECTION).countDocuments({ user_id: alice.id })).toBe(1);
  });

  it('a synced passkey that always reports 0 keeps working', async () => {
    const alice = await seedUser('alice@example.org');
    const { auth } = await addPasskey(alice); // counter 0
    expect((await signIn(auth)).result.ok).toBe(true);
    expect((await signIn(auth)).result.ok).toBe(true);
  });

  it('the allowlist is enforced on the verified account', async () => {
    const alice = await seedUser('alice@example.org');
    const { auth } = await addPasskey(alice);
    const db = getTestDb();
    const { options, nonce } = await beginAuthentication(db, RP);
    const res = await finishAuthentication(db, RP, nonce, auth.assert(options.challenge, RP.rpID, RP.origin), (e) => e === 'someone@else.org');
    expect(res).toMatchObject({ ok: false, reason: 'not_allowed' });
  });

  it('a ticket is single use, expires, and only works from the browser that answered', async () => {
    const alice = await seedUser('alice@example.org');
    const { auth } = await addPasskey(alice);
    const db = getTestDb();
    const a = await signIn(auth);
    if (!a.result.ok) throw new Error('sign-in failed');
    // Another browser (another challenge cookie) cannot spend it, and that try burns it.
    expect(await redeemSignInTicket(db, a.result.ticket, 'some-other-cookie', RP.rpID, anyone)).toBeNull();
    expect(await redeemSignInTicket(db, a.result.ticket, a.nonce, RP.rpID, anyone)).toBeNull();

    const b = await signIn(auth);
    if (!b.result.ok) throw new Error('sign-in failed');
    expect(await redeemSignInTicket(db, b.result.ticket, b.nonce, RP.rpID, anyone)).not.toBeNull();
    expect(await redeemSignInTicket(db, b.result.ticket, b.nonce, RP.rpID, anyone)).toBeNull();

    const c = await signIn(auth);
    if (!c.result.ok) throw new Error('sign-in failed');
    expect(await redeemSignInTicket(db, c.result.ticket, c.nonce, RP.rpID, anyone, new Date(Date.now() + 61_000))).toBeNull();
  });
});
