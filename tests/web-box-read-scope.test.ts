// PRIOR ART: tests/web-box-guard-writes.test.ts keeps the box's WRITES in step (code, guard list, role);
// tests/web-box-guard-image-host.test.ts runs guard.cjs in a child process. Nothing covered what a box may READ.
//
// What the web boxes' database login may read (#1609) is generated from the data registry. Four places must agree:
//   1. infrastructure/data-registry.json: rows flagged "web_box_read": true (never a people row, never Postgres),
//   2. infrastructure/web-box/read-scope.mjs, which turns them into the list,
//   3. the role slWebBox in infrastructure/mongo-selfhost/listener/users.js (the generated webBoxReads block),
//   4. guard.cjs's GUARD_MONGO_READS, which pr-check.mjs sets so the box-style build reads only that list.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
// @ts-expect-error plain .mjs, no types
import { loadRegistry, validateRegistry } from '../scripts/lib/data-registry.mjs';
// @ts-expect-error plain .mjs, no types
import { webBoxReads, guardReadList, usersJsReads, usersJsWrites, rolePrivileges, lostReads, USERS_JS } from '../infrastructure/web-box/read-scope.mjs';
// @ts-expect-error plain .mjs, no types
import { readScopeEnv, KNOWN_REFUSED_READS } from '../infrastructure/web-box/pr-check.mjs';

const ROOT = path.join(__dirname, '..');
const GUARD = path.join(ROOT, 'infrastructure/web-box/guard.cjs');
type Row = { engine: string; name: string; layer: string | null; status: string; web_box_read?: boolean; purpose: string };

const reg = loadRegistry() as { rows: Row[] };
const reads: string[] = webBoxReads(reg);
const usersSrc = readFileSync(USERS_JS, 'utf8');
const mongo = new Map(reg.rows.filter((r) => r.engine === 'mongo').map((r) => [r.name, r]));

describe('web box reads: registry, role and guard agree (#1609)', () => {
  it('the list is not empty and holds the collections every reader page needs', () => {
    expect(reads.length).toBeGreaterThan(10);
    for (const c of ['books', 'pages', 'collections', 'gallery_images', 'entities']) expect(reads).toContain(c);
  });

  it('no people collection, and every name is a registered, live-or-half-built Mongo row with a layer', () => {
    for (const c of reads) {
      const row = mongo.get(c);
      expect(row, c).toBeDefined();
      expect(row!.layer, c).not.toBe('people');
      expect(row!.layer, c).not.toBeNull();
      expect(row!.status, c).not.toBe('dead');
    }
    for (const c of ['users', 'accounts', 'reading_history', 'likes', 'research_notebooks', 'api_keys']) expect(reads).not.toContain(c);
  });

  it('an unregistered collection is not readable: only flagged registry rows make the list', () => {
    const fake = { rows: [...reg.rows] };
    expect(webBoxReads(fake)).toEqual(reads);
    expect(webBoxReads(fake)).not.toContain('sl_never_registered');
    expect(guardReadList(fake).split(',')).not.toContain('bookstore.sl_never_registered');
  });

  it('the registry refuses the flag on a people row, a row with no layer, a dead row and a Postgres row', () => {
    const base: Row = { engine: 'mongo', name: 'x', layer: 'corpus', status: 'live', purpose: 'p', web_box_read: true };
    expect(validateRegistry({ rows: [base] })).toBe(true);
    expect(() => validateRegistry({ rows: [{ ...base, layer: 'people' }] })).toThrow(/may not read/);
    expect(() => validateRegistry({ rows: [{ ...base, layer: null }] })).toThrow(/may not read/);
    expect(() => validateRegistry({ rows: [{ ...base, status: 'dead' }] })).toThrow(/dead/);
    expect(() => validateRegistry({ rows: [{ ...base, engine: 'postgres' }] })).toThrow(/MongoDB/);
    expect(() => validateRegistry({ rows: [{ ...base, web_box_read: 'yes' as unknown as boolean }] })).toThrow(/true or absent/);
  });

  it('users.js carries exactly the registry list (run read-scope.mjs --write after flagging a row)', () => {
    expect(usersJsReads(usersSrc)).toEqual(reads);
  });

  it('users.js gives slWebBox no built-in role (the old `read` on all of bookstore is gone)', () => {
    expect(usersSrc).toMatch(/const webBoxRoles = \[\];/);
    expect(usersSrc).not.toMatch(/const webBoxRoles = \[\{ role: 'read'/);
  });

  it("the role's writes are unchanged: the three privileges as applied on 2026-11-24 (#886, #917)", () => {
    expect(usersJsWrites(usersSrc)).toEqual([
      { resource: { db: 'bookstore', collection: 'api_usage' }, actions: ['insert', 'createIndex'] },
      { resource: { db: 'bookstore', collection: 'analytics_agent_requests' }, actions: ['insert', 'update'] },
      { resource: { db: 'bookstore', collection: 'bot_reads' }, actions: ['insert', 'update', 'createIndex'] },
    ]);
  });

  it('the privileges users.js builds: find on each read, the writes as written, nothing else', () => {
    // users.js's own construction, run on its own text: everything from the generated block to the role call.
    const start = usersSrc.indexOf('// BEGIN web-box reads');
    const end = usersSrc.indexOf("const webBoxRoles = [];");
    const body = usersSrc.slice(start, end).replace(/^if \(!webBoxReads\.length\).*$/m, '');
    const built = new Function(`${body}; return webBoxRolePrivileges;`)();
    const expected = rolePrivileges(reads, usersJsWrites(usersSrc));
    expect(built).toEqual(expected);
    const byColl = new Map(built.map((p: { resource: { collection: string }; actions: string[] }) => [p.resource.collection, p.actions]));
    for (const c of reads) expect(byColl.get(c)).toContain('find');
    for (const [c, acts] of byColl) {
      for (const a of acts as string[]) expect(['find', 'insert', 'update', 'createIndex']).toContain(a);
      if (!reads.includes(c as string)) expect(acts).not.toContain('find');
    }
    expect([...byColl.values()].flat()).not.toContain('remove');
  });

  it('the guard list pr-check runs with is the role list', () => {
    const env = readScopeEnv();
    expect(env.GUARD_MONGO_READS.split(',').sort()).toEqual(reads.map((c) => `bookstore.${c}`).sort());
  });

  it("pr-check's known refusals are people collections the list keeps out, never a way around it", () => {
    for (const c of Object.keys(KNOWN_REFUSED_READS)) {
      expect(mongo.get(c)?.layer, c).toBe('people');
      expect(reads).not.toContain(c);
    }
  });

  it('the dry run lists what the role stops reading, including every people collection', () => {
    const lost = lostReads(reg, reads);
    const people = reg.rows.filter((r) => r.engine === 'mongo' && r.layer === 'people' && r.status !== 'dead').map((r) => r.name).sort();
    expect(lost.people).toEqual(people);
    for (const cs of Object.values(lost) as string[][]) for (const c of cs) expect(reads).not.toContain(c);
  });
});

describe('make-env.mjs carries the read list only when asked (#1609)', () => {
  const base: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    BOX_MONGODB_URI: 'mongodb://webbox:pw@10.0.0.2:27017/?replicaSet=rs0&authSource=admin',
    GUARD_MONGO_HOSTS: '10.0.0.2', MONGODB_DB: 'bookstore', SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon', PROVENANCE_SECRET_KEY: 'k',
    METERED_READER: '1', API_AUTH_ENFORCE: '1', API_ANON_LIMIT_PER_HOUR: '120', AUTHOR_THESAURUS_READPATH: '1',
  };
  const lines = (extra: Record<string, string>) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'infrastructure/web-box/make-env.mjs')], { env: { ...base, ...extra }, encoding: 'utf8' });
    expect(r.status).toBe(0);
    return r.stdout.split('\n').filter((l) => l.startsWith('GUARD_MONGO_READS'));
  };
  it('off by default: no read list in a box env', () => {
    expect(lines({})).toEqual([]);
  });
  it('BOX_GUARD_MONGO_READS (and _MODE=log) are copied as the guard reads them', () => {
    const list = guardReadList(reg);
    expect(lines({ BOX_GUARD_MONGO_READS: list })).toEqual([`GUARD_MONGO_READS=${list}`]);
    expect(lines({ BOX_GUARD_MONGO_READS: list, BOX_GUARD_MONGO_READS_MODE: 'log' })).toEqual([`GUARD_MONGO_READS=${list}`, 'GUARD_MONGO_READS_MODE=log']);
    expect(lines({ BOX_GUARD_MONGO_READS: list, BOX_GUARD_MONGO_READS_MODE: 'other' })).toEqual([`GUARD_MONGO_READS=${list}`]);
  });
});

// guard.cjs itself, in a child process with the real guard preloaded. Connection.prototype.command is called with a
// stand-in `this`: a command the guard lets through then fails inside the driver ("passed"), one it refuses throws
// SL-WEB-GUARD before the driver is reached ("refused").
const PROBE = String.raw`
const { Connection } = require(require.resolve('mongodb/lib/cmap/connection.js', { paths: [process.env.GUARD_APP_DIR] }));
const ns = { db: 'bookstore' };
const cases = {
  'find books': { find: 'books', filter: {} },
  'find users': { find: 'users', filter: {} },
  'find unregistered': { find: 'sl_never_registered' },
  'count pages': { count: 'pages' },
  'distinct users': { distinct: 'users', key: 'email' },
  'aggregate books': { aggregate: 'books', pipeline: [{ $match: {} }], cursor: {} },
  'aggregate books lookup users': { aggregate: 'books', pipeline: [{ $lookup: { from: 'users', localField: 'a', foreignField: 'b', as: 'c' } }], cursor: {} },
  'aggregate books facet unionWith users': { aggregate: 'books', pipeline: [{ $facet: { x: [{ $unionWith: { coll: 'users' } }] } }], cursor: {} },
  'aggregate books graphLookup pages': { aggregate: 'books', pipeline: [{ $graphLookup: { from: 'pages', startWith: '$a', connectFromField: 'a', connectToField: 'b', as: 'c' } }], cursor: {} },
  'getMore users': { getMore: 1, collection: 'users' },
  'getMore books': { getMore: 1, collection: 'books' },
  'explain find users': { explain: { find: 'users' } },
  'listCollections': { listCollections: 1 },
  'dbStats': { dbStats: 1 },
  'hello': { hello: 1 },
  'ping': { ping: 1 },
  'endSessions': { endSessions: [] },
};
(async () => {
  const out = {};
  for (const [name, cmd] of Object.entries(cases)) {
    try { await Connection.prototype.command.call({}, ns, cmd, {}); out[name] = 'passed'; }
    catch (e) { out[name] = String(e.message).includes('SL-WEB-GUARD') ? 'refused' : 'passed'; }
  }
  console.log(JSON.stringify(out));
})();
`;

function runGuard(extra: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'sl-guard-reads-'));
  try {
    const r = spawnSync(process.execPath, ['--require', GUARD, '-e', PROBE], {
      cwd: ROOT, encoding: 'utf8', timeout: 30_000,
      env: { PATH: process.env.PATH ?? '', GUARD_LOG: path.join(dir, 'g.jsonl'), GUARD_APP_DIR: ROOT, ...extra },
    });
    expect(r.status, r.stderr).toBe(0);
    const log = readFileSync(path.join(dir, 'g.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    return { got: JSON.parse(r.stdout.trim().split('\n').pop()!) as Record<string, string>, log };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('guard.cjs read list (GUARD_MONGO_READS, #1609)', () => {
  it('unset (every box today): no read is checked', () => {
    const { got, log } = runGuard({});
    for (const v of Object.values(got)) expect(v).toBe('passed');
    expect(log.find((l) => l.kind === 'armed').reads_mode).toBe('off');
  });

  it('set: reads of listed collections pass; unlisted collections, foreign pipeline collections and other commands are refused', () => {
    const { got, log } = runGuard({ GUARD_MONGO_READS: 'bookstore.books,bookstore.pages' });
    expect(got).toEqual({
      'find books': 'passed', 'find users': 'refused', 'find unregistered': 'refused', 'count pages': 'passed',
      'distinct users': 'refused', 'aggregate books': 'passed', 'aggregate books lookup users': 'refused',
      'aggregate books facet unionWith users': 'refused', 'aggregate books graphLookup pages': 'passed',
      'getMore users': 'refused', 'getMore books': 'passed', 'explain find users': 'refused',
      listCollections: 'refused', dbStats: 'refused', hello: 'passed', ping: 'passed', endSessions: 'passed',
    });
    const refusedReads = log.filter((l) => l.kind === 'mongo_read');
    expect(refusedReads.every((l) => l.refused === true)).toBe(true);
    expect(refusedReads.find((l) => l.cmd === 'find' && l.colls.includes('users'))).toBeDefined();
    expect(log.find((l) => l.kind === 'armed')).toMatchObject({ reads_mode: 'refuse', reads_allowed: 2 });
  });

  it('log mode: the same reads are logged and let through', () => {
    const { got, log } = runGuard({ GUARD_MONGO_READS: 'bookstore.books', GUARD_MONGO_READS_MODE: 'log' });
    for (const v of Object.values(got)) expect(v).toBe('passed');
    expect(log.some((l) => l.kind === 'mongo_read' && l.refused === false && l.colls.includes('users'))).toBe(true);
  });

  it('the registry list keeps a people collection out and books in', () => {
    const { got } = runGuard({ GUARD_MONGO_READS: guardReadList(reg) });
    expect(got['find books']).toBe('passed');
    expect(got['find users']).toBe('refused');
    expect(got['aggregate books lookup users']).toBe('refused');
  });
});
