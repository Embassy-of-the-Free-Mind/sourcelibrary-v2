'use client';

import { useState } from 'react';
import Link from 'next/link';
import OutboundLink from '@/components/analytics/OutboundLink';
import { trackEvent } from '@/lib/track-event';
import { currentVisitCampaign } from '@/lib/email-utm';
import { visitBannerMessage } from '@/lib/giving-banner-gate';
import FeedbackWidget from '@/components/feedback/FeedbackWidget';
import {
  GIVE_CURRENCY,
  GIVE_MAX_AMOUNT,
  formatGiveAmount,
  giveDestination,
  supportsFrequency,
  type GiveFrequency,
  type GiveRoute,
} from '@/lib/give-routes';
import {
  PLEDGE_RUNGS,
  PLEDGE_DEFAULT_AMOUNT,
  PLEDGE_MIN_AMOUNT,
  PLEDGE_MAX_AMOUNT,
  PLEDGE_PURPOSES,
  PLEDGE_LIMITS,
  PLEDGED_KEY,
  pledgeMeaning,
  type PledgePurpose,
} from '@/lib/pledges';

/**
 * The pledge form on /pledge: an amount, how often, who, and optionally why. It takes no
 * payment. The row goes to /api/pledge and Derek writes to the person; afterwards the form
 * offers the ordinary give-now handoff for anyone who would rather not wait.
 *
 * It looks like <GiveForm> on purpose (same controls, same order), so a reader who has seen
 * one knows the other. The rules (rungs, limits, what an amount does) live in
 * src/lib/pledges.ts and are shared with the route.
 */

// The banner message this visit was shown, when one was.
function bannerMessage(): string | null {
  let session: Storage | undefined;
  try { session = window.sessionStorage; } catch { /* no store */ }
  return visitBannerMessage(session);
}

const input =
  'w-full rounded-lg border border-stone-300 bg-white px-3 py-2.5 text-base text-stone-900 placeholder:text-stone-400 outline-none focus:border-accent-rust focus:ring-1 focus:ring-accent-rust';
const legend = 'text-xs font-medium text-stone-400 uppercase tracking-wider mb-2';

export default function PledgeForm({ defaultRoute }: { defaultRoute: GiveRoute }) {
  const [route, setRoute] = useState<GiveRoute>(defaultRoute);
  const [frequency, setFrequency] = useState<GiveFrequency>('once');
  const [amount, setAmount] = useState<number>(PLEDGE_DEFAULT_AMOUNT.once);
  const [customText, setCustomText] = useState('');
  const [purpose, setPurpose] = useState<PledgePurpose>('anywhere');
  const [purposeOther, setPurposeOther] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [note, setNote] = useState('');
  const [listName, setListName] = useState(false);
  const [website, setWebsite] = useState(''); // honeypot, see /api/pledge
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);

  const rungs = PLEDGE_RUNGS[frequency];
  const symbol = GIVE_CURRENCY[route].symbol;
  const usingCustom = customText !== '' || !rungs.includes(amount);
  const customInvalid =
    customText !== '' &&
    (!/^\d+$/.test(customText) ||
      Number(customText) < PLEDGE_MIN_AMOUNT ||
      Number(customText) > PLEDGE_MAX_AMOUNT);
  const amountOk = amount >= PLEDGE_MIN_AMOUNT && amount <= PLEDGE_MAX_AMOUNT && !customInvalid;
  const sum = `${formatGiveAmount(route, amount)}${frequency === 'monthly' ? ' a month' : ''}`;
  const meaning = amountOk ? pledgeMeaning(amount, frequency) : null;

  function pickFrequency(next: GiveFrequency) {
    setFrequency(next);
    if (!customText) setAmount(PLEDGE_DEFAULT_AMOUNT[next]);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (state === 'sending' || !amountOk) return;
    setState('sending');
    setError(null);
    const variant = bannerMessage();
    try {
      const res = await fetch('/api/pledge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount, frequency, route, purpose, purposeOther, name, email, note, listName, variant, website }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data.error === 'string' ? data.error : 'We could not record your pledge. Please try again.');
        setState('idle');
        return;
      }
      trackEvent('pledge_submit', { amount, frequency, ...(variant ? { variant } : {}), ...currentVisitCampaign() });
      try { window.localStorage.setItem(PLEDGED_KEY, String(Date.now())); } catch { /* ignore */ }
      setState('done');
    } catch {
      setError('We could not reach the server. Your pledge was not recorded; please try again.');
      setState('idle');
    }
  }

  if (state === 'done') {
    // Give-now is offered only where the payment page can honour the pledge as made:
    // a monthly pledge outside the US has no recurring route yet (give-routes.ts).
    const canGiveNow = amount <= GIVE_MAX_AMOUNT && supportsFrequency(route, frequency);
    const destination = canGiveNow ? giveDestination(route, amount, frequency) : null;
    return (
      <div className="bg-white rounded-2xl border border-stone-200 p-5 sm:p-6 shadow-sm" role="status">
        <p className="font-serif text-2xl text-stone-900 mb-2">Thank you, {name.trim()}.</p>
        <p className="text-stone-700 leading-relaxed mb-4">
          Your pledge of {sum} is recorded. Derek Lomas, cofounder and director of Source
          Library, will write to you at {email.trim()} about how to give it and what it will do.
        </p>
        {destination ? (
          <>
            <p className="text-sm text-stone-600 leading-relaxed mb-3">
              If you would rather give it now, you can:
            </p>
            <OutboundLink
              href={destination.url}
              surface="pledge"
              channel={destination.channel}
              amount={amount}
              frequency={frequency}
              className="block w-full text-center bg-accent-rust hover:bg-accent-gold-dark text-white text-lg font-semibold py-3.5 rounded-xl transition-colors"
            >
              Give {sum} now
            </OutboundLink>
          </>
        ) : (
          <p className="text-sm text-stone-600 leading-relaxed">
            There is nothing more to do now.
          </p>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="bg-white rounded-2xl border border-stone-200 p-5 sm:p-6 shadow-sm" noValidate>
      <fieldset>
        <legend className={legend}>How often</legend>
        <div className="grid grid-cols-2 gap-2 mb-6">
          {(['once', 'monthly'] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => pickFrequency(f)}
              aria-pressed={frequency === f}
              className={`py-2.5 rounded-lg text-sm font-semibold border transition-colors ${
                frequency === f
                  ? 'bg-accent-rust text-white border-accent-rust'
                  : 'bg-white text-stone-700 border-stone-300 hover:border-stone-400'
              }`}
            >
              {f === 'once' ? 'One time' : 'Monthly'}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className={legend}>Your pledge</legend>
        <div className="grid grid-cols-3 gap-2">
          {rungs.map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => { setAmount(value); setCustomText(''); }}
              aria-pressed={!usingCustom && amount === value}
              className={`py-3 rounded-lg text-base font-semibold border transition-colors ${
                !usingCustom && amount === value
                  ? 'bg-accent-rust text-white border-accent-rust'
                  : 'bg-white text-stone-800 border-stone-300 hover:border-stone-400'
              }`}
            >
              {symbol}
              {value.toLocaleString('en-US')}
            </button>
          ))}
          <div
            className={`flex items-center rounded-lg border transition-colors ${
              customInvalid
                ? 'border-red-400'
                : usingCustom
                  ? 'border-accent-rust ring-1 ring-accent-rust'
                  : 'border-stone-300'
            }`}
          >
            <span className="pl-3 text-base font-semibold text-stone-500">{symbol}</span>
            <input
              type="text"
              inputMode="numeric"
              value={customText}
              onChange={(e) => {
                const text = e.target.value.replace(/[^\d]/g, '');
                setCustomText(text);
                if (/^\d+$/.test(text)) setAmount(Number(text));
                // An emptied box means "not a custom amount": go back to the suggested one,
                // or the button would keep promising the number that was just deleted.
                else setAmount(PLEDGE_DEFAULT_AMOUNT[frequency]);
              }}
              placeholder="Other"
              aria-label="Other amount"
              aria-invalid={customInvalid}
              className="w-full bg-transparent px-1.5 py-3 text-base font-semibold text-stone-800 placeholder:font-normal placeholder:text-stone-400 outline-none min-w-0"
            />
          </div>
        </div>
        {customInvalid && <p className="mt-2 text-xs text-red-600">Enter a whole number</p>}
        {/* min-h keeps the fields below from jumping as the line changes. */}
        <p className="mt-3 min-h-[2.5rem] text-sm text-stone-600 leading-snug" aria-live="polite">
          {meaning}
        </p>
        <button
          type="button"
          onClick={() => setRoute(route === 'us' ? 'international' : 'us')}
          className="text-xs text-accent-rust hover:text-accent-gold-dark underline underline-offset-2"
        >
          {route === 'us' ? 'Pledge in euros' : 'Pledge in US dollars'}
        </button>
      </fieldset>

      <div className="mt-6 space-y-4">
        <label className="block">
          <span className={`block ${legend}`}>Toward</span>
          <select value={purpose} onChange={(e) => setPurpose(e.target.value as PledgePurpose)} className={input}>
            {PLEDGE_PURPOSES.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </label>
        {purpose === 'other' && (
          <label className="block">
            <span className={`block ${legend}`}>What would you like it to go toward?</span>
            <input
              type="text"
              value={purposeOther}
              onChange={(e) => setPurposeOther(e.target.value)}
              maxLength={PLEDGE_LIMITS.purposeOther}
              placeholder="A book, an author, a language, a field"
              className={input}
            />
          </label>
        )}
        <label className="block">
          <span className={`block ${legend}`}>Your name</span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={PLEDGE_LIMITS.name}
            autoComplete="name"
            required
            className={input}
          />
        </label>
        <label className="block">
          <span className={`block ${legend}`}>Email</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            maxLength={PLEDGE_LIMITS.email}
            autoComplete="email"
            required
            className={input}
          />
        </label>
        <label className="block">
          <span className={`block ${legend}`}>Why this matters to you (optional)</span>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={PLEDGE_LIMITS.note}
            rows={3}
            className={input}
          />
        </label>
        {/* Honeypot: hidden from people and from screen readers, filled by scripts. */}
        <div className="hidden" aria-hidden="true">
          <label>
            Website
            <input type="text" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
          </label>
        </div>
        <label className="flex items-start gap-2.5 text-sm text-stone-700 leading-snug">
          <input
            type="checkbox"
            checked={listName}
            onChange={(e) => setListName(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-accent-rust"
          />
          <span>You may list my name among the library’s patrons.</span>
        </label>
      </div>

      <div className="mt-6">
        <button
          type="submit"
          disabled={state === 'sending' || !amountOk}
          className="block w-full text-center bg-accent-rust hover:bg-accent-gold-dark disabled:bg-stone-200 disabled:text-stone-500 text-white text-lg font-semibold py-4 rounded-xl transition-colors"
        >
          {state === 'sending' ? 'Recording your pledge…' : `Pledge ${sum}`}
        </button>
        {error && <p className="mt-3 text-sm text-red-700" role="alert">{error}</p>}
        <p className="mt-3 text-xs text-stone-500 leading-relaxed">
          No payment is taken here. We use your name and email only to write to you about this
          pledge. We never publish your email, and we publish your name only if you tick the
          box above.
        </p>
        <p className="mt-3 text-xs text-stone-500">
          Would you rather give now?{' '}
          <Link href="/give" className="text-accent-rust hover:text-accent-gold-dark underline underline-offset-2">
            Donate
          </Link>
        </p>
        <p className="mt-2 text-xs text-stone-500">
          Something unclear?{' '}
          <FeedbackWidget
            label="Give feedback"
            className="text-accent-rust hover:text-accent-gold-dark underline underline-offset-2"
          />
        </p>
      </div>
    </form>
  );
}
