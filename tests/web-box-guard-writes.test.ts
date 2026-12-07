// PRIOR ART: tests/web-box-make-env.test.ts spawns make-env.mjs for the reader policy; this spawns it the same way
// for GUARD_MONGO_WRITES. Nothing compared the guard list with the role in users.js or with the code that writes.
//
// The web boxes may write exactly what a reader render writes (#886, #917). Three places must agree:
//   1. the code that writes (src/lib/api-usage.ts, agent-requests.ts, bot-reads.ts),
//   2. the box write guard's list (GUARD_MONGO_WRITES from infrastructure/web-box/make-env.mjs, wire commands),
//   3. the database role slWebBox (infrastructure/mongo-selfhost/listener/users.js, role actions).
// A write the code makes but the guard or role lacks goes silently uncounted on a box (#886: bot_reads); a write
// the guard or role allows that no code makes is scope nobody approved.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.join(__dirname, '..');
const read = (p: string) => readFileSync(path.join(ROOT, p), 'utf8');

// Which source file writes which collection. Each file writes only this one collection.
const WRITERS: Record<string, string> = {
  api_usage: 'src/lib/api-usage.ts',
  analytics_agent_requests: 'src/lib/agent-requests.ts',
  bot_reads: 'src/lib/bot-reads.ts',
};

function guardList(): Map<string, Set<string>> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    BOX_MONGODB_URI: 'mongodb://webbox:pw@10.0.0.2:27017/?replicaSet=rs0&authSource=admin',
    GUARD_MONGO_HOSTS: '10.0.0.2',
    MONGODB_DB: 'bookstore',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon',
    PROVENANCE_SECRET_KEY: 'test-provenance-key',
    METERED_READER: '1', API_AUTH_ENFORCE: '1', API_ANON_LIMIT_PER_HOUR: '120', AUTHOR_THESAURUS_READPATH: '1',
  };
  const r = spawnSync(process.execPath, [path.join(ROOT, 'infrastructure/web-box/make-env.mjs')], { env, encoding: 'utf8' });
  expect(r.status).toBe(0);
  const line = r.stdout.split('\n').find((l) => l.startsWith('GUARD_MONGO_WRITES='));
  expect(line).toBeDefined();
  // Parsed as guard.cjs parses it: `db.coll:cmd,cmd;…`, commands lowercased.
  const out = new Map<string, Set<string>>();
  for (const part of line!.slice('GUARD_MONGO_WRITES='.length).split(';').map((x) => x.trim()).filter(Boolean)) {
    const [ns, cmds] = part.split(':');
    out.set(ns.trim(), new Set(cmds.split(',').map((c) => c.trim().toLowerCase()).filter(Boolean)));
  }
  return out;
}

function rolePrivileges(): Map<string, Set<string>> {
  const src = read('infrastructure/mongo-selfhost/listener/users.js');
  const m = src.match(/const webBoxPrivileges = (\[[\s\S]*?\n\]);/);
  expect(m).not.toBeNull();
  const privs = new Function(`return ${m![1]}`)() as { resource: { db: string; collection: string }; actions: string[] }[];
  const out = new Map<string, Set<string>>();
  for (const p of privs) out.set(`${p.resource.db}.${p.resource.collection}`, new Set(p.actions));
  return out;
}

// The driver method → the wire command the guard sees, and the role actions the database checks.
const METHOD: Record<string, { cmd: string; actions: string[] }> = {
  insertOne: { cmd: 'insert', actions: ['insert'] },
  insertMany: { cmd: 'insert', actions: ['insert'] },
  updateOne: { cmd: 'update', actions: ['update'] },
  updateMany: { cmd: 'update', actions: ['update'] },
  replaceOne: { cmd: 'update', actions: ['update'] },
  deleteOne: { cmd: 'delete', actions: ['remove'] },
  deleteMany: { cmd: 'delete', actions: ['remove'] },
  findOneAndUpdate: { cmd: 'findandmodify', actions: ['find', 'update'] },
  findOneAndReplace: { cmd: 'findandmodify', actions: ['find', 'update'] },
  findOneAndDelete: { cmd: 'findandmodify', actions: ['find', 'remove'] },
  bulkWrite: { cmd: 'bulkwrite', actions: ['insert', 'update', 'remove'] },
  createIndex: { cmd: 'createindexes', actions: ['createIndex'] },
  createIndexes: { cmd: 'createindexes', actions: ['createIndex'] },
  dropIndex: { cmd: 'dropindexes', actions: ['dropIndex'] },
  drop: { cmd: 'drop', actions: ['dropCollection'] },
};

function codeWrites(file: string) {
  const src = read(file);
  const cmds = new Set<string>();
  const actions = new Set<string>();
  for (const m of src.matchAll(/\.(\w+)\(/g)) {
    const w = METHOD[m[1]];
    if (!w) continue;
    cmds.add(w.cmd);
    w.actions.forEach((a) => actions.add(a));
    // An upsert also needs `insert` from the role (MongoDB checks both actions), but it is one `update` command.
    if (w.cmd === 'update' && /upsert:\s*true/.test(src)) actions.add('insert');
  }
  return { cmds, actions };
}

describe('web box writes: code, guard list and role agree', () => {
  const guard = guardList();
  const role = rolePrivileges();

  it('the guard and the role cover the same collections, and only those the reader-render code writes', () => {
    const colls = Object.keys(WRITERS).map((c) => `bookstore.${c}`).sort();
    expect([...guard.keys()].sort()).toEqual(colls);
    expect([...role.keys()].sort()).toEqual(colls);
  });

  for (const [coll, file] of Object.entries(WRITERS)) {
    it(`${coll}: the guard lists exactly the write commands ${file} sends`, () => {
      expect([...guard.get(`bookstore.${coll}`)!].sort()).toEqual([...codeWrites(file).cmds].sort());
    });
    it(`${coll}: the role grants exactly the actions those writes need`, () => {
      expect([...role.get(`bookstore.${coll}`)!].sort()).toEqual([...codeWrites(file).actions].sort());
    });
  }

  it('bot_reads (#917): an upsert and two indexes; no plain insert through the guard, no delete anywhere', () => {
    expect([...guard.get('bookstore.bot_reads')!].sort()).toEqual(['createindexes', 'update']);
    expect([...role.get('bookstore.bot_reads')!].sort()).toEqual(['createIndex', 'insert', 'update']);
    for (const acts of role.values()) expect(acts.has('remove')).toBe(false);
    for (const cmds of guard.values()) expect(cmds.has('delete')).toBe(false);
  });
});
