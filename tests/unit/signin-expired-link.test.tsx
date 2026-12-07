import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

// The expired-link pages (#77) render the sign-in form with a one-sentence
// heading and the address prefilled. Server render only: the page's own
// `?error=Verification` must not also print the generic error box.
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('error=Verification'),
}));
vi.mock('next-auth/react', () => ({ signIn: vi.fn() }));
vi.mock('@/lib/track-event', () => ({ trackEvent: vi.fn() }));

describe('SignInForm expiredLink variant', () => {
  it('explains the 24-hour single-use rule, prefills the address, and hides the generic error', async () => {
    const { default: SignInForm } = await import('@/components/auth/SignInForm');
    const html = renderToString(
      createElement(SignInForm, { locale: 'en', variant: 'expiredLink', defaultEmail: 'reader@gmail.com' }),
    );
    expect(html).toContain('This sign-in link no longer works');
    expect(html).toContain('works once and for 24 hours');
    expect(html).toContain('value="reader@gmail.com"');
    expect(html).not.toContain('An error occurred during sign in');
  });

  // #1722: the handshake codes get the form too, under their own sentence.
  it('interrupted variant: says the sign-in did not finish, and hides the generic error', async () => {
    const { default: SignInForm } = await import('@/components/auth/SignInForm');
    const html = renderToString(createElement(SignInForm, { locale: 'en', variant: 'interrupted' }));
    expect(html).toContain('Sign-in did not finish');
    expect(html).toContain('Try again below');
    expect(html).toContain('Continue with Google');
    expect(html).toContain('Continue with Email');
    expect(html).not.toContain('An error occurred during sign in');
    expect(html).not.toContain('This sign-in link no longer works');
    const es = renderToString(createElement(SignInForm, { locale: 'es', variant: 'interrupted' }));
    expect(es).toContain('El inicio de sesión no terminó');
  });

  it('leaves the ordinary sign-in page as it was', async () => {
    const { default: SignInForm } = await import('@/components/auth/SignInForm');
    const html = renderToString(createElement(SignInForm, { locale: 'en' }));
    expect(html).toContain('Sign In');
    expect(html).not.toContain('This sign-in link no longer works');
  });
});
