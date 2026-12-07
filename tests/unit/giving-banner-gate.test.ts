import { describe, it, expect } from 'vitest';
import {
  checkGivingBanner,
  visitBannerMessage,
  showGivingNote,
  GIVING_NOTE_LIVE,
  GIVING_BANNER_KEYS,
  FROM_BOOK_PAGE,
  isBookFrontPage,
} from '@/lib/giving-banner-gate';
import { PLEDGED_KEY } from '@/lib/pledges';
import { ALLOWED_EVENTS, ALLOWED_PROPS } from '@/lib/analytics-event-allowlist';

/**
 * When the year-end banner shows, run against a stand-in for the browser's two stores.
 *
 * The case this file exists for: in the banner's first 19 hours (2026-11-20/21) it reached
 * 85 of the 10,407 addresses that opened a book page. One cause was in the order of the
 * checks: pages were only counted once the cookie bar had been answered, so a reader who
 * answered it on their third page was treated as being on their first.
 */

function store(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
  };
}

// Noon in the machine's own zone: "closed today" is the reader's calendar day, so a
// UTC instant would put "a minute ago" on yesterday for a runner at UTC+12.
const IN_SEASON = new Date(2026, 11, 5, 12, 0, 0);
const DAY = 24 * 3_600_000;

function visit(local = store()) {
  const session = store();
  return (pathname: string, now = IN_SEASON) => checkGivingBanner({ now, pathname, session, local });
}

describe('the year-end banner shows from the first book page', () => {
  it('shows on the first book page of a visit (since 2026-11-23)', () => {
    expect(FROM_BOOK_PAGE).toBe(1);
    const open = visit();
    expect(open('/book/a/page/1')).toEqual({ show: true });
  });


  it('never shows outside the season', () => {
    const open = visit();
    const january = new Date(2027, 0, 3, 12, 0, 0);
    open('/book/a', january);
    expect(open('/book/b', january)).toEqual({ show: false, held: null, report: false });
  });
});

describe('the cookie bar', () => {
  it('does not hold the banner back (2026-11-23): a reader who has not answered it is shown it', () => {
    const open = visit();
    open('/book/a');
    expect(open('/book/a/page/2')).toEqual({ show: true });
  });
});

describe('readers who are not asked', () => {
  it('a browser that has pledged', () => {
    const open = visit(store({ [PLEDGED_KEY]: String(IN_SEASON.getTime()) }));
    expect(open('/book/a/page/1')).toEqual({ show: false, held: 'pledged', report: true });
  });

  it('a reader who closed it in the last 3 days, but not one who closed it 4 days ago (since 2026-12-02)', () => {
    const recent = visit(store({ [GIVING_BANNER_KEYS.dismissedAt]: String(IN_SEASON.getTime() - 2.5 * DAY) }));
    expect(recent('/book/a/page/1')).toEqual({ show: false, held: 'closed_recently', report: true });
    // Reported once per visit, however many pages the reader turns.
    expect(recent('/book/b/page/1')).toEqual({ show: false, held: 'closed_recently', report: false });

    const earlier = visit(store({ [GIVING_BANNER_KEYS.dismissedAt]: String(IN_SEASON.getTime() - 4 * DAY) }));
    expect(earlier('/book/a/page/1')).toEqual({ show: true });
  });
});

describe('a book front page', () => {
  it('never carries the banner, because the giving note is in the page (2026-12-02)', () => {
    expect(isBookFrontPage('/book/a')).toBe(true);
    expect(isBookFrontPage('/book/a/')).toBe(true);
    expect(isBookFrontPage('/book/a/page/3')).toBe(false);
    expect(isBookFrontPage('/book/a/read')).toBe(false);
    const open = visit();
    expect(open('/book/a')).toEqual({ show: false, held: null, report: false });
    // The front page still counts as the visit's first book page.
    expect(open('/book/a/page/2')).toEqual({ show: true });
  });
});

describe('the message this visit was shown', () => {
  it('is read back for the pledge form and give-now links, and junk is dropped', () => {
    expect(visitBannerMessage(store({ [GIVING_BANNER_KEYS.visitMessage]: 'keep_free' }))).toBe('keep_free');
    expect(visitBannerMessage(store())).toBeNull();
    expect(visitBannerMessage(undefined)).toBeNull();
    // Anything a page script or an extension could have written there is not an id.
    expect(visitBannerMessage(store({ [GIVING_BANNER_KEYS.visitMessage]: '<b>x</b>' }))).toBeNull();
    expect(visitBannerMessage(store({ [GIVING_BANNER_KEYS.visitMessage]: 'a'.repeat(41) }))).toBeNull();
  });
});

describe('the giving note in the book front page', () => {
  const OUT_OF_SEASON = new Date(2027, 1, 5, 12, 0, 0);

  it('is on for readers in season, and off again with the switch', () => {
    // Turned on 2026-11-22. If this line fails, the note has been switched off or on:
    // say which in the PR, because every book front page changes with it.
    expect(GIVING_NOTE_LIVE).toBe(true);
    expect(showGivingNote({ now: IN_SEASON, local: store(), preview: false })).toBe(true);
    expect(showGivingNote({ now: IN_SEASON, local: store(), preview: false, live: false })).toBe(false);
    expect(showGivingNote({ now: IN_SEASON, local: store(), preview: true, live: false })).toBe(true);
    // A preview link works at any time of year, for looking at it.
    expect(showGivingNote({ now: OUT_OF_SEASON, local: store(), preview: true })).toBe(true);
  });

  it('once on: in season, to a browser that has not pledged, cookie bar or not', () => {
    // No consent argument at all: unlike the banner, the note does not wait for the cookie bar.
    expect(showGivingNote({ now: IN_SEASON, local: store(), preview: false, live: true })).toBe(true);
    expect(showGivingNote({ now: OUT_OF_SEASON, local: store(), preview: false, live: true })).toBe(false);
    const pledged = store({ [PLEDGED_KEY]: String(IN_SEASON.getTime()) });
    expect(showGivingNote({ now: IN_SEASON, local: pledged, preview: false, live: true })).toBe(false);
    // Storage that cannot be read is treated as empty.
    expect(showGivingNote({ now: IN_SEASON, local: undefined, preview: false, live: true })).toBe(true);
  });
});

describe('giving_banner_held analytics', () => {
  it('is an allowed event and both props it sends are kept', () => {
    // The route drops unlisted events and props silently, with a 200.
    expect(ALLOWED_EVENTS.has('giving_banner_held')).toBe(true);
    for (const prop of ['source', 'reason']) expect(ALLOWED_PROPS.has(prop), prop).toBe(true);
  });
});
