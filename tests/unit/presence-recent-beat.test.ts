import { describe, it, expect } from 'vitest';
import { beatIsRecent, RECENT_BEAT_MS, ACTIVE_WINDOW_MS, HEARTBEAT_MS } from '@/lib/presence';

// #1802: a page load skips its presence beat only when this browser beat for the same
// book under a minute ago. The doc is then still inside the active window, so the
// "reading now" count cannot drop. Every doubtful case beats.

const T = 1_800_000_000_000;
const s = (t: unknown, book: unknown) => JSON.stringify({ t, book });

describe('beatIsRecent', () => {
  it('skips a beat for the same book within the minute', () => {
    expect(beatIsRecent(s(T - 10_000, 'alchemy'), 'alchemy', T)).toBe(true);
    expect(beatIsRecent(s(T - 10_000, null), null, T)).toBe(true);
  });

  it('beats for another book, after the minute, or on anything odd', () => {
    expect(beatIsRecent(s(T - 10_000, 'a'), 'b', T)).toBe(false);
    expect(beatIsRecent(s(T - 10_000, 'a'), null, T)).toBe(false);
    expect(beatIsRecent(s(T - RECENT_BEAT_MS, 'a'), 'a', T)).toBe(false);
    expect(beatIsRecent(s(T + 5_000, 'a'), 'a', T)).toBe(false); // clock moved back
    expect(beatIsRecent(null, 'a', T)).toBe(false);
    expect(beatIsRecent('not json', 'a', T)).toBe(false);
    expect(beatIsRecent(s('soon', 'a'), 'a', T)).toBe(false);
    expect(beatIsRecent('null', 'a', T)).toBe(false);
  });

  it('keeps a skipped visitor inside the active window', () => {
    expect(RECENT_BEAT_MS).toBeLessThan(HEARTBEAT_MS);
    expect(RECENT_BEAT_MS + HEARTBEAT_MS).toBeLessThan(ACTIVE_WINDOW_MS);
  });
});
