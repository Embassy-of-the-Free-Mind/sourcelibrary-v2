'use client';

import { useState } from 'react';
import { withEnglishFallback, type Locale } from '@/lib/locale-path';
import { signInProblemMessage } from '@/lib/signin-problem';

/**
 * "Still can't sign in? Tell us." A reader who cannot sign in has no account and
 * no working page to complain from, so until this existed the only trace of a
 * failed sign-in was an anonymous row in `application_errors` (v3 #1722). This is
 * the reader's own report: one tap opens it, the words and the email are both
 * optional, and it needs no sign-in.
 *
 * It posts to /api/feedback, so it lands in /admin/feedback like any other
 * message and inherits that route's rate limit. The message starts with the
 * prefix `signInProblemMessage` writes, which is what makes the push for it
 * high priority (src/lib/feedback-alert.ts).
 *
 * `context` says where the reader was stuck: an Auth.js error code from
 * /auth/error (`Configuration`, `Verification`, ...), `link-not-arrived` on the
 * Check-your-email card, or `signin-page`.
 */

interface ReportStrings {
  open: string;
  whatHappened: string;
  emailLabel: string;
  send: string;
  sending: string;
  sent: string;
  sentWithEmail: (email: string) => string;
  failed: string;
}

const CONTACT = 'team@sourcelibrary.org';

const STRINGS: Record<Locale, ReportStrings> = withEnglishFallback({
  en: {
    open: 'Still can’t sign in? Tell us',
    whatHappened: 'What happened? (optional)',
    emailLabel: 'Your email, so we can help (optional)',
    send: 'Send report',
    sending: 'Sending...',
    sent: 'Sent. Thank you, we have been told.',
    sentWithEmail: (email) => `Sent. Thank you, we have been told and can reach you at ${email}.`,
    failed: `That did not send. Please write to ${CONTACT}.`,
  },
  es: {
    open: '¿Sigues sin poder entrar? Cuéntanos',
    whatHappened: '¿Qué pasó? (opcional)',
    emailLabel: 'Tu correo, para poder ayudarte (opcional)',
    send: 'Enviar aviso',
    sending: 'Enviando...',
    sent: 'Enviado. Gracias, ya nos ha llegado el aviso.',
    sentWithEmail: (email) => `Enviado. Gracias, ya nos ha llegado el aviso y podemos escribirte a ${email}.`,
    failed: `No se pudo enviar. Escríbenos a ${CONTACT}.`,
  },
});

interface SignInProblemReportProps {
  context: string;
  locale?: Locale;
  /** Prefill for the email field, when the page already knows the address. */
  defaultEmail?: string | null;
}

export default function SignInProblemReport({ context, locale = 'en', defaultEmail }: SignInProblemReportProps) {
  const s = STRINGS[locale];
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState('');
  // null until the reader types: the prefill can arrive after mount (the sign-in
  // form's own email field), and a typed value must never be overwritten by it.
  const [typedEmail, setTypedEmail] = useState<string | null>(null);
  const email = typedEmail ?? defaultEmail ?? '';
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
  // The address that was actually posted. The sent line reads this, never the live field:
  // on the sign-in form the prefill keeps changing as the reader types to try again.
  const [sentEmail, setSentEmail] = useState('');

  if (state === 'sent') {
    return (
      <p role="status" className="mt-4 text-center text-sm" style={{ color: 'var(--text-muted)' }}>
        {sentEmail ? s.sentWithEmail(sentEmail) : s.sent}
      </p>
    );
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mt-4 block w-full text-center text-sm underline"
        style={{ color: 'var(--text-muted)' }}
      >
        {s.open}
      </button>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const posted = email.trim();
    setState('sending');
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: signInProblemMessage(context, details),
          // The path only: a sign-in URL can carry a one-time token in its query.
          page: window.location.pathname,
          email: posted || undefined,
        }),
      });
      if (res.ok) setSentEmail(posted);
      setState(res.ok ? 'sent' : 'failed');
    } catch {
      setState('failed');
    }
  };

  const fieldStyle = {
    background: 'var(--bg-warm)',
    color: 'var(--text-primary)',
    border: '1px solid var(--border-medium)',
  };

  return (
    <form onSubmit={submit} className="mt-4 text-left">
      <label htmlFor="signin-problem-details" className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
        {s.whatHappened}
      </label>
      <textarea
        id="signin-problem-details"
        value={details}
        onChange={(e) => setDetails(e.target.value)}
        rows={3}
        maxLength={2000}
        className="w-full px-4 py-3 rounded-lg text-base outline-none"
        style={fieldStyle}
      />
      <label htmlFor="signin-problem-email" className="block text-sm font-medium mt-3 mb-1.5" style={{ color: 'var(--text-secondary)' }}>
        {s.emailLabel}
      </label>
      <input
        id="signin-problem-email"
        type="email"
        value={email}
        onChange={(e) => setTypedEmail(e.target.value)}
        placeholder="you@example.com"
        className="w-full px-4 py-3 rounded-lg text-base outline-none"
        style={fieldStyle}
      />
      <button
        type="submit"
        disabled={state === 'sending'}
        className="w-full mt-3 px-4 py-3 rounded-lg text-base font-medium transition-all hover:opacity-90 disabled:opacity-50"
        style={{ background: 'var(--bg-warm)', color: 'var(--text-primary)', border: '1px solid var(--border-medium)' }}
      >
        {state === 'sending' ? s.sending : s.send}
      </button>
      {state === 'failed' && (
        <p role="alert" className="mt-3 p-3 rounded-lg text-sm" style={{ background: '#fef2f2', color: '#991b1b' }}>
          {s.failed}
        </p>
      )}
    </form>
  );
}
