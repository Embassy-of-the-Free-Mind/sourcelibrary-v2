// PRIOR ART: src/components/donate/GivingSeasonBanner.tsx — these checks lived inside its
// effect, where no test could reach them (the repo has no DOM test setup). They are here so
// tests/unit/giving-banner-gate.test.ts can run them against a stand-in for browser storage.

import { PLEDGED_KEY } from '@/lib/pledges';

/**
 * Whether the year-end banner shows on this book page, and if not, why.
 *
 * The rules are the banner's (see its file comment): in season, from the reader's
 * FROM_BOOK_PAGE-th book page this visit, not on a book's front page, no pledge from this
 * browser, not closed in the last week.
 *
 * Two things changed on 2026-11-21, after the banner reached 85 of the 10,407 addresses
 * that opened a book page in its first 19 hours:
 *   - Pages are counted BEFORE the cookie bar is looked at. They used to be counted only
 *     once it was answered, so a reader who answered on their third page was treated as
 *     being on their first.
 *   - A reader on their second page who is not shown the banner gets a `held` reason, so
 *     the log can say which rule kept the banner from them.
 *
 * And on 2026-11-23 the cookie bar stopped holding it back at all. Over 20-23 November
 * the bar held back 427 addresses on their second book page against 523 shown, and the
 * banner's own events are first-party and logged whatever the reader answers. The cookie
 * bar itself was removed on 2026-11-24 (#800), and the banner sits at the bottom of the screen.
 * Old events still carry `held: cookie_bar`; giving-funnel.ts keeps counting them.
 *
 * Also on 2026-11-23 (Derek: "yes to first page") it moved from the second book page to
 * the first. On 22 November 8,434 addresses opened a book page and 1,161 opened a second,
 * so the second-page rule alone kept it from six readers in seven.
 */

/** The book page this visit the banner first shows on: 1 since 2026-11-23, 2 before. */
export const FROM_BOOK_PAGE = 1;

// Derek moved the start up from 24 November on 2026-11-20.
export const GIVING_SEASON = { start: '2026-11-20', end: '2027-01-01' }; // end is exclusive

/** How long closing the banner hides it: 3 days since 2026-12-02, a calendar day before. */
export const CLOSED_FOR_MS = 3 * 24 * 3_600_000;

/**
 * `closed_recently` since 2026-12-02; events before then carry `closed_today`, when
 * closing it hid it only until the next day.
 */
export type HeldReason = 'pledged' | 'closed_recently';

/**
 * A book's front page (`/book/<id>`), which carries the giving note in the page itself
 * (GivingNote). The banner stays off it so the page never asks twice.
 */
export function isBookFrontPage(pathname: string): boolean {
  return /^\/book\/[^/]+\/?$/.test(pathname);
}

export type BannerVerdict =
  | { show: true }
  /** `held` is null when the reader is simply not there yet (out of season, first page). */
  | { show: false; held: HeldReason | null; report: boolean };

type Store = Pick<Storage, 'getItem' | 'setItem'> | undefined;

export const GIVING_BANNER_KEYS = {
  dismissedAt: 'sl_giving_banner_dismissed_at',
  views: 'sl_giving_banner_book_views',
  lastPath: 'sl_giving_banner_last_path',
  /** The last held reason this visit reported, so each is reported once. */
  held: 'sl_giving_banner_held',
  /** The message this visit was shown (sessionStorage); the banner writes it. */
  visitMessage: 'sl_giving_banner_msg',
} as const;

/**
 * The id of the banner message this visit was shown, or null when none was. The pledge
 * form and every give-now link record it as `variant`, so a pledge or a gift click can
 * be tied to the message that came before it. Same shape /api/pledge accepts.
 */
export function visitBannerMessage(session: Store): string | null {
  const id = readStore(session, GIVING_BANNER_KEYS.visitMessage);
  return id && /^[a-z_]{1,40}$/.test(id) ? id : null;
}


// Storage can throw (private mode, blocked site data); the banner then behaves as if
// nothing was stored.
export function readStore(store: Store, key: string): string | null {
  try { return store?.getItem(key) ?? null; } catch { return null; }
}
export function writeStore(store: Store, key: string, value: string) {
  try { store?.setItem(key, value); } catch { /* ignore */ }
}

export function inGivingSeason(now: Date): boolean {
  const day = now.toISOString().slice(0, 10);
  return day >= GIVING_SEASON.start && day < GIVING_SEASON.end;
}

/**
 * The giving note in the body of a book's front page (src/components/donate/GivingNote.tsx).
 *
 * Its rules are fewer than the banner's because it is part of the page and covers nothing:
 * no wait for the cookie bar, no second page, nothing to close. By address, 59 readers who
 * reached a second book page between 2026-11-20 and 2026-11-22 never saw the banner because
 * they had not answered the cookie bar; the note is for them, and for anyone who closed the
 * banner and wants to find the ask again.
 *
 * LIVE since 2026-11-22 (Derek: "turn it on"): in season, to every browser that has not
 * recorded a pledge. A preview link (`?giving_note=1`) shows it at any time of year, and
 * setting GIVING_NOTE_LIVE to false takes it back to the preview link only.
 */
export const GIVING_NOTE_LIVE = true;

export function showGivingNote({
  now,
  local,
  preview,
  live = GIVING_NOTE_LIVE,
}: {
  now: Date;
  /** localStorage: this browser. */
  local: Store;
  preview: boolean;
  live?: boolean;
}): boolean {
  if (preview) return true;
  return live && inGivingSeason(now) && !readStore(local, PLEDGED_KEY);
}

export interface BannerCheck {
  now: Date;
  /** The book page being shown. A page is counted once, however often this runs on it. */
  pathname: string;
  /** sessionStorage: this visit. */
  session: Store;
  /** localStorage: this browser. */
  local: Store;
}

export function checkGivingBanner({ now, pathname, session, local }: BannerCheck): BannerVerdict {
  const notYet = { show: false, held: null, report: false } as const;
  if (!inGivingSeason(now)) return notYet;

  // Count each page once: React runs effects twice in development, and a second run on
  // the same page must not count as a second page.
  let views = Number(readStore(session, GIVING_BANNER_KEYS.views) || '0');
  if (readStore(session, GIVING_BANNER_KEYS.lastPath) !== pathname) {
    views += 1;
    writeStore(session, GIVING_BANNER_KEYS.views, String(views));
    writeStore(session, GIVING_BANNER_KEYS.lastPath, pathname);
  }
  if (views < FROM_BOOK_PAGE) return notYet;
  // The front page asks in the page itself (Derek, 2026-12-02: "i like the ones that are
  // embedded in the page, less of a hassle"). Not a held reason: the reader is asked there.
  if (isBookFrontPage(pathname)) return notYet;

  // Closing it hides it for 3 days (Derek, 2026-12-02: a week "seems too long"). From 20 November to 1 December it
  // came back the next day, and real readers closed it about nine times in ten.
  const dismissedAt = Number(readStore(local, GIVING_BANNER_KEYS.dismissedAt) || '0');
  const sinceClosed = now.getTime() - dismissedAt;
  const held: HeldReason | null = readStore(local, PLEDGED_KEY)
    ? 'pledged'
    : sinceClosed >= 0 && sinceClosed < CLOSED_FOR_MS
      ? 'closed_recently'
      : null;
  if (!held) return { show: true };

  // Once per visit and reason: a reader turning fifty pages is one reader.
  const report = readStore(session, GIVING_BANNER_KEYS.held) !== held;
  if (report) writeStore(session, GIVING_BANNER_KEYS.held, held);
  return { show: false, held, report };
}
