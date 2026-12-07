/**
 * The slow-query digest (v3 #833 item 2): infrastructure/mongo-selfhost/ops/slowlog.mjs, slowlog.sh and slow-merge.mjs.
 *
 * Why: mongod's slow-op log holds literal query values (titles, emails, user ids). The digest stores query SHAPES
 * in `db_slow_queries` and shows them on an admin page and in GitHub issues, so the one thing that must never
 * happen is a value surviving into a shape. Also pinned: the caller join by connection, the day's file choice
 * across logrotate (.1 plain, .N.gz), the merge across members, and the alarm's "new and over the threshold" rule
 * with its baseline guard (no history = no verdict, never "everything is new").
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { gzipSync } from 'zlib';
import { tmpdir } from 'os';
import path from 'path';
// @ts-expect-error plain .mjs without types
import { shapeOf, shapeText, lineShape, digestLines, safeKey } from '../../infrastructure/mongo-selfhost/ops/slowlog.mjs';
// @ts-expect-error plain .mjs without types
import { mergeMembers, mergePoints, findNew, privacyFaults, unusedIndexes, VALUE_RE } from '../../infrastructure/mongo-selfhost/ops/slow-merge.mjs';

const OPS = path.resolve(__dirname, '../../infrastructure/mongo-selfhost/ops');
const EMAIL = 'reader.name@example.org';
const OID = '64b7f0c2a1e4d3b2c1a09876';

const line = (o: Record<string, unknown>) => JSON.stringify(o);
const meta = (ctx: string, t: string, app?: string) =>
  line({ t: { $date: t }, s: 'I', c: 'NETWORK', id: 51800, ctx, msg: 'client metadata', attr: { remote: '127.0.0.1:5000', client: ctx, doc: { ...(app ? { application: { name: app } } : {}), driver: { name: 'nodejs' }, env: { name: 'vercel' } } } });
const auth = (ctx: string, t: string, user: string) =>
  line({ t: { $date: t }, s: 'I', c: 'ACCESS', id: 5286306, ctx, msg: 'Successfully authenticated', attr: { client: '127.0.0.1:5000', user, db: 'admin', mechanism: 'SCRAM-SHA-256' } });
const slow = (ctx: string, t: string, attr: Record<string, unknown>) =>
  line({ t: { $date: t }, s: 'I', c: 'COMMAND', id: 51803, ctx, msg: 'Slow query', attr: { type: 'command', isFromUserConnection: true, ...attr } });

// One fixture day, every line holding a value that must not survive.
const DAY = '2026-11-30';
const FIXTURE = [
  meta('conn1', `${DAY}T00:00:01.000+00:00`), auth('conn1', `${DAY}T00:00:01.100+00:00`, 'web'),
  meta('conn2', `${DAY}T00:00:02.000+00:00`, 'mongodump'), auth('conn2', `${DAY}T00:00:02.100+00:00`, 'pipeline'),
  slow('conn1', `${DAY}T01:00:00.000+00:00`, {
    ns: 'bookstore.users', durationMillis: 300, planSummary: 'COLLSCAN', docsExamined: 50000, nreturned: 1, queryShapeHash: 'A'.repeat(64),
    command: { find: 'users', filter: { email: EMAIL, _id: { $oid: OID }, 'progress.1234567': { $exists: true } }, sort: { created_at: -1 }, limit: 1, lsid: { id: { $uuid: '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0' } }, $db: 'bookstore' },
  }),
  slow('conn1', `${DAY}T02:00:00.000+00:00`, {
    ns: 'bookstore.users', durationMillis: 500, planSummary: 'COLLSCAN', docsExamined: 50000, nreturned: 1,
    command: { find: 'users', filter: { email: 'someone.else@example.com', _id: { $oid: '0123456789abcdef01234567' }, 'progress.7654321': { $exists: false } }, sort: { created_at: -1 }, limit: 5, $db: 'bookstore' },
  }),
  slow('conn1', `${DAY}T03:00:00.000+00:00`, {
    ns: 'bookstore.books', durationMillis: 200, planSummary: 'IXSCAN { title: 1 }', docsExamined: 10, nreturned: 10,
    command: { aggregate: 'books', pipeline: [{ $match: { title: { $regex: 'Corpus Hermeticum', $options: 'i' }, author_id: { $in: ['998877665544', '112233445566'] } } }, { $lookup: { from: 'authors', localField: 'author_id', foreignField: 'id', as: 'a' } }, { $group: { _id: '$language', n: { $sum: 1 } } }], cursor: {}, $db: 'bookstore' },
  }),
  slow('conn2', `${DAY}T04:00:00.000+00:00`, {
    ns: 'bookstore.pages', durationMillis: 900, planSummary: 'COLLSCAN', docsExamined: 1e6, nreturned: 1e6,
    command: { getMore: 123456789, collection: 'pages', $db: 'bookstore' }, originatingCommand: { find: 'pages', filter: {}, $db: 'bookstore' },
  }),
  line({ t: { $date: `${DAY}T05:00:00.000+00:00` }, s: 'I', c: 'WRITE', id: 51803, ctx: 'conn1', msg: 'Slow query', attr: {
    type: 'update', isFromUserConnection: true, ns: 'bookstore.users', durationMillis: 150, planSummary: 'IXSCAN { email: 1 }', nMatched: 1,
    command: { q: { email: EMAIL }, u: { $set: { name: 'Jane Reader', [`sessions.${EMAIL}`]: 1 } }, multi: false, upsert: true } } }),
  slow('conn9', `${DAY}T06:00:00.000+00:00`, { ns: 'bookstore.pages', durationMillis: 120, command: { $truncated: `{ find: "pages", filter: { owner: "${EMAIL}" } }` } }),
  // A slow line from the day before, in the same file: not this day's.
  slow('conn1', '2026-11-29T23:59:59.000+00:00', { ns: 'bookstore.users', durationMillis: 99999, command: { find: 'users', filter: { x: 1 } } }),
];

describe('shapes carry no values', () => {
  const r = digestLines(FIXTURE, DAY);
  const stored = JSON.stringify(r.shapes.map((s: { ms?: number[] }) => ({ ...s, ms: undefined })));

  it('no email, ObjectId, uuid, long id, regex or literal from the fixture survives', () => {
    for (const v of [EMAIL, 'someone.else', 'example', OID, '0123456789abcdef', '0f1e2d3c', '1234567', '7654321', '998877665544', 'Corpus', 'Hermeticum', 'Jane', '123456789'])
      expect(stored).not.toContain(v);
    // counters are numbers by design; the text that comes from the query is the shape, the plans and the callers
    for (const sh of r.shapes) expect([sh.shape, ...Object.keys(sh.plans), ...Object.keys(sh.callers)].join(' ')).not.toMatch(VALUE_RE);
  });

  it('two queries that differ only in their values are one shape', () => {
    const users = r.shapes.filter((s: { ns: string; op: string }) => s.ns === 'bookstore.users' && s.op === 'find');
    expect(users).toHaveLength(1);
    expect(users[0].count).toBe(2);
    expect(users[0].total_ms).toBe(800);
    expect(users[0].collscan).toBe(2);
    expect(users[0].shape).toBe('{filter:{email, _id, <key>:{$exists}}, sort:{created_at:-1}, limit}');
  });

  it('keeps field names, operators, field paths and lookup names; drops the values', () => {
    const agg = r.shapes.find((s: { ns: string }) => s.ns === 'bookstore.books');
    expect(agg.shape).toBe('{pipeline:[{$match:{title:{$regex, $options}, author_id:{$in:[?]}}},{$lookup:{from:authors, localField:author_id, foreignField:id, as:a}},{$group:{_id:$language, n:{$sum}}}]}');
  });

  it('an update keeps its filter and operators; a value used as a key becomes <key>', () => {
    const u = r.shapes.find((s: { op: string }) => s.op === 'update');
    expect(u.shape).toBe('{q:{email}, u:{$set:{name, <key>}}, upsert:true}');
  });

  it('a truncated command is kept as a marker, never as its text', () => {
    const t = r.shapes.find((s: { op: string }) => s.op === 'truncated');
    expect(t.shape).toBe('{$truncated}');
  });

  it('a getMore takes the shape of the command that opened the cursor', () => {
    expect(r.shapes.find((s: { op: string }) => s.op === 'getMore(find)').shape).toBe('{filter:{}}');
  });

  it('keys that look like data are replaced', () => {
    for (const k of [EMAIL, '1234567', OID, 'a b', 'x'.repeat(65)]) expect(safeKey(k)).toBe('<key>');
    for (const k of ['pipeline_auto.status', 'translation.data', 'detected_images.0']) expect(safeKey(k)).toBe(k);
  });

  it('a string is kept only as a field path or a lookup name', () => {
    expect(shapeOf({ a: '$title', b: 'title', c: '$100', from: EMAIL })).toEqual({ a: '$title', b: '?', c: '?', from: '?' });
    expect(shapeText(shapeOf({ sort: { a: 1, b: -1 }, n: 1 }))).toBe('{sort:{a:1, b:-1}, n}');
  });
});

describe('callers and the day', () => {
  const r = digestLines(FIXTURE, DAY);
  it('joins a slow line to its connection: database user, and the app when one was sent', () => {
    const by = (op: string) => r.shapes.find((s: { op: string }) => s.op === op).callers;
    expect(by('aggregate')).toEqual({ web: 1 });
    expect(by('getMore(find)')).toEqual({ 'pipeline/mongodump': 1 });
    expect(by('truncated')).toEqual({ unknown: 1 });
    expect(r.joined).toBe(r.slow - 1);
  });
  it('counts only the asked day', () => {
    expect(r.slow).toBe(6);
    expect(r.shapes.some((s: { max_ms: number }) => s.max_ms === 99999)).toBe(false);
  });
  it('lineShape names batch writes apart from their statements', () => {
    expect(lineShape({ type: 'command', ns: 'b.c', command: { update: 'c', updates: 3 } }).op).toBe('update (batch)');
    expect(lineShape({ type: 'command', ns: 'bookstore.$cmd', command: { update: 'books', updates: 3 } })).toMatchObject({ ns: 'bookstore.books', op: 'update (batch)' });
    expect(lineShape({ type: 'command', ns: 'bookstore.$cmd', command: { update: EMAIL, updates: 3 } }).ns).toBe('bookstore.$cmd');
  });
});

describe('slowlog.sh picks the day\'s file across logrotate', () => {
  it('reads .1 (plain) for yesterday and .2.gz for the day before, and nothing else', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'slowlog-'));
    try {
      const day = (d: string) => [meta('conn1', `${d}T00:00:00.500+00:00`), auth('conn1', `${d}T00:00:00.600+00:00`, 'web'),
        slow('conn1', `${d}T10:00:00.000+00:00`, { ns: 'bookstore.books', durationMillis: 1000, command: { find: 'books', filter: { title: 'Secret Title' } } })].join('\n') + '\n';
      writeFileSync(path.join(dir, 'mongod.log'), day('2026-12-01'));
      writeFileSync(path.join(dir, 'mongod.log.1'), day('2026-11-30'));
      writeFileSync(path.join(dir, 'mongod.log.2.gz'), gzipSync(day('2026-11-29')));
      const run = (d: string) => spawnSync('bash', [path.join(OPS, 'slowlog.sh')], {
        encoding: 'utf8', timeout: 60_000,
        env: { ...process.env, DAY: d, SLOWLOG_LOG_DIR: dir, SLOWLOG_JS: readFileSync(path.join(OPS, 'slowlog.mjs'), 'utf8'), PATH: `${dir}/nobin:${process.env.PATH}` },
      }).stdout;
      for (const [d, f] of [['2026-11-30', 'mongod.log.1'], ['2026-11-29', 'mongod.log.2.gz'], ['2026-12-01', 'mongod.log']]) {
        const out = run(d);
        expect(out).toContain(`FILES {"day":"${d}","files":["${f}"]}`);
        const s = JSON.parse(/^SLOW (.*)$/m.exec(out)![1]);
        expect(s.slow).toBe(1);
        expect(s.shapes[0].callers).toEqual({ web: 1 });
        expect(out).not.toContain('Secret');
        expect(out).toMatch(/^STATS \{/m);
      }
      expect(run('2026-11-01')).toContain('SLOW {"error":"no log file for that day"}');
      // a day whose file holds no matching line at all: one clean SLOW line, not a "parser failed" after it
      writeFileSync(path.join(dir, 'mongod.log'), line({ t: { $date: '2026-12-02T00:00:00.100+00:00' }, msg: 'other' }) + '\n');
      const empty = run('2026-12-02').split('\n').filter((l) => l.startsWith('SLOW '));
      expect(empty).toHaveLength(1);
      expect(JSON.parse(empty[0].slice(5))).toMatchObject({ slow: 0, shapes: [] });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('merge, unused indexes and the alarm', () => {
  const shape = (id: string, total_ms: number, extra: Record<string, unknown> = {}) => ({
    id, ns: 'bookstore.books', op: 'find', shape: '{filter:{a}}', count: 2, total_ms, max_ms: total_ms / 2, ms: [total_ms / 2, total_ms / 2],
    docs_examined: 10, keys_examined: 0, nreturned: 5, collscan: 0, no_time_limit: 0, plans: { 'IXSCAN { a: 1 }': 2 }, callers: { web: 2 }, qsh: ['H1'], ...extra,
  });
  const members = [
    { member: 'sl-db-2', slow: { shapes: [shape('s1', 70_000), shape('s2', 20_000, { collscan: 2, plans: { COLLSCAN: 2 } })] },
      stats: { qs: [{ h: 'H1', exec: 1000, ms: 9000 }], idx: [{ coll: 'books', name: 'a_1', ops: 5 }, { coll: 'books', name: 'b_1', ops: 0, mb: 3 }, { coll: 'books', name: 'c_1', ops: 0, ttl: true }, { coll: 'books', name: '_id_', ops: 0 }] } },
    { member: 'sl-db-3', slow: { shapes: [shape('s1', 10_000), shape('s3', 90_000, { callers: { 'pipeline/mongodump': 2 }, collscan: 2 })] },
      stats: { qs: [{ h: 'H1', exec: 500, ms: 1000 }], idx: [{ coll: 'books', name: 'a_1', ops: 0 }, { coll: 'books', name: 'b_1', ops: 0, mb: 3 }, { coll: 'books', name: 'c_1', ops: 0, ttl: true }] } },
    { member: 'sl-db-1', reachable: false },
  ];
  const m = mergeMembers(members);

  it('adds a shape across members and joins $queryStats by hash', () => {
    const s1 = m.shapes.find((s: { id: string }) => s.id === 's1');
    expect(s1.total_ms).toBe(80_000);
    expect(s1.count).toBe(4);
    expect(s1.by_member).toEqual({ 'sl-db-2': { count: 2, total_ms: 70_000 }, 'sl-db-3': { count: 2, total_ms: 10_000 } });
    expect(s1.since_restart).toEqual({ exec: 1500, ms: 10_000 });
    expect(s1.ms).toBeUndefined();
    expect(m.shapes[0].id).toBe('s3');
  });

  it('an index is unused only with zero uses on every member that answered; _id_ is never listed', () => {
    expect(unusedIndexes(members).map((i: { name: string }) => i.name)).toEqual(['b_1', 'c_1']);
    expect(unusedIndexes(members).find((i: { name: string }) => i.name === 'c_1').note).toBe('expires rows (TTL)');
  });

  it('with too little history there is no verdict, not a flood of "new" shapes', () => {
    const v = findNew(m.shapes, [{ day: 'x', shape_ids: [] }]);
    expect(v.judged).toBe(false);
    expect(v.flagged).toEqual([]);
  });

  it('flags a new shape over the threshold; not an old one, not a backup scan', () => {
    const history = [1, 2, 3].map((d) => ({ day: `d${d}`, shape_ids: ['s2'] }));
    expect(findNew(m.shapes, history).flagged.map((s: { id: string }) => s.id)).toEqual(['s1']);
    // positive control for the collection-scan rule: s2 is new once history no longer holds it
    const fresh = [1, 2, 3].map((d) => ({ day: `d${d}`, shape_ids: ['s1'] }));
    expect(findNew(m.shapes, fresh).flagged.map((s: { id: string }) => s.id)).toEqual(['s2']);
  });

  it('a one-off read by a session does not file; the same shape repeated, or sent by the site, does', () => {
    const history = [1, 2, 3].map((d) => ({ day: `d${d}`, shape_ids: [] }));
    const one = (callers: Record<string, number>, count: number) => mergeMembers([{ member: 'x', slow: { shapes: [shape('o1', 400_000, { count, callers })] } }]).shapes;
    expect(findNew(one({ laptop: 1 }, 1), history).flagged).toEqual([]);
    expect(findNew(one({ pipeline: 12 }, 12), history).flagged).toHaveLength(1);
    expect(findNew(one({ web: 1 }, 1), history).flagged).toHaveLength(1);
  });

  it('privacyFaults catches a value that got into a shape', () => {
    const bad = mergeMembers([{ member: 'x', slow: { shapes: [shape('p1', 1, { shape: `{filter:{email:${EMAIL}}}` })] } }]);
    expect(privacyFaults(bad.shapes)).toEqual(['p1']);
    expect(privacyFaults(m.shapes)).toEqual([]);
  });
});

describe('hourly points for the scatter (v3 #1469, ops/slow-points.mjs)', () => {
  const FIXTURE_VALUES = [EMAIL, 'someone.else', 'example', OID, '0123456789abcdef', '0f1e2d3c', '1234567', '7654321', '998877665544', 'Corpus', 'Hermeticum', 'Jane', '123456789'];

  it('an hour keeps only that hour\'s operations, each as time, duration, shape, caller and scan flag', () => {
    const r = digestLines(FIXTURE, `${DAY}T01`, { slowest: 10, sample: 10 });
    expect(r.slow).toBe(1);
    expect(r.points.seen).toBe(1);
    expect(r.points.slowest).toEqual([{ t: Date.parse(`${DAY}T01:00:00.000+00:00`), ms: 300, id: r.shapes[0].id, caller: 'web', x: 1 }]);
  });

  it('the stored hour row holds no value from the log, and a shape that looks like one is withheld', () => {
    const r = digestLines(FIXTURE, DAY, { slowest: 3, sample: 2 });
    expect(r.points.slowest.map((p: { ms: number }) => p.ms)).toEqual([900, 500, 300]);
    const row = mergePoints([{ member: 'sl-db-2', reachable: true, slow: r }]);
    expect(row.slow).toBe(6); // the seventh slow line is the day before
    expect(row.privacy_faults).toBe(0);
    const stored = JSON.stringify(row);
    for (const v of FIXTURE_VALUES) expect(stored).not.toContain(v);
    expect([...row.shapes.map((s: { shape: string; plan: string | null }) => `${s.shape} ${s.plan ?? ''}`), ...row.callers].join(' ')).not.toMatch(VALUE_RE);
    // Every point refers to a shape and a caller that are in the row.
    for (const p of row.points) { expect(row.shapes[p[3]]).toBeDefined(); expect(row.callers[p[4]]).toBeDefined(); }

    const leaky = { ...r, shapes: r.shapes.map((s: { shape: string }, i: number) => (i === 0 ? { ...s, shape: `{filter:{email:${EMAIL}}}` } : s)) };
    const bad = mergePoints([{ member: 'sl-db-2', reachable: true, slow: leaky }]);
    expect(bad.privacy_faults).toBeGreaterThan(0);
    expect(JSON.stringify(bad)).not.toContain(EMAIL);
  });

  it('merges members: the slowest across the set, plus a random share in proportion to each member\'s operations', () => {
    const pts = (n: number, base: number, id: string) => Array.from({ length: n }, (_, i) => ({ t: 1000 + i, ms: base + i, id, caller: 'web', x: 0 }));
    const mem = (member: string, seen: number, base: number) => ({
      member, reachable: true,
      slow: { shapes: [{ id: `s-${member}`, ns: 'bookstore.books', op: 'find', shape: '{filter:{title}}', plans: { 'IXSCAN { title: 1 }': 1 } }],
        points: { slowest: pts(5, base, `s-${member}`), sample: pts(10, 100, `s-${member}`).map((p) => ({ ...p, t: p.t + 500 })), seen } },
    });
    const row = mergePoints([mem('sl-db-1', 300, 5000), mem('sl-db-2', 100, 200), { member: 'sl-db-3', reachable: false }], { slowest: 4, sample: 8 });
    const slowest = row.points.filter((p: number[]) => !p[6]);
    expect(slowest.map((p: number[]) => p[1]).sort((a: number, b: number) => b - a)).toEqual([5004, 5003, 5002, 5001]);
    const drawn = row.points.filter((p: number[]) => p[6]);
    // 8 drawn, 6 from the member with three quarters of the operations, 2 from the other.
    expect(drawn.filter((p: number[]) => row.members[p[2]].member === 'sl-db-1')).toHaveLength(6);
    expect(drawn.filter((p: number[]) => row.members[p[2]].member === 'sl-db-2')).toHaveLength(2);
    expect(row.members[2]).toMatchObject({ member: 'sl-db-3', reachable: false, slow: null });
    expect(row.read).toBe(2);
    // A member that answered ssh but whose parse failed is not counted as read.
    expect(mergePoints([{ member: 'sl-db-1', reachable: true, slow: { error: 'parser failed' } }]).read).toBe(0);
    expect(row.shapes[0].plan).toBe('IXSCAN { title: 1 }');
  });
});
