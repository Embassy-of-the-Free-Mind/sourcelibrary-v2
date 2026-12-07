'use client';

import { useCallback, useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { useReportWebVitals } from 'next/web-vitals';
import { useIsEmbedded } from '@/hooks/useEmbedContext';
import { trackEvent } from '@/lib/track-event';
import {
  ENGAGED_MAX_MS, ENGAGED_MIN_MS, depthPercent, deviceClass, isReferred, isScrollDepthRoute, routePattern,
} from '@/lib/page-measures';

/**
 * First-party page measures (#804). Mounted once in the root layout.
 *
 * 1. Web vitals. LCP, CLS and INP for a page load, sent once when the page is first
 *    hidden. The row carries the route pattern of the address the load began on, the
 *    device class, and whether the visit was referred. `softNavs` is how many in-site
 *    navigations happened before the send: CLS and INP keep adding up across them, so
 *    read layout shift per route from rows where it is 0.
 * 2. Scroll depth. One number on leaving the homepage, a book front page or a
 *    collection page: the lowest point that was on screen, as a share of the page.
 * 3. Clicks on links marked `data-track-event` in server-rendered pages ("Read this
 *    book" on a book front page).
 * 4. Engaged time (#850). How long each page was on screen with the window in focus,
 *    sent when the page is hidden or left. The timer is a variable in this component:
 *    it is gone when the page is.
 *
 * Nothing is stored in the browser, and the measure rows hold no id, so this needs no consent.
 * Automated browsers (`navigator.webdriver`), /admin, the offline reader and partner
 * reading rooms send nothing.
 */

function skip(pathname: string | null): boolean {
  if (!pathname) return true;
  if (pathname.startsWith('/admin') || pathname.startsWith('/local/') || pathname.includes('/api/')) return true;
  try {
    return navigator.webdriver === true;
  } catch {
    return false;
  }
}

export default function PageMeasures() {
  const pathname = usePathname();
  const isEmbedded = useIsEmbedded();
  const embedded = useRef(isEmbedded);
  useEffect(() => {
    embedded.current = isEmbedded;
  }, [isEmbedded]);

  const vitals = useRef<{ lcp?: number; cls?: number; inp?: number }>({});
  const landing = useRef<{ route: string; referred: boolean; path: string } | null>(null);
  const softNavs = useRef(0);
  const lastPath = useRef<string | null>(null);
  const vitalsSent = useRef(false);

  const onMetric = useCallback((metric: { name: string; value: number }) => {
    if (metric.name === 'LCP') vitals.current.lcp = Math.round(metric.value);
    else if (metric.name === 'INP') vitals.current.inp = Math.round(metric.value);
    else if (metric.name === 'CLS') vitals.current.cls = Math.round(metric.value * 1000) / 1000;
  }, []);
  useReportWebVitals(onMetric);

  // Web vitals: remember where the load began, then send once on the first hide.
  useEffect(() => {
    landing.current = {
      path: window.location.pathname,
      route: routePattern(window.location.pathname),
      referred: isReferred(document.referrer, window.location.host, window.location.search),
    };
    const send = () => {
      if (vitalsSent.current || embedded.current || !landing.current || skip(landing.current.path)) return;
      const { lcp, cls, inp } = vitals.current;
      if (lcp === undefined && cls === undefined && inp === undefined) return;
      vitalsSent.current = true;
      trackEvent('web_vitals', {
        route: landing.current.route,
        device: deviceClass(navigator.userAgent),
        referred: landing.current.referred,
        softNavs: softNavs.current,
        lcp,
        cls,
        inp,
      });
    };
    // On `window`, not `document`: the web-vitals library reports its final values from
    // its own hide listeners, and a listener here runs after all of them.
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') send();
    };
    window.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', send);
    return () => {
      window.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', send);
    };
  }, []);

  useEffect(() => {
    if (lastPath.current !== null && lastPath.current !== pathname) softNavs.current += 1;
    lastPath.current = pathname;
  }, [pathname]);

  // Scroll depth: one number per leave, on three kinds of page.
  useEffect(() => {
    const route = routePattern(pathname);
    if (!isScrollDepthRoute(route) || skip(pathname)) return;
    let maxBottom = 0;
    let height = 0;
    let sent = false;
    const read = () => {
      const el = document.scrollingElement || document.documentElement;
      height = el.scrollHeight;
      maxBottom = Math.max(maxBottom, window.scrollY + window.innerHeight);
    };
    const send = () => {
      if (sent || embedded.current) return;
      const depth = depthPercent(maxBottom, height);
      if (depth === null) return;
      sent = true;
      trackEvent('scroll_depth', {
        route,
        device: deviceClass(navigator.userAgent),
        referred: landing.current?.referred ?? false,
        depth,
      });
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') return;
      read();
      send();
    };
    const onPageHide = () => {
      read();
      send();
    };
    read();
    // Read again once the page has its images and late sections, so a reader who
    // never scrolls is measured against the full height.
    const settle = window.setTimeout(read, 2000);
    window.addEventListener('scroll', read, { passive: true });
    window.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.clearTimeout(settle);
      window.removeEventListener('scroll', read);
      window.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      // An in-site navigation: the new page is already in the document, so send the
      // last values read on the page being left.
      send();
    };
  }, [pathname]);

  // Engaged time: the stretch a page is visible and focused, sent on hide and on leave.
  useEffect(() => {
    if (skip(pathname)) return;
    const path = pathname as string;
    let total = 0;
    let since: number | null = null;
    const active = () => document.visibilityState === 'visible' && document.hasFocus();
    const start = () => {
      if (since === null && active()) since = performance.now();
    };
    const pause = () => {
      if (since === null) return;
      total += performance.now() - since;
      since = null;
    };
    const flush = () => {
      pause();
      const ms = Math.min(Math.round(total), ENGAGED_MAX_MS);
      if (ms < ENGAGED_MIN_MS || embedded.current) return;
      total = 0;
      trackEvent('engaged_time', { path, ms });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
      else start();
    };
    start();
    window.addEventListener('focus', start);
    window.addEventListener('blur', pause);
    window.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('focus', start);
      window.removeEventListener('blur', pause);
      window.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      // An in-site navigation: send the time spent on the page being left.
      flush();
    };
  }, [pathname]);

  // Clicks on marked links in server-rendered pages.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const el = (e.target as Element | null)?.closest?.('[data-track-event]');
      if (!el || embedded.current || skip(window.location.pathname)) return;
      if (el.getAttribute('data-track-event') !== 'read_book_click') return;
      trackEvent('read_book_click', {
        bookId: el.getAttribute('data-track-book') || undefined,
        source: el.getAttribute('data-track-source') || undefined,
      });
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  return null;
}
