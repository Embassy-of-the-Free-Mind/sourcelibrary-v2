import { describe, it, expect } from 'vitest';
import {
  CHECKS, FIELD_CHECKS, MIN_EXPECTED, PROBE_SOURCE, judgeArrival, judgeField, planNotifications, pageText, probeErrorWriter,
} from '../../scripts/workers/logging-heartbeat-alert.mjs';

// The logging heartbeat (#850 item 6). Its two failure directions are a page every hour for
// one outage, and silence about a type it could not judge. These pin both.

const days = (n: number, value: number) => Array.from({ length: n }, () => value);

describe('judgeArrival', () => {
  it('is low only well under a quiet day, so an ordinary slow night does not page', () => {
    const baseline = [9000, 9500, 10000, 11000, 12000, 8000, 8200, 10500, 11800, 9900, 10100, 8700, 9300, 12500];
    // The lower quartile is 9,000; the line is a quarter of it.
    expect(judgeArrival(6000, baseline)).toMatchObject({ status: 'ok', threshold: 2250 });
    expect(judgeArrival(2250, baseline).status).toBe('ok');
    expect(judgeArrival(2249, baseline).status).toBe('low');
    expect(judgeArrival(0, baseline).status).toBe('low');
  });

  it('still alarms when a few baseline days were themselves an outage', () => {
    const baseline = [0, 0, 0, ...days(11, 1000)];
    expect(judgeArrival(0, baseline).status).toBe('low');
  });

  it('says sparse, not ok, for a type too rare to judge in six hours', () => {
    const r = judgeArrival(0, days(14, MIN_EXPECTED - 1));
    expect(r.status).toBe('sparse');
    expect(r.threshold).toBeNull();
  });

  it('says learning for a type with under three days of history', () => {
    expect(judgeArrival(500, [400, 450]).status).toBe('learning');
    expect(judgeArrival(0, []).status).toBe('learning');
  });
});

describe('judgeField', () => {
  it('does not alarm before the field has ever been on most rows', () => {
    expect(judgeField(0, 6000, false)).toMatchObject({ status: 'unarmed', armed: false });
    expect(judgeField(3000, 6000, false)).toMatchObject({ status: 'unarmed', armed: false });
  });

  it('arms when most rows carry the field, and then alarms when they stop', () => {
    expect(judgeField(5900, 6000, false)).toMatchObject({ status: 'ok', armed: true });
    expect(judgeField(5900, 6000, true).status).toBe('ok');
    expect(judgeField(100, 6000, true)).toMatchObject({ status: 'low', armed: true });
    // A release going out mid-window leaves a mixed window: not an alarm.
    expect(judgeField(3000, 6000, true).status).toBe('ok');
  });

  it('stays armed and says sparse when there are too few rows to take a share of', () => {
    expect(judgeField(0, 5, true)).toMatchObject({ status: 'sparse', armed: true });
  });
});

describe('planNotifications: one page per outage', () => {
  const low = (key: string) => ({ key, status: 'low' });
  const ok = (key: string) => ({ key, status: 'ok' });

  it('pages a type the first time it is low and not again while it stays low', () => {
    const first = planNotifications({}, [low('page_read'), ok('pageview')], '2026-11-24T12:23:00Z');
    expect(first.newlyDown.map((r) => r.key)).toEqual(['page_read']);
    expect(first.nextDown).toEqual({ page_read: { since: '2026-11-24T12:23:00Z' } });

    const second = planNotifications(first.nextDown, [low('page_read'), ok('pageview')], '2026-11-24T13:23:00Z');
    expect(second.newlyDown).toEqual([]);
    expect(second.recovered).toEqual([]);
    expect(second.nextDown).toEqual(first.nextDown);
  });

  it('pages a second type that fails during the first outage, alone', () => {
    const down = { page_read: { since: '2026-11-24T12:23:00Z' } };
    const plan = planNotifications(down, [low('page_read'), low('book_read')], '2026-11-24T14:23:00Z');
    expect(plan.newlyDown.map((r) => r.key)).toEqual(['book_read']);
  });

  it('sends one recovery note and clears the outage, so the next one pages again', () => {
    const down = { page_read: { since: '2026-11-24T12:23:00Z' } };
    const back = planNotifications(down, [ok('page_read')], '2026-11-24T15:23:00Z');
    expect(back.recovered.map((r) => [r.key, r.since])).toEqual([['page_read', '2026-11-24T12:23:00Z']]);
    expect(back.nextDown).toEqual({});
    expect(planNotifications(back.nextDown, [low('page_read')], '2026-11-25T02:23:00Z').newlyDown).toHaveLength(1);
  });

  it('does not call it recovered when the type merely became impossible to judge', () => {
    const down = { page_read: { since: '2026-11-24T12:23:00Z' } };
    const plan = planNotifications(down, [{ key: 'page_read', status: 'sparse' }], '2026-11-24T15:23:00Z');
    expect(plan.recovered).toEqual([]);
    expect(plan.nextDown).toEqual(down);
  });
});

describe('the checks and the page', () => {
  it('covers every core type once, and every field check names an arrival check', () => {
    const keys = CHECKS.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining([
      'pageview', 'page_read', 'book_read', 'search_query', 'search_queries', 'web_vitals', 'scroll_depth', 'engaged_time', 'application_errors',
    ]));
    for (const f of FIELD_CHECKS) expect(keys, f.key).toContain(f.of);
  });

  it('says what stopped, what is normal, where to look, and that readers may be fine', () => {
    const text = pageText([{ kind: 'arrival', key: 'page_read', current: 12, expected: 7105, threshold: 974, what: 'POST /api/analytics/track (reader page turns)' }]);
    expect(text).toContain('page_read: 12 rows in the last 6 h');
    expect(text).toContain('about 7,105');
    expect(text).toContain('POST /api/analytics/track');
    expect(text).toContain('Readers may be fine');
  });
});

// application_errors is judged by a test row, not by volume (#1499). Error counts fall when bugs
// are fixed; on 2026-12-01 the volume floor paged a working writer.
describe('application_errors: the test row decides, the volume never pages', () => {
  it('marks the volume check as information only', () => {
    expect(CHECKS.find((c) => c.key === 'application_errors')).toMatchObject({ info: true });
  });

  it('does not page, or hold an outage open, on a low volume line', () => {
    const down = { application_errors: { since: '2026-12-01T01:25:00Z' } };
    const plan = planNotifications(down, [{ key: 'application_errors', status: 'low', info: true }], '2026-12-01T12:23:00Z');
    expect(plan.newlyDown).toEqual([]);
    expect(plan.nextDown).toEqual({});
  });

  it('pages when the test row does not land, with the HTTP status', () => {
    const plan = planNotifications({}, [{ key: 'application_errors.write', status: 'low' }], '2026-12-01T12:23:00Z');
    expect(plan.newlyDown).toHaveLength(1);
    const text = pageText([{ kind: 'probe', key: 'application_errors.write', url: 'https://sourcelibrary.org/api/errors', httpStatus: 500, error: null, what: 'POST /api/errors' }]);
    expect(text).toContain('answered HTTP 500');
    expect(text).toContain('no row with its run id was stored');
  });

  // A fake application_errors collection: `store` decides whether the POST leaves a row.
  function fakeDb(rows: any[]) {
    const matches = (r: any, q: any) => r.source === q.source && (!q.message?.$regex ? r.message === q.message : r.message.startsWith('heartbeat probe '));
    const col = {
      deleteMany: async (q: any) => { const before = rows.length; for (let i = rows.length - 1; i >= 0; i--) if (matches(rows[i], q)) rows.splice(i, 1); return { deletedCount: before - rows.length }; },
      findOne: async (q: any) => rows.find((r) => r.source === q.source && r.message === q.message) ?? null,
      deleteOne: async (q: any) => { const i = rows.findIndex((r) => r._id === q._id); if (i >= 0) rows.splice(i, 1); return { deletedCount: i >= 0 ? 1 : 0 }; },
    };
    return { collection: () => col } as any;
  }
  const sleep = async () => {};

  it('is ok when the row round-trips, and deletes it, so no reader ever counts it', async () => {
    const rows: any[] = [{ _id: 'real', source: 'window.onerror', message: 'TypeError' }];
    const fetchImpl = async (_url: string, init: any) => { const b = JSON.parse(init.body); rows.push({ _id: 'p', ...b }); return { status: 200 }; };
    const r = await probeErrorWriter(fakeDb(rows), { runId: 'r1', fetchImpl: fetchImpl as any, sleep });
    expect(r).toMatchObject({ status: 'ok', landed: true, httpStatus: 200 });
    expect(rows.map((x) => x._id)).toEqual(['real']);
  });

  it('is low when the endpoint answers 200 and stores nothing (the silent failure)', async () => {
    const rows: any[] = [];
    const r = await probeErrorWriter(fakeDb(rows), { runId: 'r2', fetchImpl: (async () => ({ status: 200 })) as any, sleep, readbackMs: 4000 });
    expect(r).toMatchObject({ status: 'low', landed: false, httpStatus: 200 });
  });

  it('is low, with the error, when the endpoint cannot be reached (positive control)', async () => {
    const r = await probeErrorWriter(fakeDb([]), { runId: 'r3', url: 'https://dead.invalid/api/errors', fetchImpl: (async () => { throw new TypeError('fetch failed'); }) as any, sleep });
    expect(r).toMatchObject({ status: 'low', httpStatus: null, error: 'TypeError: fetch failed' });
    expect(pageText([r])).toContain('got no answer (TypeError: fetch failed)');
  });

  it('sweeps test rows an earlier crashed run left behind, and nothing else', async () => {
    const rows: any[] = [
      { _id: 'old', source: PROBE_SOURCE, message: 'heartbeat probe crashed-run' },
      { _id: 'real', source: 'window.onerror', message: 'heartbeat probe lookalike from a browser' },
    ];
    const r = await probeErrorWriter(fakeDb(rows), { runId: 'r4', fetchImpl: (async () => ({ status: 503 })) as any, sleep, readbackMs: 0 });
    expect(r.swept).toBe(1);
    expect(rows.map((x) => x._id)).toEqual(['real']);
  });
});
