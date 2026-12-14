'use client';

import { useEffect } from 'react';

/**
 * Earns the reader pass (src/lib/reader-pass.ts, v3 #1935, #2020) in the background:
 * after two minutes with book pages visible, the server exchanges the start token the
 * web-origin Worker set on the first book page for a signed cookie that lets this browser
 * skip Cloudflare's door check on later visits, on this network. Renders nothing.
 *
 * Only on the main host, where the door check runs. A browser that already holds a
 * pass (or where the feature is off) asks at most once a day, so a reader costs one call
 * a day. When the Worker clears a pass from another network it also sets
 * sl_reader_reset, which lifts that daily wait so the reader can earn one here at once.
 */
const CHECKED_KEY = 'sl_reader_pass_checked_at';
const RECHECK_MS = 24 * 60 * 60 * 1000;
const RESET_COOKIE = 'sl_reader_reset';
const TICK_MS = 5000;
// The clock lives in sessionStorage so reading time adds up across books in one visit
// (each book has its own layout, which remounts this component). The server accepts a
// start token for six hours, so a clock older than that is dropped.
const CLOCK_KEY = 'sl_reader_pass_clock';
const CLOCK_MAX_AGE_MS = 6 * 60 * 60 * 1000 - 60_000;

type Clock = { startedAt: number; visibleMs: number; needMs: number };

function readClock(): Clock | null {
  try {
    const clock = JSON.parse(sessionStorage.getItem(CLOCK_KEY) || 'null') as Clock | null;
    if (!clock?.startedAt || Date.now() - clock.startedAt > CLOCK_MAX_AGE_MS) return null;
    return clock;
  } catch {
    return null;
  }
}

function saveClock(clock: Clock | null) {
  try {
    if (clock) sessionStorage.setItem(CLOCK_KEY, JSON.stringify(clock));
    else sessionStorage.removeItem(CLOCK_KEY);
  } catch {
    /* ignore */
  }
}

async function ask(body: object): Promise<{ has?: boolean; wait?: number; enabled?: boolean; noStart?: boolean } | null> {
  try {
    const r = await fetch('/api/reader-pass', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
    });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

export default function ReaderPass() {
  useEffect(() => {
    if (window.location.hostname !== 'sourcelibrary.org') return;
    // The door check never challenges a browser whose user agent says "Mobile"
    // (ops book-door-check.mjs), so a phone has no use for a pass.
    if (/Mobile/.test(navigator.userAgent)) return;
    try {
      if (document.cookie.split('; ').includes(`${RESET_COOKIE}=1`)) {
        localStorage.removeItem(CHECKED_KEY);
        document.cookie = `${RESET_COOKIE}=; Path=/; Max-Age=0; Secure; SameSite=Lax`;
      }
      const last = Number(localStorage.getItem(CHECKED_KEY) || 0);
      if (Date.now() - last < RECHECK_MS) return;
    } catch {
      // Storage blocked: ask anyway; the server answers cheaply when a pass is held.
    }

    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const remember = () => {
      try {
        localStorage.setItem(CHECKED_KEY, String(Date.now()));
      } catch {
        /* ignore */
      }
    };

    (async () => {
      let clock = readClock();
      if (!clock) {
        const first = await ask({ step: 'start' });
        if (cancelled || !first) return;
        // Held, signed in, or the feature is off: nothing to earn today.
        if (first.has || first.enabled === false) return remember();
        // No start token yet (arrived by in-app navigation): the next full book page sets one.
        if (first.noStart) return;
        clock = { startedAt: Date.now(), visibleMs: 0, needMs: (first.wait ?? 120) * 1000 + 2000 };
        saveClock(clock);
      }

      const running = clock;
      let claiming = false;
      timer = setInterval(async () => {
        if (document.visibilityState !== 'visible' || claiming) return;
        running.visibleMs += TICK_MS;
        saveClock(running);
        if (running.visibleMs < running.needMs) return;
        claiming = true;
        clearInterval(timer);
        const claimed = await ask({ step: 'claim' });
        // Whatever the answer, this clock is spent: a refused claim starts afresh next page.
        saveClock(null);
        if (!cancelled && claimed?.has) remember();
      }, TICK_MS);
    })();

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, []);

  return null;
}
