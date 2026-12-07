'use client';

import { useEffect, useState } from 'react';
import type { GivingFunnel, FunnelStep, HeldReason } from '@/lib/giving-funnel';

/**
 * The year-end banner's numbers, above the pledges list. Reads GET /api/pledge/funnel.
 * Every figure is a count of addresses unless it says otherwise; the counting rules are in
 * src/lib/giving-funnel.ts and repeated in plain words under the tables.
 */

interface FunnelResponse {
  since: string;
  asOf: string;
  truncated: boolean;
  funnel: GivingFunnel;
}

const STEP_LABELS: Array<[FunnelStep, string]> = [
  ['shown', 'Shown the banner'],
  ['closed', 'Closed it'],
  ['pledge_button', 'Pressed "Make a pledge"'],
  ['give_now', 'Pressed "or give now"'],
  ['pledged', 'Sent a pledge'],
  ['payment_click', 'Clicked a payment link'],
];

const HELD_LABELS: Array<[HeldReason, string]> = [
  ['cookie_bar', 'had not answered the cookie bar'],
  ['closed_today', 'had closed it earlier that day (to 1 Dec)'],
  ['closed_recently', 'had closed it in the last 3 days (from 2 Dec)'],
  ['pledged', 'had already pledged'],
];

const cell = 'px-3 py-1.5 text-right tabular-nums';
const head = 'px-3 py-1.5 text-right font-normal text-stone-500';

export default function BannerFunnel() {
  const [data, setData] = useState<FunnelResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/pledge/funnel')
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setData(await res.json());
      })
      .catch((e) => setError(e.message));
  }, []);

  if (error) return <p className="text-red-700 mb-8">The banner numbers could not be read: {error}</p>;
  if (!data) return <p className="text-stone-500 mb-8">Reading the banner numbers…</p>;

  const f = data.funnel;
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

  return (
    <section className="mb-10">
      <h2 className="text-lg font-serif text-stone-900 mb-1">The year-end banner</h2>
      <p className="text-sm text-stone-600 mb-4">
        Since {day(`${data.since}T12:00:00Z`)}, as of {new Date(data.asOf).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}.
        Numbers are addresses, not people.
      </p>
      {data.truncated && (
        <p className="text-sm text-red-700 mb-4">
          There are more events than this page reads at once, so these numbers cover the most recent ones only.
        </p>
      )}

      <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-6">
        {STEP_LABELS.map(([step, label]) => (
          <div key={step} className="border border-stone-200 bg-white rounded-lg px-4 py-3">
            <dt className="text-sm text-stone-600">{label}</dt>
            <dd className="font-serif text-2xl text-stone-900 tabular-nums">{f.steps[step].addresses.toLocaleString('en-US')}</dd>
          </div>
        ))}
      </dl>

      <p className="text-sm text-stone-700 mb-6">
        On a book page and not shown it:{' '}
        {HELD_LABELS.map(([reason, label], i) => (
          <span key={reason}>
            {i > 0 && '; '}
            <span className="tabular-nums font-medium">{f.held[reason].addresses.toLocaleString('en-US')}</span> {label}
          </span>
        ))}
        . Counted from 21 Nov.
      </p>

      <p className="text-sm text-stone-700 mb-6">
        The note in a book&apos;s front page, on since 22 Nov. Beside the title:{' '}
        <span className="tabular-nums font-medium">{f.note.hero_pledge.addresses.toLocaleString('en-US')}</span> pressed
        &quot;Make a pledge&quot;,{' '}
        <span className="tabular-nums font-medium">{f.note.hero_give.addresses.toLocaleString('en-US')}</span> &quot;or
        give now&quot;. As the card under &quot;About this book&quot;:{' '}
        <span className="tabular-nums font-medium">{f.note.page_pledge.addresses.toLocaleString('en-US')}</span> and{' '}
        <span className="tabular-nums font-medium">{f.note.page_give.addresses.toLocaleString('en-US')}</span>. The
        note logs no showings, so set these against the front pages&apos; pageviews.
      </p>

      {f.byMessage.length > 0 && (
        <div className="overflow-x-auto mb-6">
          <table className="w-full text-sm border border-stone-200 bg-white">
            <thead>
              <tr className="border-b border-stone-200">
                <th className="px-3 py-1.5 text-left font-normal text-stone-500">Message</th>
                <th className={head}>Shown</th>
                <th className={head}>Closed</th>
                <th className={head}>Pledge button</th>
                <th className={head}>Give now</th>
                <th className={head}>Pledged</th>
                <th className={head}>Payment link</th>
              </tr>
            </thead>
            <tbody>
              {f.byMessage.map((m) => (
                <tr key={m.message} className="border-b border-stone-100 last:border-0">
                  <td className="px-3 py-1.5 text-stone-900">{m.message}</td>
                  <td className={cell}>{m.shown}</td>
                  <td className={cell}>{m.closed}</td>
                  <td className={cell}>{m.pledge_button}</td>
                  <td className={cell}>{m.give_now}</td>
                  <td className={cell}>{m.pledged}</td>
                  <td className={cell}>{m.payment_click}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {f.byDay.length > 0 && (
        <div className="overflow-x-auto mb-4">
          <table className="w-full text-sm border border-stone-200 bg-white">
            <thead>
              <tr className="border-b border-stone-200">
                <th className="px-3 py-1.5 text-left font-normal text-stone-500">Day (UTC)</th>
                <th className={head}>Shown</th>
                <th className={head}>Closed</th>
                <th className={head}>Pressed a button</th>
                <th className={head}>Not shown</th>
              </tr>
            </thead>
            <tbody>
              {f.byDay.map((d) => (
                <tr key={d.day} className="border-b border-stone-100 last:border-0">
                  <td className="px-3 py-1.5 text-stone-900">{day(`${d.day}T12:00:00Z`)}</td>
                  <td className={cell}>{d.shown}</td>
                  <td className={cell}>{d.closed}</td>
                  <td className={cell}>{d.pressed}</td>
                  <td className={cell}>{d.held}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-xs text-stone-500">
        Left out: {f.ownAddresses} of our own addresses (any that opened a preview link) and {f.automatedEvents} events
        from automated clients. A payment-link click is counted wherever on the site it happened, and it is not a gift:
        the payment pages report nothing back. A payment click carries its banner message from 22 Nov onward. Seven
        messages share these readers, so a message needs a few hundred showings before its row means much.
      </p>
    </section>
  );
}
