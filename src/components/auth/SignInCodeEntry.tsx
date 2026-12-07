'use client';

import { useEffect, useRef, useState } from 'react';
import { trackEvent } from '@/lib/track-event';
import { isInAppBrowser, inAppBrowserName } from '@/lib/in-app-browser';

/**
 * The six-digit sign-in code field (#1757), on the Check-your-email card of the
 * sign-in form and of the homepage hero (46% of email sign-ins start there).
 *
 * Who is in front of it: a reader who has just asked for the email, often on a
 * phone inside Instagram's or Facebook's browser, who switches to their mail app,
 * reads the code, comes back (the page may have reloaded) and types six digits
 * with a thumb; or a reader on a laptop reading the code off a phone. So: ONE
 * input (six boxes break paste and one-time-code autofill), a numeric keyboard,
 * `autocomplete="one-time-code"`, "482 913" and "482913" both accepted, sent by
 * itself at the sixth digit, and the address kept across a reload.
 *
 * The SERVER decides whether there is a code: this asks /api/auth/code/status and
 * renders nothing unless it says yes. With SIGNIN_CODE_MODE off that route is a
 * 404, so this renders nothing and stores nothing, and the card is as it was.
 */

export interface SignInCodeStrings {
  /** The field's label, above it. */
  intro: string;
  submit: string;
  checking: string;
  signingIn: string;
  failed: string;
  dead: string;
  limited: string;
  error: string;
}

/** localStorage key: the address a code was sent to, kept so a reload brings the card back. */
export const PENDING_CODE_STORAGE_KEY = 'sl_signin_code_pending';
/** As long as a code lives (src/lib/signin-code.ts CODE_TTL_MS). */
const PENDING_TTL_MS = 10 * 60 * 1000;
/** Wrong tries before the server deletes a code (src/lib/signin-code.ts MAX_ATTEMPTS). */
const MAX_TRIES = 5;

interface PendingCode {
  email: string;
  at: number;
}

/**
 * The address whose code is still in its 10 minutes, or null. localStorage rather
 * than sessionStorage: an in-app browser that drops the page while the reader is
 * in their mail app can come back as a fresh tab.
 */
export function readPendingCode(now = Date.now()): PendingCode | null {
  try {
    const raw = localStorage.getItem(PENDING_CODE_STORAGE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<PendingCode>;
    if (typeof p.email !== 'string' || typeof p.at !== 'number' || now - p.at > PENDING_TTL_MS || p.at > now) {
      localStorage.removeItem(PENDING_CODE_STORAGE_KEY);
      return null;
    }
    return { email: p.email, at: p.at };
  } catch {
    return null;
  }
}

function savePendingCode(email: string) {
  try {
    const existing = readPendingCode();
    // Keep the first time for this address: the code's clock started at the send.
    const at = existing && existing.email === email ? existing.at : Date.now();
    localStorage.setItem(PENDING_CODE_STORAGE_KEY, JSON.stringify({ email, at }));
  } catch {
    /* storage unavailable: the card still works until a reload */
  }
}

export function clearPendingCode() {
  try {
    localStorage.removeItem(PENDING_CODE_STORAGE_KEY);
  } catch {
    /* nothing to clear */
  }
}

/** Mark a fresh send: the clock restarts (call after the email went out). */
export function restartPendingCode(email: string) {
  try {
    if (readPendingCode()?.email === email) {
      localStorage.setItem(PENDING_CODE_STORAGE_KEY, JSON.stringify({ email, at: Date.now() }));
    }
  } catch {
    /* nothing to restart */
  }
}

/** Digits only, at most six: "482 913" → "482913". */
export function codeDigits(value: string): string {
  return value.replace(/\D/g, '').slice(0, 6);
}

/** Only ever follow our own Auth.js email callback on this page's origin. */
export function isFollowableCallback(url: unknown, origin: string): url is string {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url, origin);
    return u.origin === origin && u.pathname === '/api/auth/callback/nodemailer';
  } catch {
    return false;
  }
}

export type Phase = 'asking' | 'none' | 'ready' | 'checking' | 'leaving' | 'dead';
export type Note = null | 'failed' | 'limited' | 'error';

/** The status route's answer → show the field or not. Anything but a plain yes is no (a 404 is the flag off). */
export function fieldShown(status: number, data: unknown): boolean {
  return status === 200 && (data as { code?: unknown } | null)?.code === true;
}

/**
 * Does this address still have a code it can use? Only a plain "no" from the
 * status route counts as dead; a limit, an error or no network keeps the field.
 */
export async function codeStillLive(email: string): Promise<boolean> {
  try {
    const res = await fetch('/api/auth/code/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    if (res.status !== 200) return true;
    return fieldShown(200, await res.json().catch(() => ({ code: true })));
  } catch {
    return true;
  }
}

export type Outcome =
  | { kind: 'ok'; url: string }
  | { kind: 'wrong' }
  | { kind: 'dead' }
  | { kind: 'limited' }
  | { kind: 'error' };

/**
 * The check route's answer → what the card does. `triesBefore` is how many wrong
 * codes this card has already sent: the server deletes a code at the fifth, and
 * answers it like any other wrong code, so the card counts too.
 */
export function submitOutcome(status: number, data: unknown, origin: string, triesBefore: number): Outcome {
  const url = (data as { url?: unknown } | null)?.url;
  if (status === 200 && isFollowableCallback(url, origin)) return { kind: 'ok', url };
  if (status === 429) return { kind: 'limited' };
  if (status !== 400) return { kind: 'error' };
  return triesBefore + 1 >= MAX_TRIES ? { kind: 'dead' } : { kind: 'wrong' };
}

export default function SignInCodeEntry({
  email,
  s,
  source,
  tone = 'card',
}: {
  email: string;
  s: SignInCodeStrings;
  /** Analytics surface: 'check_email_card' | 'hero_check_email'. */
  source: string;
  /** 'card' on the white sign-in card, 'hero' on the dark homepage hero. */
  tone?: 'card' | 'hero';
}) {
  const [phase, setPhase] = useState<Phase>('asking');
  const [value, setValue] = useState('');
  const [note, setNote] = useState<Note>(null);
  const tries = useRef(0);
  const lastSent = useRef<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const channel = useRef('browser');

  useEffect(() => {
    let live = true;
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    channel.current = isInAppBrowser(ua) ? `in-app:${inAppBrowserName(ua) ?? 'unknown'}` : 'browser';
    (async () => {
      try {
        const res = await fetch('/api/auth/code/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        });
        const data = res.ok ? await res.json().catch(() => null) : null;
        if (!live) return;
        if (fieldShown(res.status, data)) {
          savePendingCode(email);
          setPhase('ready');
          trackEvent('code_view', { source, channel: channel.current });
        } else {
          if (res.status !== 429) clearPendingCode();
          setPhase('none');
        }
      } catch {
        if (live) setPhase('none');
      }
    })();
    return () => {
      live = false;
    };
  }, [email, source]);

  async function send(code: string) {
    lastSent.current = code;
    setPhase('checking');
    setNote(null);
    trackEvent('code_submit', { source, channel: channel.current });
    let outcome: Outcome;
    try {
      const res = await fetch('/api/auth/code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code }),
      });
      outcome = submitOutcome(res.status, await res.json().catch(() => null), window.location.origin, tries.current);
    } catch {
      outcome = { kind: 'error' };
    }
    if (outcome.kind === 'ok') {
      trackEvent('code_ok', { source, channel: channel.current });
      clearPendingCode();
      setPhase('leaving');
      // Auth.js finishes the sign-in here, as for a pressed button in the email.
      window.location.assign(outcome.url);
      return;
    }
    if (outcome.kind === 'wrong' || outcome.kind === 'dead') tries.current += 1;
    // The card's own count starts over on a reload, and a code also dies at ten
    // minutes: after a wrong answer, ask whether the code still lives, so a dead
    // one says "ask for a new email" instead of "check it" again.
    if (outcome.kind === 'wrong' && !(await codeStillLive(email))) outcome = { kind: 'dead' };
    trackEvent('code_fail', { source, channel: channel.current, reason: outcome.kind });
    if (outcome.kind === 'dead') {
      // The server has deleted the code by now; only a new email helps.
      clearPendingCode();
      setPhase('dead');
      return;
    }
    setNote(outcome.kind === 'wrong' ? 'failed' : outcome.kind);
    setPhase('ready');
    if (outcome.kind === 'wrong') requestAnimationFrame(() => inputRef.current?.select());
  }

  if (phase === 'asking' || phase === 'none') return null;

  return (
    <CodeField
      phase={phase}
      value={value}
      note={note}
      s={s}
      tone={tone}
      inputRef={inputRef}
      onDigits={(digits) => {
        setValue(digits);
        if (note === 'failed') setNote(null);
        // Sent by itself at the sixth digit, once per distinct code.
        if (digits.length === 6 && digits !== lastSent.current && phase === 'ready') void send(digits);
      }}
      onSubmit={() => {
        if (value.length === 6 && phase === 'ready') void send(value);
      }}
    />
  );
}

/** The field itself, without the fetching: what a reader sees in each phase. */
export function CodeField({
  phase,
  value,
  note,
  s,
  tone,
  inputRef,
  onDigits,
  onSubmit,
}: {
  phase: Exclude<Phase, 'asking' | 'none'>;
  value: string;
  note: Note;
  s: SignInCodeStrings;
  tone: 'card' | 'hero';
  inputRef?: React.Ref<HTMLInputElement>;
  onDigits: (digits: string) => void;
  onSubmit: () => void;
}) {
  const hero = tone === 'hero';
  const busy = phase === 'checking' || phase === 'leaving';
  const dead = phase === 'dead';
  const noteText = dead ? s.dead : note === 'failed' ? s.failed : note === 'limited' ? s.limited : note === 'error' ? s.error : null;

  return (
    <form
      className={hero ? 'mt-4' : 'mt-2 mb-4 text-left'}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <label
        htmlFor="signin-code"
        className={hero ? 'block mb-2 text-sm text-white/80' : 'block text-sm font-medium mb-1.5'}
        style={hero ? undefined : { color: 'var(--text-secondary)' }}
      >
        {s.intro}
      </label>
      <div className="flex gap-2">
        <input
          ref={inputRef}
          id="signin-code"
          name="code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]*"
          aria-invalid={note === 'failed' || dead ? true : undefined}
          aria-describedby={noteText ? 'signin-code-note' : undefined}
          placeholder="123456"
          value={value}
          disabled={busy || dead}
          onChange={(e) => onDigits(codeDigits(e.target.value))}
          className={
            hero
              ? 'flex-1 min-w-0 px-5 py-3.5 rounded-lg bg-white text-stone-900 placeholder-stone-400 text-base tracking-wider outline-none border border-white focus:ring-2 focus:ring-white/50 transition-colors disabled:opacity-50'
              : 'flex-1 min-w-0 px-4 py-3 rounded-lg text-base tracking-wider outline-none transition-all disabled:opacity-50'
          }
          style={hero ? undefined : { background: 'var(--bg-warm)', color: 'var(--text-primary)', border: '1px solid var(--border-medium)' }}
        />
        <button
          type="submit"
          disabled={value.length !== 6 || busy || dead}
          className={
            hero
              ? 'px-7 py-3.5 rounded-lg text-base font-medium transition-all hover:brightness-110 disabled:opacity-50 shrink-0'
              : 'px-4 py-3 rounded-lg text-base font-medium transition-all hover:brightness-110 disabled:opacity-50 shrink-0'
          }
          style={{ background: 'var(--accent-rust)', color: '#ffffff' }}
        >
          {phase === 'leaving' ? s.signingIn : phase === 'checking' ? s.checking : s.submit}
        </button>
      </div>
      <div role="status" aria-live="polite" id="signin-code-note">
        {noteText &&
          (hero ? (
            <p className="mt-2 text-sm text-red-200">{noteText}</p>
          ) : (
            <p className="mt-3 p-3 rounded-lg text-sm" style={{ background: '#fef2f2', color: '#991b1b' }}>
              {noteText}
            </p>
          ))}
      </div>
    </form>
  );
}
