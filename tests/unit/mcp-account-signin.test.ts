import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// #1699: the connector reads a whole book only for a signed-in account; an
// anonymous caller gets the book's free sample and one line saying how to read
// the rest. All of it is dark unless MCP_ACCOUNT_SIGNIN=1. These tests pin:
//  - with the switch OFF, nothing changes (no sample param, no token honoured,
//    the anonymous OAuth code and token as before);
//  - with it ON, search and quotes are unchanged, get_book_text is the sample
//    plus the message, a valid account token is the account's session identity,
//    and a forged or expired token is anonymous, never an error.

const SESSION = vi.hoisted(() => ({ userId: null as string | null, name: null as string | null, email: 'reader@example.org' }));
vi.mock('@/lib/auth', () => ({
  auth: async () => (SESSION.userId ? { user: { id: SESSION.userId, name: SESSION.name, email: SESSION.email } } : null),
}));
vi.mock('@/lib/dataset/api-keys', () => ({
  resolveApiKey: async () => ({ doc: null, termsRequired: false }),
  checkKeyRequestRate: () => ({ allowed: true }),
}));
vi.mock('@/lib/api-usage', () => ({ getPagesServedLast24h: vi.fn(async () => 0), logApiUsage: vi.fn() }));

import { NextRequest } from 'next/server';
import { createHash, createHmac } from 'crypto';
import {
  mintMcpAccountToken,
  verifyMcpAccountToken,
  mcpAccountTokenFromHeader,
  sealCodeAccount,
  openCodeAccount,
  mintConsentToken,
  verifyConsentToken,
  MCP_ACCOUNT_TOKEN_TTL_SECONDS,
} from '@/lib/oauth/mcp-account-token';
import { requireApiAccess } from '@/lib/api-auth';
import { mcpAccountIdentity } from '@/lib/api-limits';
import { pickLimit } from '@/lib/api-budget';
import { SAMPLE_TOOL_NOTE, applySampleToJson, applySampleToPlain, sampleMessage, samplePlainHeader } from '@/lib/mcp-book-sample';
import { existsSync } from 'fs';
import { join } from 'path';

const ENV = { ...process.env };
beforeEach(() => {
  process.env.AUTH_SECRET = 'test-auth-secret';
  delete process.env.NEXTAUTH_SECRET;
  delete process.env.MCP_ACCOUNT_SIGNIN;
  SESSION.userId = null;
  SESSION.name = null;
  SESSION.email = 'reader@example.org';
});
afterEach(() => { process.env = { ...ENV }; });

describe('account token', () => {
  it('round-trips a user id', () => {
    const t = mintMcpAccountToken('user-42')!;
    expect(t.startsWith('sl_acct_')).toBe(true);
    expect(verifyMcpAccountToken(t)).toBe('user-42');
  });

  it('rejects a forged signature, a swapped payload, garbage and other tokens', () => {
    const t = mintMcpAccountToken('user-42')!;
    const [payload, sig] = t.slice('sl_acct_'.length).split('.');
    const other = Buffer.from(JSON.stringify({ u: 'admin', iat: 0, exp: 9e9 })).toString('base64url');
    expect(verifyMcpAccountToken(`sl_acct_${other}.${sig}`)).toBeNull();
    expect(verifyMcpAccountToken(`sl_acct_${payload}.${sig.slice(0, -2)}AA`)).toBeNull();
    expect(verifyMcpAccountToken('sl_acct_not-a-token')).toBeNull();
    expect(verifyMcpAccountToken('sl_0123456789abcdef')).toBeNull();
    expect(verifyMcpAccountToken('')).toBeNull();
    expect(verifyMcpAccountToken(null)).toBeNull();
  });

  it('expires', () => {
    const t = mintMcpAccountToken('user-42', 0)!;
    expect(verifyMcpAccountToken(t, (MCP_ACCOUNT_TOKEN_TTL_SECONDS - 1) * 1000)).toBe('user-42');
    expect(verifyMcpAccountToken(t, (MCP_ACCOUNT_TOKEN_TTL_SECONDS + 1) * 1000)).toBeNull();
  });

  it('a token signed under another secret does not verify, and with no secret nothing is minted or honoured', () => {
    const t = mintMcpAccountToken('user-42')!;
    process.env.AUTH_SECRET = 'another';
    expect(verifyMcpAccountToken(t)).toBeNull();
    delete process.env.AUTH_SECRET;
    expect(mintMcpAccountToken('user-42')).toBeNull();
    expect(verifyMcpAccountToken(t)).toBeNull();
  });

  it('lives 30 days', () => {
    expect(MCP_ACCOUNT_TOKEN_TTL_SECONDS).toBe(30 * 24 * 3600);
  });

  it('a code\'s account fields bind the whole code, hide the user id, and are no token', () => {
    const b = { nonce: 'n1', code_challenge: 'cc', redirect_uri: 'https://claude.ai/cb', exp: '123' };
    const sealed = sealCodeAccount('user-42', b)!;
    expect(sealed.acct).not.toContain('user-42');
    expect(Buffer.from(sealed.acct, 'base64url').toString('latin1')).not.toContain('user-42');
    expect(openCodeAccount({ ...b, ...sealed })).toBe('user-42');
    for (const k of ['nonce', 'code_challenge', 'redirect_uri', 'exp'] as const) {
      expect(openCodeAccount({ ...b, [k]: `${b[k]}x`, ...sealed })).toBeNull();
    }
    expect(openCodeAccount({ ...b, acct: sealed.acct })).toBeNull();
    expect(openCodeAccount({ ...b, ...sealed, acct_sig: sealed.acct_sig.slice(0, -2) + 'AA' })).toBeNull();
    // An account code must be PKCE-bound.
    expect(sealCodeAccount('user-42', { ...b, code_challenge: '' })).toBeNull();
    const payload = Buffer.from(JSON.stringify({ u: 'user-42', iat: 0, exp: 9e9 })).toString('base64url');
    expect(verifyMcpAccountToken(`sl_acct_${payload}.${sealed.acct_sig}`)).toBeNull();
    // Under another secret nothing opens.
    process.env.AUTH_SECRET = 'another';
    expect(openCodeAccount({ ...b, ...sealed })).toBeNull();
  });

  it('the consent value is bound to the user, the request and its lifetime', () => {
    const c = { redirect_uri: 'https://claude.ai/cb', state: 's', code_challenge: 'cc', client_id: 'claude' };
    const t = mintConsentToken('user-42', c, 1000)!;
    expect(verifyConsentToken(t, 'user-42', c, 1001)).toBe(true);
    expect(verifyConsentToken(t, 'user-43', c, 1001)).toBe(false);
    expect(verifyConsentToken(t, 'user-42', { ...c, redirect_uri: 'https://evil.example/cb' }, 1001)).toBe(false);
    expect(verifyConsentToken(t, 'user-42', { ...c, state: 't' }, 1001)).toBe(false);
    expect(verifyConsentToken(t, 'user-42', c, 1000 + 11 * 60 * 1000)).toBe(false);
    expect(verifyConsentToken(undefined, 'user-42', c, 1001)).toBe(false);
    expect(verifyConsentToken(`${9e15}.${t.split('.')[1]}`, 'user-42', c, 1001)).toBe(false);
  });

  it('reads only Bearer sl_acct_ headers', () => {
    expect(mcpAccountTokenFromHeader('Bearer sl_acct_abc.def')).toBe('sl_acct_abc.def');
    expect(mcpAccountTokenFromHeader('Bearer sl_data_abc')).toBeNull();
    expect(mcpAccountTokenFromHeader(null)).toBeNull();
  });
});

function req(auth?: string, ip = '203.0.113.9') {
  return new NextRequest('https://sourcelibrary.org/api/mcp', {
    method: 'POST',
    headers: { 'x-forwarded-for': ip, 'user-agent': 'test', ...(auth ? { authorization: auth } : {}) },
  });
}

describe('identity rung on /api/mcp', () => {
  it('switch on: a valid account token is that account\'s session identity, with the session page pool', async () => {
    process.env.MCP_ACCOUNT_SIGNIN = '1';
    const d = await requireApiAccess(req(`Bearer ${mintMcpAccountToken('user-42')}`), { mcpAccountToken: true });
    expect(d.identity).toEqual(mcpAccountIdentity('user-42'));
    expect(d.identity).toEqual({ kind: 'session', userId: 'user-42', viaConnectorToken: true });
    expect(pickLimit(d.identity).limit).toBe(pickLimit({ kind: 'session', userId: 'x' }).limit);
    expect(d.allowed).toBe(true);
  });

  it('switch on: a forged or expired token is anonymous, never an error', async () => {
    process.env.MCP_ACCOUNT_SIGNIN = '1';
    const expired = mintMcpAccountToken('user-42', 0)!;
    for (const h of [`Bearer ${expired}`, 'Bearer sl_acct_forged.sig', 'Bearer sl_0123']) {
      const d = await requireApiAccess(req(h, '203.0.113.20'), { mcpAccountToken: true });
      expect(d.identity.kind).toBe('anon');
      expect(d.allowed).toBe(true);
    }
  });

  it('switch off: a valid token is ignored', async () => {
    const d = await requireApiAccess(req(`Bearer ${mintMcpAccountToken('user-42')}`, '203.0.113.21'), { mcpAccountToken: true });
    expect(d.identity.kind).toBe('anon');
  });

  it('a route that did not opt in never honours it', async () => {
    process.env.MCP_ACCOUNT_SIGNIN = '1';
    const d = await requireApiAccess(req(`Bearer ${mintMcpAccountToken('user-42')}`, '203.0.113.22'));
    expect(d.identity.kind).toBe('anon');
  });
});

const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'a-verifier-of-at-least-forty-three-characters-0123456789';
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const AUTHZ = `https://sourcelibrary.org/oauth/authorize?response_type=code&redirect_uri=${encodeURIComponent(REDIRECT)}&state=s&code_challenge=${CHALLENGE}&code_challenge_method=S256&client_id=claude`;

async function authorizeGet(url = AUTHZ, headers: Record<string, string> = {}) {
  const { GET } = await import('@/app/oauth/authorize/route');
  return GET(new Request(url, { headers }));
}
async function authorize(): Promise<string> {
  const res = await authorizeGet();
  expect(res.status).toBe(302);
  return new URL(res.headers.get('location')!).searchParams.get('code')!;
}
/** The consent page's form, as the reader's browser would submit it. */
function formOf(html: string): URLSearchParams {
  const f = new URLSearchParams();
  for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) {
    f.set(m[1], m[2].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
  }
  return f;
}
async function consentPost(form: URLSearchParams, headers: Record<string, string> = { origin: 'https://sourcelibrary.org' }) {
  const { POST } = await import('@/app/oauth/authorize/route');
  return POST(new Request('https://sourcelibrary.org/oauth/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: form.toString(),
  }));
}
/** Signed in, switch on: the consent page, then "Connect with my account". */
async function accountCode(): Promise<string> {
  const page = await authorizeGet();
  expect(page.status).toBe(200);
  const form = formOf(await page.text());
  form.set('choice', 'account');
  const res = await consentPost(form);
  expect(res.status).toBe(303);
  return new URL(res.headers.get('location')!).searchParams.get('code')!;
}
async function exchange(code: string, extra: Record<string, string> = {}) {
  const { POST } = await import('@/app/oauth/token/route');
  const res = await POST(new Request('https://sourcelibrary.org/oauth/token', {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'authorization_code', code, ...extra }).toString(),
  }));
  return { status: res.status, body: await res.json() as { access_token?: string; expires_in?: number; error?: string; token_type?: string; scope?: string } };
}
const full = { code_verifier: VERIFIER, redirect_uri: REDIRECT };
const codePayload = (code: string) => JSON.parse(Buffer.from(code.split('.')[0], 'base64url').toString());

describe('OAuth connect, switch off: as on main', () => {
  it('a signed-in browser gets the zero-click redirect and the anonymous code, unchanged in shape', async () => {
    SESSION.userId = 'user-42';
    const res = await authorizeGet();
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location')!);
    expect(`${loc.origin}${loc.pathname}`).toBe(REDIRECT);
    expect([...loc.searchParams.keys()]).toEqual(['code', 'state']);
    expect(loc.searchParams.get('state')).toBe('s');
    const payload = codePayload(loc.searchParams.get('code')!);
    expect(Object.keys(payload)).toEqual(['code_challenge', 'redirect_uri', 'nonce', 'exp']);
    expect(payload.code_challenge).toBe(CHALLENGE);
    expect(payload.redirect_uri).toBe(REDIRECT);
  });

  it('the token response is main\'s: a random sl_ token for a year, with or without a verifier', async () => {
    SESSION.userId = 'user-42';
    for (const extra of [{}, full]) {
      const tok = await exchange(await authorize(), extra);
      expect(tok.status).toBe(200);
      expect(Object.keys(tok.body)).toEqual(['access_token', 'token_type', 'expires_in', 'scope']);
      expect(tok.body.access_token).toMatch(/^sl_[0-9a-f]{32}$/);
      expect(tok.body).toMatchObject({ token_type: 'Bearer', expires_in: 31536000, scope: 'mcp' });
    }
  });

  it('the consent POST does not exist', async () => {
    SESSION.userId = 'user-42';
    const form = formOf('');
    form.set('response_type', 'code'); form.set('redirect_uri', REDIRECT); form.set('choice', 'account');
    expect((await consentPost(form)).status).toBe(405);
  });
});

describe('OAuth connect, switch on', () => {
  beforeEach(() => { process.env.MCP_ACCOUNT_SIGNIN = '1'; });

  it('no session: zero clicks, anonymous code and token', async () => {
    const code = await authorize();
    expect(codePayload(code).acct).toBeUndefined();
    expect((await exchange(code)).body.access_token).toMatch(/^sl_[0-9a-f]{32}$/);
  });

  it('signed in: one consent step naming the account (never its id) and the app\'s host, not framable', async () => {
    SESSION.userId = 'user-42';
    SESSION.name = 'Ada Reader';
    const res = await authorizeGet();
    expect(res.status).toBe(200);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('cache-control')).toContain('no-store');
    const html = await res.text();
    expect(html).toContain('Ada Reader');
    expect(html).toContain('claude.ai');
    expect(html).toContain('Connect with my account');
    expect(html).toContain('Connect without an account');
    expect(html).not.toContain('user-42');
    expect(html).not.toContain('reader@example.org');
  });

  it('with no name, the email is masked', async () => {
    SESSION.userId = 'user-42';
    const html = await (await authorizeGet()).text();
    expect(html).toContain('re***@example.org');
    expect(html).not.toContain('reader@example.org');
  });

  it('a client with no PKCE challenge is never offered the account', async () => {
    SESSION.userId = 'user-42';
    const res = await authorizeGet(AUTHZ.replace(/&code_challenge=[^&]+/, ''));
    expect(res.status).toBe(302);
    expect(codePayload(new URL(res.headers.get('location')!).searchParams.get('code')!).acct).toBeUndefined();
  });

  it('"Connect with my account": the token names the account, for 30 days, and the code does not show the id', async () => {
    SESSION.userId = 'user-42';
    const code = await accountCode();
    expect(Buffer.from(code.split('.')[0], 'base64url').toString()).not.toContain('user-42');
    const tok = await exchange(code, full);
    expect(tok.status).toBe(200);
    expect(tok.body.access_token!.startsWith('sl_acct_')).toBe(true);
    expect(tok.body.expires_in).toBe(30 * 24 * 3600);
    expect(verifyMcpAccountToken(tok.body.access_token)).toBe('user-42');
  });

  it('"Connect without an account": an anonymous code, even signed in', async () => {
    SESSION.userId = 'user-42';
    const form = formOf(await (await authorizeGet()).text());
    form.set('choice', 'anonymous');
    const res = await consentPost(form);
    expect(res.status).toBe(303);
    const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
    expect(codePayload(code).acct).toBeUndefined();
    expect((await exchange(code, full)).body.access_token).toMatch(/^sl_[0-9a-f]{32}$/);
  });

  it('a cross-site page that sends a signed-in reader here gets no code at all without the click', async () => {
    SESSION.userId = 'user-42';
    const res = await authorizeGet(
      AUTHZ.replace(encodeURIComponent(REDIRECT), encodeURIComponent('https://evil.example/cb')),
      { 'sec-fetch-site': 'cross-site', referer: 'https://evil.example/' },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    expect(await res.text()).toContain('evil.example');
  });

  it('a cross-site authorize with prompt=consent and a session still asks first', async () => {
    SESSION.userId = 'user-42';
    const res = await authorizeGet(`${AUTHZ}&prompt=consent`);
    expect(await res.text()).toContain('Connect with my account');
  });

  it('a forged consent POST is refused: no value, another account\'s value, another request\'s value, a foreign Origin', async () => {
    SESSION.userId = 'user-42';
    const good = formOf(await (await authorizeGet()).text());
    good.set('choice', 'account');

    const none = new URLSearchParams(good); none.delete('csrf');
    expect((await consentPost(none)).status).toBe(403);

    expect((await consentPost(good, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await consentPost(good, { origin: 'null' })).status).toBe(403);

    const retargeted = new URLSearchParams(good); retargeted.set('redirect_uri', 'https://evil.example/cb');
    expect((await consentPost(retargeted)).status).toBe(403);

    // The attacker's own account's value does not carry the victim.
    SESSION.userId = 'attacker';
    const theirs = formOf(await (await authorizeGet()).text());
    theirs.set('choice', 'account');
    SESSION.userId = 'user-42';
    expect((await consentPost(theirs)).status).toBe(403);

    // A cross-site POST does not carry the SameSite=Lax cookie: no session, no account.
    SESSION.userId = null;
    expect((await consentPost(good)).status).toBe(403);
  });

  it('the token step refuses an account code with no verifier, a wrong verifier, or no or another redirect_uri', async () => {
    SESSION.userId = 'user-42';
    for (const extra of [
      { redirect_uri: REDIRECT },
      { code_verifier: 'wrong', redirect_uri: REDIRECT },
      { code_verifier: VERIFIER },
      { code_verifier: VERIFIER, redirect_uri: 'https://claude.ai/other' },
    ]) {
      const tok = await exchange(await accountCode(), extra);
      expect(tok.status).toBe(400);
      expect(tok.body.error).toBe('invalid_grant');
      expect(tok.body.access_token).toBeUndefined();
    }
  });

  it('an account planted in a code re-signed under the outer secret is an error, not a token', async () => {
    const { signCode } = await import('@/app/oauth/authorize/route');
    const base = { code_challenge: CHALLENGE, redirect_uri: REDIRECT, nonce: 'n', exp: String(Date.now() + 60000) };
    for (const extra of [{ uid: 'admin' }, { acct: 'AAAA', acct_sig: 'x' }]) {
      const tok = await exchange(signCode({ ...base, ...extra })!, full);
      expect(tok.status).toBe(400);
      expect(tok.body.access_token).toBeUndefined();
    }
    // Fields copied from a real account code onto another code (new nonce) do not verify.
    SESSION.userId = 'user-42';
    const real = codePayload(await accountCode());
    const tok = await exchange(signCode({ ...base, acct: real.acct, acct_sig: real.acct_sig })!, full);
    expect(tok.status).toBe(400);
  });
});

/**
 * The anonymous code's signature (ops #31). The two routes used to sign with
 * `OAUTH_SECRET || NEXTAUTH_SECRET || <a literal in the source>`, so with
 * neither name set the literal was the key. Negative control, run by
 * hand when this was written: with the routes at their previous version three
 * of the four cases go red (the literal-signed code is exchanged; a code is
 * issued with no secret at all; OAUTH_SECRET set after load is not read).
 */
describe('the anonymous OAuth code is signed with a real secret or not at all', () => {
  const OLD_LITERAL = 'source-library-mcp-oauth-2026';
  const signedWith = (key: string | Buffer) => {
    const b64 = Buffer.from(JSON.stringify({ code_challenge: CHALLENGE, redirect_uri: REDIRECT, nonce: 'n', exp: String(Date.now() + 60000) })).toString('base64url');
    return `${b64}.${createHmac('sha256', key).update(b64).digest('base64url')}`;
  };

  it('a code signed with the old literal, or with AUTH_SECRET itself, is refused', async () => {
    for (const key of [OLD_LITERAL, 'test-auth-secret']) {
      const tok = await exchange(signedWith(key), full);
      expect(tok.status).toBe(400);
      expect(tok.body.error).toBe('invalid_grant');
      expect(tok.body.access_token).toBeUndefined();
    }
  });

  it('with no secret configured, no code is issued and none is exchanged', async () => {
    delete process.env.AUTH_SECRET;
    const res = await authorizeGet();
    expect(res.status).toBe(503);
    expect(res.headers.get('location')).toBeNull();
    expect((await exchange(signedWith(OLD_LITERAL), full)).status).toBe(400);
  });

  it('the ordinary connect still works: a code from authorize is exchanged for a token', async () => {
    const tok = await exchange(await authorize(), full);
    expect(tok.status).toBe(200);
    expect(tok.body.access_token).toMatch(/^sl_[0-9a-f]{32}$/);
  });

  it('OAUTH_SECRET, when set, is the key', async () => {
    process.env.OAUTH_SECRET = 'its-own-secret';
    expect((await exchange(signedWith('its-own-secret'), full)).status).toBe(200);
    expect((await exchange(await authorize(), full)).status).toBe(200);
  });
});

describe('sample answer', () => {
  it('the message carries the book\'s numbers, names the connector (not one assistant) and both ways in', () => {
    const m = sampleMessage(10, 412);
    expect(m).toContain('(pages 1–10 of 412)');
    expect(m).toContain('this connector');
    expect(m).toContain('https://sourcelibrary.org/auth/signin');
    expect(m).toContain('https://sourcelibrary.org/developers');
    expect(m).not.toMatch(/claude|chatgpt/i);
    expect(SAMPLE_TOOL_NOTE).not.toMatch(/claude|chatgpt/i);
    expect(m.split(/(?<=[.;])\s/).filter((x) => x.endsWith('.')).length).toBeLessThanOrEqual(2);
  });

  it('every URL in the message and the tool note is a route that exists', () => {
    const urls = new Set([...`${sampleMessage(1, 2)} ${SAMPLE_TOOL_NOTE}`.matchAll(/https:\/\/sourcelibrary\.org(\/[^\s,;)]*[^\s,;.)])/g)].map((m) => m[1]));
    expect(urls.size).toBeGreaterThan(0);
    for (const path of urls) expect(existsSync(join(process.cwd(), 'src/app', path, 'page.tsx')), path).toBe(true);
  });

  it('JSON: crawler fields go, access is sample, the from=N note is replaced', () => {
    const out = applySampleToJson({
      total_pages: 412, pages_returned: 10, truncated: true,
      truncation_note: 'TRUNCATED — call get_book_text again with from=11 to=60',
      bot_access: { truncated: true, pages_accessible: 10, pages_total: 412, full_access: 'Install the MCP server' },
      sample: { truncated: true, pages_accessible: 10, pages_total: 412 },
      pages: [],
    });
    expect(out.bot_access).toBeUndefined();
    expect(out.sample).toBeUndefined();
    expect(out.access).toBe('sample');
    expect(out.truncated).toBe(true);
    expect(out.truncation_note).toBe(sampleMessage(10, 412));
    expect(JSON.stringify(out)).not.toContain('from=11');
  });

  it('JSON: a range /text says lay inside the sample is not truncated and gets no note', () => {
    const out = applySampleToJson({
      total_pages: 412, pages_returned: 3, chapter: { pageStart: 3, pageEnd: 5 },
      bot_access: { truncated: true, pages_accessible: 10, pages_total: 412 },
      sample: { truncated: false, pages_accessible: 10, pages_total: 412 },
    });
    expect(out.truncated).toBe(false);
    expect(out.truncation_note).toBeUndefined();
    expect(out.access).toBe('sample');
  });

  it('plain: the message is the last line when the sample cut it; no header, no line', () => {
    const text = `# T\n${samplePlainHeader(10, 412)}\n\n--- Page 1 ---\nx\n`;
    expect(applySampleToPlain(text).trimEnd().endsWith(sampleMessage(10, 412))).toBe(true);
    const inside = '# T\n\n--- Page 3 ---\nx\n';
    expect(applySampleToPlain(inside)).toBe(inside);
  });

  it('plain: a chapter past the sample (gate JSON) loses the crawler text and gets the line', () => {
    const gate = JSON.stringify({ book: { id: 'b1', pages_count: 412 }, gated: true, accessible_pages: 10,
      message: 'Full text is available through our MCP server or API partnership program.', mcp_install: 'claude mcp add', partnership: {} });
    const out = JSON.parse(applySampleToPlain(gate));
    expect(out.message).toBe(sampleMessage(10, 412));
    expect(out.mcp_install).toBeUndefined();
    expect(out.access).toBe('sample');
    expect(out.truncated).toBe(true);
  });
});
