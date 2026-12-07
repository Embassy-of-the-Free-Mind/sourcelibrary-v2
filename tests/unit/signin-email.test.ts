/**
 * The sign-in email (#1757). Without a code it must be byte-for-byte the email sent
 * before the code existed: the frozen copy below was cut from src/lib/auth.ts at
 * 2fc7b64a6, where the template lived inline. With a code, one block under the
 * button, and the subject never carries the code (scripts and the sign-in alarm
 * match the subject string).
 */
import { describe, expect, it } from 'vitest';
import { signinEmailHtml, SIGNIN_EMAIL_SUBJECT } from '@/lib/signin-email';

const LINK = 'https://sourcelibrary.org/auth/confirm?next=https%3A%2F%2Fsourcelibrary.org%2Fapi%2Fauth%2Fcallback%2Fnodemailer%3Ftoken%3Dabc';

// Frozen copy of the pre-#1757 template, with the button link filled in.
const BEFORE = `
            <div style="font-family: Georgia, 'Times New Roman', serif; max-width: 520px; margin: 0 auto; padding: 40px 24px; color: #1a1612;">
              <div style="text-align: center; margin-bottom: 32px;">
                <img src="https://sourcelibrary.org/brand/svg/icon-only--black-on-white.svg" alt="Source Library" width="48" height="48" style="margin-bottom: 16px; border-radius: 50%; border: 1px solid #e7ddcc;" />
                <h1 style="font-size: 24px; font-weight: 500; margin: 0 0 8px; letter-spacing: -0.01em;">Sign in to Source Library</h1>
                <p style="color: #6b6560; font-size: 15px; line-height: 1.6; margin: 0;">
                  Click the button below to access the collection.
                </p>
              </div>
              <div style="text-align: center; margin: 32px 0;">
                <a href="${LINK}" style="display: inline-block; padding: 14px 40px; background: #9e4a3a; color: #ffffff; text-decoration: none; border-radius: 8px; font-size: 16px; font-family: -apple-system, sans-serif;">
                  Sign In
                </a>
              </div>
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

describe('sign-in email', () => {
  it('without a code is exactly the email sent before codes existed', () => {
    expect(signinEmailHtml(LINK)).toBe(BEFORE);
    expect(signinEmailHtml(LINK, null)).toBe(BEFORE);
  });

  it('keeps the subject the scripts and the sign-in alarm match', () => {
    expect(SIGNIN_EMAIL_SUBJECT).toBe('Sign in to Source Library');
  });

  it('with a code adds one block under the button and changes nothing else', () => {
    const html = signinEmailHtml(LINK, '048213');
    expect(html).toContain('Or enter this code where you asked to sign in: <strong style="color: #1a1612; letter-spacing: 0.08em;">048 213</strong>. It works for 10 minutes.');
    expect(html).toContain('Only type it on sourcelibrary.org. We will never ask you for it.');
    // The button is still there and still first.
    expect(html.indexOf(LINK)).toBeGreaterThan(0);
    expect(html.indexOf(LINK)).toBeLessThan(html.indexOf('048 213'));
    // Remove the block and the rest is the old email.
    const block = html.slice(html.indexOf('</div>', html.indexOf(LINK)) + 6, html.indexOf('\n              <div style="border-top'));
    expect(html.replace(block, '')).toBe(BEFORE);
    // No new colours: every colour in the block is one the email already used.
    const colours = new Set(BEFORE.match(/#[0-9a-f]{6}/gi));
    for (const c of block.match(/#[0-9a-f]{6}/gi) ?? []) expect(colours.has(c)).toBe(true);
  });
});
