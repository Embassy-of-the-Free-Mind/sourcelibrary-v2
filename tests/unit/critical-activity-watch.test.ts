import { describe, it, expect } from 'vitest';
// @ts-expect-error -- .mjs script, no types
import { judge, controlBlind, wantMonth, labelTime, newestObject, stepRow, loadRegister, digestLine, bucketReading, RAISE_RUNS } from '../../scripts/audit/critical-activity-watch.mjs';

const H = 3600_000;
const now = Date.parse('2026-12-08T07:00:00Z');
const row = { name: 'x', what: 'x job', owner_issue: 'v3#1934', max_age_h: 26, severity: 'page' };

describe('critical-activity-watch (v3 #1934)', () => {
  it('the register loads, every row is complete, and it carries a positive control', () => {
    const reg = loadRegister();
    expect(reg.rows.length).toBeGreaterThan(10);
    expect(reg.rows.filter((r: { control?: boolean }) => r.control)).toHaveLength(1);
  });

  it('the positive control reads stale through the real judge, every run', () => {
    const reg = loadRegister();
    const c = reg.rows.find((r: { control?: boolean }) => r.control);
    const v = judge(c, { at: now - c.max_age_h * H - c.evidence.over_s * 1000 }, now);
    expect(v.status).toBe('stale');
    expect(controlBlind(c, v)).toBe(false);
    expect(controlBlind(c, { status: 'fresh' })).toBe(true);
  });

  it('judges fresh, stale, failed and unreadable; a missing product is stale, never fresh', () => {
    expect(judge(row, { at: now - 25 * H }, now).status).toBe('fresh');
    expect(judge(row, { at: now - 27 * H }, now).status).toBe('stale');
    expect(judge(row, { at: null, detail: 'nothing' }, now).status).toBe('stale');
    expect(judge(row, { at: now, failed: 'under floor' }, now).status).toBe('failed');
    expect(judge(row, { error: 'ssh refused' }, now).status).toBe('unreadable');
  });

  it('the monthly copy is due from the 3rd: before it, the previous month', () => {
    expect(wantMonth(Date.parse('2026-12-02T23:00:00Z'), 3)).toBe('2026-11');
    expect(wantMonth(Date.parse('2026-12-03T00:00:00Z'), 3)).toBe('2026-12');
    expect(wantMonth(Date.parse('2027-01-01T05:00:00Z'), 3)).toBe('2026-12');
  });

  it('an empty monthly/<month>/ reads stale (the 2026-12-01 case: ok in the state file, nothing in the bucket)', () => {
    const m = { ...row, max_age_h: 840, evidence: { kind: 's3-month', box: 'sl-db-1', prefix: 'monthly/', match: '\\.archive\\.gz$', from_day: 3, min_bytes: 5e9 } };
    const r = bucketReading(m, { out: '{}' }, now);
    expect(judge(m, r, now).status).toBe('stale');
    expect(r.detail).toContain('monthly/2026-12/');
    const small = bucketReading(m, { out: JSON.stringify({ Contents: [{ Key: 'monthly/2026-12/a.archive.gz', LastModified: '2026-12-01T23:30:00Z', Size: 1000 }] }) }, now);
    expect(judge(m, small, now).status).toBe('failed');
  });

  it('newest object ignores keys that do not match', () => {
    const l = { Contents: [
      { Key: 'fallback/2026-12-07T223000Z.archive.gz', LastModified: '2026-12-07T23:40:00Z', Size: 3e10 },
      { Key: 'fallback/notes.txt', LastModified: '2026-12-08T01:00:00Z', Size: 1 },
      { Key: 'fallback/2026-12-06T223000Z.archive.gz', LastModified: '2026-12-06T23:40:00Z', Size: 3e10 }] };
    const r = newestObject(l, { match: '^fallback/\\d{4}-\\d\\d-\\d\\dT\\d{6}Z\\.archive\\.gz$' });
    expect(r.newest.key).toBe('fallback/2026-12-07T223000Z.archive.gz');
    expect(r.n).toBe(2);
  });

  it('reads a pgBackRest diff label by its own (last) time', () => {
    expect(new Date(labelTime('20261206-024012F_20261208-024033D')).toISOString()).toBe('2026-12-08T02:40:33.000Z');
    expect(labelTime('backup.info')).toBeNull();
  });

  it('a result file that says it failed reads failed', () => {
    const r = bucketReading({ ...row, evidence: { kind: 's3-json', box: 'sl-db-1', key: 'restore-tests/latest.json' } },
      { out: JSON.stringify({ at: '2026-12-07T04:00:00Z', ok: false, note: '3 mismatches' }) }, now);
    expect(judge(row, r, now).status).toBe('failed');
  });

  it(`pages after ${RAISE_RUNS} bad runs, unreadable as loudly as stale, and clears after 2 good`, () => {
    let s = undefined;
    const bad = { status: 'unreadable', age_h: null, detail: 'ssh refused' };
    const a = stepRow(row, s, bad); expect(a.page).toBeNull(); s = a.state;
    const b = stepRow(row, s, bad); expect(b.page?.up).toBe(true); expect(b.page?.line).toContain('UNREADABLE'); s = b.state;
    const good = { status: 'fresh', age_h: 1, detail: 'ok' };
    const c = stepRow(row, s, good); expect(c.page).toBeNull(); s = c.state;
    const d = stepRow(row, s, good); expect(d.page?.up).toBe(false);
  });

  it('the digest line names a silent watcher', () => {
    expect(digestLine(null)).toContain('missing');
    const doc = { at: new Date(now - 3 * H).toISOString(), box: 'main', summary: 'critical activity: 17/18 fresh; not fresh: pg-backup (stale, 30.0 h)' };
    expect(digestLine(doc, now)).toContain('has stopped');
    expect(digestLine({ ...doc, at: new Date(now).toISOString() }, now)).toBe(doc.summary);
  });
});
