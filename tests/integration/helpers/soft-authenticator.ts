/**
 * A software WebAuthn authenticator for tests (#1763): a P-256 key, attestation
 * 'none', user presence + user verification set. It produces the same JSON a
 * browser hands to @simplewebauthn/browser's callers, so the server code under
 * test runs its real verification path.
 *
 * PRIOR ART: none — git grep 'webauthn' in tests/ found nothing; the e2e run
 * uses Chrome's CDP virtual authenticator instead.
 */
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'crypto';
import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers';

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest();

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
}

export class SoftAuthenticator {
  readonly credentialId: Buffer = randomBytes(32);
  readonly id: string = isoBase64URL.fromBuffer(this.credentialId);
  private privateKey: KeyObject;
  private publicJwk: { x: string; y: string };
  counter: number;
  userHandle: string | null = null;

  constructor(opts: { counter?: number } = {}) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.privateKey = privateKey;
    const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    this.publicJwk = { x: jwk.x, y: jwk.y };
    this.counter = opts.counter ?? 0;
  }

  private cosePublicKey(): Uint8Array {
    const m = new Map<number, number | Uint8Array>();
    m.set(1, 2); // kty EC2
    m.set(3, -7); // alg ES256
    m.set(-1, 1); // crv P-256
    m.set(-2, Buffer.from(this.publicJwk.x, 'base64url'));
    m.set(-3, Buffer.from(this.publicJwk.y, 'base64url'));
    return isoCBOR.encode(m as never);
  }

  private authData(rpID: string, attested: boolean): Buffer {
    const flags = 0x01 | 0x04 | (attested ? 0x40 : 0);
    const parts = [sha(rpID), Buffer.from([flags]), u32(this.counter)];
    if (attested) {
      const len = Buffer.alloc(2);
      len.writeUInt16BE(this.credentialId.length);
      parts.push(Buffer.alloc(16), len, this.credentialId, Buffer.from(this.cosePublicKey()));
    }
    return Buffer.concat(parts);
  }

  /** A RegistrationResponseJSON for `options` (as returned by generateRegistrationOptions). */
  register(options: { challenge: string; rp: { id?: string }; user: { id: string } }, origin: string, overrides: { rpID?: string; fmt?: string } = {}) {
    const rpID = overrides.rpID ?? options.rp.id!;
    this.userHandle = options.user.id;
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin, crossOrigin: false }));
    const att = new Map<string, unknown>();
    att.set('fmt', overrides.fmt ?? 'none');
    att.set('attStmt', new Map());
    att.set('authData', this.authData(rpID, true));
    const attestationObject = Buffer.from(isoCBOR.encode(att as never));
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key' as const,
      response: {
        clientDataJSON: isoBase64URL.fromBuffer(clientDataJSON),
        attestationObject: isoBase64URL.fromBuffer(attestationObject),
        transports: ['internal'],
      },
      clientExtensionResults: {},
    };
  }

  /** An AuthenticationResponseJSON for `challenge`. Bumps the counter unless `counter` is given. */
  assert(challenge: string, rpID: string, origin: string, opts: { counter?: number } = {}) {
    if (opts.counter !== undefined) this.counter = opts.counter;
    else if (this.counter > 0) this.counter += 1;
    const authenticatorData = this.authData(rpID, false);
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false }));
    const signature = sign('sha256', Buffer.concat([authenticatorData, sha(clientDataJSON)]), this.privateKey);
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key' as const,
      response: {
        clientDataJSON: isoBase64URL.fromBuffer(clientDataJSON),
        authenticatorData: isoBase64URL.fromBuffer(authenticatorData),
        signature: isoBase64URL.fromBuffer(signature),
        ...(this.userHandle ? { userHandle: this.userHandle } : {}),
      },
      clientExtensionResults: {},
    };
  }
}
