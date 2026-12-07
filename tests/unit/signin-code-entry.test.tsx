/**
 * The code field on the Check-your-email card and the homepage hero (#1757).
 * Server render plus the pure decisions the component makes; the clicks were run
 * in a real browser for the PR (see its description).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('') }));
vi.mock('next-auth/react', () => ({ signIn: vi.fn() }));
vi.mock('@/lib/track-event', () => ({ trackEvent: vi.fn() }));

import SignInCodeEntry, {
  CodeField,
  PENDING_CODE_STORAGE_KEY,
  clearPendingCode,
  codeDigits,
  codeStillLive,
  fieldShown,
  isFollowableCallback,
  readPendingCode,
  restartPendingCode,
  submitOutcome,
} from '@/components/auth/SignInCodeEntry';
import { HOME_STRINGS } from '@/lib/home-i18n';

const S = {
  intro: 'Or type the 6-digit code from the email here:',
  submit: 'Sign in',
  checking: 'Checking…',
  signingIn: 'Signing you in…',
  failed: 'That code did not work. Check it, or ask for a new email.',
  dead: 'That code no longer works. Ask for a new email.',
  limited: 'Too many tries. Wait a little, or use the button in the email.',
  error: 'Something went wrong. Try again, or use the button in the email.',
};
const ORIGIN = 'https://sourcelibrary.org';
const CALLBACK = `${ORIGIN}/api/auth/callback/nodemailer?callbackUrl=%2F&token=x&email=a%40b.co`;

function field(props: Partial<Parameters<typeof CodeField>[0]> = {}) {
  return renderToString(
    createElement(CodeField, {
      phase: 'ready',
      value: '',
      note: null,
      s: S,
      tone: 'card',
      onDigits: () => {},
      onSubmit: () => {},
      ...props,
    }),
  );
}

describe('before the server answers', () => {
  it('renders nothing: no field until the server says this address has a code', () => {
    expect(renderToString(createElement(SignInCodeEntry, { email: 'a@b.co', s: S, source: 'check_email_card' }))).toBe('');
  });

  it('a 404 (flag off), a no, a limit or an odd answer all mean no field', () => {
    expect(fieldShown(404, null)).toBe(false);
    expect(fieldShown(200, { code: false })).toBe(false);
    expect(fieldShown(200, { code: 'true' })).toBe(false);
    expect(fieldShown(429, { code: false })).toBe(false);
    expect(fieldShown(500, { code: true })).toBe(false);
    expect(fieldShown(200, { code: true })).toBe(true);
  });
});

describe('the field', () => {
  it('is one input with a numeric keyboard and one-time-code autofill', () => {
    const html = field();
    expect(html.match(/<input/g)).toHaveLength(1);
    expect(html).toContain('inputMode="numeric"');
    expect(html).toContain('autoComplete="one-time-code"');
    expect(html).toContain('type="text"');
    expect(html).toContain('for="signin-code"');
    expect(html).toContain(S.intro);
    // The button waits for six digits.
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
    expect(field({ value: '482913' })).not.toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
  });

  it('takes "482 913" and "482913" alike, and never more than six digits', () => {
    expect(codeDigits('482 913')).toBe('482913');
    expect(codeDigits('482-913')).toBe('482913');
    expect(codeDigits('4829139')).toBe('482913');
    expect(codeDigits('Your code: 482 913.')).toBe('482913');
  });

  it('says plainly when a code did not work, and when only a new email helps', () => {
    expect(field({ note: 'failed', value: '111111' })).toContain(S.failed);
    expect(field({ note: 'limited' })).toContain(S.limited);
    const dead = field({ phase: 'dead', value: '111111' });
    expect(dead).toContain(S.dead);
    expect(dead).toMatch(/<input[^>]*disabled=""/);
  });

  it('shows progress while checking and while leaving to sign in', () => {
    expect(field({ phase: 'checking', value: '482913' })).toContain(S.checking);
    expect(field({ phase: 'leaving', value: '482913' })).toContain(S.signingIn);
  });

  it('uses only colours and sizes the sign-in form and the hero already use', () => {
    const card = field({ note: 'failed' });
    for (const token of ['var(--bg-warm)', 'var(--text-primary)', 'var(--border-medium)', 'var(--accent-rust)', 'var(--text-secondary)', '#fef2f2', '#991b1b']) {
      expect(card).toContain(token);
    }
    const hero = field({ tone: 'hero', note: 'failed' });
    expect(hero).toContain('bg-white text-stone-900');
    expect(hero).toContain('text-red-200');
  });

  it('has strings in every hero language', () => {
    for (const lang of Object.keys(HOME_STRINGS) as (keyof typeof HOME_STRINGS)[]) {
      const s = HOME_STRINGS[lang].signinCode;
      for (const k of Object.keys(S) as (keyof typeof S)[]) expect(s[k], `${lang}.${k}`).toBeTruthy();
    }
  });
});

describe('what the card does with the answer', () => {
  it('follows only our own email callback, on this origin', () => {
    expect(submitOutcome(200, { url: CALLBACK }, ORIGIN, 0)).toEqual({ kind: 'ok', url: CALLBACK });
    expect(isFollowableCallback('https://evil.example/api/auth/callback/nodemailer?token=x', ORIGIN)).toBe(false);
    expect(isFollowableCallback(`${ORIGIN}/somewhere`, ORIGIN)).toBe(false);
    expect(isFollowableCallback('javascript:alert(1)', ORIGIN)).toBe(false);
    expect(submitOutcome(200, { url: 'https://evil.example/api/auth/callback/nodemailer' }, ORIGIN, 0)).toEqual({ kind: 'error' });
  });

  it('a wrong code is "check it"; the fifth is "ask for a new email"', () => {
    for (let n = 0; n < 4; n++) expect(submitOutcome(400, { error: 'code_failed' }, ORIGIN, n)).toEqual({ kind: 'wrong' });
    expect(submitOutcome(400, { error: 'code_failed' }, ORIGIN, 4)).toEqual({ kind: 'dead' });
  });

  it('after a wrong code, a code the server no longer holds (reload, ten minutes) is dead; doubt keeps the field', async () => {
    const realFetch = globalThis.fetch;
    const answer = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal('fetch', answer(200, { code: false }));
    expect(await codeStillLive('a@example.test')).toBe(false);
    vi.stubGlobal('fetch', answer(200, { code: true }));
    expect(await codeStillLive('a@example.test')).toBe(true);
    for (const status of [429, 404, 500]) {
      vi.stubGlobal('fetch', answer(status, { code: false }));
      expect(await codeStillLive('a@example.test')).toBe(true);
    }
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    expect(await codeStillLive('a@example.test')).toBe(true);
    globalThis.fetch = realFetch;
  });

  it('a limit or a server fault is not counted as a wrong code', () => {
    expect(submitOutcome(429, {}, ORIGIN, 4)).toEqual({ kind: 'limited' });
    expect(submitOutcome(500, {}, ORIGIN, 4)).toEqual({ kind: 'error' });
    expect(submitOutcome(403, {}, ORIGIN, 0)).toEqual({ kind: 'error' });
  });
});

describe('keeping the address across a reload', () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  afterEach(() => store.clear());

  it('reads the address back within the code\'s 10 minutes, and forgets it after', () => {
    const t0 = 1_800_000_000_000;
    store.set(PENDING_CODE_STORAGE_KEY, JSON.stringify({ email: 'a@b.co', at: t0 }));
    expect(readPendingCode(t0 + 9 * 60_000)).toEqual({ email: 'a@b.co', at: t0 });
    expect(readPendingCode(t0 + 11 * 60_000)).toBeNull();
    expect(store.has(PENDING_CODE_STORAGE_KEY)).toBe(false);
  });

  it('ignores anything malformed, and clears on request', () => {
    store.set(PENDING_CODE_STORAGE_KEY, '{not json');
    expect(readPendingCode()).toBeNull();
    store.set(PENDING_CODE_STORAGE_KEY, JSON.stringify({ email: 42, at: Date.now() }));
    expect(readPendingCode()).toBeNull();
    store.set(PENDING_CODE_STORAGE_KEY, JSON.stringify({ email: 'a@b.co', at: Date.now() }));
    clearPendingCode();
    expect(readPendingCode()).toBeNull();
  });

  it('a new email restarts the clock only for the same address, and stores nothing on its own', () => {
    restartPendingCode('a@b.co');
    expect(store.size).toBe(0);
    store.set(PENDING_CODE_STORAGE_KEY, JSON.stringify({ email: 'a@b.co', at: Date.now() - 9 * 60_000 }));
    restartPendingCode('a@b.co');
    expect(Date.now() - (readPendingCode()?.at ?? 0)).toBeLessThan(5_000);
  });
});

describe('/auth/verify (Auth.js verifyRequest page)', () => {
  it('is today\'s static card: no code field, no address, nothing asked of the server', async () => {
    const { default: VerifyRequestPage } = await import('@/app/auth/verify/page');
    const html = renderToString(createElement(VerifyRequestPage));
    expect(html).toContain('Check your email');
    expect(html).toContain('A sign-in link has been sent to your email address.');
    expect(html).not.toContain('signin-code');
    expect(html.match(/<input/g)).toBeNull();
  });
});
