/**
 * The data registry (v3 #716): infrastructure/data-registry.json, the daily truth check against what the databases
 * list, the scorecard and the prune list.
 *
 * The truth check is proved both ways with PLANTED data, never by creating or dropping a collection: a database
 * listing with a collection no row names must raise the alarm, and so must a registry row whose collection the
 * database no longer lists. The "live" listing is built from the registry itself, which on 2026-11-21 matched the
 * hidden member's 217 collections and Supabase's 99 public tables exactly (data-registry-check.mjs --dry-run).
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
// @ts-expect-error — scripts-side module, no types
import { loadRegistry, validateRegistry, truthCheck, truthAlarm, unreadAlarm, sizesSnapshot, scorecard, registryCounts, pruneList, restoreCovered, isTransient, RESTORE_FRESH_DAYS } from '../../scripts/lib/data-registry.mjs';
// @ts-expect-error — scripts-side module, no types
import { restoreTests } from '../../scripts/maintenance/data-registry-check.mjs';
import { dataMap } from '../../src/lib/data-map';

const ROOT = path.resolve(__dirname, '../..');
const reg = loadRegistry();
type Row = { engine: string; name: string; purpose: string; status: string; [k: string]: unknown };
const rows = reg.rows as Row[];
const NOW = Date.parse('2026-11-21T20:00:00Z');

function liveObserved() {
  const items = (e: string) => rows.filter((r) => r.engine === e).map((r) => ({ name: r.name, type: 'collection', count: 1, bytes: 1000 }));
  return {
    mongo: { readable: true, source: 'planted', items: items('mongo') },
    postgres: { readable: true, source: 'planted', items: items('postgres') },
  };
}
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

describe('the registry file', () => {
  it('is valid and has no address, key, port or email in it (this repo is mirrored publicly)', () => {
    expect(validateRegistry(reg)).toBe(true);
    const raw = fs.readFileSync(path.join(ROOT, 'infrastructure/data-registry.json'), 'utf8');
    expect(raw).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    expect(raw).not.toMatch(/ssh-(ed25519|rsa)|BEGIN [A-Z ]*KEY|mongodb(\+srv)?:\/\/|postgres(ql)?:\/\//);
    expect(raw).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
  });
  it('has one row per collection and table, and every row a purpose (unknown is a value, not a gap)', () => {
    expect(rows.filter((r) => r.engine === 'mongo').length).toBeGreaterThanOrEqual(217);
    expect(rows.filter((r) => r.engine === 'postgres').length).toBeGreaterThanOrEqual(99);
    for (const r of rows) expect(r.purpose.trim().length).toBeGreaterThan(0);
    for (const n of ['pages', 'books', 'page_revisions', 'users', 'collections']) expect(rows.find((r) => r.engine === 'mongo' && r.name === n)?.purpose).not.toBe('unknown');
  });
  it('a placed purpose names the file it was placed from', () => {
    for (const r of rows.filter((x) => x.purpose !== 'unknown')) {
      const ev = String(r.evidence ?? '');
      const file = ev.split(/[;,]\s*/)[0].split(':')[0].trim();
      expect(file, `${r.engine}:${r.name}`).toBeTruthy();
      expect(fs.existsSync(path.join(ROOT, file)), `${r.engine}:${r.name} evidence ${file}`).toBe(true);
    }
  });
  it('refuses a row twice, a row with no purpose, and a value outside its list', () => {
    const twice = clone(reg); twice.rows.push(clone(twice.rows[0]));
    expect(() => validateRegistry(twice)).toThrow(/registered twice/);
    const blank = clone(reg); blank.rows[0].purpose = '';
    expect(() => validateRegistry(blank)).toThrow(/no purpose/);
    const layer = clone(reg); layer.rows[0].layer = 'misc';
    expect(() => validateRegistry(layer)).toThrow(/layer/);
  });
});

describe('the truth check, proved both ways with planted rows', () => {
  it('passes when the databases list exactly the registered names', () => {
    const t = truthCheck(reg, liveObserved());
    expect(t.ok).toBe(true);
    expect(t.matched).toBe(rows.length);
    expect(truthAlarm(t)).toBeNull();
  });
  it('alarms on a collection nobody registered (planted in the listing)', () => {
    const o = liveObserved();
    o.mongo.items.push({ name: 'planted_unregistered_716', type: 'collection', count: 12, bytes: 4096 });
    const t = truthCheck(reg, o);
    expect(t.ok).toBe(false);
    expect(t.unregistered).toEqual([expect.objectContaining({ engine: 'mongo', name: 'planted_unregistered_716', count: 12 })]);
    const a = truthAlarm(t);
    expect(a?.title).toMatch(/does not match/);
    expect(a?.message).toContain('MongoDB planted_unregistered_716 (12 rows)');
  });
  it('alarms on a registry row whose table is gone (planted in the registry)', () => {
    const r = clone(reg);
    r.rows.push({ engine: 'postgres', name: 'planted_gone_716', purpose: 'unknown', status: 'dead', layer: null, block: null });
    const t = truthCheck(r, liveObserved());
    expect(t.ok).toBe(false);
    expect(t.gone).toEqual([expect.objectContaining({ engine: 'postgres', name: 'planted_gone_716' })]);
    expect(truthAlarm(t)?.message).toContain('Postgres planted_gone_716');
  });
  it('an engine it could not read is said, never counted as gone', () => {
    const o = liveObserved();
    const t = truthCheck(reg, { ...o, postgres: { readable: false, error: 'SUPABASE_DB_URL is not set' } });
    expect(t.ok).toBe(true);
    expect(t.gone).toEqual([]);
    expect(t.unverifiable).toEqual([expect.objectContaining({ engine: 'postgres', why: 'SUPABASE_DB_URL is not set' })]);
    expect(truthAlarm(t)).toBeNull();
    expect(unreadAlarm(t)?.message).toContain('Postgres (99 rows not checked): SUPABASE_DB_URL is not set');
  });
  it('a build artefact named by a transient pattern is not an unregistered collection', () => {
    expect(isTransient(reg, 'mongo', 'canonical_entities_next')).toBe(true);
    const o = liveObserved();
    o.mongo.items.push({ name: 'canonical_entities_next', type: 'collection', count: 1, bytes: 1 });
    expect(truthCheck(reg, o).ok).toBe(true);
  });
  it('the sizes snapshot carries every listed name with its count and bytes', () => {
    const s = sizesSnapshot(liveObserved());
    expect(Object.keys(s.mongo).length).toBe(rows.filter((r) => r.engine === 'mongo').length);
    expect(s.postgres.books_catalog).toEqual({ count: 1, bytes: 1000 });
  });
});

describe('the scorecard', () => {
  const tests = {
    mongo: { at: '2026-11-18T05:44:12Z', ok: true, left_out: ['presence'] },
    postgres: reg.backups.postgres.last_restore_test,
  };
  it('has four lines, one per word, each n of m with n <= m', () => {
    const card = scorecard(reg, { tests, now: NOW });
    expect(card.map((l: { word: string }) => l.word)).toEqual(['robustness', 'stability', 'provenance', 'integrity']);
    for (const l of card) { expect(l.n).toBeLessThanOrEqual(l.m); expect(l.m).toBeGreaterThan(0); }
  });
  it('a restore test older than the window, or a failed one, covers nothing', () => {
    const row = { engine: 'mongo', name: 'pages' };
    expect(restoreCovered(row, tests, NOW)).toBe(true);
    expect(restoreCovered(row, tests, Date.parse('2026-11-18T05:44:12Z') + (RESTORE_FRESH_DAYS + 1) * 86_400_000)).toBe(false);
    expect(restoreCovered(row, { mongo: { ...tests.mongo, ok: false } }, NOW)).toBe(false);
    expect(restoreCovered({ engine: 'mongo', name: 'presence' }, tests, NOW)).toBe(false);
    expect(restoreCovered({ engine: 'postgres', name: 'volunteer_ratings' }, tests, NOW)).toBe(false);
    expect(restoreCovered(row, { mongo: { ...tests.mongo, scope: 'sample' } }, NOW)).toBe(false);
  });
  it('reads the left-out list from the restore test note the hidden member writes', () => {
    const t = restoreTests(reg, { restore_test: { at: '2026-11-18T05:44:12Z', ok: true, scope: 'full', note: 'restored … left out as ephemeral: bookstore.presence; not dumped: __mdb_internal_search' } });
    expect(t.mongo.left_out).toEqual(['presence', '__mdb_internal_search']);
    expect(t.postgres.at).toBe(reg.backups.postgres.last_restore_test.at);
  });
});

describe('counts, prune list and the page model', () => {
  it('counts unknown purposes and dead rows', () => {
    const c = registryCounts(reg);
    expect(c.rows).toBe(rows.length);
    expect(c.unknown_purpose).toBe(rows.filter((r) => r.purpose === 'unknown').length);
  });
  it('the prune list is only rows the code scan found nothing writing and nothing reading', () => {
    for (const p of pruneList(reg)) {
      const r = rows.find((x) => x.engine === p.engine && x.name === p.name) as Row & { code: { writers: number; readers: number } };
      expect(r.code.writers + r.code.readers).toBe(0);
    }
  });
  it('the page model puts every row in one of the four layers or "not placed", sized and marked', () => {
    const m = dataMap(reg, null, new Date(NOW));
    const total = m.layers.reduce((a, l) => a + l.boxes.length, 0);
    expect(total).toBe(rows.length);
    expect(m.layers.map((l) => l.key)).toEqual(['corpus', 'people', 'telemetry', 'operations', 'unplaced']);
    const pages = m.layers[0].boxes.find((b) => b.id === 'mongo:pages');
    expect(pages?.bytes).toBeGreaterThan(1e9);
    expect(m.scorecard).toHaveLength(4);
    expect(m.truth).toBeNull();
  });
});

describe('the five paths', () => {
  it('every step names a registered collection or table, and a file that exists', () => {
    expect(reg.paths).toHaveLength(5);
    for (const p of reg.paths) {
      expect(p.steps.length).toBeGreaterThan(2);
      for (const s of p.steps) {
        expect(rows.some((r) => r.engine === s.engine && r.name === s.name), `${p.key}: ${s.engine}:${s.name}`).toBe(true);
        expect(fs.existsSync(path.join(ROOT, s.at.split(':')[0])), `${p.key}: ${s.at}`).toBe(true);
      }
    }
  });
});
