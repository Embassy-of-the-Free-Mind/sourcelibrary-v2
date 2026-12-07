/**
 * The sign-in email's HTML (moved out of src/lib/auth.ts unchanged so it can be
 * tested; #1757).
 *
 * With no code the output is byte-for-byte the email sent before #1757:
 * tests/unit/signin-email.test.ts holds a frozen copy and compares. With a code,
 * one plain block goes under the button. The subject stays 'Sign in to Source
 * Library' in every case: scripts and the sign-in alarm match that string, so the
 * code is never put in the subject.
 *
 * English only, as the email has always been.
 *
 * PRIOR ART: src/lib/welcome-email.ts — the welcome email, a different message;
 *   its template is not this one.
 */
import { formatCode } from './signin-code';

export const SIGNIN_EMAIL_SUBJECT = 'Sign in to Source Library';

/** The block under the button. Colours and type are the ones the email already uses. */
function codeBlock(code: string): string {
  return `
              <div style="text-align: center; margin: 0 0 32px;">
                <p style="color: #6b6560; font-size: 15px; line-height: 1.6; margin: 0;">
                  Or enter this code where you asked to sign in: <strong style="color: #1a1612; letter-spacing: 0.08em;">${formatCode(code)}</strong>. It works for 10 minutes.
                </p>
                <p style="color: #8a8480; font-size: 12px; line-height: 1.6; margin: 8px 0 0;">
                  Only type it on sourcelibrary.org. We will never ask you for it.
                </p>
              </div>`;
}

export function signinEmailHtml(linkUrl: string, code: string | null = null): string {
  return `
            <div style="font-family: Georgia, 'Times New Roman', serif; max-width: 520px; margin: 0 auto; padding: 40px 24px; color: #1a1612;">
              <div style="text-align: center; margin-bottom: 32px;">
                <img src="https://sourcelibrary.org/brand/svg/icon-only--black-on-white.svg" alt="Source Library" width="48" height="48" style="margin-bottom: 16px; border-radius: 50%; border: 1px solid #e7ddcc;" />
                <h1 style="font-size: 24px; font-weight: 500; margin: 0 0 8px; letter-spacing: -0.01em;">Sign in to Source Library</h1>
                <p style="color: #6b6560; font-size: 15px; line-height: 1.6; margin: 0;">
                  Click the button below to access the collection.
                </p>
              </div>
              <div style="text-align: center; margin: 32px 0;">
                <a href="${linkUrl}" style="display: inline-block; padding: 14px 40px; background: #9e4a3a; color: #ffffff; text-decoration: none; border-radius: 8px; font-size: 16px; font-family: -apple-system, sans-serif;">
                  Sign In
                </a>
              </div>${code ? codeBlock(code) : ''}
              <div style="border-top: 1px solid #e8e4dc; padding-top: 24px; text-align: center;">
                <p style="color: #8a8480; font-size: 12px; line-height: 1.6; margin: 0;">
                  If you didn&rsquo;t request this email, you can safely ignore it.
                  This link expires in 24 hours.
                  <br /><br />
                  <a href="https://sourcelibrary.org" style="color: #8a8480;">sourcelibrary.org</a>
                </p>
              </div>
            </div>
          `;
}
