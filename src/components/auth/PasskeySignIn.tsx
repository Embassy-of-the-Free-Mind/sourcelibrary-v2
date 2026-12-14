'use client';

/**
 * "Sign in with a passkey" on the sign-in form (#1763).
 *
 * Loaded only when the flag allows it and the browser can do it (SignInForm
 * imports it with React.lazy after passkeyUsableInThisBrowser() says yes), so
 * with PASSKEY_MODE off this file and @simplewebauthn/browser never reach the
 * reader.
 *
 * One touch: options → the device's own dialog (fingerprint, face, PIN) →
 * verify → Auth.js `signIn('passkey', { ticket })` → the return address. If the
 * device has no passkey, or the reader cancels, the form is still there,
 * unchanged, with one plain sentence under the button. Never a wall.
 *
 * Same look as the Google button beside it: --bg-warm, --border-medium,
 * rounded-lg, py-3. No new design primitive.
 */
import { useState } from 'react';
import { signIn } from 'next-auth/react';
import { startAuthentication } from '@simplewebauthn/browser';
import { trackEvent } from '@/lib/track-event';

type Locale = 'en' | 'es' | string;

const STRINGS = {
  en: {
    button: 'Sign in with a passkey',
    working: 'Waiting for your passkey…',
    signingIn: 'Signing you in…',
    failed: 'That passkey did not work here. Sign in with email or Google below.',
    limited: 'Too many tries. Wait a little, or sign in with email or Google below.',
  },
  es: {
    button: 'Entrar con una llave de acceso',
    working: 'Esperando tu llave de acceso…',
    signingIn: 'Entrando…',
    failed: 'Esa llave de acceso no funcionó aquí. Entra con tu correo o con Google.',
    limited: 'Demasiados intentos. Espera un poco o entra con tu correo o con Google.',
  },
} as const;

export default function PasskeySignIn({ locale, callbackUrl }: { locale: Locale; callbackUrl: string }) {
  const s = locale === 'es' ? STRINGS.es : STRINGS.en;
  const [state, setState] = useState<'idle' | 'working' | 'signingIn'>('idle');
  const [message, setMessage] = useState<string | null>(null);

  const go = async () => {
    setMessage(null);
    setState('working');
    trackEvent('signup_start', { source: 'signin_page', method: 'passkey' });
    try {
      const opt = await fetch('/api/passkeys/authenticate/options', { method: 'POST', credentials: 'same-origin' });
      if (opt.status === 429) throw new Error('limited');
      if (!opt.ok) throw new Error('failed');
      const { options } = await opt.json();
      const response = await startAuthentication({ optionsJSON: options });
      const verify = await fetch('/api/passkeys/authenticate/verify', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ response }),
      });
      if (verify.status === 429) throw new Error('limited');
      if (!verify.ok) throw new Error('failed');
      const { ticket } = await verify.json();
      setState('signingIn');
      const result = await signIn('passkey', { ticket, redirectTo: callbackUrl, redirect: false });
      if (!result || result.error || !result.url) throw new Error('failed');
      window.location.href = result.url;
    } catch (e) {
      setState('idle');
      setMessage(e instanceof Error && e.message === 'limited' ? s.limited : s.failed);
    }
  };

  return (
    <div>
      <button
        type="button"
        onClick={go}
        disabled={state !== 'idle'}
        className="w-full flex items-center justify-center gap-3 px-4 py-3 rounded-lg font-medium transition-all hover:opacity-90 disabled:opacity-50"
        style={{ background: 'var(--bg-warm)', color: 'var(--text-primary)', border: '1px solid var(--border-medium)' }}
      >
        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="8" cy="15" r="4" />
          <path d="M10.85 12.15 19 4" />
          <path d="m18 5 2 2" />
          <path d="m15 8 2 2" />
        </svg>
        {state === 'working' ? s.working : state === 'signingIn' ? s.signingIn : s.button}
      </button>
      <div role="status" aria-live="polite">
        {message && (
          <p className="mt-2 p-3 rounded-lg text-sm" style={{ background: '#fef2f2', color: '#991b1b' }}>
            {message}
          </p>
        )}
      </div>
    </div>
  );
}
