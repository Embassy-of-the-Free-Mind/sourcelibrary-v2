'use client';

import { useState } from 'react';
import Link from 'next/link';

type State = 'ask' | 'working' | 'done' | 'error';

export default function UnsubscribeClient({ u, t }: { u: string; t: string }) {
  const [state, setState] = useState<State>('ask');
  const [message, setMessage] = useState('');

  const confirm = async () => {
    setState('working');
    try {
      const res = await fetch(`/api/email/unsubscribe?u=${encodeURIComponent(u)}&t=${encodeURIComponent(t)}`, { method: 'POST' });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setMessage(data?.error || 'Something went wrong.');
        setState('error');
        return;
      }
      setState('done');
    } catch {
      setMessage('Something went wrong. Check your connection and try again.');
      setState('error');
    }
  };

  if (state === 'done') {
    return (
      <div className="text-sm space-y-3" style={{ color: 'var(--text-secondary)' }}>
        <p>Done. We will not send you newsletters or reading reminders.</p>
        <p>
          Sign-in links still arrive when you ask for one. You can turn emails back on from your{' '}
          <Link href="/account#email" className="underline underline-offset-4">account page</Link>.
        </p>
      </div>
    );
  }

  return (
    <div className="text-sm space-y-4" style={{ color: 'var(--text-secondary)' }}>
      <p>Stop newsletters and reading reminders to this address?</p>
      <button
        onClick={confirm}
        disabled={state === 'working'}
        className="px-5 py-2 text-sm font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
        style={{ background: 'var(--text-primary)', color: 'white' }}
      >
        {state === 'working' ? 'Saving…' : 'Yes, stop them'}
      </button>
      {state === 'error' && <p role="alert" style={{ color: 'var(--accent-rust)' }}>{message}</p>}
    </div>
  );
}
