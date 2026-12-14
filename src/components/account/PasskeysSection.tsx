'use client';

/**
 * The "Passkeys" block on /account (#1763): add one, see the ones this account
 * has (label, added, last used), remove one with a confirm.
 *
 * Rendered only when the page says the flag allows this account (AccountClient
 * loads it with React.lazy), so with PASSKEY_MODE off neither this file nor
 * @simplewebauthn/browser reaches the reader.
 *
 * Adding needs a sign-in under ten minutes old (the server answers 403
 * `reauth` otherwise); the reader is then offered a fresh sign-in that comes
 * back here. Removing the last passkey is allowed: email and Google remain.
 *
 * English only, as the rest of /account is. Same type, colours and borders as
 * the Email block above it; no new design primitive.
 */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { startRegistration } from '@simplewebauthn/browser';
import { passkeyHostAllowed, passkeyUsableInThisBrowser } from '@/lib/passkey-support';

interface PasskeySummary {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  synced: boolean;
}

function day(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return iso.slice(0, 10);
  }
}

export default function PasskeysSection() {
  const [items, setItems] = useState<PasskeySummary[] | null>(null);
  const [canAdd, setCanAdd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [onMainSite, setOnMainSite] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/passkeys', { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      setItems(Array.isArray(data.passkeys) ? data.passkeys : []);
    } catch {
      setItems([]);
      setMessage('Your passkeys could not be loaded. Try again later.');
    }
  }, []);

  useEffect(() => {
    // window exists only after mount; deciding in render would mismatch hydration.
    if (!passkeyHostAllowed(window.location.hostname)) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOnMainSite(true);
    setCanAdd(passkeyUsableInThisBrowser());
    load();
  }, [load]);

  const add = async () => {
    setBusy(true);
    setMessage(null);
    setNeedsReauth(false);
    try {
      const opt = await fetch('/api/passkeys/register/options', { method: 'POST', credentials: 'same-origin' });
      if (opt.status === 403) {
        setNeedsReauth(true);
        return;
      }
      if (opt.status === 409) {
        setMessage('This account already has the most passkeys it can hold (10). Remove one first.');
        return;
      }
      if (!opt.ok) throw new Error('options');
      const { options } = await opt.json();
      let response;
      try {
        response = await startRegistration({ optionsJSON: options });
      } catch {
        // Cancelled, or this device already holds a passkey for the account.
        setMessage('No passkey was added. If this device already has one for your account, it is in the list below.');
        return;
      }
      const verify = await fetch('/api/passkeys/register/verify', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ response }),
      });
      if (verify.status === 403) {
        setNeedsReauth(true);
        return;
      }
      if (!verify.ok) throw new Error('verify');
      setMessage('Passkey added. Next time, choose "Sign in with a passkey".');
      await load();
    } catch {
      setMessage('No passkey was added. Try again, or sign in with email as before.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' });
      if (!res.ok) throw new Error('remove');
      setMessage('Passkey removed. You can still sign in with email or Google.');
      await load();
    } catch {
      setMessage('That passkey could not be removed. Try again later.');
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  };

  // Partner subdomains: not offered in this round (#1763), and the routes answer 404 there.
  if (!onMainSite) return null;

  return (
    <div id="passkeys" className="scroll-mt-24 mt-8 pt-5" style={{ borderTop: '1px solid var(--border-light)' }}>
      <h3 className="text-sm font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>
        Passkeys
      </h3>
      <p className="text-xs mb-3" style={{ color: 'var(--text-muted)' }}>
        Sign in with your fingerprint, face or device PIN instead of waiting for an email. Email and Google keep working.
      </p>

      {items === null ? (
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Loading…</p>
      ) : items.length > 0 ? (
        <ul className="mb-3" style={{ borderTop: '1px solid var(--border-light)' }}>
          {items.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 py-2" style={{ borderBottom: '1px solid var(--border-light)' }}>
              <span className="min-w-0">
                <span className="block text-sm truncate" style={{ color: 'var(--text-primary)' }}>{p.label}</span>
                <span className="block text-xs" style={{ color: 'var(--text-muted)' }}>
                  Added {day(p.createdAt)} · {p.lastUsedAt ? `last used ${day(p.lastUsedAt)}` : 'not used yet'}
                </span>
              </span>
              {confirming === p.id ? (
                <span className="flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => remove(p.id)}
                    disabled={busy}
                    className="text-sm underline underline-offset-4 hover:opacity-70 transition-opacity disabled:opacity-50"
                    style={{ color: 'var(--accent-rust)' }}
                  >
                    Remove
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirming(null)}
                    disabled={busy}
                    className="text-sm hover:opacity-70 transition-opacity disabled:opacity-50"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Keep
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirming(p.id)}
                  disabled={busy}
                  className="text-sm shrink-0 underline underline-offset-4 hover:opacity-70 transition-opacity disabled:opacity-50"
                  style={{ color: 'var(--text-muted)' }}
                  aria-label={`Remove passkey ${p.label}`}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {canAdd && (
        <button
          type="button"
          onClick={add}
          disabled={busy}
          className="px-4 py-1.5 text-sm font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
          style={{ background: 'var(--text-primary)', color: 'white' }}
        >
          {busy ? 'Working…' : 'Add a passkey'}
        </button>
      )}

      <div role="status" aria-live="polite">
        {needsReauth && (
          <p className="text-xs mt-2" style={{ color: 'var(--text-muted)' }}>
            To keep your account safe, a passkey can be added only within ten minutes of signing in.{' '}
            <Link href="/auth/signin?callbackUrl=%2Faccount%23passkeys" className="underline underline-offset-4" style={{ color: 'var(--accent-rust)' }}>
              Sign in again
            </Link>
            , then add it.
          </p>
        )}
        {message && (
          <p className="text-xs mt-2" style={{ color: 'var(--text-muted)' }}>{message}</p>
        )}
      </div>
    </div>
  );
}
