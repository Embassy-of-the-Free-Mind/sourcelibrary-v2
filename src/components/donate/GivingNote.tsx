'use client';

import { useSyncExternalStore } from 'react';
import Link from 'next/link';
import { trackEvent } from '@/lib/track-event';
import { useIsEmbedded, isTenantSubdomain } from '@/hooks/useEmbedContext';
import { showGivingNote } from '@/lib/giving-banner-gate';
import { useHeroAside } from '@/components/book/hero-aside-slot';

/**
 * A giving note that is part of a book's front page.
 *
 * The year-end banner (GivingSeasonBanner) is a bar over the page: it waits for the cookie
 * bar, and of the 217 addresses it reached in its first two days 199 closed it. This is the
 * same ask as part of the page (Derek, 2026-11-22: "We don't want to be annoying, but we do
 * want to make it easy for people to be involved"). Nothing to close, nothing covered.
 *
 * TWO PLACES, ONE AT A TIME, so a page never asks twice:
 *   - `hero`: the empty right side of the dark panel at the top, above the fold (Derek, the
 *     same day). Desktop only, and only while the title block leaves it room; the hero
 *     measures that (HeroVariants, hero-aside-slot.ts).
 *   - `page`: a card between About and Pages, wherever the hero has no room: every phone,
 *     and a desktop page with a long title or a wide cover.
 *
 * WHEN IT SHOWS is showGivingNote in src/lib/giving-banner-gate.ts: in season, to a browser
 * that has not pledged (on since 2026-11-22), or on a preview link at any time
 * (`?giving_note=1` on a book's slug URL). Checked in the
 * browser, like the banner, so cached HTML never carries it and the season check never
 * freezes into a cached render. Never inside a partner's reading room (tenant-lockdown.md:
 * a partner's page must not ask for money on our behalf).
 *
 * WHAT IS LOGGED: the two links, as `give_nav_click` with source `book_hero_note` or
 * `book_front_note` (each with `_preview` on a preview link), so the two places can be
 * compared. No view event: it would fire on every book front page. The number to set
 * clicks against is the front pages' pageviews.
 *
 * The heading is Derek's line from the banner; the sentence under it is the banner's.
 * Styling: in the hero, the action bar's dark panel and the header's outlined Donate
 * button, so "Read this book" stays the one solid button up there; in the page, the
 * neighbouring cards (`card`, the About heading's serif) and the banner's two links.
 * No new tokens.
 */

const HEAD = 'Help keep Source Library free for everyone.';
const BODY = 'There are no ads and no paywall here. Gifts from readers pay for the next translations.';

const never = () => () => {};

/** 'preview', 'live', or null when the note does not show. Browser only. */
function noteMode(): 'preview' | 'live' | null {
  if (isTenantSubdomain(window.location.host) || window.self !== window.top) return null;
  const preview = new URLSearchParams(window.location.search).has('giving_note');
  let local: Storage | undefined;
  try { local = window.localStorage; } catch { /* blocked site data: treated as empty */ }
  if (!showGivingNote({ now: new Date(), local, preview })) return null;
  return preview ? 'preview' : 'live';
}

export default function GivingNote({ placement }: { placement: 'hero' | 'page' }) {
  const embedded = useIsEmbedded();
  // Null on the server and in the first browser render (so cached HTML never carries the
  // note), then what the browser says. Nothing to subscribe to: it is decided once per page.
  const mode = useSyncExternalStore(never, noteMode, () => null);
  const hero = useHeroAside();

  if (embedded || !mode) return null;
  // The hero place while it is open, the page place once it has said closed, and neither
  // while it is still measuring.
  if (hero !== (placement === 'hero' ? 'open' : 'closed')) return null;

  const source = `${placement === 'hero' ? 'book_hero_note' : 'book_front_note'}${mode === 'preview' ? '_preview' : ''}`;
  const click = (url: string) => () => trackEvent('give_nav_click', { source, url });

  if (placement === 'hero') {
    return (
      <aside
        aria-label="Support Source Library"
        className="p-5"
        style={{ background: 'rgba(12,9,6,0.82)', border: '1px solid rgba(245,240,232,0.16)' }}
      >
        <p className="font-serif font-medium text-[22px] leading-snug" style={{ color: '#f7f2ea' }}>{HEAD}</p>
        <p className="mt-2 text-[14px] leading-relaxed" style={{ color: 'rgba(245,240,232,0.82)' }}>{BODY}</p>
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <Link
            href="/pledge"
            onClick={click('/pledge')}
            className="inline-flex items-center px-5 py-2 text-[14px] font-semibold text-white border border-white hover:bg-white hover:text-stone-900 transition-colors"
          >
            Make a pledge
          </Link>
          <Link
            href="/give"
            onClick={click('/give')}
            className="text-[14px] underline underline-offset-2 hover:opacity-80 transition-opacity"
            style={{ color: 'rgba(245,240,232,0.82)' }}
          >
            or give now
          </Link>
        </div>
      </aside>
    );
  }

  return (
    <aside aria-label="Support Source Library" style={{ background: '#f8f2ea' }} className="pb-10 md:pb-14">
      <div className="max-w-[var(--container-wide)] mx-auto px-6 md:px-12">
        <div className="card p-4 md:p-6 flex flex-col md:flex-row md:items-center gap-4 md:gap-10">
          <div className="flex-1">
            <p className="font-serif font-medium text-[19px] md:text-[24px] leading-snug" style={{ color: '#2b2620' }}>{HEAD}</p>
            <p className="mt-1 text-[14px] md:text-[16px] leading-relaxed" style={{ color: '#5c5546' }}>{BODY}</p>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Link
              href="/pledge"
              onClick={click('/pledge')}
              className="inline-flex items-center bg-accent-rust hover:bg-accent-gold-dark text-white font-semibold px-6 py-2.5 transition-colors"
            >
              Make a pledge
            </Link>
            <Link
              href="/give"
              onClick={click('/give')}
              className="text-sm font-semibold text-accent-rust hover:text-accent-gold-dark underline underline-offset-2"
            >
              or give now
            </Link>
          </div>
        </div>
      </div>
    </aside>
  );
}
