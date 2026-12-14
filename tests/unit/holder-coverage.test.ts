/**
 * holder-coverage (#2223): the pure parts of the weekly count. The Mongo read was run by hand on
 * 2026-12-13 against the known #2037 ring (8 accounts, 728 books, 215,269 pages: all three matched);
 * these pin the arithmetic, and plant the cases the alarm exists for.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped .mjs
import { alertMessage, coverageRows, groupId, groupRows, maskRows, newCrossings, overLine, REGROW, sameGroup } from '../../scripts/audit/holder-coverage.mjs';
// @ts-expect-error untyped .mjs
import { sharedAddresses } from '../../scripts/audit/who-took.mjs';

type Take = { pages: number; whole: boolean; first: Date | null; last: Date | null };
const LINES = { whole: 100, books: 1000 };
const day = (d: string) => new Date(`${d}T00:00:00Z`);
/** A holder that took `n` books, ids starting at `from`, every one whole unless told otherwise. */
const books = (n: number, from = 0, whole = true): Map<string, Take> =>
  new Map(Array.from({ length: n }, (_, i) => [`b${from + i}`, { pages: 10, whole, first: day('2026-10-01'), last: day('2026-10-02') }]));
const hashOf = (ip: string) => createHash('sha256').update(ip).digest('hex').slice(0, 16);

describe('holder-coverage', () => {
  it('counts books, whole books and pages for each holder, the bulk door included', () => {
    const takes = new Map([['account:a', books(3)], ['account:b', books(5, 100, false)]]);
    const rows = coverageRows(takes, new Map([['account:b', 2000]]));
    expect(rows.map((r: { holder: string }) => r.holder)).toEqual(['account:a', 'account:b']); // whole books first
    expect(rows[0]).toMatchObject({ books: 3, whole: 3, pages: 30, first: '2026-10-01', last: '2026-10-02' });
    expect(rows[1]).toMatchObject({ books: 5, whole: 0, pages: 2050 });
  });

  it('puts a holder over the line on whole books or on books touched, and not below both', () => {
    expect(overLine({ whole: 100, books: 100 }, LINES)).toBe('whole');
    expect(overLine({ whole: 3, books: 1000 }, LINES)).toBe('books');
    expect(overLine({ whole: 99, books: 999 }, LINES)).toBeNull();
  });

  it('planted ring: eight accounts under the line each, one address, different books, are over it together', () => {
    const takes = new Map(Array.from({ length: 8 }, (_, i) => [`account:r${i}`, books(60, i * 60)] as const));
    const addresses = new Map([...takes.keys()].map((h) => [h, new Set(['shared-address', `own-${h}`])]));
    for (const h of takes.keys()) expect(overLine(coverageRows(new Map([[h, takes.get(h)!]]))[0], LINES)).toBeNull();
    const groups = groupRows(addresses, takes, LINES, new Map([['account:r0', 500]]));
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ books: 480, whole: 480, pages: 8 * 600 + 500 });
    expect(groups[0].members).toHaveLength(8);
    expect(groups[0].holder).toBe(groupId([...takes.keys()].reverse())); // the same members, any order
  });

  it('does not show a group that says no more than its widest member', () => {
    // A partner over the line and a colleague at the same desk who took four of the same books.
    const takes = new Map([['account:partner', books(300)], ['account:colleague', books(4)]]);
    const addresses = new Map([['account:partner', new Set(['desk'])], ['account:colleague', new Set(['desk'])]]);
    expect(groupRows(addresses, takes, LINES)).toHaveLength(0);
  });

  it('does not pool holders who share nothing', () => {
    const takes = new Map([['account:a', books(60)], ['account:b', books(60, 60)]]);
    const addresses = new Map([['account:a', new Set(['x'])], ['account:b', new Set(['y'])]]);
    expect(groupRows(addresses, takes, LINES)).toHaveLength(0);
  });

  it('reports a holder once, again when it doubles, and again after it fell back and returned', () => {
    const over = [{ holder: 'account:a', whole: 120, books: 150, pages: 1 }];
    const first = newCrossings(over, {}, day('2026-12-14'));
    expect(first.fresh).toHaveLength(1);
    expect(first.fresh[0].was).toBeNull();
    expect(first.state['account:a']).toEqual({ whole: 120, books: 150, at: '2026-12-14' });

    const same = newCrossings([{ ...over[0], whole: 180, books: 200 }], first.state, day('2026-12-21'));
    expect(same.fresh).toHaveLength(0);
    expect(same.state['account:a'].whole).toBe(120); // still measured from what was last reported

    const doubled = newCrossings([{ ...over[0], whole: 120 * REGROW, books: 250 }], same.state, day('2026-12-28'));
    expect(doubled.fresh[0].was).toEqual({ whole: 120, books: 150 });
    expect(doubled.state['account:a'].whole).toBe(240);

    const gone = newCrossings([], doubled.state);
    expect(gone.state).toEqual({});
    expect(newCrossings(over, gone.state).fresh).toHaveLength(1);
  });

  it('knows a ring it has reported when its members change, and does not report it again', () => {
    const members = Array.from({ length: 10 }, (_, i) => `account:r${i}`);
    const first = newCrossings([{ holder: groupId(members), members, whole: 400, books: 400, pages: 1 }], {}, day('2026-12-14'));
    expect(first.fresh).toHaveLength(1);

    // A week on: two accounts have aged out and one has joined, so the group has a new name.
    const later = [...members.slice(2), 'account:new'];
    expect(groupId(later)).not.toBe(groupId(members));
    const second = newCrossings([{ holder: groupId(later), members: later, whole: 420, books: 420, pages: 1 }], first.state, day('2026-12-21'));
    expect(second.fresh).toHaveLength(0);
    expect(second.state[groupId(later)]).toEqual({ whole: 400, books: 400, at: '2026-12-14', members: later });
    expect(Object.keys(second.state)).toEqual([groupId(later)]); // the old name is gone: the state does not grow

    // The same ring doubled is news; a different ring is news.
    expect(newCrossings([{ holder: groupId(later), members: later, whole: 800, books: 800, pages: 1 }], second.state).fresh[0].was).toEqual({ whole: 400, books: 400 });
    const other = ['account:x', 'account:y', 'account:r9'];
    expect(sameGroup(second.state, other)).toBeNull(); // one shared account of three is not the same ring
    expect(newCrossings([{ holder: groupId(other), members: other, whole: 150, books: 150, pages: 1 }], second.state).fresh).toHaveLength(1);
  });

  it('never lets an account recorded as an email address into the message or the state', () => {
    const raw = [
      { holder: 'account:someone@example.org', whole: 150, books: 150, pages: 10 },
      { holder: 'group:abcdef012345', members: ['account:other@example.org', 'account:6a39b3cc6ca136f77bad228a'], whole: 300, books: 300, pages: 10 },
    ];
    const masked = maskRows(raw);
    const { fresh, state } = newCrossings(masked, {});
    const message = alertMessage({ days: 90, library: 70000, holders: 10, over: masked, fresh, lines: LINES });
    const everything = JSON.stringify({ message, state });
    expect(everything).not.toContain('example.org');
    expect(everything).not.toContain('@');
    expect(masked[0].holder).toMatch(/^account:~[0-9a-f]{10}$/);
    expect(masked[1].members[1]).toBe('account:6a39b3cc6ca136f77bad228a'); // an account id is not a name
  });

  it('writes one message a run: the new holders, or a quiet summary when there are none', () => {
    const row = { holder: 'account:~0123456789', whole: 120, books: 150, pages: 30000, was: null };
    const loud = alertMessage({ days: 90, library: 70000, holders: 2000, over: [row], fresh: [row], lines: LINES });
    expect(loud.title).toBe('Key holders: 1 newly over the line');
    expect(loud.priority).toBe('default');
    expect(loud.body).toContain('account:~0123456789: 120 whole books, 150 books (0.21% of the library), 30,000 pages');
    expect(loud.body).toContain('Nobody was stopped');

    const quiet = alertMessage({ days: 90, library: 70000, holders: 2000, over: [row], fresh: [], lines: LINES });
    expect(quiet.title).toBe('Key holders, last 90 days: 1 over the line, none new');
    expect(quiet.priority).toBe('low');
    expect(quiet.body).toContain('Widest: account:~0123456789');
  });
});

describe('addresses that many people share', () => {
  const shared = sharedAddresses({ claude: { prefixes: ['160.79.104.0/21', '34.162.111.78/32', '2600:1f00::/40'] } });

  it("lists the hashes of a published range, so two users of one assistant's connector are not pooled", () => {
    expect(shared.has(hashOf('160.79.104.0'))).toBe(true);
    expect(shared.has(hashOf('160.79.111.255'))).toBe(true);
    expect(shared.has(hashOf('34.162.111.78'))).toBe(true);
    expect(shared.has(hashOf('160.79.112.0'))).toBe(false); // one past the range
    expect(shared.has(hashOf('20.61.126.7'))).toBe(false);
  });

  it('knows a network from the bulk log that a published range overlaps', () => {
    expect(shared.has('net:160.79.106.0')).toBe(true);
    expect(shared.has('net:34.162.111.0')).toBe(true); // holds the single published address
    expect(shared.has('net:20.61.126.0')).toBe(false);
    expect(shared.has('net:not-an-address')).toBe(false);
  });

  it('reads the real published list without choking on its IPv6 ranges', () => {
    const real = sharedAddresses();
    expect(real.has(hashOf('160.79.106.20'))).toBe(true);
    expect(real.has(hashOf('192.0.2.1'))).toBe(false);
  });
});
