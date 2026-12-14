import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'crypto';

/**
 * The chat sign-in provider's access token is signed with the deployment's
 * secret or not at all (ops #31). It used to fall back to a literal in the
 * source when no secret was set, and a token signed with a string anyone can
 * read is a token anyone can mint for any user id.
 */

vi.mock('@/lib/mongodb', () => ({ getDb: async () => ({ collection: () => ({}) }) }));

const ENV = { ...process.env };
beforeEach(() => {
  delete process.env.NEXTAUTH_SECRET;
  process.env.AUTH_SECRET = 'test-auth-secret';
});
afterEach(() => { process.env = { ...ENV }; });

const forged = (secret: string) => {
  const payload = Buffer.from(JSON.stringify({ sub: 'any-user', exp: Date.now() + 60_000 })).toString('base64url');
  return `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`;
};

describe('OIDC access token secret', () => {
  it('round-trips under the configured secret', async () => {
    const { createAccessToken, decodeAccessToken } = await import('@/lib/oidc/provider');
    expect(decodeAccessToken(createAccessToken('user-1'))).toEqual({ sub: 'user-1' });
  });

  it('with no secret configured, mints nothing and honours nothing, the old literal included', async () => {
    delete process.env.AUTH_SECRET;
    const { createAccessToken, decodeAccessToken } = await import('@/lib/oidc/provider');
    expect(() => createAccessToken('user-1')).toThrow('AUTH_SECRET is not set');
    expect(decodeAccessToken(forged('dev-only-secret'))).toBeNull();
  });

  it('a token signed with the old literal is refused when a secret is configured', async () => {
    const { decodeAccessToken } = await import('@/lib/oidc/provider');
    expect(decodeAccessToken(forged('dev-only-secret'))).toBeNull();
  });
});
