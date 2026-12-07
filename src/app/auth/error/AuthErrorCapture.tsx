'use client';

import { useEffect } from 'react';
import { reportError } from '@/components/providers/ErrorReporter';

/**
 * Records a failed sign-in in our own error log (`application_errors`, source
 * `auth_error_page`), with the NextAuth (Auth.js v5) error code in the message:
 * `Verification` is a spent or expired magic link, `Configuration` an OAuth handshake
 * that died, often inside an in-app browser such as Instagram's.
 *
 * /auth/error is a server component that renders an error STATE and does not throw,
 * so window.onerror and the React error boundary never see it. This is the one place
 * that does. Until #804 it reported to PostHog alone, and our own log held none of
 * these failures. `reportError` is the single client-error funnel, so whatever it
 * mirrors to receives this too.
 *
 * Fires once per mount.
 */
export default function AuthErrorCapture({ code }: { code?: string }) {
  useEffect(() => {
    reportError({ message: `Auth sign-in failed: ${code || 'unknown'}`, source: 'auth_error_page' });
  }, [code]);

  return null;
}
