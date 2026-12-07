/**
 * scripts/lib/once-per-window.mjs (v3#1474): the expensive whole-collection steps run at most once per window, no
 * matter how many cron cycles reach them, and a step that failed gives its claim back so the next cycle retries.
 * Run on a real mongod, because the property is the conditional upsert's behaviour, not the code's shape.
 */
import { getTestDb } from '../setup';
import { claimWindow, releaseWindow } from '../../scripts/lib/once-per-window.mjs';

const H = 3600_000;

describe('claimWindow', () => {
  it('lets the first caller run and refuses the next until the window has passed', async () => {
    const db = getTestDb();
    const t0 = new Date('2026-12-01T00:00:00Z');
    expect((await claimWindow(db, 'k1', 23, { now: t0 })).claimed).toBe(true);
    expect((await claimWindow(db, 'k1', 23, { now: new Date(t0.getTime() + 1 * H) })).claimed).toBe(false);
    expect((await claimWindow(db, 'k1', 23, { now: new Date(t0.getTime() + 22 * H) })).claimed).toBe(false);
    expect((await claimWindow(db, 'k1', 23, { now: new Date(t0.getTime() + 24 * H) })).claimed).toBe(true);
  });

  it('gives exactly one of several simultaneous callers the claim', async () => {
    const db = getTestDb();
    const now = new Date('2026-12-02T00:00:00Z');
    const got = await Promise.all(Array.from({ length: 8 }, () => claimWindow(db, 'race', 23, { now })));
    expect(got.filter((g) => g.claimed)).toHaveLength(1);
  });

  it('keeps keys apart', async () => {
    const db = getTestDb();
    const now = new Date('2026-12-03T00:00:00Z');
    expect((await claimWindow(db, 'a', 23, { now })).claimed).toBe(true);
    expect((await claimWindow(db, 'b', 23, { now })).claimed).toBe(true);
  });
});

describe('releaseWindow', () => {
  it('restores the previous stamp, so the next caller runs the step again', async () => {
    const db = getTestDb();
    const t0 = new Date('2026-12-04T00:00:00Z');
    await claimWindow(db, 'r', 23, { now: t0 });
    const t1 = new Date(t0.getTime() + 30 * H);
    const claim = await claimWindow(db, 'r', 23, { now: t1 });
    expect(claim.claimed).toBe(true);
    await releaseWindow(db, 'r', claim);
    expect((await claimWindow(db, 'r', 23, { now: new Date(t1.getTime() + H) })).claimed).toBe(true);
  });

  it('releases a first-ever claim to no stamp at all', async () => {
    const db = getTestDb();
    const now = new Date('2026-12-05T00:00:00Z');
    const claim = await claimWindow(db, 'first', 23, { now });
    await releaseWindow(db, 'first', claim);
    expect((await claimWindow(db, 'first', 23, { now })).claimed).toBe(true);
  });

  it('does nothing for a claim it did not win', async () => {
    const db = getTestDb();
    const now = new Date('2026-12-06T00:00:00Z');
    await claimWindow(db, 'lost', 23, { now });
    const lost = await claimWindow(db, 'lost', 23, { now: new Date(now.getTime() + H) });
    await releaseWindow(db, 'lost', lost);
    expect((await claimWindow(db, 'lost', 23, { now: new Date(now.getTime() + 2 * H) })).claimed).toBe(false);
  });
});
