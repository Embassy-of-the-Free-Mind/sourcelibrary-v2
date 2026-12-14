// OAuth Token Endpoint
// Exchanges an authorization code for a bearer token.
// Verifies PKCE (S256) to prevent code interception.

import { createHmac, createHash, timingSafeEqual } from 'crypto';
import { randomUUID } from 'crypto';
import {
  MCP_ACCOUNT_TOKEN_TTL_SECONDS,
  mcpAccountSigninEnabled,
  oauthCodeKey,
  codeClaimsAccount,
  mintMcpAccountToken,
  openCodeAccount,
} from '@/lib/oauth/mcp-account-token';

function verifyCode(code: string): Record<string, string> | null {
  // No signing secret configured: nothing verifies (see oauthCodeKey).
  const key = oauthCodeKey();
  if (!key) return null;
  const parts = code.split('.');
  if (parts.length !== 2) return null;
  const [b64, sig] = parts;
  const expected = Buffer.from(createHmac('sha256', key).update(b64).digest('base64url'));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    return JSON.parse(Buffer.from(b64, 'base64url').toString());
  } catch {
    return null;
  }
}

export async function POST(req: Request) {
  // Parse form-encoded body (OAuth spec requires application/x-www-form-urlencoded)
  const body = await req.text();
  const params = new URLSearchParams(body);

  const grant_type = params.get('grant_type');
  const code = params.get('code');
  const code_verifier = params.get('code_verifier');
  const redirect_uri = params.get('redirect_uri');

  if (grant_type !== 'authorization_code' || !code) {
    return Response.json({ error: 'unsupported_grant_type' }, { status: 400 });
  }

  // Verify the signed code
  const payload = verifyCode(code);
  if (!payload) {
    return Response.json({ error: 'invalid_grant', error_description: 'Invalid or tampered code' }, { status: 400 });
  }

  // Check expiration
  if (Number(payload.exp) < Date.now()) {
    return Response.json({ error: 'invalid_grant', error_description: 'Code expired' }, { status: 400 });
  }

  // Verify redirect_uri matches
  if (redirect_uri && redirect_uri !== payload.redirect_uri) {
    return Response.json({ error: 'invalid_grant', error_description: 'redirect_uri mismatch' }, { status: 400 });
  }

  // Verify PKCE — S256: base64url(sha256(code_verifier)) must equal code_challenge
  if (payload.code_challenge && code_verifier) {
    const expected = createHash('sha256').update(code_verifier).digest('base64url');
    if (expected !== payload.code_challenge) {
      return Response.json({ error: 'invalid_grant', error_description: 'PKCE verification failed' }, { status: 400 });
    }
  }

  // A code that carries an account (#1699, MCP_ACCOUNT_SIGNIN=1; minted only
  // after the reader chose "Connect with my account") gets an account token,
  // which /api/mcp maps to that account's own page pool. Above, PKCE and
  // redirect_uri are checked only when sent, as they always were for anonymous
  // codes. An account code must pass both, and its account fields must be
  // signed over this whole code; anything less is an OAuth error, never a
  // token of either kind.
  if (mcpAccountSigninEnabled() && codeClaimsAccount(payload)) {
    const refuse = (error_description: string) => Response.json(
      { error: 'invalid_grant', error_description },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
    if (!payload.code_challenge || !code_verifier) return refuse('PKCE code_verifier is required');
    if (createHash('sha256').update(code_verifier).digest('base64url') !== payload.code_challenge) {
      return refuse('PKCE verification failed');
    }
    if (!redirect_uri || redirect_uri !== payload.redirect_uri) return refuse('redirect_uri is required and must match');
    const userId = openCodeAccount(payload);
    const accountToken = userId ? mintMcpAccountToken(userId) : null;
    if (!accountToken) return refuse('Invalid or tampered code');
    return Response.json({
      access_token: accountToken,
      token_type: 'Bearer',
      expires_in: MCP_ACCOUNT_TOKEN_TTL_SECONDS,
      scope: 'mcp',
    }, {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      },
    });
  }

  // Anonymous: a random UUID. The MCP endpoint doesn't validate it.
  const access_token = `sl_${randomUUID().replace(/-/g, '')}`;

  return Response.json({
    access_token,
    token_type: 'Bearer',
    // Long-lived on purpose: the MCP endpoint serves anonymous callers too, so
    // an expiring token buys no security and a short one makes Claude re-run
    // the consent popup for connected users.
    expires_in: 31536000, // 1 year
    scope: 'mcp',
  }, {
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    },
  });
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    },
  });
}
