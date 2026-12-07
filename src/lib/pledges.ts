// PRIOR ART: src/lib/give-routes.ts — the give-now handoff. It sends a donor to a payment
// page with the amount attached and records nothing about them, because the gift completes
// in NAF's or the Embassy's system. A pledge is the other half: a promise we store, so that
// Derek can write to the person. This file reuses its routes, currencies and frequency type.
// src/lib/feedback-limits.ts and src/lib/feedback-alert.ts — the feedback inbox's field caps
// and phone alert; same shape, different form and a stricter rule on what the alert carries.
//
// What a pledge is (Derek, 2026-11-20: "something where a person can get emotionally excited
// to make a big pledge and then yes we have to follow up, but that's ok"): an amount, how
// often, a name and an email, and optionally why. No payment is taken. The row lands in the
// `pledges` collection and one alert goes to the phone; /admin/pledges lists them.
//
// Everything here is pure, so the form, the route and the tests share one set of rules.

import { GIVE_CURRENCY, type GiveFrequency, type GiveRoute } from '@/lib/give-routes';

/**
 * Suggested amounts, in the route's currency. Each is tied to something the Donate page
 * already prices (src/app/give/page.tsx): about $5 to translate a book, adoption from $275,
 * $30,000 a year to start the scholars' fund. Change a price there first.
 */
export const PLEDGE_RUNGS: Record<GiveFrequency, number[]> = {
  once: [100, 275, 1000, 5000, 30000],
  monthly: [10, 25, 50, 100, 250],
};

export const PLEDGE_DEFAULT_AMOUNT: Record<GiveFrequency, number> = {
  once: 275,
  monthly: 25,
};

/**
 * localStorage key set when this browser records a pledge. The year-end banner reads it
 * and stops asking: someone who has just promised a gift should not be asked again.
 */
export const PLEDGED_KEY = 'sl_pledged_at';

export const PLEDGE_MIN_AMOUNT = 1;
/** A pledge is a promise, not a charge, so the ceiling is only there to stop typos and junk. */
export const PLEDGE_MAX_AMOUNT = 10_000_000;

/** The budget rate for one book, in dollars or euros alike (/give, "Translating a book: about $5"). */
const BOOK_RATE = 5;

/**
 * What an amount does, in the Donate page's own terms. Returns null when there is nothing
 * honest to say (below one book).
 */
export function pledgeMeaning(amount: number, frequency: GiveFrequency): string | null {
  if (!Number.isFinite(amount) || amount < BOOK_RATE) return null;
  const books = Math.floor(amount / BOOK_RATE).toLocaleString('en-US');
  if (frequency === 'monthly') {
    return `About ${books} ${amount < BOOK_RATE * 2 ? 'book' : 'books'} translated every month.`;
  }
  if (amount >= 30000) {
    return 'Starts the scholars’ fund for a year: a specialist paid to check the translations in one field.';
  }
  if (amount === 275) {
    return 'Adopts a book from the Embassy’s shelves: it is scanned, translated and named for you.';
  }
  return `About ${books} books translated and free to read.`;
}

export const PLEDGE_PURPOSES = [
  { id: 'anywhere', label: 'Wherever it is needed most' },
  { id: 'translation', label: 'Translating books' },
  { id: 'scanning', label: 'Scanning the Embassy’s unscanned books' },
  { id: 'scholars', label: 'Paying scholars to check translations' },
  // The person says what, in their own words (Derek, 2026-11-21); stored as `purpose_other`.
  { id: 'other', label: 'Something else' },
] as const;
export type PledgePurpose = (typeof PLEDGE_PURPOSES)[number]['id'];

export const PLEDGE_LIMITS = { name: 120, email: 254, note: 1000, variant: 40, purposeOther: 200 } as const;

export interface Pledge {
  amount: number;
  currency: string;
  frequency: GiveFrequency;
  purpose: PledgePurpose;
  /**
   * What the person wrote when they chose "Something else"; null for every other purpose,
   * and null when they chose it and wrote nothing. Their words, not a promise we made:
   * Derek answers it in his letter.
   */
  purpose_other: string | null;
  name: string;
  email: string;
  note: string | null;
  /**
   * The person agreed to be named among the library's patrons. False unless they ticked
   * the box: nothing on the site lists names yet, and a name is never published without
   * this (.claude/docs/invariants/safe-defaults.md).
   */
  list_name: boolean;
  /** Which banner message brought them, when one did (GivingSeasonBanner's message id). */
  variant: string | null;
}

export type PledgeParse = { ok: true; pledge: Pledge } | { ok: false; error: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Validate a submitted pledge. Rejects rather than repairs: a changed amount is a different promise. */
export function parsePledge(body: unknown): PledgeParse {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid request' };
  const b = body as Record<string, unknown>;

  const amount = b.amount;
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < PLEDGE_MIN_AMOUNT || amount > PLEDGE_MAX_AMOUNT) {
    return { ok: false, error: 'Enter a whole amount' };
  }
  const frequency: GiveFrequency | null = b.frequency === 'once' || b.frequency === 'monthly' ? b.frequency : null;
  if (!frequency) return { ok: false, error: 'Choose one time or monthly' };
  const route: GiveRoute | null = b.route === 'us' || b.route === 'international' ? b.route : null;
  if (!route) return { ok: false, error: 'Invalid request' };

  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name) return { ok: false, error: 'Please give your name' };
  if (name.length > PLEDGE_LIMITS.name) return { ok: false, error: 'That name is too long' };

  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(email) || email.length > PLEDGE_LIMITS.email) {
    return { ok: false, error: 'Please give an email address we can write to' };
  }

  const noteText = typeof b.note === 'string' ? b.note.trim() : '';
  if (noteText.length > PLEDGE_LIMITS.note) {
    return { ok: false, error: `Your note is ${noteText.length} characters; the limit is ${PLEDGE_LIMITS.note}` };
  }

  const purpose = PLEDGE_PURPOSES.find((p) => p.id === b.purpose)?.id ?? 'anywhere';
  // Kept only beside "Something else": text typed and then abandoned for a listed purpose
  // is not what the person chose.
  const otherText = purpose === 'other' && typeof b.purposeOther === 'string' ? b.purposeOther.trim() : '';
  if (otherText.length > PLEDGE_LIMITS.purposeOther) {
    return { ok: false, error: `Please keep what the pledge is for to ${PLEDGE_LIMITS.purposeOther} characters` };
  }
  const variant = typeof b.variant === 'string' && /^[a-z_]{1,40}$/.test(b.variant) ? b.variant : null;

  return {
    ok: true,
    pledge: {
      amount,
      currency: GIVE_CURRENCY[route].code,
      frequency,
      purpose,
      purpose_other: otherText || null,
      name,
      email,
      note: noteText || null,
      list_name: b.listName === true,
      variant,
    },
  };
}

const ADMIN_URL = 'https://sourcelibrary.org/admin/pledges';

/**
 * The phone alert for one pledge. It carries the amount and nothing about the person: the
 * alarm topic is read on a phone lock screen and by every job that posts to it, and a
 * donor's name beside a sum is theirs to share, not ours. The list is behind sign-in.
 */
export function buildPledgeAlert(pledge: Pledge): { headers: Record<string, string>; body: string } {
  const sum = `${pledge.amount.toLocaleString('en-US')} ${pledge.currency}${pledge.frequency === 'monthly' ? ' a month' : ''}`;
  return {
    headers: {
      // ntfy headers must be latin-1, so the title carries no typed text.
      Title: 'New pledge',
      Priority: 'default',
      Tags: 'scroll',
      Click: ADMIN_URL,
    },
    // `purpose_other` is typed text too, so it stays out like the note.
    body: `A reader pledged ${sum}${pledge.note ? ' and left a note' : ''}.\nWrite to them: ${ADMIN_URL}`,
  };
}
