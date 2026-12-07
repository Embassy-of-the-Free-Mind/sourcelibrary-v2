import { describe, it, expect } from 'vitest';
import { summarizeGivingFunnel, funnelStep, GIVING_FUNNEL_EVENTS, type GivingEvent } from '@/lib/giving-funnel';
import { ALLOWED_EVENTS } from '@/lib/analytics-event-allowlist';

/**
 * The counting rules behind the banner numbers on /admin/pledges.
 *
 * The case this file exists for: on the banner's first day (2026-11-20/21) the raw event
 * counts said two readers had pressed "Make a pledge". Both clicks came from our own
 * addresses, the ones that had opened the preview link. Read raw, the banner looked like
 * it was working.
 */

let clock = Date.UTC(2026, 10, 21, 9, 0, 0);
function ev(event: string, ip: string, more: Partial<GivingEvent> = {}): GivingEvent {
  clock += 1000;
  return { event, ip, source: 'book_banner', traffic_class: 'human', timestamp: new Date(clock), ...more };
}

describe('the banner funnel counts addresses, not events', () => {
  it('one reader shown the banner on three pages is one address and three events', () => {
    const f = summarizeGivingFunnel([
      ev('giving_banner_view', 'a', { variant: 'free' }),
      ev('giving_banner_view', 'a', { variant: 'free' }),
      ev('giving_banner_view', 'a', { variant: 'free' }),
      ev('giving_banner_view', 'b', { variant: 'scan' }),
      ev('giving_banner_dismiss', 'b', { variant: 'scan' }),
    ]);
    expect(f.steps.shown).toEqual({ events: 4, addresses: 2 });
    expect(f.steps.closed).toEqual({ events: 1, addresses: 1 });
    expect(f.events).toBe(5);
  });

  it('tells the pledge button from the give-now link by where the click went', () => {
    expect(funnelStep(ev('give_nav_click', 'a', { url: '/pledge' }))).toBe('pledge_button');
    expect(funnelStep(ev('give_nav_click', 'a', { url: '/pledge?amount=50' }))).toBe('pledge_button');
    expect(funnelStep(ev('give_nav_click', 'a', { url: '/give' }))).toBe('give_now');
  });

  it('does not count the header and footer Donate buttons as banner clicks', () => {
    const f = summarizeGivingFunnel([
      ev('give_nav_click', 'a', { source: 'header', url: '/give' }),
      ev('give_nav_click', 'b', { source: 'footer', url: '/support' }),
    ]);
    expect(f.steps.give_now.events).toBe(0);
    expect(f.events).toBe(0);
  });
});

describe('who is left out', () => {
  it('an address that opened a preview link loses all of its events, real ones too', () => {
    const f = summarizeGivingFunnel([
      ev('giving_banner_view', 'us', { variant: 'free' }),
      ev('give_nav_click', 'us', { url: '/pledge', variant: 'free' }),
      ev('pledge_submit', 'us', { source: null, variant: 'free' }),
      // The preview comes last: the address is ours for the whole period, not from then on.
      ev('giving_banner_view', 'us', { source: 'book_banner_preview', variant: 'scan' }),
      ev('giving_banner_view', 'reader', { variant: 'free' }),
    ]);
    expect(f.ownAddresses).toBe(1);
    expect(f.steps.shown).toEqual({ events: 1, addresses: 1 });
    expect(f.steps.pledge_button.events).toBe(0);
    expect(f.steps.pledged.events).toBe(0);
    expect(f.byMessage).toEqual([
      { message: 'free', shown: 1, closed: 0, pledge_button: 0, give_now: 0, pledged: 0, payment_click: 0 },
    ]);
  });

  it('events the sink tagged as automated are counted apart and left out', () => {
    const f = summarizeGivingFunnel([
      ev('giving_banner_view', 'bot', { traffic_class: 'other_bot' }),
      ev('giving_banner_view', 'reader'),
    ]);
    expect(f.automatedEvents).toBe(1);
    expect(f.steps.shown).toEqual({ events: 1, addresses: 1 });
  });
});

describe('the note in a book front page', () => {
  it('counts its two links by the place they were pressed in, apart from the banner', () => {
    const f = summarizeGivingFunnel([
      ev('give_nav_click', 'a', { source: 'book_hero_note', url: '/pledge' }),
      ev('give_nav_click', 'a', { source: 'book_hero_note', url: '/pledge' }),
      ev('give_nav_click', 'b', { source: 'book_hero_note', url: '/give' }),
      ev('give_nav_click', 'c', { source: 'book_front_note', url: '/pledge' }),
    ]);
    expect(f.note.hero_pledge).toEqual({ events: 2, addresses: 1 });
    expect(f.note.hero_give).toEqual({ events: 1, addresses: 1 });
    expect(f.note.page_pledge).toEqual({ events: 1, addresses: 1 });
    expect(f.note.page_give).toEqual({ events: 0, addresses: 0 });
    // Not the banner's buttons.
    expect(f.steps.pledge_button.events).toBe(0);
    expect(f.steps.give_now.events).toBe(0);
    expect(f.events).toBe(4);
  });

  it("an address that opened the note's preview link is ours, like the banner's", () => {
    const f = summarizeGivingFunnel([
      ev('give_nav_click', 'us', { source: 'book_hero_note', url: '/pledge' }),
      ev('giving_banner_view', 'us'),
      ev('give_nav_click', 'us', { source: 'book_front_note_preview', url: '/give' }),
      ev('give_nav_click', 'reader', { source: 'book_front_note', url: '/give' }),
    ]);
    expect(f.ownAddresses).toBe(1);
    expect(f.note.hero_pledge.events).toBe(0);
    expect(f.steps.shown.events).toBe(0);
    expect(f.note.page_give).toEqual({ events: 1, addresses: 1 });
  });
});

describe('readers who were not shown it', () => {
  it('are counted by reason, and an unknown reason is not counted at all', () => {
    const f = summarizeGivingFunnel([
      ev('giving_banner_held', 'a', { reason: 'cookie_bar' }),
      ev('giving_banner_held', 'b', { reason: 'cookie_bar' }),
      ev('giving_banner_held', 'b', { reason: 'closed_today' }),
      ev('giving_banner_held', 'c', { reason: 'pledged' }),
      ev('giving_banner_held', 'd', { reason: 'something_new' }),
    ]);
    expect(f.held.cookie_bar.addresses).toBe(2);
    expect(f.held.closed_today.addresses).toBe(1);
    expect(f.held.pledged.addresses).toBe(1);
    expect(f.events).toBe(4);
  });
});

describe('by message and by day', () => {
  it('ties a pledge and a payment click to the message the visit was shown', () => {
    const f = summarizeGivingFunnel([
      ev('giving_banner_view', 'a', { variant: 'renaissance' }),
      ev('giving_banner_view', 'b', { variant: 'renaissance' }),
      ev('giving_banner_view', 'c', { variant: 'free' }),
      ev('give_nav_click', 'a', { url: '/pledge', variant: 'renaissance' }),
      ev('pledge_submit', 'a', { source: null, variant: 'renaissance' }),
      ev('donate_click', 'c', { source: null, variant: 'free' }),
      // A payment click in a visit that was never shown the banner is in the total only.
      ev('donate_click', 'd', { source: null }),
    ]);
    expect(f.steps.payment_click).toEqual({ events: 2, addresses: 2 });
    expect(f.byMessage).toEqual([
      { message: 'renaissance', shown: 2, closed: 0, pledge_button: 1, give_now: 0, pledged: 1, payment_click: 0 },
      { message: 'free', shown: 1, closed: 0, pledge_button: 0, give_now: 0, pledged: 0, payment_click: 1 },
    ]);
  });

  it('groups by UTC day, newest first, and an address seen on two days counts on each', () => {
    const f = summarizeGivingFunnel([
      { ...ev('giving_banner_view', 'a'), timestamp: new Date('2026-11-20T23:59:00Z') },
      { ...ev('giving_banner_view', 'a'), timestamp: new Date('2026-11-21T00:01:00Z') },
      { ...ev('giving_banner_dismiss', 'a'), timestamp: new Date('2026-11-21T00:02:00Z') },
      { ...ev('giving_banner_held', 'b', { reason: 'cookie_bar' }), timestamp: new Date('2026-11-21T08:00:00Z') },
    ]);
    expect(f.byDay).toEqual([
      { day: '2026-11-21', shown: 1, closed: 1, pressed: 0, held: 1 },
      { day: '2026-11-20', shown: 1, closed: 0, pressed: 0, held: 0 },
    ]);
  });
});

describe('the events the report reads', () => {
  it('are all events the sink accepts', () => {
    // A name the route rejects would be read here forever as zero.
    for (const name of GIVING_FUNNEL_EVENTS) expect(ALLOWED_EVENTS.has(name), name).toBe(true);
  });
});
