'use client';

import { useCallback, useEffect, useState } from 'react';
import { signIn } from 'next-auth/react';
import { RESEND_COOLDOWN_SECONDS } from '@/lib/magic-link-recovery';
import { trackEvent } from '@/lib/track-event';
import { refusalOf } from '@/lib/signin-refusal';

export type ResendStatus = 'idle' | 'sent' | 'rateLimited' | 'error';

/**
 * "Send the link again" on a Check-your-email card (#77 item 3). The send is
 * the same `signIn('nodemailer')` call the form made, so the server-side guards
 * (Turnstile, the 5-per-hour limit) apply unchanged. The button is held for
 * RESEND_COOLDOWN_SECONDS after each send, including the first one: call
 * `startCooldown()` when the form's own send succeeds.
 */
export function useResendLink({ source }: { source: string }) {
  const [cooldown, setCooldown] = useState(0);
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState<ResendStatus>('idle');

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const startCooldown = useCallback(() => {
    setStatus('idle');
    setCooldown(RESEND_COOLDOWN_SECONDS);
  }, []);

  const resend = useCallback(
    // Resolves true when the email went out (the card restarts its code field then).
    async (email: string, callbackUrl: string, turnstileToken: string | null): Promise<boolean> => {
      if (!email || sending || cooldown > 0) return false;
      setSending(true);
      trackEvent('signup_start', { source, method: 'email_resend' });
      try {
        const result = await signIn('nodemailer', {
          email,
          callbackUrl,
          redirect: false,
          'cf-turnstile-response': turnstileToken ?? '',
        });
        if (result?.error) {
          setStatus(refusalOf(result) === 'RateLimited' ? 'rateLimited' : 'error');
          return false;
        }
        setStatus('sent');
        setCooldown(RESEND_COOLDOWN_SECONDS);
        return true;
      } catch {
        setStatus('error');
        return false;
      } finally {
        setSending(false);
      }
    },
    [source, sending, cooldown],
  );

  return { cooldown, sending, status, resend, startCooldown };
}
