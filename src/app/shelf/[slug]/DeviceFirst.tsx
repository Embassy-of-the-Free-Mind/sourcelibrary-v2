'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/**
 * Puts the reader's own device first among the download boxes (iPhone, Android, Kindle). The server renders all
 * three in a fixed order, so the page is the same for everyone and can be cached; the order changes after load.
 * Children carry `data-device="ios" | "android" | "kindle"`.
 */
export default function DeviceFirst({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const ua = navigator.userAgent;
    // An iPad reports itself as a Macintosh; the touch check tells it from a Mac.
    const device = /Android/i.test(ua)
      ? 'android'
      : /Kindle|Silk/i.test(ua)
        ? 'kindle'
        : /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)
          ? 'ios'
          : null;
    if (!device || !ref.current) return;
    for (const el of Array.from(ref.current.children) as HTMLElement[]) {
      el.style.order = el.dataset.device === device ? '0' : '1';
    }
  }, []);
  return (
    <div ref={ref} className="flex flex-col">
      {children}
    </div>
  );
}
