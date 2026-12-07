'use client';

import { useEffect, useState } from 'react';
import BannerFunnel from './BannerFunnel';

/**
 * The pledges list: who promised what, newest first, with a link that opens a reply to
 * them. Reads GET /api/pledge, which answers a superadmin only. It is a list and nothing
 * more: following up is a letter Derek writes himself.
 */

interface PledgeRow {
  _id: string;
  amount: number;
  currency: string;
  frequency: 'once' | 'monthly';
  purpose: string;
  /** Their own words when the purpose is "other"; absent on rows from before the field existed. */
  purpose_other?: string | null;
  name: string;
  email: string;
  note: string | null;
  list_name: boolean;
  variant: string | null;
  country: string | null;
  created_at: string;
}

function sum(p: PledgeRow) {
  return `${p.amount.toLocaleString('en-US')} ${p.currency}${p.frequency === 'monthly' ? ' a month' : ''}`;
}

export default function AdminPledgesPage() {
  const [rows, setRows] = useState<PledgeRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/pledge')
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? 'Sign in as a superadmin to see pledges.' : `HTTP ${res.status}`);
        const data = await res.json();
        setRows(data.pledges);
      })
      .catch((e) => setError(e.message));
  }, []);

  return (
    <main className="max-w-4xl mx-auto px-6 py-10">
      <h1 className="text-2xl font-serif text-stone-900 mb-1">Pledges</h1>
      <p className="text-sm text-stone-600 mb-6">
        Promises made on /pledge. No payment was taken; each person is waiting for a letter.
      </p>
      {!error && <BannerFunnel />}
      {error && <p className="text-red-700">{error}</p>}
      {!error && rows === null && <p className="text-stone-500">Loading…</p>}
      {rows && rows.length === 0 && <p className="text-stone-500">No pledges yet.</p>}
      {rows && rows.length > 0 && (
        <ul className="space-y-4">
          {rows.map((p) => (
            <li key={p._id} className="border border-stone-200 bg-white rounded-lg p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-serif text-xl text-stone-900">{sum(p)}</p>
                <p className="text-xs text-stone-500">
                  {new Date(p.created_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                  {p.country ? ` · ${p.country}` : ''}
                </p>
              </div>
              <p className="text-stone-800 mt-1">
                {p.name} ·{' '}
                <a
                  href={`mailto:${p.email}?subject=${encodeURIComponent('Your pledge to Source Library')}`}
                  className="text-accent-rust underline underline-offset-2"
                >
                  {p.email}
                </a>
              </p>
              <p className="text-sm text-stone-600 mt-1">
                Toward: {p.purpose}
                {p.purpose_other ? ` (“${p.purpose_other}”)` : ''}
                {p.variant ? ` · banner message: ${p.variant}` : ''}
                {' · '}
                {p.list_name ? 'may be named among patrons' : 'do not publish the name'}
              </p>
              {p.note && <p className="text-stone-700 mt-2 whitespace-pre-wrap border-l-2 border-stone-300 pl-3">{p.note}</p>}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
