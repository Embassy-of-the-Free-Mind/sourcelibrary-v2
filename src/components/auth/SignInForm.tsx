'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { signIn } from 'next-auth/react';
import Link from 'next/link';
import { BookLoader } from '@/components/ui/BookLoader';
import { isInAppBrowser, preferredBrowser, inAppBrowserName } from '@/lib/in-app-browser';
import { trackEvent } from '@/lib/track-event';
import { TurnstileWidget, turnstileConfigured } from '@/components/auth/TurnstileWidget';
import { suggestEmailFix } from '@/lib/email-typo';
import { withEnglishFallback, type Locale } from '@/lib/locale-path';
import { isGoogleMailAddress, LAST_LINK_STORAGE_KEY } from '@/lib/magic-link-recovery';
import { useResendLink } from '@/components/auth/useResendLink';
import { refusalOf } from '@/lib/signin-refusal';
import SignInProblemReport from '@/components/auth/SignInProblemReport';
import SignInCodeEntry, {
  clearPendingCode,
  readPendingCode,
  restartPendingCode,
  type SignInCodeStrings,
} from '@/components/auth/SignInCodeEntry';
import { passkeyButtonWanted, passkeyUsableInThisBrowser } from '@/lib/passkey-support';

// Passkey sign-in (#1763). Loaded only when the page says the flag allows it AND
// this browser can do it; with PASSKEY_MODE off the chunk is never requested.
const PasskeySignIn = lazy(() => import('@/components/auth/PasskeySignIn'));

// Page-specific copy. Funnel pages (sign-in, support) get native Spanish so the
// acquisition front door reads in the visitor's language — Instagram/webview
// users have no browser-translate button (#2763). Deep pages stay English +
// browser translate (the thin-i18n bargain).
interface SignInStrings {
  checkEmail: string;
  sentLinkTo: (email: string) => string;
  clickLink: string;
  useDifferentEmail: string;
  notThere: string;
  sendAgain: string;
  sendAgainIn: (seconds: number) => string;
  sentAgain: string;
  gmailQuicker: string;
  expiredTitle: string;
  expiredBody: string;
  interruptedTitle: string;
  interruptedBody: string;
  signIn: string;
  subtitle: string;
  inAppWarn: (app: string | null, browser: string) => string;
  errAlreadyLinked: string;
  errEmailSignin: string;
  errGeneric: string;
  errSendLink: string;
  errRateLimited: string;
  errDisposable: string;
  errInboxUsed: string;
  errTooManyAccounts: string;
  didYouMean: (suggestion: string) => string;
  errVerify: string;
  errGoogle: string;
  errGoogleNotFinished: string;
  emailLabel: string;
  sendingLink: string;
  continueEmail: string;
  or: string;
  redirectingGoogle: string;
  continueGoogle: string;
  googleOftenBlocked: string;
  agreePrefix: string;
  terms: string;
  and: string;
  privacy: string;
  /** The six-digit code field on the Check-your-email card (#1757). */
  code: SignInCodeStrings;
}

// No `/la` twin for this surface (#6254): Latin reads the English copy, which is
// never rendered under a Latin URL. See `withEnglishFallback`.
const STRINGS: Record<Locale, SignInStrings> = withEnglishFallback({
  en: {
    checkEmail: 'Check your email',
    sentLinkTo: () => 'We sent a sign-in link to',
    clickLink: 'Click the link to access the library.',
    useDifferentEmail: 'Use a different email',
    notThere: 'Not there? Look in your spam folder, or send it again.',
    sendAgain: 'Send the link again',
    sendAgainIn: (seconds) => `Send the link again (${seconds}s)`,
    sentAgain: 'Sent again. Use the newest email.',
    gmailQuicker: 'You use Gmail, so signing in with Google is quicker: one tap, no email to wait for.',
    expiredTitle: 'This sign-in link no longer works',
    expiredBody: 'A sign-in link works once and for 24 hours, so enter your email for a new one.',
    interruptedTitle: 'Sign-in did not finish',
    interruptedBody: 'It was interrupted before it completed. Try again below, with Google or with your email.',
    signIn: 'Sign In',
    subtitle: 'Access the full collection of rare texts in alchemy, Hermetica, and natural philosophy.',
    inAppWarn: (app, browser) =>
      `You're in ${app ? `${app}'s` : 'an'} in-app browser, where Google sign-in is usually blocked. Use email below: we'll send a link that opens in your normal browser and signs you in. (Or tap the … menu and choose "Open in ${browser}".)`,
    errAlreadyLinked: 'This email is already associated with another account.',
    errEmailSignin: 'Could not send sign-in email. Please try again.',
    errGeneric: 'An error occurred during sign in. Please try again.',
    errSendLink: 'Could not send sign-in link. Please try again.',
    errRateLimited: 'Too many sign-in requests from your network in the last hour. Wait a little and try again. This limit is shared by everyone on the same connection.',
    errDisposable: 'That looks like a temporary email address. Please use a permanent one, or sign in with Google.',
    errInboxUsed: 'You already have an account for this inbox under another spelling of the address (for example without the “+” part, or without dots in a Gmail address). Please sign in with that address.',
    errTooManyAccounts: 'Too many new accounts were created from your network today. If you already have an account, sign in with it; otherwise try again tomorrow.',
    didYouMean: (suggestion) => `Did you mean ${suggestion}?`,
    errVerify: 'Please complete the verification below.',
    errGoogle: 'Could not connect to Google. Please try again.',
    errGoogleNotFinished: 'Google sign-in was not completed. Try again, or use your email instead.',
    emailLabel: 'Email address',
    sendingLink: 'Sending link...',
    continueEmail: 'Continue with Email',
    or: 'or',
    redirectingGoogle: 'Redirecting to Google...',
    continueGoogle: 'Continue with Google',
    googleOftenBlocked: 'Often blocked in in-app browsers; email is more reliable here.',
    agreePrefix: 'By signing in, you agree to our',
    terms: 'terms of service',
    and: 'and',
    privacy: 'privacy policy',
    code: {
      intro: 'Or type the 6-digit code from the email here:',
      submit: 'Sign in',
      checking: 'Checking…',
      signingIn: 'Signing you in…',
      failed: 'That code did not work. Check it, or ask for a new email.',
      dead: 'That code no longer works. Ask for a new email.',
      limited: 'Too many tries. Wait a little, or use the button in the email.',
      error: 'Something went wrong. Try again, or use the button in the email.',
    },
  },
  es: {
    checkEmail: 'Revisa tu correo',
    sentLinkTo: () => 'Enviamos un enlace de acceso a',
    clickLink: 'Haz clic en el enlace para acceder a la biblioteca.',
    useDifferentEmail: 'Usar otro correo',
    notThere: '¿No está? Mira en la carpeta de spam, o envíalo de nuevo.',
    sendAgain: 'Enviar el enlace de nuevo',
    sendAgainIn: (seconds) => `Enviar el enlace de nuevo (${seconds} s)`,
    sentAgain: 'Enviado de nuevo. Usa el correo más reciente.',
    gmailQuicker: 'Usas Gmail, así que entrar con Google es más rápido: un toque, sin esperar ningún correo.',
    expiredTitle: 'Este enlace de acceso ya no funciona',
    expiredBody: 'Un enlace de acceso funciona una sola vez y durante 24 horas, así que escribe tu correo para recibir uno nuevo.',
    interruptedTitle: 'El inicio de sesión no terminó',
    interruptedBody: 'Se interrumpió antes de completarse. Inténtalo de nuevo abajo, con Google o con tu correo.',
    signIn: 'Iniciar sesión',
    subtitle: 'Accede a la colección completa de textos raros de alquimia, hermética y filosofía natural.',
    inAppWarn: (app, browser) =>
      `Estás en el navegador interno de ${app ?? 'una app'}, donde el acceso con Google suele estar bloqueado. Usa el correo abajo: te enviaremos un enlace que se abre en tu navegador normal y te identifica. (O toca el menú … y elige "Abrir en ${browser}".)`,
    errAlreadyLinked: 'Este correo ya está asociado a otra cuenta.',
    errEmailSignin: 'No se pudo enviar el correo de acceso. Inténtalo de nuevo.',
    errGeneric: 'Ocurrió un error al iniciar sesión. Inténtalo de nuevo.',
    errSendLink: 'No se pudo enviar el enlace de acceso. Inténtalo de nuevo.',
    errRateLimited: 'Demasiadas solicitudes de acceso desde tu red en la última hora. Espera un poco e inténtalo de nuevo. Este límite se comparte con todos los que usan la misma conexión.',
    errDisposable: 'Parece una dirección de correo temporal. Usa una permanente o inicia sesión con Google.',
    errInboxUsed: 'Ya tienes una cuenta para este buzón con otra forma de escribir la dirección (por ejemplo sin la parte “+”, o sin puntos en una dirección de Gmail). Inicia sesión con esa dirección.',
    errTooManyAccounts: 'Hoy se crearon demasiadas cuentas nuevas desde tu red. Si ya tienes una cuenta, inicia sesión con ella; si no, inténtalo de nuevo mañana.',
    didYouMean: (suggestion) => `¿Quisiste decir ${suggestion}?`,
    errVerify: 'Por favor completa la verificación abajo.',
    errGoogle: 'No se pudo conectar con Google. Inténtalo de nuevo.',
    errGoogleNotFinished: 'El acceso con Google no se completó. Inténtalo de nuevo, o usa tu correo.',
    emailLabel: 'Correo electrónico',
    sendingLink: 'Enviando enlace...',
    continueEmail: 'Continuar con correo',
    or: 'o',
    redirectingGoogle: 'Redirigiendo a Google...',
    continueGoogle: 'Continuar con Google',
    googleOftenBlocked: 'A menudo bloqueado en navegadores internos; el correo es más fiable aquí.',
    agreePrefix: 'Al iniciar sesión, aceptas nuestros',
    terms: 'términos de servicio',
    and: 'y',
    privacy: 'política de privacidad',
    code: {
      intro: 'O escribe aquí el código de 6 cifras del correo:',
      submit: 'Entrar',
      checking: 'Comprobando…',
      signingIn: 'Entrando…',
      failed: 'Ese código no funcionó. Revísalo o pide un correo nuevo.',
      dead: 'Ese código ya no funciona. Pide un correo nuevo.',
      limited: 'Demasiados intentos. Espera un poco o usa el botón del correo.',
      error: 'Algo salió mal. Inténtalo de nuevo o usa el botón del correo.',
    },
  },
});

interface SignInFormProps {
  locale?: Locale;
  /**
   * 'expiredLink': rendered by /auth/error?error=Verification and the failure
   * state of /auth/confirm (#77). Swaps the heading for one sentence on why the
   * link stopped working, and ignores the page's own `?error=` param (the
   * heading already says it).
   *
   * 'interrupted': rendered by /auth/error for a sign-in that failed on the way
   * back (`Configuration` and the other handshake codes, or no code at all;
   * #1722). Same idea: the form itself under one sentence, so a second try is
   * one step away instead of a page that links to a page.
   */
  variant?: 'default' | 'expiredLink' | 'interrupted';
  /** Prefill for the email input, when the page knows the address. */
  defaultEmail?: string | null;
  /** Return path when the URL has no `?callbackUrl=` (the old link's, if known). */
  defaultCallbackUrl?: string | null;
  /**
   * PASSKEY_MODE as the page read it (#1763); absent when off. `allowlist` shows
   * the button only with `?passkey=1` (the server still checks the address).
   */
  passkey?: 'allowlist' | 'on';
}

/**
 * The Google sign-in button. Shared by the form and the Check-your-email card,
 * which offers it to gmail.com / googlemail.com addresses (#77).
 */
function GoogleSignInButton({
  s,
  callbackUrl,
  source,
  dimmed,
  onError,
}: {
  s: SignInStrings;
  callbackUrl: string;
  source: string;
  dimmed: boolean;
  onError: (message: string) => void;
}) {
  const [googleLoading, setGoogleLoading] = useState(false);
  return (
    <button
      onClick={async () => {
        setGoogleLoading(true);
        onError('');
        trackEvent('signup_start', { source, method: 'google' });
        try {
          await signIn('google', { callbackUrl });
        } catch {
          onError(s.errGoogle);
          setGoogleLoading(false);
        }
      }}
      disabled={googleLoading}
      className="w-full flex items-center justify-center gap-3 px-4 py-3 rounded-lg font-medium transition-all hover:opacity-90 disabled:opacity-50"
      style={{ background: 'var(--bg-warm)', color: 'var(--text-primary)', border: '1px solid var(--border-medium)', opacity: dimmed ? 0.6 : 1 }}
    >
      {googleLoading ? (
        <>
          <svg className="w-5 h-5 animate-spin" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" opacity="0.25" />
            <path d="M12 2a10 10 0 019.95 9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
          {s.redirectingGoogle}
        </>
      ) : (
        <>
          <svg className="w-5 h-5" viewBox="0 0 24 24">
            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
            <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
          </svg>
          {s.continueGoogle}
        </>
      )}
    </button>
  );
}

function SignInContent({ locale, variant = 'default', defaultEmail, defaultCallbackUrl, passkey }: Required<Pick<SignInFormProps, 'locale'>> & Omit<SignInFormProps, 'locale'>) {
  const s = STRINGS[locale];
  const expiredLink = variant === 'expiredLink';
  const interrupted = variant === 'interrupted';
  const searchParams = useSearchParams();
  // Return path of the link this tab last opened (expired-link pages only; see below).
  const [storedCallbackUrl, setStoredCallbackUrl] = useState<string | null>(null);
  const callbackUrl = searchParams.get('callbackUrl') || defaultCallbackUrl || storedCallbackUrl || '/';
  // On the two recovery variants the heading already says what happened, so
  // the page's own `?error=` does not also print the generic error box.
  const pageError = searchParams.get('error');
  const error = expiredLink || interrupted ? null : pageError;
  // 'limit' when arriving from an anon-gate wall (search/librarian/voice tag
  // their sign-in links with reason=limit); 'expired_link' from the
  // expired-link pages; 'interrupted' from a failed handshake; 'direct'
  // otherwise (nav, etc.).
  const reason = expiredLink
    ? 'expired_link'
    : interrupted
      ? 'interrupted'
      : searchParams.get('reason') === 'limit' ? 'limit' : 'direct';
  const [email, setEmail] = useState(defaultEmail ?? '');
  const [emailSent, setEmailSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [emailError, setEmailError] = useState('');
  // Non-blocking domain-typo hint. A mistyped domain mints a token, bounces at
  // Resend, and the person never learns why nothing arrived — see src/lib/email-typo.ts.
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  // A Turnstile token is single-use: every send spends it, so the card's widget
  // is remounted (new key) for the next one.
  const [turnstileKey, setTurnstileKey] = useState(0);
  const resendLink = useResendLink({ source: 'check_email_card' });
  // A new email replaces the code, so the code field starts over (new key).
  const [codeKey, setCodeKey] = useState(0);

  // The reader went to their mail app for the code and the page reloaded (in-app
  // browsers do this): bring the Check-your-email card back for the same address.
  // Something is stored only after the server said this address has a code, so
  // with SIGNIN_CODE_MODE off this never fires (#1757).
  useEffect(() => {
    if (expiredLink || searchParams.get('error')) return;
    const pending = readPendingCode();
    if (!pending) return;
    // localStorage exists only after mount; reading it in render would mismatch hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setEmail(pending.email);
    setEmailSent(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // On the expired-link pages the address is often unknown to the server
  // (Auth.js redirects to /auth/error without it). /auth/confirm stores the
  // address and return path of the link this tab opened; use them as a prefill.
  useEffect(() => {
    if (!expiredLink || defaultEmail) return;
    try {
      const raw = sessionStorage.getItem(LAST_LINK_STORAGE_KEY);
      if (!raw) return;
      const last = JSON.parse(raw) as { email?: unknown; callbackUrl?: unknown };
      // sessionStorage exists only after mount; reading it in render would mismatch hydration.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (typeof last.email === 'string') setEmail((current) => current || (last.email as string));
      if (typeof last.callbackUrl === 'string') setStoredCallbackUrl(last.callbackUrl);
    } catch {
      /* storage unavailable or malformed: no prefill */
    }
  }, [expiredLink, defaultEmail]);

  const [inApp, setInApp] = useState(false);
  const [browser, setBrowser] = useState<'Safari' | 'Chrome'>('Chrome');
  const [appName, setAppName] = useState<string | null>(null);
  const loggedView = useRef(false);
  useEffect(() => {
    const ua = navigator.userAgent;
    const webview = isInAppBrowser(ua);
    setInApp(webview);
    setBrowser(preferredBrowser(ua));
    setAppName(inAppBrowserName(ua));

    if (loggedView.current) return;
    loggedView.current = true;
    trackEvent('signin_view', {
      reason,
      source: callbackUrl,
      channel: webview ? `in-app:${inAppBrowserName(ua) ?? 'unknown'}` : 'browser',
      locale,
    });
  }, [reason, callbackUrl, locale]);

  // Passkey button (#1763): decided after mount, since only the browser knows
  // whether it can do WebAuthn and whether it is an in-app browser.
  const [showPasskey, setShowPasskey] = useState(false);
  useEffect(() => {
    if (!passkeyButtonWanted(passkey, variant, searchParams.get('passkey'))) return;
    // window exists only after mount; deciding in render would mismatch hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (passkeyUsableInThisBrowser()) setShowPasskey(true);
  }, [passkey, variant, searchParams]);

  const handleEmailSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) return;
    if (turnstileConfigured && !turnstileToken) {
      setEmailError(s.errVerify);
      return;
    }
    setLoading(true);
    setEmailError('');
    trackEvent('signup_start', { source: 'signin_page', method: 'email' });
    try {
      const result = await signIn('nodemailer', {
        email,
        callbackUrl,
        redirect: false,
        'cf-turnstile-response': turnstileToken ?? '',
      });
      if (result?.error) {
        // Our own magic-link guard names its reason as an error code
        // (src/lib/signin-refusal.ts). Saying so beats a generic failure the
        // user can only respond to by retrying into the same wall.
        const refusal = refusalOf(result);
        setEmailError(
          refusal === 'RateLimited' ? s.errRateLimited
            : refusal === 'DisposableEmail' ? s.errDisposable
              : refusal === 'VerificationFailed' ? s.errVerify
                : refusal === 'InboxAlreadyUsed' ? s.errInboxUsed
                  : refusal === 'TooManyAccounts' ? s.errTooManyAccounts
                    : s.errSendLink,
        );
      } else {
        setEmailSent(true);
        restartPendingCode(email);
        setCodeKey((k) => k + 1);
        resendLink.startCooldown();
      }
    } catch {
      setEmailError(s.errSendLink);
    } finally {
      setLoading(false);
      setTurnstileToken(null);
      setTurnstileKey((k) => k + 1);
    }
  };

  const handleResend = async () => {
    if (await resendLink.resend(email, callbackUrl, turnstileToken)) {
      restartPendingCode(email);
      setCodeKey((k) => k + 1);
    }
    setTurnstileToken(null);
    setTurnstileKey((k) => k + 1);
  };

  if (emailSent) {
    return (
      <div className="min-h-screen relative flex items-center justify-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/auth-bg.jpg" alt="" className="absolute inset-0 w-full h-full object-cover" />
        <div className="absolute inset-0 bg-black/50" />
        <div className="relative z-10 w-full max-w-md p-8 rounded-2xl text-center bg-white/95 backdrop-blur-sm border border-white/20 mx-4">
          <svg className="w-12 h-12 mx-auto mb-4" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <circle cx="12" cy="12" r="10" stroke="var(--text-primary)" strokeWidth="1" />
            <circle cx="12" cy="12" r="7" stroke="var(--text-primary)" strokeWidth="1" />
            <circle cx="12" cy="12" r="4" stroke="var(--text-primary)" strokeWidth="1" />
          </svg>
          <h1 className="text-2xl font-medium mb-2" style={{ color: 'var(--text-primary)' }}>{s.checkEmail}</h1>
          <p className="text-base mb-4" style={{ color: 'var(--text-muted)' }}>
            {s.sentLinkTo(email)} <strong>{email}</strong>. {s.clickLink}
          </p>
          {/* Renders only when the server says this address has a code (#1757). */}
          <SignInCodeEntry key={`code-${codeKey}`} email={email} s={s.code} source="check_email_card" />
          <p className="text-sm mb-3" style={{ color: 'var(--text-muted)' }}>
            {s.notThere}
          </p>
          {/* Renders only when NEXT_PUBLIC_TURNSTILE_SITE_KEY is set. */}
          <TurnstileWidget key={`turnstile-${turnstileKey}`} onVerify={setTurnstileToken} />
          <button
            type="button"
            onClick={handleResend}
            disabled={
              resendLink.sending || resendLink.cooldown > 0 || (turnstileConfigured && !turnstileToken)
            }
            className="w-full px-4 py-3 rounded-lg text-base font-medium transition-all hover:opacity-90 disabled:opacity-50"
            style={{ background: 'var(--bg-warm)', color: 'var(--text-primary)', border: '1px solid var(--border-medium)' }}
          >
            {resendLink.sending
              ? s.sendingLink
              : resendLink.cooldown > 0
                ? s.sendAgainIn(resendLink.cooldown)
                : s.sendAgain}
          </button>
          <div role="status" aria-live="polite">
            {resendLink.status === 'sent' && (
              <p className="mt-2 text-sm" style={{ color: 'var(--text-muted)' }}>{s.sentAgain}</p>
            )}
            {(resendLink.status === 'rateLimited' || resendLink.status === 'error') && (
              <p className="mt-3 p-3 rounded-lg text-sm" style={{ background: '#fef2f2', color: '#991b1b' }}>
                {resendLink.status === 'rateLimited' ? s.errRateLimited : s.errSendLink}
              </p>
            )}
            {emailError && (
              <p className="mt-3 p-3 rounded-lg text-sm" style={{ background: '#fef2f2', color: '#991b1b' }}>
                {emailError}
              </p>
            )}
          </div>

          {/* Two in three addresses that never click their link are gmail.com
              (#77): for them Google is one tap and needs no email at all. */}
          {isGoogleMailAddress(email) && (
            <>
              <div className="flex items-center gap-3 my-5">
                <div className="flex-1 h-px" style={{ background: 'var(--border-light)' }} />
                <span className="text-xs" style={{ color: 'var(--text-faint)' }}>{s.or}</span>
                <div className="flex-1 h-px" style={{ background: 'var(--border-light)' }} />
              </div>
              <p className="text-sm mb-3" style={{ color: 'var(--text-muted)' }}>{s.gmailQuicker}</p>
              <GoogleSignInButton
                s={s}
                callbackUrl={callbackUrl}
                source="check_email_card"
                dimmed={inApp}
                onError={setEmailError}
              />
              {inApp && (
                <p className="mt-2 text-xs" style={{ color: 'var(--text-faint)' }}>{s.googleOftenBlocked}</p>
              )}
            </>
          )}

          <button
            onClick={() => {
              clearPendingCode();
              setEmailSent(false);
              setEmailError('');
            }}
            className="mt-6 text-sm underline"
            style={{ color: 'var(--text-muted)' }}
          >
            {s.useDifferentEmail}
          </button>
          {/* The link never came, or did not work: the reader can say so (#1722). */}
          <SignInProblemReport context="link-not-arrived" locale={locale} defaultEmail={email} />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen relative flex items-center justify-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/auth-bg.jpg"
        alt=""
        className="absolute inset-0 w-full h-full object-cover"
      />
      <div className="absolute inset-0 bg-black/50" />

      <div className="relative z-10 w-full max-w-md p-8 rounded-2xl bg-white/95 backdrop-blur-sm border border-white/20 mx-4">
        <div className="text-center mb-8">
          <Link href={locale === 'es' ? '/es' : '/'} className="inline-flex items-center gap-3 mb-4" aria-label="Source Library home">
            <svg className="w-10 h-10" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
              <circle cx="12" cy="12" r="10" stroke="var(--text-primary)" strokeWidth="1" />
              <circle cx="12" cy="12" r="7" stroke="var(--text-primary)" strokeWidth="1" />
              <circle cx="12" cy="12" r="4" stroke="var(--text-primary)" strokeWidth="1" />
            </svg>
            <span className="font-logo text-xl uppercase tracking-wider" style={{ color: 'var(--text-primary)' }}>
              <span className="font-semibold">Source</span>
              <span className="font-light">Library</span>
            </span>
          </Link>
          <h1 className="text-2xl font-serif mb-2" style={{ color: 'var(--text-primary)' }}>
            {expiredLink ? s.expiredTitle : interrupted ? s.interruptedTitle : s.signIn}
          </h1>
          <p className="text-sm leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            {expiredLink ? s.expiredBody : interrupted ? s.interruptedBody : s.subtitle}
          </p>
        </div>

        {inApp && (
          <div className="mb-6 p-3 rounded-lg text-sm" style={{ background: '#fffbeb', color: '#92400e', border: '1px solid #fde68a' }}>
            {s.inAppWarn(appName, browser)}
          </div>
        )}

        {(error || emailError) && (
          <div className="mb-6 p-3 rounded-lg text-sm" style={{ background: '#fef2f2', color: '#991b1b' }}>
            {emailError
              ? emailError
              : error === 'OAuthAccountNotLinked'
                ? s.errAlreadyLinked
                : error === 'EmailSignin'
                  ? s.errEmailSignin
                  : error === 'OAuthCallbackError'
                    ? s.errGoogleNotFinished
                    : s.errGeneric}
          </div>
        )}

        {/* Email sign-in */}
        <form onSubmit={handleEmailSignIn} className="mb-4">
          <label htmlFor="email" className="block text-sm font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
            {s.emailLabel}
          </label>
          <input
            id="email"
            type="email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (suggestion) setSuggestion(null);
            }}
            onBlur={(e) => setSuggestion(suggestEmailFix(e.target.value))}
            placeholder="you@example.com"
            required
            className="w-full px-4 py-3 rounded-lg text-base outline-none transition-all"
            style={{
              background: 'var(--bg-warm)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-medium)',
            }}
          />
          {/* A hint, never a block: plenty of valid addresses live on domains no
              list will contain, and this audience uses hotmail.es / yahoo.com.ar
              heavily. One tap accepts it; typing dismisses it. */}
          {suggestion && (
            <button
              type="button"
              onClick={() => {
                setEmail(suggestion);
                setSuggestion(null);
              }}
              className="mt-1.5 text-sm underline text-left"
              style={{ color: 'var(--accent-rust)' }}
            >
              {s.didYouMean(suggestion)}
            </button>
          )}
          {/* Renders only when NEXT_PUBLIC_TURNSTILE_SITE_KEY is set. */}
          <TurnstileWidget key={`turnstile-${turnstileKey}`} onVerify={setTurnstileToken} />
          <button
            type="submit"
            disabled={loading || !email || (turnstileConfigured && !turnstileToken)}
            className="w-full mt-3 px-4 py-3 rounded-lg text-base font-medium transition-all hover:brightness-110 disabled:opacity-50"
            style={{ background: 'var(--accent-rust)', color: '#ffffff' }}
          >
            {loading ? s.sendingLink : s.continueEmail}
          </button>
        </form>

        <div className="flex items-center gap-3 my-6">
          <div className="flex-1 h-px" style={{ background: 'var(--border-light)' }} />
          <span className="text-xs" style={{ color: 'var(--text-faint)' }}>{s.or}</span>
          <div className="flex-1 h-px" style={{ background: 'var(--border-light)' }} />
        </div>

        <div className="space-y-3">
          {showPasskey && (
            <Suspense fallback={null}>
              <PasskeySignIn locale={locale} callbackUrl={callbackUrl} />
            </Suspense>
          )}
          <GoogleSignInButton
            s={s}
            callbackUrl={callbackUrl}
            source="signin_page"
            dimmed={inApp}
            onError={setEmailError}
          />
          {inApp && (
            <p className="text-center text-xs" style={{ color: 'var(--text-faint)' }}>
              {s.googleOftenBlocked}
            </p>
          )}
        </div>

        <p className="mt-6 text-center text-xs" style={{ color: 'var(--text-faint)' }}>
          {s.agreePrefix}{' '}
          <Link href="/terms" className="underline hover:opacity-80">{s.terms}</Link>
          {' '}{s.and}{' '}
          <Link href="/privacy" className="underline hover:opacity-80">{s.privacy}</Link>.
        </p>
        <SignInProblemReport
          context={expiredLink ? 'Verification' : interrupted ? pageError || 'no-code' : error || 'signin-page'}
          locale={locale}
          defaultEmail={email}
        />
      </div>
    </div>
  );
}

export default function SignInForm({ locale = 'en', ...rest }: SignInFormProps) {
  return (
    <Suspense fallback={
      <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--bg-cream)' }}>
        <BookLoader size="xs" />
      </div>
    }>
      <SignInContent locale={locale} {...rest} />
    </Suspense>
  );
}
