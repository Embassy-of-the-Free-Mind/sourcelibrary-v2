/**
 * Account tokens for the MCP connector (#1699).
 *
 * PRIOR ART: the signed OAuth code in src/app/oauth/authorize/route.ts (signCode)
 *   and its verifier in src/app/oauth/token/route.ts — they carry no account,
 *   so they cannot identify a reader (and until ops #31 they signed with a
 *   literal fallback; the key is now oauthCodeKey below);
 *   src/lib/mcp-self-proof.ts — proves this server's own self-calls, not a
 *   person; src/lib/dataset/api-keys.ts — stored keys with a Mongo lookup,
 *   which a connector token must not need (serverless, no store, no revocation
 *   list by design).
 *
 * The whole feature is dark unless MCP_ACCOUNT_SIGNIN=1. With it unset nothing
 * here is minted or honoured, and every path behaves as before.
 *
 * Shape: `sl_acct_<base64url(JSON {u, iat, exp})>.<base64url(HMAC-SHA256)>`.
 * The key is derived from AUTH_SECRET (NextAuth's own secret, so only this
 * deployment can sign), labelled for this one use. The account inside the OAuth
 * code is encrypted and signed with other, differently labelled keys
 * (sealCodeAccount), so a code can never be passed off as a token or the other
 * way round, and the consent form's anti-forgery value has a key of its own. There is NO literal
 * fallback: with no secret set, nothing is minted and nothing verifies.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'crypto';

export const MCP_ACCOUNT_TOKEN_PREFIX = 'sl_acct_';
/** How long an account token lives, in seconds. Reconnecting mints a new one. */
// 30 days, not longer: there is no revocation list, so a lost token is
// good until it expires (#1707 review).
export const MCP_ACCOUNT_TOKEN_TTL_SECONDS = 30 * 24 * 3600;

/** The switch. Off unless set to exactly "1". */
export function mcpAccountSigninEnabled(): boolean {
  return process.env.MCP_ACCOUNT_SIGNIN === '1';
}

function derivedKey(label: string): Buffer | null {
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (!secret) return null;
  return createHmac('sha256', secret).update(label).digest();
}

/**
 * The key that signs the anonymous OAuth code (authorize → token). It used to
 * be `OAUTH_SECRET || NEXTAUTH_SECRET || '<a literal>'`: on a deployment with
 * neither name set, a code was signed with a string anyone can read in the
 * source. That code names nobody and its token gates nothing, so nothing was
 * reachable through it; the literal is gone all the same.
 * `OAUTH_SECRET` still wins when set; otherwise the key is derived from
 * AUTH_SECRET under its own label. Null when no secret is configured: the
 * routes then refuse instead of signing with something guessable.
 */
export function oauthCodeKey(): Buffer | null {
  const own = process.env.OAUTH_SECRET;
  return own ? Buffer.from(own) : derivedKey(CODE_SIGN_LABEL);
}

const CODE_SIGN_LABEL = 'mcp-oauth-code:v1';
const TOKEN_LABEL = 'mcp-account-token:v1';
const CODE_UID_LABEL = 'mcp-oauth-code-uid:v2';
const CODE_ACCT_ENC_LABEL = 'mcp-oauth-code-acct-enc:v1';
const CONSENT_LABEL = 'mcp-oauth-consent:v1';

function mac(key: Buffer, data: string): string {
  return createHmac('sha256', key).update(data).digest('base64url');
}

function sameMac(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Mint an account token for a user id, or null when no secret is configured. */
export function mintMcpAccountToken(userId: string, now: number = Date.now()): string | null {
  const key = derivedKey(TOKEN_LABEL);
  if (!key || !userId) return null;
  const iat = Math.floor(now / 1000);
  const payload = Buffer.from(JSON.stringify({ u: userId, iat, exp: iat + MCP_ACCOUNT_TOKEN_TTL_SECONDS })).toString('base64url');
  return `${MCP_ACCOUNT_TOKEN_PREFIX}${payload}.${mac(key, payload)}`;
}

/**
 * The user id an account token stands for, or null for anything else: not
 * ours, malformed, wrongly signed, expired, or no secret configured. Never throws.
 */
export function verifyMcpAccountToken(token: string | null | undefined, now: number = Date.now()): string | null {
  try {
    if (!token || !token.startsWith(MCP_ACCOUNT_TOKEN_PREFIX)) return null;
    const key = derivedKey(TOKEN_LABEL);
    if (!key) return null;
    const parts = token.slice(MCP_ACCOUNT_TOKEN_PREFIX.length).split('.');
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    if (!sameMac(sig, mac(key, payload))) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { u?: unknown; exp?: unknown };
    if (typeof data.u !== 'string' || !data.u) return null;
    if (typeof data.exp !== 'number' || data.exp * 1000 <= now) return null;
    return data.u;
  } catch {
    return null;
  }
}

/** The bearer token in an Authorization header, if it is an account token. */
export function mcpAccountTokenFromHeader(authHeader: string | null | undefined): string | null {
  const m = /^Bearer\s+(sl_acct_\S+)$/i.exec((authHeader || '').trim());
  return m ? m[1] : null;
}

/** The fields of an OAuth code that an account is bound to. */
export interface CodeBinding {
  nonce: string;
  code_challenge: string;
  redirect_uri: string;
  exp: string;
}

function bindingString(userId: string, b: CodeBinding): string {
  return `${b.nonce}:${userId}:${b.code_challenge}:${b.redirect_uri}:${b.exp}`;
}

/**
 * The account fields an OAuth code carries (#1699): `acct`, the user id
 * encrypted (AES-256-GCM) so the code a client's logs or history keep does not
 * name the reader, and `acct_sig`, an HMAC over the WHOLE code
 * (`nonce:uid:code_challenge:redirect_uri:exp`). Both keys derive from
 * AUTH_SECRET with no literal fallback, so even a code re-signed under the outer
 * signer's literal fallback cannot carry an account. Null with no secret, no
 * user, or no code_challenge (an account code must be PKCE-bound).
 */
export function sealCodeAccount(userId: string, b: CodeBinding): { acct: string; acct_sig: string } | null {
  const encKey = derivedKey(CODE_ACCT_ENC_LABEL);
  const sigKey = derivedKey(CODE_UID_LABEL);
  if (!encKey || !sigKey || !userId || !b.nonce || !b.code_challenge || !b.redirect_uri || !b.exp) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encKey, iv);
  const ct = Buffer.concat([cipher.update(userId, 'utf8'), cipher.final()]);
  const acct = Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64url');
  return { acct, acct_sig: mac(sigKey, bindingString(userId, b)) };
}

/**
 * The user id an OAuth code's account fields stand for, or null: missing,
 * undecryptable, or signed over anything other than this exact code. Never throws.
 */
export function openCodeAccount(payload: Record<string, unknown>): string | null {
  try {
    const { acct, acct_sig, nonce, code_challenge, redirect_uri, exp } = payload;
    if (typeof acct !== 'string' || typeof acct_sig !== 'string') return null;
    if (typeof nonce !== 'string' || typeof code_challenge !== 'string' || typeof redirect_uri !== 'string' || typeof exp !== 'string') return null;
    if (!code_challenge) return null;
    const encKey = derivedKey(CODE_ACCT_ENC_LABEL);
    const sigKey = derivedKey(CODE_UID_LABEL);
    if (!encKey || !sigKey) return null;
    const raw = Buffer.from(acct, 'base64url');
    if (raw.length < 29) return null;
    const decipher = createDecipheriv('aes-256-gcm', encKey, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const userId = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    if (!userId) return null;
    const expected = mac(sigKey, bindingString(userId, { nonce, code_challenge, redirect_uri, exp }));
    return sameMac(acct_sig, expected) ? userId : null;
  } catch {
    return null;
  }
}

/** True when a code carries account fields of either shape (this one, or #1707's first `uid`). */
export function codeClaimsAccount(payload: Record<string, unknown>): boolean {
  return 'acct' in payload || 'acct_sig' in payload || 'uid' in payload || 'uid_sig' in payload;
}

/** How long the account consent page's anti-forgery value is good for. */
export const CONSENT_TTL_MS = 10 * 60 * 1000;

/** What one consent page was shown for: the anti-forgery value covers all of it. */
export interface ConsentBinding {
  redirect_uri: string;
  state: string;
  code_challenge: string;
  client_id: string;
}

function consentString(userId: string, c: ConsentBinding, exp: number): string {
  return JSON.stringify([userId, c.redirect_uri, c.state, c.code_challenge, c.client_id, exp]);
}

/**
 * The anti-forgery value on the account consent form (#1699): bound to the
 * signed-in user and to the exact request the page was shown for, under its own
 * derived key. Another site cannot read the page (same-origin policy), so it
 * cannot supply this value; a value from the attacker's own account names the
 * attacker, not the reader. Null with no secret.
 */
export function mintConsentToken(userId: string, c: ConsentBinding, now: number = Date.now()): string | null {
  const key = derivedKey(CONSENT_LABEL);
  if (!key || !userId) return null;
  const exp = now + CONSENT_TTL_MS;
  return `${exp}.${mac(key, consentString(userId, c, exp))}`;
}

export function verifyConsentToken(token: unknown, userId: string, c: ConsentBinding, now: number = Date.now()): boolean {
  if (typeof token !== 'string' || !userId) return false;
  const key = derivedKey(CONSENT_LABEL);
  if (!key) return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const exp = Number(token.slice(0, dot));
  if (!Number.isFinite(exp) || exp <= now || exp > now + CONSENT_TTL_MS) return false;
  return sameMac(token.slice(dot + 1), mac(key, consentString(userId, c, exp)));
}
