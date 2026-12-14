// OAuth Authorization Endpoint
// Shows a consent page, then redirects back with a signed code.
// The code embeds the code_challenge so the token endpoint can verify PKCE
// without shared state (serverless-safe).

import { createHmac, randomBytes } from 'crypto';
import { isAcceptableRedirect } from '@/lib/oauth/redirects';
import { BOOK_CORPUS_STATS, IMAGE_CORPUS_STATS } from '@/lib/public-stats';
import {
  mcpAccountSigninEnabled,
  oauthCodeKey,
  mintConsentToken,
  sealCodeAccount,
  verifyConsentToken,
  type ConsentBinding,
} from '@/lib/oauth/mcp-account-token';

/** A signed code, or null when no signing secret is configured (see oauthCodeKey). */
function signCode(payload: Record<string, string>): string | null {
  const key = oauthCodeKey();
  if (!key) return null;
  const data = JSON.stringify(payload);
  const b64 = Buffer.from(data).toString('base64url');
  const sig = createHmac('sha256', key).update(b64).digest('base64url');
  return `${b64}.${sig}`;
}

export { signCode };

function escAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const redirect_uri = url.searchParams.get('redirect_uri');
  const state = url.searchParams.get('state') || '';
  const code_challenge = url.searchParams.get('code_challenge') || '';
  const code_challenge_method = url.searchParams.get('code_challenge_method') || 'S256';
  const response_type = url.searchParams.get('response_type');
  const client_id = url.searchParams.get('client_id') || 'claude';

  if (response_type !== 'code' || !redirect_uri) {
    return new Response('Invalid request: response_type must be "code" and redirect_uri is required', { status: 400 });
  }

  // Only redirect to https or loopback targets — anything else turns the
  // auto-approve consent flow into an open-redirect gadget.
  if (!isAcceptableRedirect(redirect_uri)) {
    return new Response('Invalid redirect_uri: must be https or loopback http', { status: 400 });
  }

  // Consent is auto-granted: there is no account and the token gates nothing,
  // so a consent click would be pure ceremony. Redirect straight back with the
  // code — the user experience is click-Connect → connected, zero clicks.
  // Pass ?prompt=consent to see the consent card anyway (kept for debugging
  // and as the branded fallback if a client ever renders this URL in a tab).
  //
  // The one exception (#1699, only with MCP_ACCOUNT_SIGNIN=1): a browser signed
  // in to the site. Its account would ride the code, so it is asked first, on a
  // page it can see; a silent approve would hand any website that sends a
  // signed-in reader here a token for that reader's account.
  const account = code_challenge && code_challenge_method === 'S256' ? await signedInAccount() : undefined;
  if (account) {
    return accountConsentPage(account, { redirect_uri, state, code_challenge, client_id });
  }
  if (url.searchParams.get('prompt') !== 'consent') {
    return approve(redirect_uri, state, code_challenge);
  }

  // Show consent page
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Connect to Source Library</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #f5f3f0; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 20px; }
    .card { background: white; border-radius: 16px; padding: 40px; max-width: 420px; width: 100%; box-shadow: 0 2px 8px rgba(0,0,0,0.06); border: 1px solid #e8e5e0; text-align: center; }
    h1 { font-size: 22px; color: #2c2824; margin-bottom: 8px; }
    .subtitle { color: #8a8480; font-size: 14px; margin-bottom: 24px; }
    .perms { text-align: left; background: #faf9f7; border-radius: 8px; padding: 16px; margin-bottom: 24px; }
    .perms h3 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: #8a8480; margin-bottom: 8px; }
    .perms li { font-size: 14px; color: #2c2824; padding: 4px 0; list-style: none; }
    .perms li::before { content: "\\2713 "; color: #7c6f4a; font-weight: bold; }
    .btn { display: inline-block; width: 100%; padding: 12px; border: none; border-radius: 8px; font-size: 15px; font-weight: 600; cursor: pointer; transition: all 0.15s; }
    .btn-allow { background: #2c2824; color: white; margin-bottom: 8px; }
    .btn-allow:hover { background: #3d3530; }
    .btn-cancel { background: transparent; color: #8a8480; }
    .btn-cancel:hover { color: #2c2824; }
    .footer { font-size: 13px; color: #b0aaa4; margin-top: 16px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Source Library</h1>
    <p class="subtitle">wants to connect to your conversation</p>
    <div class="perms">
      <h3>This will allow</h3>
      <ul>
        <li>Search ${BOOK_CORPUS_STATS.books} rare historical books</li>
        <li>Read full book translations</li>
        <li>Browse ${IMAGE_CORPUS_STATS.illustrations} historical illustrations</li>
        <li>Get page citations with DOIs</li>
      </ul>
    </div>
    <form method="GET" action="/oauth/authorize">
      <input type="hidden" name="response_type" value="code">
      <input type="hidden" name="redirect_uri" value="${escAttr(redirect_uri)}">
      <input type="hidden" name="state" value="${escAttr(state)}">
      <input type="hidden" name="code_challenge" value="${escAttr(code_challenge)}">
      <input type="hidden" name="code_challenge_method" value="${escAttr(code_challenge_method)}">
      <input type="hidden" name="client_id" value="${escAttr(client_id)}">
      <input type="hidden" name="approve" value="1">
      <button type="submit" class="btn btn-allow">Allow access</button>
    </form>
    <button class="btn btn-cancel" onclick="window.close()">Cancel</button>
    <p class="footer">No account required. <a href="https://sourcelibrary.org/terms" style="color: #7c6f4a;">Terms</a></p>
  </div>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html' },
  });
}

interface SignedInAccount {
  id: string;
  /** What the consent page calls the account: its name, or a masked email. Never the id. */
  label: string;
}

/** `ab***@example.org` — enough for a reader to recognise, not to harvest. */
function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return 'your account';
  return `${email.slice(0, Math.min(2, at))}***${email.slice(at)}`;
}

/**
 * The account of a browser already signed in to the site, when the connector
 * sign-in is switched on (#1699, MCP_ACCOUNT_SIGNIN=1). Never asks anyone to
 * sign in: no session means today's anonymous code, zero clicks. Any failure
 * reads as no session.
 */
async function signedInAccount(): Promise<SignedInAccount | undefined> {
  if (!mcpAccountSigninEnabled()) return undefined;
  try {
    const { auth } = await import('@/lib/auth');
    const session = await auth();
    const id = session?.user?.id;
    if (!id) return undefined;
    const name = (session.user?.name || '').trim();
    const email = (session.user?.email || '').trim();
    return { id, label: name || (email ? maskEmail(email) : 'your Source Library account') };
  } catch {
    return undefined;
  }
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Headers for a page that carries an anti-forgery value: never cached, never framed. */
const CONSENT_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
};

/**
 * The one consent step (#1699): which account, which app, and two choices. Only
 * "Connect with my account" attaches the account; it posts back with an
 * anti-forgery value bound to this session and this exact request.
 */
function accountConsentPage(account: SignedInAccount, c: ConsentBinding): Response {
  const csrf = mintConsentToken(account.id, c);
  const host = new URL(c.redirect_uri).host;
  const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escHtml(value)}">`;
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Connect to Source Library</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #f5f3f0; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 20px; }
    .card { background: white; border-radius: 16px; padding: 40px; max-width: 440px; width: 100%; box-shadow: 0 2px 8px rgba(0,0,0,0.06); border: 1px solid #e8e5e0; }
    h1 { font-size: 22px; color: #2c2824; margin-bottom: 12px; text-align: center; }
    p { color: #2c2824; font-size: 15px; line-height: 1.5; margin-bottom: 12px; }
    .muted { color: #8a8480; font-size: 13px; }
    .btn { display: block; width: 100%; padding: 12px; border-radius: 8px; font-size: 15px; font-weight: 600; cursor: pointer; margin-top: 10px; }
    .btn-account { background: #2c2824; color: white; border: none; }
    .btn-anon { background: white; color: #2c2824; border: 1px solid #d8d3cc; }
    .hint { font-size: 13px; color: #8a8480; margin: 4px 0 0; text-align: center; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Connect to Source Library</h1>
    <p><strong>${escHtml(host)}</strong> is asking to connect to Source Library.</p>
    <p>You are signed in as <strong>${escHtml(account.label)}</strong>.</p>
    <form method="POST" action="/oauth/authorize">
      ${hidden('response_type', 'code')}
      ${hidden('redirect_uri', c.redirect_uri)}
      ${hidden('state', c.state)}
      ${hidden('code_challenge', c.code_challenge)}
      ${hidden('code_challenge_method', 'S256')}
      ${hidden('client_id', c.client_id)}
      ${csrf ? hidden('csrf', csrf) : ''}
      ${csrf ? `<button type="submit" name="choice" value="account" class="btn btn-account">Connect with my account</button>
      <p class="hint">Whole books, counted against your account's daily pages.</p>` : ''}
      <button type="submit" name="choice" value="anonymous" class="btn btn-anon">Connect without an account</button>
      <p class="hint">Search, quotes and single pages; whole books as a free sample.</p>
    </form>
    <p class="muted" style="margin-top: 20px;">Connect with your account only if you started this from your own assistant. <a href="https://sourcelibrary.org/terms" style="color: #7c6f4a;">Terms</a></p>
  </div>
</body>
</html>`;
  return new Response(html, { status: 200, headers: CONSENT_HEADERS });
}

function refused(message: string, status = 403): Response {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Source Library</title></head>`
    + `<body style="font-family: sans-serif; padding: 40px; max-width: 480px; margin: auto;"><p>${escHtml(message)}</p></body></html>`;
  return new Response(html, { status, headers: CONSENT_HEADERS });
}

/**
 * The consent form's answer (#1699). Exists only while MCP_ACCOUNT_SIGNIN=1;
 * with the switch off it answers 405, as the route did before it had a POST.
 *
 * "Connect without an account" needs nothing: an anonymous code names nobody.
 * "Connect with my account" needs all of: the session cookie (SameSite=Lax, so a
 * cross-site POST does not carry it), an Origin, when the browser sends one, that
 * is this site, and the anti-forgery value from the page, bound to this session
 * and this request. The cookie alone is not enough: it is shared with every
 * *.sourcelibrary.org subdomain, and a same-site POST carries it.
 */
export async function POST(req: Request) {
  if (!mcpAccountSigninEnabled()) {
    return new Response(null, { status: 405, headers: { Allow: 'GET' } });
  }
  const url = new URL(req.url);
  let form: URLSearchParams;
  try {
    form = new URLSearchParams(await req.text());
  } catch {
    return refused('Invalid request.', 400);
  }
  const redirect_uri = form.get('redirect_uri');
  const state = form.get('state') || '';
  const code_challenge = form.get('code_challenge') || '';
  const client_id = form.get('client_id') || 'claude';
  const choice = form.get('choice');
  if (form.get('response_type') !== 'code' || !redirect_uri || !isAcceptableRedirect(redirect_uri)) {
    return refused('Invalid request: response_type must be "code" and redirect_uri must be https or loopback http.', 400);
  }

  if (choice === 'anonymous') return approve(redirect_uri, state, code_challenge, undefined, 303);
  if (choice !== 'account') return refused('Invalid request: no choice was made.', 400);

  const again = 'This connection request could not be confirmed. Go back to your assistant and connect again.';
  const origin = req.headers.get('origin');
  if (origin !== null && origin !== url.origin) return refused(again);
  if (!code_challenge || (form.get('code_challenge_method') || 'S256') !== 'S256') return refused(again);
  const account = await signedInAccount();
  if (!account) return refused(again);
  if (!verifyConsentToken(form.get('csrf'), account.id, { redirect_uri, state, code_challenge, client_id })) {
    return refused(again);
  }
  return approve(redirect_uri, state, code_challenge, account.id, 303);
}

function approve(redirect_uri: string, state: string, code_challenge: string, userId?: string, status: 302 | 303 = 302) {
  const nonce = randomBytes(8).toString('hex');
  const payload: Record<string, string> = {
    code_challenge,
    redirect_uri,
    nonce,
    exp: String(Date.now() + 5 * 60 * 1000),
  };
  // An account rides the code only after the consent POST above, encrypted and
  // signed over the whole code under keys with no literal fallback
  // (sealCodeAccount). With the switch off or no consent the code is
  // byte-for-byte what it was.
  const sealed = userId ? sealCodeAccount(userId, payload as { nonce: string; code_challenge: string; redirect_uri: string; exp: string }) : null;
  if (userId && !sealed) return refused('Source Library could not connect your account just now. Go back and choose "Connect without an account", or try again later.', 500);
  if (sealed) {
    payload.acct = sealed.acct;
    payload.acct_sig = sealed.acct_sig;
  }
  const code = signCode(payload);
  if (!code) return refused('Source Library cannot connect just now. Try again later.', 503);

  const callback = new URL(redirect_uri);
  callback.searchParams.set('code', code);
  if (state) callback.searchParams.set('state', state);

  return Response.redirect(callback.toString(), status);
}
