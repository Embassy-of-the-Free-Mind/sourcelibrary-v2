/**
 * The detector's predicates. These are the pieces that decide whether a real
 * anomaly is reported, so they get pinned — a silently-widened allowlist here
 * would reproduce the nine-week blind spot the detector exists to close.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error — plain .mjs worker, no types
import {
  isUnexpectedHost,
  isSupposedlyBlocked,
  looksLikeEnumeration,
  looksLikeSpray,
  looksLikeDesktopSurge,
  deviceClass,
  medianOf,
  prefix16,
  SPRAY_MIN_READS,
  SPRAY_MIN_SHARE,
  EXPECTED_HOSTS,
  CONCENTRATION_THRESHOLD,
  PREFIX16_THRESHOLD,
  ENUMERATION_PAGES_PER_BOOK,
  SHOULD_BE_BLOCKED,
  BLOCKED_CONSUMER_CIDRS,
  REFUSED_SINCE,
  REFUSED_SINCE_MAX_AHEAD_MS,
  blockedNetworkLeaks,
  looksLikeSharedFingerprint,
  UA_FANOUT_ADDRESSES,
  looksLikeWalker,
  WALKER_MIN_BOOKS,
  TRIPWIRE_COLLECTION as WORKER_TRIPWIRE_COLLECTION,
  downloadFindings,
  accountsToPush,
  DOWNLOAD_DAILY_CAP,
  DOWNLOAD_CAP_STREAK_DAYS,
  DOWNLOAD_HEAVY_BOOKS_7D,
  ACCOUNT_REALERT_DAYS,
  ACCOUNT_GRADE,
  MEMBER_GRACE_MS,
  hasMemberBenefitsAt,
  apiBreadthFindings,
} from '../../scripts/workers/traffic-anomaly-alert.mjs';
import { BLOCKED_CIDR_LIST, isBlockedNetwork } from '@/lib/blocked-networks';
import { TRIPWIRE_COLLECTION } from '@/lib/tripwire';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PAID_GRACE_MS, membershipState, hasMemberBenefits } from '@/lib/membership-status';

describe('unexpected-host detection', () => {
  it('accepts only the hosts we deliberately serve readers from', () => {
    expect(isUnexpectedHost('sourcelibrary.org')).toBe(false);
    expect(isUnexpectedHost('bph.sourcelibrary.org')).toBe(false);
    expect(isUnexpectedHost('ficinosociety.org')).toBe(false);
  });

  it('flags a deployment host and any new alias', () => {
    // The bypass shape: a hostname on the same project, outside the CDN.
    expect(isUnexpectedHost('sourcelibrary-v2.vercel.app')).toBe(true);
    expect(isUnexpectedHost('sourcelibrary-v2-git-somebranch.vercel.app')).toBe(true);
    expect(isUnexpectedHost('somenewdomain.org')).toBe(true);
  });

  it('does not treat a missing host as an anomaly', () => {
    // Pre-#3438 rows carry no host; absence is unknown, not suspicious.
    expect(isUnexpectedHost(undefined)).toBe(false);
    expect(isUnexpectedHost(null)).toBe(false);
    expect(isUnexpectedHost('')).toBe(false);
  });

  it('keeps the allowlist small on purpose', () => {
    // Every added host is a surface nobody is watching. If this trips, the
    // question is whether the new host should serve readers at all.
    // 5 since 2026-10-20: bhutan is a tenant reading room (TENANT_ROOT_PATHS),
    // and every zone host is now probed for cf-ray (expected_host_outside_cdn).
    expect(EXPECTED_HOSTS.size).toBeLessThanOrEqual(5);
  });
});

describe('supposedly-blocked network detection', () => {
  it('covers the measured fleet range 43.172.0.0/15', () => {
    expect(isSupposedlyBlocked('43.172.195.0')).toBe(true);
    expect(isSupposedlyBlocked('43.173.181.0')).toBe(true);
  });

  it('covers the 2026-08-06 fleet operators', () => {
    expect(isSupposedlyBlocked('116.204.33.0')).toBe(true); // Huawei Cloud
    expect(isSupposedlyBlocked('150.5.132.0')).toBe(true); // Byteplus
    expect(isSupposedlyBlocked('82.157.9.0')).toBe(true); // Tencent AS45090
    expect(isSupposedlyBlocked('180.153.197.0')).toBe(true); // China Telecom /24
  });

  it('does not bleed into neighbouring space', () => {
    expect(isSupposedlyBlocked('43.171.195.0')).toBe(false);
    expect(isSupposedlyBlocked('43.174.195.0')).toBe(false);
    expect(isSupposedlyBlocked('143.172.195.0')).toBe(false);
    expect(isSupposedlyBlocked(null)).toBe(false);
    // Adjacent consumer space on the same ISPs must stay reachable.
    expect(isSupposedlyBlocked('180.153.198.0')).toBe(false);
    expect(isSupposedlyBlocked('112.65.213.0')).toBe(false);
  });

  /**
   * The detector's list is a hand-copy of the app's, because one is .mjs and
   * the other TypeScript. A detector watching a stale list reports silence and
   * means nothing — so the copy is pinned rather than trusted.
   */
  it('watches exactly what the app refuses', () => {
    const watched = new Set(SHOULD_BE_BLOCKED.flatMap((n: { cidrs: string[] }) => n.cidrs));
    const enforced = new Set(BLOCKED_CIDR_LIST);
    expect([...watched].filter((c) => !enforced.has(c))).toEqual([]);
    expect([...enforced].filter((c) => !watched.has(c))).toEqual([]);
  });

  it('agrees with the app on specific addresses', () => {
    for (const ip of ['116.204.33.7', '43.172.195.14', '82.157.9.1', '180.153.197.44', '31.223.11.9', '73.106.56.4']) {
      expect(isSupposedlyBlocked(ip)).toBe(isBlockedNetwork(ip));
    }
  });
});

describe('a refused network still reading', () => {
  const T = '2026-12-10T19:10:00Z';
  const table = { '23.230.49.0/24': T };
  const at = (iso: string, ip = '23.230.49.0', host: string | null = 'sourcelibrary.org') => ({ ip, host, timestamp: new Date(iso) });
  const now = Date.parse('2026-12-10T21:17:00Z');

  it('a new prefix with only reads from before the block does not page', () => {
    expect(blockedNetworkLeaks([at('2026-12-10T05:00:00Z'), at('2026-12-10T19:09:59Z')], now, table)).toEqual([]);
  });

  it('a read after the block pages, counting only the reads after it', () => {
    const reads = [at('2026-12-10T05:00:00Z'), at(T), at('2026-12-10T20:00:00Z', '23.230.49.0', null)];
    expect(blockedNetworkLeaks(reads, now, table)).toEqual([
      { label: 'consumer /24s reading as enumeration', n: 2, hosts: [{ host: 'sourcelibrary.org', n: 1 }, { host: '?', n: 1 }] },
    ]);
  });

  it('a leak days after the block pages on every read in the window', () => {
    const reads = [at('2026-12-19T22:00:00Z'), at('2026-12-20T09:00:00Z')];
    expect(blockedNetworkLeaks(reads, Date.parse('2026-12-20T21:17:00Z'), table)[0].n).toBe(2);
  });

  it('a prefix without a time is checked as before, beside one that has a time', () => {
    const reads = [at('2026-12-10T05:00:00Z'), at('2026-12-10T05:00:00Z', '180.153.197.0'), at('2026-12-10T05:00:00Z', '116.204.33.0')];
    expect(blockedNetworkLeaks(reads, now, table).map((l: { n: number }) => l.n)).toEqual([1, 1]);
    expect(blockedNetworkLeaks(reads, now, {}).reduce((s: number, l: { n: number }) => s + l.n, 0)).toBe(3);
  });

  it('an unreadable time, or one more than a day ahead, silences nothing', () => {
    for (const bad of ['soon', '', '2027-12-10T19:10:00Z', '2026-12-11T21:18:00Z']) {
      expect(blockedNetworkLeaks([at('2026-12-10T20:00:00Z')], now, { '23.230.49.0/24': bad })).toHaveLength(1);
    }
  });

  it('before its release a listed prefix is not yet refused, so its reads are not a leak', () => {
    expect(blockedNetworkLeaks([at('2026-12-10T15:00:00Z')], Date.parse('2026-12-10T15:17:00Z'), table)).toEqual([]);
  });

  it('every time belongs to a listed prefix and is readable', () => {
    const listed = new Set(SHOULD_BE_BLOCKED.flatMap((n: { cidrs: string[] }) => n.cidrs));
    for (const [cidr, t] of Object.entries(REFUSED_SINCE)) {
      expect(listed.has(cidr), `${cidr} is in REFUSED_SINCE but not refused`).toBe(true);
      expect(String(t), cidr).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      expect(Number.isNaN(Date.parse(String(t))), cidr).toBe(false);
      // A mistyped later date would hide reads for a day when it comes round. Time only makes this pass more.
      expect(Date.parse(String(t)), `${cidr}: more than a day ahead`).toBeLessThanOrEqual(Date.now() + REFUSED_SINCE_MAX_AHEAD_MS);
    }
  });

  it('every /24 added by hand says when its block went live', () => {
    const before = ['180.153.197.0/24', '140.206.235.0/24', '140.206.236.0/24', '112.65.211.0/24', '112.65.212.0/24'];
    const missing = BLOCKED_CONSUMER_CIDRS.filter((c: string) => !before.includes(c) && !Object.hasOwn(REFUSED_SINCE, c));
    expect(missing, 'add the release time to REFUSED_SINCE in traffic-anomaly-alert.mjs, or the alarm pages for a day').toEqual([]);
  });
});

describe('concentration thresholds', () => {
  it('sits well above a shared NAT and well below the observed fleet', () => {
    // Fleet /24s ran ~3,800-5,900 reads/24h each; genuine reader networks sit
    // in the low hundreds. A threshold inside that gap is the whole point.
    expect(CONCENTRATION_THRESHOLD).toBeGreaterThan(500);
    expect(CONCENTRATION_THRESHOLD).toBeLessThan(3800);
  });

  it('has a /16 threshold inside the measured gap', () => {
    // Below the quietest fleet /16 (2,287 reads/24h) so a rotating fleet trips
    // it, and above the loudest genuine /16 left after the block (938) so a
    // real network does not. Both numbers measured 2026-08-06.
    expect(PREFIX16_THRESHOLD).toBeLessThan(2287);
    expect(PREFIX16_THRESHOLD).toBeGreaterThan(938);
  });

  it('can fire below the per-/24 threshold, which is the entire point', () => {
    // The fleet's /24s sat far under CONCENTRATION_THRESHOLD by design. If the
    // /16 bar were raised above it, this check would only ever repeat check 1.
    expect(PREFIX16_THRESHOLD).toBeLessThan(CONCENTRATION_THRESHOLD);
  });
});

describe('enumeration vs reading', () => {
  it('calls the fleet enumeration', () => {
    // Measured 2026-08-02..06: ~1.4-1.8 pages per book across thousands.
    expect(looksLikeEnumeration(6032, 3331)).toBe(true);
    expect(looksLikeEnumeration(28595, 8605)).toBe(true);
  });

  it('does NOT call a devoted reader a fleet', () => {
    // 31.223.11.0 (TurkNet, consumer): 2,170 reads across 68 books, ~32 each.
    // A volume-only rule blocks this person; this is why the ratio exists.
    expect(looksLikeEnumeration(2170, 68)).toBe(false);
    expect(isBlockedNetwork('31.223.11.9')).toBe(false);
  });

  it('refuses to judge a network that has barely read anything', () => {
    // Too few books to tell a shape from noise — say nothing rather than guess.
    expect(looksLikeEnumeration(19, 19)).toBe(false);
    expect(looksLikeEnumeration(100, 0)).toBe(false);
  });

  it('keeps the ratio inside the measured gap', () => {
    expect(ENUMERATION_PAGES_PER_BOOK).toBeGreaterThan(1.8);
    expect(ENUMERATION_PAGES_PER_BOOK).toBeLessThan(32);
  });
});

describe('proxy-pool (spray) detection', () => {
  it('recognises the 2026-08-06 pool', () => {
    // 183.199.x.x: 254 reads across 153 /24s. No per-unit threshold sees this.
    expect(looksLikeSpray(254, 153)).toBe(true);
    expect(looksLikeSpray(215, 113)).toBe(true);
    // And it fires far below the /16 volume bar, which is the entire point.
    expect(254).toBeLessThan(PREFIX16_THRESHOLD);
  });

  it('does not fire on a network of actual readers', () => {
    // 31.223.x.x in the same window: 411 reads from 8 /24s — 51 each.
    expect(looksLikeSpray(411, 8)).toBe(false);
    // A busy /16 with many /24s but real per-network volume is not a pool.
    expect(looksLikeSpray(5000, 50)).toBe(false);
  });

  it('refuses to judge a handful of networks', () => {
    // Two /24s with one read each is noise, not a pool.
    expect(looksLikeSpray(2, 2)).toBe(false);
    expect(looksLikeSpray(0, 0)).toBe(false);
  });

  it('keeps both alert floors, so it fires on neither quiet nor busy nights alone', () => {
    expect(SPRAY_MIN_READS).toBeGreaterThan(0);
    expect(SPRAY_MIN_SHARE).toBeGreaterThan(0);
    expect(SPRAY_MIN_SHARE).toBeLessThan(1);
  });
});

describe('prefix16', () => {
  it('rolls a /24 up to its /16', () => {
    expect(prefix16('116.204.33.0')).toBe('116.204.x.x');
    expect(prefix16('1.92.219.0')).toBe('1.92.x.x');
  });

  // This case previously asserted that an IPv6 address returns null, and it
  // passed for a year — pinning the defect rather than the behaviour. Dropping
  // every v6 address before the /16 and spray checks meant that on 2026-09-20
  // 5,857 addresses carrying 11,430 reads (17.5% of a 24h window) were
  // invisible to the instrument built to see exactly that shape. A test that
  // says "this input produces nothing" is only a guard if producing nothing is
  // the intent; here it was an unhandled branch wearing a green tick.
  it('buckets IPv6 by allocation instead of discarding it', () => {
    expect(prefix16('2a02:c7f:1234::1')).toBe('2a02:c7f::x');
    expect(prefix16('2800:bf0:82:abc::1')).toBe('2800:bf0::x');
  });

  it('groups addresses in the same v6 allocation and separates different ones', () => {
    expect(prefix16('2800:484:1::1')).toBe(prefix16('2800:484:9f::2'));
    expect(prefix16('2800:484:1::1')).not.toBe(prefix16('2800:bf0:1::1'));
  });

  it('returns null for a value that is not an address at all', () => {
    expect(prefix16(null)).toBe(null);
    expect(prefix16('')).toBe(null);
    expect(prefix16('not-an-ip')).toBe(null);
  });
});

/**
 * The fingerprint axis (#4947). Added after a rented residential proxy pool
 * read 149,296 pages over three weeks while every network-based check stayed
 * silent — its loudest operator was 2.5% of its own traffic, so there was no
 * network to threshold. These pin the MEASURED sizing; an edit that rounds
 * these numbers off re-opens the blind spot.
 */
describe('shared-fingerprint (proxy pool) detection', () => {
  // Measured 2026-09-20, 24h at the peak.
  const FLEET = { addrs: 45054, reads: 63000, share: 0.87 };
  // Widest GENUINE single-UA fan-out in any 24h window, Sep 1-20, after
  // excluding the Lightpanda rows (bot traffic that was stored as human).
  const WIDEST_REAL_DAY = 1292;

  it('fires on the measured pool', () => {
    expect(looksLikeSharedFingerprint(FLEET.addrs, FLEET.reads, FLEET.share)).toBe(true);
  });

  it('would have fired on 2026-09-09, ten days before anyone noticed', () => {
    expect(looksLikeSharedFingerprint(3198, 2400, 0.25)).toBe(true);
  });

  it('does NOT fire on the widest genuine browser population measured', () => {
    // The negative control. If this starts passing, the bar has drifted below
    // real traffic and the check will begin flagging readers.
    expect(looksLikeSharedFingerprint(WIDEST_REAL_DAY, 5000, 0.4)).toBe(false);
    expect(UA_FANOUT_ADDRESSES).toBeGreaterThan(WIDEST_REAL_DAY);
  });

  it('needs volume and share, not fan-out alone', () => {
    expect(looksLikeSharedFingerprint(50000, 100, 0.9)).toBe(false);
    expect(looksLikeSharedFingerprint(50000, 50000, 0.01)).toBe(false);
  });

  it('does not reintroduce the reads-per-address discriminator', () => {
    // The trap: site bounce is 92.8%, so GENUINE strings run 1.01-1.26
    // reads/address while the measured pool ran 1.77. A rule keyed on "a pool
    // reads once per address" flags readers and clears the pool. A pool
    // reading three pages per address must still fire.
    expect(looksLikeSharedFingerprint(10000, 30000, 0.5)).toBe(true);
  });
});

// #5995 — breadth per (UA, /24). Cases are measured rows from 2026-09-22..10-06.
describe('wide-shallow walker', () => {
  it('flags the AS401560 fleet shape (151 books, 181 reads in a day)', () => {
    expect(looksLikeWalker(181, 151)).toBe(true);
  });
  it('flags the WARP walker (193 books, 221 reads)', () => {
    expect(looksLikeWalker(221, 193)).toBe(true);
  });
  // Wide AND deep is a reader working through a shelf, not a walker.
  it('does not flag a wide deep reader (68 books, 305 reads; 60 books, 920 reads)', () => {
    expect(looksLikeWalker(305, 68)).toBe(false);
    expect(looksLikeWalker(920, 60)).toBe(false);
  });
  // The reader p99.9 is 26 books/day: below the floor, shape is not judged at all.
  it('does not judge breadth below the floor, however shallow', () => {
    expect(looksLikeWalker(WALKER_MIN_BOOKS - 1, WALKER_MIN_BOOKS - 1)).toBe(false);
  });
  it('reads the same tripwire collection the route writes', () => {
    expect(WORKER_TRIPWIRE_COLLECTION).toBe(TRIPWIRE_COLLECTION);
  });
});

describe('desktop surge (#8353)', () => {
  const base = { desktopBase: 13000, phoneBase: 2000 };
  it('fires on a desktop jump phones did not see', () => {
    expect(looksLikeDesktopSurge({ ...base, desktop: 80000, phone: 2100 })).toBe(true);
  });
  it('stays quiet for an audience, which shows up on phones too', () => {
    expect(looksLikeDesktopSurge({ ...base, desktop: 80000, phone: 9000 })).toBe(false);
  });
  it('stays quiet on a normal day and on a small jump from a small base', () => {
    expect(looksLikeDesktopSurge({ ...base, desktop: 14000, phone: 2000 })).toBe(false);
    expect(looksLikeDesktopSurge({ desktopBase: 100, phoneBase: 50, desktop: 900, phone: 50 })).toBe(false);
  });
  it('sorts devices by what the user agent claims', () => {
    expect(deviceClass('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)')).toBe('phone');
    expect(deviceClass('Mozilla/5.0 (Linux; Android 14; Pixel 8)')).toBe('phone');
    expect(deviceClass('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('desktop');
    expect(deviceClass('Mozilla/5.0 (X11; Linux x86_64)')).toBe('other');
  });
  it('a median keeps a one-day surge out of the baseline', () => {
    expect(medianOf([13000, 14000, 95000, 12000, 15000, 13500, 14500])).toBe(14000);
  });
});

describe('loopback is not an exposed host (#8353)', () => {
  it('ignores a local dev server, with or without a port', () => {
    for (const h of ['127.0.0.1', 'localhost', 'localhost:3000', '127.0.0.1:3000', '::1']) expect(isUnexpectedHost(h)).toBe(false);
  });
  it('still flags a real outside host, including one that only looks local', () => {
    for (const h of ['sourcelibrary-v2.vercel.app', 'localhost.evil.example', '127.0.0.1.evil.example']) expect(isUnexpectedHost(h)).toBe(true);
  });
});

describe('per-account downloads (#2041)', () => {
  // The shapes are the ones measured on 2026-12-09: account ff6e34 on 1 December
  // (1,101 books in a day through an uncapped format), the same account a week
  // later (exactly 20 a day), and the heaviest ordinary downloader of the month.
  const walkedThrough = { user_id: 'a', books_24h: 1101, books_7d: 1501, cap_days: 2, exempt: null };
  const atTheCapDaily = { user_id: 'b', books_24h: 20, books_7d: 80, cap_days: 4, exempt: null };
  const keenReader = { user_id: 'c', books_24h: 10, books_7d: 36, cap_days: 0, exempt: null };

  it('the alarm and the download route agree on the cap', () => {
    const src = readFileSync(fileURLToPath(new URL('../../src/lib/download-cap.ts', import.meta.url)), 'utf8');
    expect(Number(src.match(/DAILY_FREE_BOOK_CAP = (\d+)/)?.[1])).toBe(DOWNLOAD_DAILY_CAP);
  });
  it('more books in a day than the cap allows is an uncapped door', () => {
    const f = downloadFindings([walkedThrough, atTheCapDaily, keenReader]);
    expect(f.over.map((a: { user_id: string }) => a.user_id)).toEqual(['a']);
  });
  it('the full cap on several days is found, and one day at the cap is not', () => {
    const f = downloadFindings([atTheCapDaily, { ...atTheCapDaily, user_id: 'd', cap_days: 1, books_7d: 25 }]);
    expect(f.streak.map((a: { user_id: string }) => a.user_id)).toEqual(['b']);
  });
  it('an ordinary heavy downloader is left alone', () => {
    const f = downloadFindings([keenReader]);
    expect([...f.over, ...f.streak, ...f.heavy, ...f.exempt]).toEqual([]);
  });
  it('staff and members are named apart, never flagged', () => {
    const f = downloadFindings([{ ...walkedThrough, exempt: 'staff' }, { ...atTheCapDaily, exempt: 'member' }]);
    expect(f.over).toEqual([]);
    expect(f.streak).toEqual([]);
    expect(f.exempt).toHaveLength(2);
  });
  it('the bars sit exactly where the constants say', () => {
    const at = (books_7d: number, cap_days: number) => downloadFindings([{ user_id: 'x', books_24h: 5, books_7d, cap_days, exempt: null }]);
    expect(at(DOWNLOAD_HEAVY_BOOKS_7D, 0).heavy).toHaveLength(1);
    expect(at(DOWNLOAD_HEAVY_BOOKS_7D - 1, 0).heavy).toHaveLength(0);
    expect(at(40, DOWNLOAD_CAP_STREAK_DAYS).streak).toHaveLength(1);
    expect(at(40, DOWNLOAD_CAP_STREAK_DAYS - 1).streak).toHaveLength(0);
    const exactlyTheCap = downloadFindings([{ user_id: 'x', books_24h: DOWNLOAD_DAILY_CAP, books_7d: 20, cap_days: 1, exempt: null }]);
    expect(exactlyTheCap.over).toHaveLength(0);
  });
  it('an account past the cap is reported as that, whatever else it also is', () => {
    const f = downloadFindings([{ user_id: 'x', books_24h: 21, books_7d: 200, cap_days: 5, exempt: null }]);
    expect(f.over).toHaveLength(1);
    expect(f.streak).toHaveLength(0);
    expect(f.heavy).toHaveLength(0);
  });

  const now = Date.parse('2026-12-09T12:00:00Z');
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const ids = (list: Array<{ user_id: string }>) => list.map((f) => f.user_id);
  it('pushes an account once, a second account when it appears, and the first again after the re-alert window', () => {
    const found = [{ user_id: 'a', line: 'x', grade: ACCOUNT_GRADE.capped }, { user_id: 'b', line: 'y', grade: ACCOUNT_GRADE.capped }, { user_id: 'a', line: 'again', grade: ACCOUNT_GRADE.heavy }];
    expect(ids(accountsToPush(found, {}, now))).toEqual(['a', 'b']);
    expect(ids(accountsToPush(found, { a: { at: ago(0.1), grade: ACCOUNT_GRADE.capped } }, now))).toEqual(['b']);
    const seen = { a: { at: ago(ACCOUNT_REALERT_DAYS + 1), grade: ACCOUNT_GRADE.capped }, b: { at: ago(0.1), grade: ACCOUNT_GRADE.capped } };
    expect(ids(accountsToPush(found, seen, now))).toEqual(['a']);
  });
  it('an account that gets worse is pushed at once, not after the window', () => {
    const seen = { a: { at: ago(0.5), grade: ACCOUNT_GRADE.heavy } };
    expect(ids(accountsToPush([{ user_id: 'a', line: 'x', grade: ACCOUNT_GRADE.over }], seen, now))).toEqual(['a']);
    expect(ids(accountsToPush([{ user_id: 'a', line: 'x', grade: ACCOUNT_GRADE.heavy }], seen, now))).toEqual([]);
  });
  it('an account still past the cap is pushed again each day, and not each hour', () => {
    const over = [{ user_id: 'a', line: 'x', grade: ACCOUNT_GRADE.over }];
    expect(ids(accountsToPush(over, { a: { at: ago(1 / 24), grade: ACCOUNT_GRADE.over } }, now))).toEqual([]);
    expect(ids(accountsToPush(over, { a: { at: ago(1.1), grade: ACCOUNT_GRADE.over } }, now))).toEqual(['a']);
  });

  it('decides membership as the download route does, renewal grace included', () => {
    expect(MEMBER_GRACE_MS).toBe(PAID_GRACE_MS);
    const cases = [
      { active: true, expiresAt: null },
      { active: true, expiresAt: ago(1) },   // lapsed yesterday: still inside the grace
      { active: true, expiresAt: ago(4) },   // past the grace
      { active: false, expiresAt: ago(-30) },
      { student: { expiresAt: ago(-30) } },
      { student: { expiresAt: ago(1) } },
      { joined: true },
      null,
    ];
    for (const m of cases) expect(hasMemberBenefitsAt(m, now)).toBe(hasMemberBenefits(membershipState(m, now).kind));
    expect(hasMemberBenefitsAt(cases[1], now)).toBe(true);
    expect(hasMemberBenefitsAt(cases[2], now)).toBe(false);
  });
});

// Measured on production api_usage, anonymous rows on the book routes (#1470 round 4).
describe('apiBreadthFindings: wide and shallow through the API, per disguise', () => {
  const pool = { ua: 'Mozilla/5.0 (X11; Linux x86_64) ... Chrome/156.0.0.0', books: 2070, calls: 2091, pages: 17645, addrs: 1010 };
  const poolFirefox = { ua: 'Firefox/159.0 (Windows)', books: 235, calls: 235, pages: 1681, addrs: 109 };
  const busiestOrdinary = { ua: 'Chrome/158 (Linux)', books: 36, calls: 37, pages: 323, addrs: 35 };

  it('flags the 2026-12-07 pool and its Firefox string, widest first', () => {
    const out = apiBreadthFindings([poolFirefox, busiestOrdinary, pool]);
    expect(out.map((r) => r.ua)).toEqual([pool.ua, poolFirefox.ua]);
  });

  it('leaves the busiest ordinary day alone (36 books)', () => {
    expect(apiBreadthFindings([busiestOrdinary])).toEqual([]);
  });

  it('a viral crowd is deep, not wide: 40,000 calls on 120 books is not flagged', () => {
    expect(apiBreadthFindings([{ ua: 'Chrome/158', books: 120, calls: 40000, pages: 300000, addrs: 9000 }])).toEqual([]);
  });

  it('many books read in depth is a reader population, not a pool', () => {
    expect(apiBreadthFindings([{ ua: 'Chrome/158', books: 400, calls: 2400, pages: 9000, addrs: 300 }])).toEqual([]);
  });
});
