/**
 * The year-end banner's numbers, counted from analytics events for /admin/pledges.
 *
 * PRIOR ART: none — scripts/analytics/*.mjs and src/app/api/analytics/* (stats, usage,
 * traffic) read pageviews and reads; nothing in src or scripts read the giving events
 * (`git grep giving_banner_view`) before this file.
 *
 * A pure function over event rows, so the counting rules can be tested without a
 * database. The rules:
 *
 * - People are counted as ADDRESSES (the IP an event arrived from). One household or
 *   office is one address; one person on a phone and a laptop is two.
 * - Our own addresses are left out: any address that ever opened a preview link
 *   (`?giving_banner=…` or `?giving_note=1`, logged with a source ending `_preview`) has
 *   all of its events dropped. In the banner's first day both pledge-button clicks came
 *   from such addresses.
 * - The note in a book's front page (GivingNote) is counted apart from the banner: its two
 *   links, by which of its two places the reader pressed them in. It logs no view, so
 *   there is no "shown" for it; set its clicks against the front pages' pageviews.
 * - Events the sink tagged as automated (`traffic_class` other than `human`) are left out.
 * - A click on a payment link is not a gift, and a pledge is not a payment: neither
 *   payment page reports back to us.
 */

export const GIVING_FUNNEL_EVENTS = [
  'giving_banner_view',
  'giving_banner_dismiss',
  'giving_banner_held',
  'give_nav_click',
  'pledge_submit',
  'donate_click',
];

export const REAL_SOURCE = 'book_banner';
/** The note's two places (GivingNote): beside the title, and the card further down. */
export const NOTE_SOURCES = { hero: 'book_hero_note', page: 'book_front_note' } as const;

/** A preview link's events: the banner's or the note's. */
export function isPreviewSource(source: string | null | undefined): boolean {
  return !!source && source.endsWith('_preview');
}

export interface GivingEvent {
  event: string;
  source?: string | null;
  reason?: string | null;
  variant?: string | null;
  url?: string | null;
  ip?: string | null;
  traffic_class?: string | null;
  timestamp: Date;
}

export const FUNNEL_STEPS = ['shown', 'closed', 'pledge_button', 'give_now', 'pledged', 'payment_click'] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];

// closed_today: before 2026-12-02; closed_recently: since. Old events keep their reason.
export const HELD_REASONS = ['cookie_bar', 'closed_today', 'closed_recently', 'pledged'] as const;
export type HeldReason = (typeof HELD_REASONS)[number];

export const NOTE_CLICKS = ['hero_pledge', 'hero_give', 'page_pledge', 'page_give'] as const;
export type NoteClick = (typeof NOTE_CLICKS)[number];

export interface StepCount {
  events: number;
  addresses: number;
}

export interface GivingFunnel {
  steps: Record<FunnelStep, StepCount>;
  /** Presses on the front-page note's two links, by the place it was shown in. */
  note: Record<NoteClick, StepCount>;
  /** Readers on a book page (their second until 2026-11-23) who were not shown the banner, by why. */
  held: Record<HeldReason, StepCount>;
  /** Addresses per step for each banner message, most shown first. */
  byMessage: Array<{ message: string } & Record<FunnelStep, number>>;
  /** Addresses per UTC day, newest first. */
  byDay: Array<{ day: string; shown: number; closed: number; pressed: number; held: number }>;
  /** Addresses that opened a preview link, whose events are left out. */
  ownAddresses: number;
  /** Events left out because the sink tagged them as automated. */
  automatedEvents: number;
  /** Events counted. */
  events: number;
}

/** Which step of the funnel one event is, or null when it is not part of it. */
export function funnelStep(e: GivingEvent): FunnelStep | null {
  switch (e.event) {
    case 'giving_banner_view':
      return e.source === REAL_SOURCE ? 'shown' : null;
    case 'giving_banner_dismiss':
      return e.source === REAL_SOURCE ? 'closed' : null;
    case 'give_nav_click':
      // The same event is sent by the header and footer; only the banner's two links count here.
      if (e.source !== REAL_SOURCE) return null;
      return PLEDGE_URL.test(e.url || '') ? 'pledge_button' : 'give_now';
    case 'pledge_submit':
      return 'pledged';
    case 'donate_click':
      return 'payment_click';
    default:
      return null;
  }
}

const PLEDGE_URL = /\/pledge(\/|\?|$)/;

/** Which of the note's links one event is a press on, or null when it is not one. */
export function noteClick(e: GivingEvent): NoteClick | null {
  if (e.event !== 'give_nav_click') return null;
  const place = e.source === NOTE_SOURCES.hero ? 'hero' : e.source === NOTE_SOURCES.page ? 'page' : null;
  if (!place) return null;
  return PLEDGE_URL.test(e.url || '') ? `${place}_pledge` : `${place}_give`;
}

class Tally {
  private events = 0;
  private seen = new Set<string>();
  add(address: string) {
    this.events += 1;
    this.seen.add(address);
  }
  get count(): StepCount {
    return { events: this.events, addresses: this.seen.size };
  }
}

function tallies<K extends string>(keys: readonly K[]): Record<K, Tally> {
  return Object.fromEntries(keys.map((k) => [k, new Tally()])) as Record<K, Tally>;
}

function counts<K extends string>(t: Record<K, Tally>): Record<K, StepCount> {
  return Object.fromEntries(Object.entries<Tally>(t).map(([k, v]) => [k, v.count])) as Record<K, StepCount>;
}

export function summarizeGivingFunnel(rows: GivingEvent[]): GivingFunnel {
  const address = (e: GivingEvent) => e.ip || 'unknown';

  const own = new Set<string>();
  for (const e of rows) if (isPreviewSource(e.source)) own.add(address(e));

  const steps = tallies(FUNNEL_STEPS);
  const note = tallies(NOTE_CLICKS);
  const held = tallies(HELD_REASONS);
  const messages = new Map<string, Record<FunnelStep, Tally>>();
  const days = new Map<string, Record<'shown' | 'closed' | 'pressed' | 'held', Tally>>();
  let automatedEvents = 0;
  let events = 0;

  for (const e of rows) {
    if (isPreviewSource(e.source) || own.has(address(e))) continue;
    if (e.traffic_class && e.traffic_class !== 'human') {
      automatedEvents += 1;
      continue;
    }
    const who = address(e);
    const dayKey = e.timestamp.toISOString().slice(0, 10);
    const day = days.get(dayKey) ?? tallies(['shown', 'closed', 'pressed', 'held'] as const);
    days.set(dayKey, day);

    if (e.event === 'giving_banner_held' && e.source === REAL_SOURCE) {
      const reason = HELD_REASONS.find((r) => r === e.reason);
      if (!reason) continue;
      held[reason].add(who);
      day.held.add(who);
      events += 1;
      continue;
    }

    const pressed = noteClick(e);
    if (pressed) {
      note[pressed].add(who);
      events += 1;
      continue;
    }

    const step = funnelStep(e);
    if (!step) continue;
    events += 1;
    steps[step].add(who);
    if (step === 'shown' || step === 'closed') day[step].add(who);
    if (step === 'pledge_button' || step === 'give_now') day.pressed.add(who);
    if (e.variant) {
      const m = messages.get(e.variant) ?? tallies(FUNNEL_STEPS);
      messages.set(e.variant, m);
      m[step].add(who);
    }
  }

  const byMessage = [...messages.entries()]
    .map(([message, t]) => {
      const c = counts(t);
      const row = { message } as { message: string } & Record<FunnelStep, number>;
      for (const s of FUNNEL_STEPS) row[s] = c[s].addresses;
      return row;
    })
    .sort((a, b) => b.shown - a.shown || a.message.localeCompare(b.message));

  const byDay = [...days.entries()]
    .map(([day, t]) => ({
      day,
      shown: t.shown.count.addresses,
      closed: t.closed.count.addresses,
      pressed: t.pressed.count.addresses,
      held: t.held.count.addresses,
    }))
    .filter((d) => d.shown + d.closed + d.pressed + d.held > 0)
    .sort((a, b) => b.day.localeCompare(a.day));

  return { steps: counts(steps), note: counts(note), held: counts(held), byMessage, byDay, ownAddresses: own.size, automatedEvents, events };
}
