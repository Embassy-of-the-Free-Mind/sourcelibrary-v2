'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { X } from 'lucide-react';
import { trackEvent } from '@/lib/track-event';
import { useIsEmbedded, isTenantSubdomain } from '@/hooks/useEmbedContext';
import { GIVE_CORPUS_STATS } from '@/lib/public-stats';
import {
  GIVING_BANNER_KEYS,
  checkGivingBanner,
  readStore as read,
  writeStore as write,
} from '@/lib/giving-banner-gate';
import FeedbackWidget from '@/components/feedback/FeedbackWidget';

/**
 * Year-end giving appeal on book pages, in the manner of Wikipedia's and the
 * Internet Archive's December banners: a short, direct note from the people who
 * run the library, shown where the readers are. Over the 30 days to 2026-10-29
 * /book/* drew 302,821 views and /give 89; the header button cannot close that
 * gap on its own.
 *
 * WHEN IT SHOWS — every condition must hold, and all are checked in the browser
 * after mount, so ISR-cached HTML never carries the banner and the date check
 * never freezes into a cached render:
 *   - inside the season (GIVING_SEASON), or a preview: `?giving_banner=1`
 *     shows the next message on every page load, `?giving_banner=<id>` shows that one. Preview events are
 *     recorded with source `book_banner_preview`, apart from the real ones;
 *   - not embedded: partner subdomain, /embed, /rooms or an iframe
 *     (tenant-lockdown.md — a partner's reading room must never ask for money
 *     on our behalf);
 *   - at the bottom of the screen. The site has had no cookie bar since
 *     2026-11-24 (#800), so nothing holds the banner back or sits under it;
 *   - from the reader's FIRST book page (FROM_BOOK_PAGE; the second until
 *     2026-11-23, which kept it from six readers in seven: most arrive from a
 *     search and read one page);
 *   - not on a book's front page (`/book/<id>`), which asks in the page itself
 *     (GivingNote; Derek, 2026-12-02: "i like the ones that are embedded in the
 *     page, less of a hassle");
 *   - not closed in the last 3 days (CLOSED_FOR_MS). From 2026-11-20 to 12-01 closing
 *     it hid it only until the next day, and real readers closed it about nine
 *     times in ten. On 2026-12-02 Derek agreed to a week, then found that too
 *     long ("that seems too long"); 3 days shipped before any reader saw the week.
 *
 * WHY IT DID NOT SHOW (`giving_banner_held`). In its first 19 hours the banner
 * reached 85 of the 10,407 addresses that opened a book page, and the log could
 * not say which condition held it back. A reader on a book page who
 * is not shown the banner now sends one `giving_banner_held` per visit with
 * `reason`: pledged or closed_recently (closed_today before 2026-12-02, cookie_bar before
 * 2026-11-23, when the cookie bar still held it back). Count it by address: the
 * readers a condition cost are the addresses with a held and no view.
 *
 * SEVEN MESSAGES, ONE PER VISIT (MESSAGES below). A reader keeps the same message
 * for the whole visit, so it does not change from page to page, and gets the
 * next one on their next visit, so nobody is shown the same appeal twice in a
 * row. A first-time reader starts at a random one, which makes the messages
 * comparable: every event carries `variant`, the message's id. A preview also
 * shows Previous and Next, which step through all of them in place.
 *
 * WHERE IT SENDS PEOPLE (Derek, 2026-11-20): the main button goes to /pledge,
 * where a reader names an amount and Derek writes to them; "or give now" goes
 * to /give. Monthly is a choice on both pages, so the banner has no monthly
 * link. A browser that has recorded a pledge is not asked again (PLEDGED_KEY).
 * The conditions themselves are checkGivingBanner in src/lib/giving-banner-gate.ts,
 * where a test can run them.
 *
 * The three book counts are GIVE_CORPUS_STATS (src/lib/public-stats.ts), shared
 * with /give and /pledge: the first version of this banner said 73,000 books
 * waiting while /give said 110,000. The other figures are /give's (the 93
 * percent sample; the Embassy's 3,000 unscanned books at about EUR 70 each) or
 * the vision letter's ($120,000 spent, $60,000 given); change those in both
 * places or neither. Derek set the byline on 2026-11-20: he is cofounder and
 * director of Source Library, not founder of the Embassy.
 * It deliberately names no campaign goal: the Wisdom Frontiers campaign is in
 * its quiet phase until 2027, and this asks only for ordinary gifts and pledges.
 *
 * Pinned to the bottom, not the top, because the reader is a full-height layout
 * (Reader2C) and an in-flow top banner would push it off screen.
 */

// The message held for this visit (sessionStorage) and the last one this
// browser was shown (localStorage), which is what the next visit moves on from.
const VISIT_MSG_KEY = GIVING_BANNER_KEYS.visitMessage;
const LAST_MSG_KEY = 'sl_giving_banner_last_msg';

interface BannerMessage {
  /** Recorded as `variant` on every banner event. Never rename one mid-season. */
  id: string;
  head: string;
  body: string;
  /** Phones get a short version: the banner sits over the text being read, and a
   *  long one covered more than half a 390px screen. */
  phone: string;
}

const MESSAGES: BannerMessage[] = [
  {
    // The head is Derek's line (2026-11-21). Ids are letters and underscores only:
    // /api/pledge drops any other `variant` (parsePledge in src/lib/pledges.ts).
    id: 'keep_free',
    head: 'Help keep Source Library free for everyone.',
    body: `There are no ads and no paywall here. ${GIVE_CORPUS_STATS.readable} books can already be read in English, each translation beside the page it came from, and gifts from readers pay for the next ones. Please give before the year ends.`,
    phone: 'No ads and no paywall. Gifts from readers pay for the next translations. Please give before the year ends.',
  },
  {
    id: 'renaissance',
    head: 'The last time the world translated its ancient wisdom, it sparked the Renaissance.',
    body: `Source Library is doing it again, in the open and free for everyone: ${GIVE_CORPUS_STATS.held} books in over fifty languages, ${GIVE_CORPUS_STATS.readable} of them already readable. A gift makes you part of the largest translation project in history. Please give before the year ends.`,
    phone: 'Source Library is doing it again, free for everyone. A gift makes you part of it. Please give before the year ends.',
  },
  {
    id: 'untranslated',
    head: 'Most of these books have never been translated.',
    // corpus-number-ok: the size of the sample behind the 1.7 percent on /give, not a count of our books
    body: 'In a random sample of 2,000 Latin works printed between 1480 and 1620, only 1.7 percent of those written in the Renaissance had ever been published in English. Source Library is translating them, and many can be read here in English for the first time, beside the original page. If you found something here that you could not read anywhere else, please give before the year ends.',
    phone: 'Only 1.7 percent of Renaissance Latin works have ever been published in English. We are translating them, free to read. Please give before the year ends.',
  },
  {
    id: 'waiting',
    head: `${GIVE_CORPUS_STATS.waiting} books are scanned and waiting.`,
    body: `They are in Latin, Greek, Arabic, Hebrew, Chinese, Sanskrit and Tibetan, and no one can read them in English yet. Another ${GIVE_CORPUS_STATS.readable} already can be read here, free. Your gift moves the next ones into English. Please give before the year ends.`,
    phone: 'No one can read them in English yet. Your gift moves the next ones into English. Please give before the year ends.',
  },
  {
    id: 'free',
    head: 'This library is free, and volunteers built it.',
    body: `No ads, no paywall: every translation sits beside the page it came from, for anyone to read and quote. Running it has cost over $120,000 so far, and donors have given $60,000. Next, we want to pay scholars to check the translations and bring ${GIVE_CORPUS_STATS.waiting} more books into English. If this library is useful to you, please give before the year ends.`,
    phone: 'It has cost over $120,000 so far; donors have given $60,000. If it is useful to you, please give before the year ends.',
  },
  {
    id: 'gifts',
    head: 'No ads and no paywall. This library runs on gifts.',
    body: 'Source Library is a project of the Embassy of the Free Mind in Amsterdam, and volunteers built it. Wikipedia and the Internet Archive stay free because their readers pay for them. This library can too. Please give before the year ends.',
    phone: 'Wikipedia stays free because its readers pay for it. This library can too. Please give before the year ends.',
  },
  {
    id: 'scan',
    // corpus-number-ok: the Embassy's own unscanned books, as on /give, not a count of ours
    head: 'About 3,000 books at the Embassy have never been scanned.',
    body: 'They are on the shelves of the Embassy of the Free Mind in Amsterdam. Scanning one costs about €70. Once it is scanned, it is translated and free to read here. Please give before the year ends.',
    phone: 'Scanning one costs about €70. Then it is translated and free to read here. Please give before the year ends.',
  },
];

/**
 * The message for this visit. `advance` skips the one held for the visit and
 * moves on, which is what a `?giving_banner=1` preview does on each page load.
 */
function pickMessage(advance: boolean): BannerMessage {
  const held = MESSAGES.find((m) => m.id === read(window.sessionStorage, VISIT_MSG_KEY));
  if (held && !advance) return held;
  const last = MESSAGES.findIndex((m) => m.id === read(window.localStorage, LAST_MSG_KEY));
  const index = last === -1 ? Math.floor(Math.random() * MESSAGES.length) : (last + 1) % MESSAGES.length;
  const message = MESSAGES[index];
  write(window.sessionStorage, VISIT_MSG_KEY, message.id);
  write(window.localStorage, LAST_MSG_KEY, message.id);
  return message;
}

export default function GivingSeasonBanner() {
  // useIsEmbedded sees /embed and /rooms paths on the first render, but learns
  // about a partner subdomain or an iframe only in its own effect, one render
  // later. Checking the host here as well means the banner can never flash on a
  // partner's reading room in that gap.
  const embedded = useIsEmbedded();
  const pathname = usePathname();
  const [shown, setShown] = useState<{ message: BannerMessage; source: string } | null>(null);
  useEffect(() => {
    if (embedded || isTenantSubdomain(window.location.host) || window.self !== window.top) {
      setShown(null);
      return;
    }
    if (shown) return;
    const preview = new URLSearchParams(window.location.search).get('giving_banner');
    const forced = !!preview;
    if (!forced) {
      const verdict = checkGivingBanner({
        now: new Date(),
        pathname: pathname ?? '',
        session: window.sessionStorage,
        local: window.localStorage,
      });
      if (!verdict.show) {
        if (verdict.held && verdict.report) {
          trackEvent('giving_banner_held', { source: 'book_banner', reason: verdict.held });
        }
        return;
      }
    }

    const message = forced
      ? MESSAGES.find((m) => m.id === preview) ?? pickMessage(true)
      : pickMessage(false);
    const source = forced ? 'book_banner_preview' : 'book_banner';
    setShown({ message, source });
    trackEvent('giving_banner_view', { source, variant: message.id });
    // Counts every book page the reader opens (pathname), once shown stays put.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedded, pathname]);

  if (!shown) return null;
  const { message, source } = shown;

  const dismiss = () => {
    // Closing a preview does not count as closing the banner: on 2026-11-21 a preview
    // closed after midnight hid the real banner from that browser for the whole day.
    if (source !== 'book_banner_preview') {
      write(window.localStorage, GIVING_BANNER_KEYS.dismissedAt, String(Date.now()));
    }
    trackEvent('giving_banner_dismiss', { source, variant: message.id });
    setShown(null);
  };

  // Preview only: step through every message in place, without reloading. The
  // visit's message moves with it, so a pledge made from a preview records the
  // message that was on screen. No event is sent for a step.
  const previewing = source === 'book_banner_preview';
  const position = MESSAGES.findIndex((m) => m.id === message.id);
  const step = (by: number) => {
    const next = MESSAGES[(position + by + MESSAGES.length) % MESSAGES.length];
    write(window.sessionStorage, VISIT_MSG_KEY, next.id);
    write(window.localStorage, LAST_MSG_KEY, next.id);
    setShown({ message: next, source });
  };

  return (
    <aside
      aria-label="A note from Source Library"
      className="fixed inset-x-0 bottom-0 z-50 pointer-events-none"
    >
      {/* A bar across the bottom edge under a rust rule, not a card floating over the
          page. From 1024px wide the note is on the left and the actions are a column on
          the right, which is a quarter shorter than the card was (it covered 227 of a
          769px screen); narrower than that the two stack. */}
      <div className="pointer-events-auto relative bg-[#f6f3ee] border-t-[3px] border-accent-rust shadow-[0_-10px_30px_rgba(0,0,0,0.22)] px-4 py-4 sm:px-8 sm:py-5">
        <button
          type="button"
          onClick={dismiss}
          aria-label="Close"
          className="absolute top-0.5 right-0.5 sm:top-1.5 sm:right-2 w-11 h-11 flex items-center justify-center text-stone-500 hover:text-stone-900"
        >
          <X className="w-4 h-4" />
        </button>
        <div className="mx-auto max-w-5xl lg:flex lg:items-center lg:gap-12 lg:pr-6">
          <div className="min-w-0 lg:flex-1">
            {previewing && (
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500 pr-8 mb-2">
                <span>
                  Preview: message {position + 1} of {MESSAGES.length}
                </span>
                <button
                  type="button"
                  onClick={() => step(-1)}
                  className="font-semibold text-stone-700 hover:text-stone-900 underline underline-offset-2"
                >
                  Previous
                </button>
                <button
                  type="button"
                  onClick={() => step(1)}
                  className="font-semibold text-stone-700 hover:text-stone-900 underline underline-offset-2"
                >
                  Next
                </button>
              </p>
            )}
            <p className="font-serif font-medium text-lg sm:text-[1.75rem] text-stone-900 leading-tight pr-8 lg:pr-0 mb-1.5">
              {message.head}
            </p>
            <p className="sm:hidden text-sm text-stone-700 leading-relaxed mb-3">{message.phone}</p>
            <p className="hidden sm:block max-w-[46rem] text-base text-stone-700 leading-relaxed">
              {message.body}
            </p>
            {/* The byline signs the note, directly under it. At this size `font-serif`
                is Newsreader (the Cormorant floor in globals.css). Hidden on a phone,
                where every line covers text being read. */}
            <p className="hidden sm:block font-serif italic text-base text-stone-600 mt-1.5 mb-3 lg:mb-0">
              Derek Lomas, cofounder and director · Source Library
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 lg:w-56 lg:flex-none lg:flex-col lg:flex-nowrap lg:items-stretch lg:gap-2">
            <Link
              href="/pledge"
              onClick={() => trackEvent('give_nav_click', { source, url: '/pledge', variant: message.id })}
              className="inline-flex items-center justify-center bg-accent-rust hover:bg-accent-gold-dark text-white font-semibold px-5 py-2.5 lg:py-3 lg:text-lg transition-colors"
            >
              Make a pledge
            </Link>
            <Link
              href="/give"
              onClick={() => trackEvent('give_nav_click', { source, url: '/give', variant: message.id })}
              className="text-sm font-semibold text-accent-rust hover:text-accent-gold-dark underline underline-offset-2 lg:text-center"
            >
              or give now
            </Link>
            {/* The two quiet controls sit together: closing, and the site's ordinary
                feedback form (the row it writes carries the page). On a narrow phone
                they wrap to a line of their own, as a pair. */}
            <span className="ml-auto flex items-center gap-3 text-xs text-stone-600 lg:ml-0 lg:justify-center lg:gap-4">
              <button type="button" onClick={dismiss} className="py-2 hover:text-stone-900 hover:underline">
                Not now
              </button>
              <FeedbackWidget label="Give feedback" className="py-2 hover:text-stone-900 hover:underline" />
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
}
