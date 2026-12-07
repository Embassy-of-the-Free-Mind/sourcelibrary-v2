import { describe, it, expect, vi, beforeEach } from 'vitest';

// #1722: half of all /auth/error visits were readers whose sign-in had just
// worked (a replayed one-time callback). The page sends a signed-in reader on
// for the codes that mean "this attempt failed", and for no other code.

const session = vi.fn<() => Promise<{ user: { id: string } } | null>>();
const cookieJar = new Map<string, string>();

class RedirectSignal extends Error {
  constructor(public to: string) {
    super(`redirect:${to}`);
  }
}

vi.mock('@/lib/auth', () => ({ auth: () => session() }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new RedirectSignal(to);
  },
}));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'sourcelibrary.org', 'x-forwarded-proto': 'https', 'user-agent': 'test' }),
  cookies: async () => ({ get: (name: string) => (cookieJar.has(name) ? { value: cookieJar.get(name)! } : undefined) }),
}));
// The page only decides which of these to render; their own tests cover them.
vi.mock('@/components/auth/SignInForm', () => ({ default: () => null }));
vi.mock('@/components/auth/SignInProblemReport', () => ({ default: () => null }));
vi.mock('@/app/auth/error/AuthErrorCapture', () => ({ default: () => null }));

async function visit(error?: string | string[]): Promise<{ redirectedTo: string | null }> {
  const { default: AuthErrorPage } = await import('@/app/auth/error/page');
  try {
    await AuthErrorPage({ searchParams: Promise.resolve(error === undefined ? {} : { error }) });
    return { redirectedTo: null };
  } catch (e) {
    if (e instanceof RedirectSignal) return { redirectedTo: e.to };
    throw e;
  }
}

describe('/auth/error with a live session', () => {
  beforeEach(() => {
    session.mockReset();
    cookieJar.clear();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('sends a signed-in reader on to where the sign-in was going', async () => {
    session.mockResolvedValue({ user: { id: 'u1' } });
    cookieJar.set('__Secure-authjs.callback-url', 'https://sourcelibrary.org/book/abc?page=4');
    for (const code of ['Configuration', 'Verification', 'OAuthCallback', 'Callback', undefined, ['Configuration', 'Verification']]) {
      expect((await visit(code)).redirectedTo, String(code)).toBe('https://sourcelibrary.org/book/abc?page=4');
    }
  });

  it('sends them to the homepage when no return address is known', async () => {
    session.mockResolvedValue({ user: { id: 'u1' } });
    expect((await visit('Configuration')).redirectedTo).toBe('https://sourcelibrary.org');
  });

  it('shows a signed-out reader the page', async () => {
    session.mockResolvedValue(null);
    for (const code of ['Configuration', 'Verification', undefined]) {
      expect((await visit(code)).redirectedTo, String(code)).toBeNull();
    }
  });

  it('never hides a decision from a signed-in reader', async () => {
    session.mockResolvedValue({ user: { id: 'u1' } });
    for (const code of ['AccessDenied', 'InboxAlreadyUsed', 'TooManyAccounts', 'SomethingNew']) {
      expect((await visit(code)).redirectedTo, code).toBeNull();
    }
    expect(session).not.toHaveBeenCalled();
  });

  it('shows the page when the session check itself fails', async () => {
    session.mockRejectedValue(new Error('database unreachable'));
    expect((await visit('Configuration')).redirectedTo).toBeNull();
  });
});
