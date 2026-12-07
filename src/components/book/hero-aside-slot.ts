import { useSyncExternalStore } from 'react';

/**
 * Whether the book hero has room, right now, for something beside the title.
 *
 * The hero (HeroVariants) measures the space to the right of the title block and says so
 * here. Whatever is offered for that space shows only while it is `open`, and the same thing
 * offered further down the page shows only once the hero has said `closed`. Until the hero
 * has measured, it is `unknown` and neither shows, so nothing appears in one place and then
 * jumps to the other. One page has one hero, so one value for the page is enough.
 */
export type HeroAside = 'unknown' | 'open' | 'closed';

let state: HeroAside = 'unknown';
const listeners = new Set<() => void>();

export function setHeroAside(next: HeroAside) {
  if (next === state) return;
  state = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** `unknown` on the server and until the hero has measured. */
export function useHeroAside(): HeroAside {
  return useSyncExternalStore(subscribe, () => state, () => 'unknown' as const);
}
