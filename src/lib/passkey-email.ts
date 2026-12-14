/**
 * The short notice sent to an account's address when a passkey is added to it
 * or removed from it (#1763 requirement 3). A planted passkey is a quiet way
 * into an account; this email is how the owner hears about it.
 *
 * Same sender, same look and colours as the sign-in email (src/lib/signin-email.ts).
 * English only, as that email is. Best effort: a failed send is logged by name
 * and never undoes or blocks the change the reader just made.
 *
 * PRIOR ART: src/lib/signin-email.ts signinEmailHtml — the sign-in email
 *   (link + optional code, #1766); src/lib/welcome-email.ts — a different
 *   message. Neither has a slot for this text, so the frame is copied, not shared.
 */
import { Resend } from 'resend';
import { READER_REPLY_TO } from './feedback-reply-email';

export type PasskeyNoticeKind = 'added' | 'removed';

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

export function passkeyNoticeSubject(kind: PasskeyNoticeKind): string {
  return kind === 'added' ? 'A passkey was added to your Source Library account' : 'A passkey was removed from your Source Library account';
}

export function passkeyNoticeHtml(kind: PasskeyNoticeKind, deviceLabel: string): string {
  const lead = kind === 'added'
    ? `A passkey (${escapeHtml(deviceLabel)}) was added to your Source Library account. It can now sign you in without an email.`
    : `A passkey (${escapeHtml(deviceLabel)}) was removed from your Source Library account. It can no longer sign you in.`;
  const ifNotYou = kind === 'added'
    ? 'If this was not you, sign in with your email and remove it on your account page, then write to us by replying to this email.'
    : 'If this was not you, sign in with your email and check your account page, then write to us by replying to this email.';
  return `
            <div style="font-family: Georgia, 'Times New Roman', serif; max-width: 520px; margin: 0 auto; padding: 40px 24px; color: #1a1612;">
              <div style="text-align: center; margin-bottom: 32px;">
                <img src="https://sourcelibrary.org/brand/svg/icon-only--black-on-white.svg" alt="Source Library" width="48" height="48" style="margin-bottom: 16px; border-radius: 50%; border: 1px solid #e7ddcc;" />
                <h1 style="font-size: 24px; font-weight: 500; margin: 0 0 8px; letter-spacing: -0.01em;">${kind === 'added' ? 'A passkey was added' : 'A passkey was removed'}</h1>
                <p style="color: #6b6560; font-size: 15px; line-height: 1.6; margin: 0;">
                  ${lead}
                </p>
              </div>
              <div style="text-align: center; margin: 32px 0;">
                <a href="https://sourcelibrary.org/account#passkeys" style="display: inline-block; padding: 14px 40px; background: #9e4a3a; color: #ffffff; text-decoration: none; border-radius: 8px; font-size: 16px; font-family: -apple-system, sans-serif;">
                  Your passkeys
                </a>
              </div>
              <div style="border-top: 1px solid #e8e4dc; padding-top: 24px; text-align: center;">
                <p style="color: #8a8480; font-size: 12px; line-height: 1.6; margin: 0;">
                  ${ifNotYou}
                  <br /><br />
                  <a href="https://sourcelibrary.org" style="color: #8a8480;">sourcelibrary.org</a>
                </p>
              </div>
            </div>
          `;
}

/** Send the notice. Never throws. Returns whether a send was attempted and accepted. */
export async function sendPasskeyNotice(to: string, kind: PasskeyNoticeKind, deviceLabel: string): Promise<boolean> {
  if (!process.env.RESEND_API_KEY) {
    console.warn('[passkeys] notice not sent: no RESEND_API_KEY');
    return false;
  }
  try {
    const resend = new Resend(process.env.RESEND_API_KEY);
    const { error } = await resend.emails.send({
      from: process.env.EMAIL_FROM || 'Source Library <noreply@sourcelibrary.org>',
      to,
      replyTo: READER_REPLY_TO,
      subject: passkeyNoticeSubject(kind),
      html: passkeyNoticeHtml(kind, deviceLabel),
    });
    if (error) {
      console.error(`[passkeys] notice send failed: ${error.name}`);
      return false;
    }
    return true;
  } catch (e) {
    console.error(`[passkeys] notice send failed: ${e instanceof Error ? e.name : 'error'}`);
    return false;
  }
}
