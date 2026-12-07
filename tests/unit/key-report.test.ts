import { describe, it, expect } from 'vitest';
import { buildKeyReport, scopeKey, type KeyReportInput, type ReportKey } from '@/lib/dataset/key-report';

const now = new Date('2026-11-24T12:00:00Z');
const day = 24 * 3600 * 1000;
const key = (o: Partial<ReportKey>): ReportKey => ({
  id: o.name ?? 'k', name: 'k', tier: 'partner', status: 'active', pages_per_day: 5000,
  expires_at: new Date(now.getTime() + 90 * day), purpose: 'research', pages_served_total: 0, pages_served_window: 0, ...o,
});
const base = (keys: ReportKey[], o: Partial<KeyReportInput> = {}): KeyReportInput => ({
  now, days: 7, keys, library_pages: 1000, scope_pages: {}, refused_rows: [], pending_requests: [], ...o,
});

describe('buildKeyReport', () => {
  it('a well-held key and an explorer key raise no held flag', () => {
    const r = buildKeyReport(base([key({ name: 'good' }), key({ name: 'free', tier: 'explorer', pages_per_day: 2000, expires_at: null, purpose: null })]));
    expect(r.held).toEqual({ no_page_cap: [], no_expiry: [], no_purpose: [], expiring_soon: [], share_of_scope: [] });
    expect(r.flags).toEqual([]);
  });

  it('lists paid keys missing a cap, expiry or purpose, by name; ignores revoked keys', () => {
    const r = buildKeyReport(base([
      key({ name: 'nocap', pages_per_day: 0 }),
      key({ name: 'nocap2', pages_per_day: undefined }),
      key({ name: 'noexp', expires_at: null }),
      key({ name: 'nopurpose', purpose: '  ' }),
      key({ name: 'gone', status: 'revoked', pages_per_day: 0, expires_at: null, purpose: null }),
    ]));
    expect(r.held.no_page_cap).toEqual(['nocap', 'nocap2']);
    expect(r.held.no_expiry).toEqual(['noexp']);
    expect(r.held.no_purpose).toEqual(['nopurpose']);
  });

  it('the three gaps become ONE flag naming what each key lacks, and never says "paid"', () => {
    const r = buildKeyReport(base([
      key({ name: 'A', pages_per_day: 0, expires_at: null, purpose: null }),
      key({ name: 'B', expires_at: null }),
      key({ name: 'ok' }),
    ]));
    const gapFlags = r.flags.filter((f) => f.includes('missing a cap'));
    expect(gapFlags).toEqual(['2 partner keys are missing a cap, an expiry date or a purpose on record: A (cap, expiry, purpose); B (expiry).']);
    expect(r.flags.join(' ')).not.toContain('paid');
  });

  it('two keys under one name count as two keys and print once, without repeating the gaps (#855)', () => {
    const r = buildKeyReport(base([
      key({ id: 'k1', name: 'Same', pages_per_day: 0, expires_at: null, purpose: null }),
      key({ id: 'k2', name: 'Same', pages_per_day: 0, expires_at: null, purpose: null }),
      key({ id: 'k3', name: 'Same', expires_at: null }),
      key({ id: 'k4', name: 'Other', purpose: null }),
    ]));
    expect(r.flags.filter((f) => f.includes('missing a cap'))).toEqual([
      '4 partner keys are missing a cap, an expiry date or a purpose on record: Same, 2 keys (cap, expiry, purpose); Same (expiry); Other (purpose).',
    ]);
  });

  it('flags a key expiring at day 14 but not day 15, and one already expired', () => {
    const r = buildKeyReport(base([
      key({ name: 'd14', expires_at: new Date(now.getTime() + 14 * day) }),
      key({ name: 'd15', expires_at: new Date(now.getTime() + 15 * day) }),
      key({ name: 'past', expires_at: new Date(now.getTime() - 2 * day) }),
    ]));
    expect(r.held.expiring_soon).toEqual(['d14', 'past']);
  });

  it('share-of-scope flags from 25%, largest first; only 100% or more mentions a full copy', () => {
    const r = buildKeyReport(base([
      key({ name: 'whole', pages_served_total: 1500 }),
      key({ name: 'scoped', collections: ['b', 'a'], pages_served_total: 300 }),
      key({ name: 'quarter', collections: ['a'], pages_served_total: 75 }),
      key({ name: 'under', collections: ['a'], pages_served_total: 74 }),
    ], { scope_pages: { [scopeKey(['a', 'b'])]: 300, a: 300 } }));
    expect(r.held.share_of_scope.map((x) => [x.name, x.share])).toEqual([['whole', 1.5], ['scoped', 1], ['quarter', 0.25]]);
    expect(r.flags.find((f) => f.startsWith('whole'))).toBe(
      'whole has been served 1,500 pages, 150% of the 1,000 its scope holds. The holder could hold a full copy; that does not mean they do.');
    const q = r.flags.find((f) => f.startsWith('quarter'))!;
    expect(q).toBe('quarter has been served 75 pages, 25% of the 300 its scope holds.');
  });

  it('a scope that is unknown or empty never flags', () => {
    const r = buildKeyReport(base([key({ name: 's', collections: ['x'], pages_served_total: 10 })]));
    expect(r.held.share_of_scope).toEqual([]);
  });

  it('free keys at their cap on 3+ days are named with the count; a higher own cap raises the bar; paid keys are ignored', () => {
    const d = (...pages: number[]) => Object.fromEntries(pages.map((p, i) => [`2026-11-${10 + i}`, p]));
    const r = buildKeyReport(base([
      key({ name: 'hot', tier: 'explorer', pages_per_day: 2000, daily_pages: d(2000, 2500, 2000, 100, 2000) }),
      key({ name: 'twice', tier: 'explorer', daily_pages: d(2000, 2000, 1999) }),
      key({ name: 'bigger', tier: 'explorer', pages_per_day: 5000, daily_pages: d(2000, 2000, 2000) }),
      key({ name: 'partner', daily_pages: d(9999, 9999, 9999) }),
    ]));
    expect(r.open.free_keys_at_cap).toEqual([{ name: 'hot', days_at_cap: 4 }]);
    expect(r.flags).toContain('1 free key reached their daily cap on 3 or more of the last 7 days: hot (4 days). They may need a larger grant.');
  });

  it('shows the too-closed direction: refusals by kind and old pending requests, oldest first', () => {
    const r = buildKeyReport(base([key({ name: 'a', pages_served_window: 5 }), key({ name: 'b' })], {
      refused_rows: [
        { kind: 'anon', cap: 'text', caller: 'ip1', calls: 30 },
        { kind: 'anon', cap: 'image', caller: 'ip1', calls: 10 },
        { kind: 'apikey', cap: 'text', caller: 'k1', calls: 2 },
        { kind: 'session', cap: 'text', caller: 'u1', calls: 5 },
        { kind: 'session', cap: 'text', caller: 'u2', calls: 4 },
        { kind: 'session', cap: 'image', caller: 'u2', calls: 3 },
        { kind: 'session', cap: 'reader', caller: 'u3', calls: 1 },
      ],
      pending_requests: [
        { organization: 'New Org', created_at: new Date(now.getTime() - 2 * day) },
        { organization: 'Old Org', created_at: new Date(now.getTime() - 9.5 * day) },
      ],
    }));
    expect(r.open.keys_used_in_window).toBe(1);
    expect(r.open.refused_at_cap.total).toBe(55);
    // Distinct callers, not calls: u2 hit two caps but is one account; ip1 hit two caps but is one address.
    expect(r.open.refused_at_cap.by_kind.session).toEqual({ calls: 13, callers: 3, by_cap: { text: { calls: 9, callers: 2 }, image: { calls: 3, callers: 1 }, reader: { calls: 1, callers: 1 } } });
    expect(r.open.refused_at_cap.by_kind.anon.callers).toBe(1);
    expect(r.open.pending_requests.map((p) => [p.organization, p.age_days])).toEqual([['Old Org', 9], ['New Org', 2]]);
    expect(r.flags[0]).toBe(
      '13 calls from 3 signed-in accounts were refused at a page cap in the last 7 days (2 at the text cap, 1 at the image cap, 1 at the reader page cap); ' +
      '1 anonymous address (40 calls); 1 API key (2 calls).');
    expect(r.flags[0]).not.toContain('Check that');
    expect(r.flags.some((f) => f.includes('Old Org') && f.includes('9 days'))).toBe(true);
    expect(r.flags.some((f) => f.includes('New Org'))).toBe(false);
  });
});
