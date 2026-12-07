#!/usr/bin/env node
/**
 * data-registry-refs.mjs — which code writes and which code reads each collection and table (v3 #716 step 1).
 *
 * PRIOR ART: scripts/audit/translation-data-readers.mjs and scripts/audit/provenance-writers.mjs each find the
 * readers or writers of ONE field family; scripts/audit/field-sprawl.mjs finds fields nobody reads on books/pages;
 * scripts/workers/lib/mongo-collection-counts.mjs lists collections with counts but not the code that touches them.
 * None of them answers "what writes and what reads collection X" for every collection and table, which the data
 * registry (infrastructure/data-registry.json) needs for its writes/reads columns and the prune list.
 *
 * How (static, from tracked files only, `git grep`):
 *   MongoDB   `.collection('<name>')`, and `.collection(CONST)` where CONST is a string constant naming a
 *             registered collection. A hit is a WRITE when an insert/update/replace/delete/bulkWrite/
 *             findOneAnd…, $merge or $out follows on the same chain, or on the variable the chain was assigned to
 *             anywhere in the file; a READ when find/aggregate/count/distinct/watch does; else a bare REF.
 *   Postgres  supabase-js `.from('<name>')` (insert/upsert/update/delete = write, select = read) and SQL
 *             (INSERT INTO / UPDATE / DELETE FROM / COPY / TRUNCATE = write; FROM / JOIN = read;
 *             CREATE TABLE / ALTER TABLE = defines), only in files that talk to Postgres.
 *   Files under tests/, docs and Markdown are not code that runs; scripts/_archived is reported as archived.
 *   A file named in a crontab snapshot (scripts/workers/crontab.production, infrastructure/*-crontab) or a
 *   vercel.json cron route is marked scheduled.
 * Static analysis misses dynamic names (`collection(name)` built at run time): a collection with no hit is
 * "no code found", which the registry treats as a question for a human, never as proof that it is unused.
 *
 *   node scripts/audit/data-registry-refs.mjs --names=<file.json> [--out=<refs.json>]
 *     --names  JSON { "mongo": ["pages", …], "postgres": ["books_catalog", …] }
 *   node scripts/audit/data-registry-refs.mjs --registry   names from infrastructure/data-registry.json, and the
 *     code-derived columns (writes, reads, scheduled, code) are rewritten in place; curated columns are kept.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CODE_PATHS = ['src', 'scripts', 'workers', 'mcp-server', 'supabase', 'infrastructure', 'chatgpt-plugin', 'astrologuy'];
const CODE_EXT = /\.(m?[jt]sx?|cjs|sql|sh|py)$/;
const MONGO_WRITE = /\.(insertOne|insertMany|updateOne|updateMany|replaceOne|deleteOne|deleteMany|bulkWrite|findOneAndUpdate|findOneAndReplace|findOneAndDelete|drop|rename|createIndex|createIndexes|dropIndex|initializeOrderedBulkOp|initializeUnorderedBulkOp)\s*\(|\$merge|\$out\b/;
const MONGO_READ = /\.(find|findOne|aggregate|countDocuments|estimatedDocumentCount|distinct|watch|listIndexes|indexes|stats)\s*[(<]/;
const PG_HINT = /supabase|pg-client|newPgClient|newPgPool|from 'pg'|require\('pg'\)|psql|postgres|SUPABASE_DB_URL/i;

function git(args) {
  try { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 }); } catch (e) { if (e.status === 1) return ''; throw e; }
}
const isCode = (f) => CODE_EXT.test(f) && !f.startsWith('tests/') && !f.includes('/__tests__/') && !/\.test\.[jt]sx?$/.test(f);
const fileCache = new Map();
const readFile = (f) => { if (!fileCache.has(f)) { try { fileCache.set(f, fs.readFileSync(path.join(ROOT, f), 'utf8')); } catch { fileCache.set(f, ''); } } return fileCache.get(f); };

/** Paths a crontab snapshot or a vercel.json cron names: the scripts that run on a schedule. */
export function scheduledFiles() {
  const out = new Set();
  const tabs = ['scripts/workers/crontab.production', ...git(['ls-files', 'infrastructure']).split('\n').filter((f) => /crontab$/.test(f))];
  for (const t of tabs) {
    for (const line of readFile(t).split('\n')) {
      if (/^\s*#/.test(line)) continue;
      for (const m of line.matchAll(/((?:scripts|workers|infrastructure)\/[\w./-]+\.(?:mjs|js|ts|sh|py|cjs))/g)) out.add(m[1]);
      // A cron route run in-process on a box (#1447): the line names the route, not its file.
      for (const m of line.matchAll(/run-cron-route\.mjs ([a-z0-9-]+)/g)) {
        const route = `src/app/api/cron/${m[1]}/route.ts`;
        if (fs.existsSync(path.join(ROOT, route))) out.add(route);
      }
    }
  }
  try {
    for (const c of JSON.parse(readFile('vercel.json')).crons || []) {
      const base = `src/app${c.path.split('?')[0]}`;
      for (const ext of ['route.ts', 'route.js']) if (fs.existsSync(path.join(ROOT, base, ext))) out.add(`${base}/${ext}`);
    }
  } catch { /* no vercel.json crons */ }
  return out;
}

/** The kind of code a path is, for sorting and for the registry's one-line "who". */
export function fileKind(f) {
  if (f.startsWith('scripts/_archived/') || f.includes('/archive/')) return 'archived';
  if (f.startsWith('src/app/api/')) return 'api';
  if (f.startsWith('src/')) return 'app';
  if (f.startsWith('mcp-server/')) return 'mcp';
  if (f.startsWith('scripts/aws-lambda/') || f.includes('lambda')) return 'lambda';
  if (f.startsWith('scripts/workers/') || f.startsWith('workers/')) return 'worker';
  if (f.startsWith('scripts/maintenance/')) return 'maintenance';
  if (f.startsWith('scripts/audit/')) return 'audit';
  if (f.startsWith('supabase/')) return 'migration';
  if (/^scripts\/(one-off|migration|eval|experiments|import|analysis|research)\//.test(f)) return 'one-off';
  if (f.startsWith('infrastructure/')) return 'infrastructure';
  return 'script';
}
const KIND_RANK = { api: 0, app: 1, mcp: 2, lambda: 3, worker: 4, maintenance: 5, infrastructure: 6, audit: 7, script: 8, migration: 9, 'one-off': 10, archived: 11 };

function classifyMongo(text, lineIdx, lines) {
  const window = lines.slice(lineIdx, lineIdx + 5).join('\n');
  const chainEnd = window.search(/;\s*$|\n\s*\n/m);
  const chain = chainEnd > 0 ? window.slice(0, chainEnd + 1) : window;
  const kinds = new Set();
  if (MONGO_WRITE.test(chain)) kinds.add('write');
  if (MONGO_READ.test(chain)) kinds.add('read');
  const line = lines[lineIdx];
  const v = line.match(/(?:const|let|var)\s+(?:\{[^}]*\}|([A-Za-z_$][\w$]*))\s*(?::[^=]+)?=\s*[^;]*\.collection\s*[<(]/) || line.match(/([A-Za-z_$][\w$]*)\s*[:=]\s*(?:await\s+)?[\w$.()[\]'"`]*\.collection\s*[<(]/);
  if (v && v[1]) {
    const name = v[1].replace(/[$]/g, '\\$');
    if (new RegExp(`\\b${name}\\s*\\??\\.\\s*(insertOne|insertMany|updateOne|updateMany|replaceOne|deleteOne|deleteMany|bulkWrite|findOneAndUpdate|findOneAndReplace|findOneAndDelete|drop|createIndex|createIndexes|initializeUnorderedBulkOp|initializeOrderedBulkOp)\\s*\\(`).test(text)) kinds.add('write');
    if (new RegExp(`\\b${name}\\s*\\??\\.\\s*(find|findOne|aggregate|countDocuments|estimatedDocumentCount|distinct|watch)\\s*[(<]`).test(text)) kinds.add('read');
  }
  return kinds;
}

function classifyPg(lines, lineIdx, name) {
  const line = lines[lineIdx];
  const window = lines.slice(lineIdx, lineIdx + 8).join('\n');
  const kinds = new Set();
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`\\.from\\(\\s*['"\`]${n}['"\`]`).test(line)) {
    if (/\.(insert|upsert|update|delete)\s*\(/.test(window)) kinds.add('write');
    if (/\.select\s*\(/.test(window) || !kinds.size) kinds.add('read');
    return kinds;
  }
  const q = `(?:IF\\s+(?:NOT\\s+)?EXISTS\\s+|CONCURRENTLY\\s+|ONLY\\s+)?(?:"?public"?\\.)?"?${n}"?\\b`;
  if (new RegExp(`\\b(INSERT\\s+INTO|UPDATE|DELETE\\s+FROM|TRUNCATE(?:\\s+TABLE)?|COPY|REFRESH\\s+MATERIALIZED\\s+VIEW(?:\\s+CONCURRENTLY)?)\\s+${q}`, 'i').test(line)) kinds.add('write');
  if (new RegExp(`\\b(FROM|JOIN)\\s+${q}`, 'i').test(line) && !new RegExp(`DELETE\\s+FROM\\s+${q}`, 'i').test(line)) kinds.add('read');
  if (new RegExp(`\\b(CREATE\\s+(?:UNLOGGED\\s+)?TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?|ALTER\\s+TABLE(?:\\s+IF\\s+EXISTS)?|CREATE\\s+(?:MATERIALIZED\\s+)?VIEW(?:\\s+IF\\s+NOT\\s+EXISTS)?|CREATE\\s+OR\\s+REPLACE\\s+VIEW)\\s+${q}`, 'i').test(line)) kinds.add('defines');
  return kinds;
}

function add(map, name, file, kinds) {
  const e = map.get(name) ?? new Map();
  const k = e.get(file) ?? new Set();
  for (const x of kinds) k.add(x);
  if (!kinds.size) k.add('ref');
  e.set(file, k);
  map.set(name, e);
}

export function scanRefs({ mongo = [], postgres = [] }) {
  const mongoSet = new Set(mongo), pgSet = new Set(postgres);
  const mongoHits = new Map(), pgHits = new Map();

  // 1. Mongo: literal collection names.
  const lit = git(['grep', '-n', '-I', '-E', "collection\\s*(<[^>]*>)?\\(\\s*['\"`][A-Za-z0-9_.-]+['\"`]", '--', ...CODE_PATHS]);
  for (const row of lit.split('\n')) {
    const m = row.match(/^([^:]+):(\d+):(.*)$/);
    if (!m || !isCode(m[1])) continue;
    for (const h of m[3].matchAll(/collection\s*(?:<[^>]*>)?\(\s*['"`]([A-Za-z0-9_.-]+)['"`]/g)) {
      if (!mongoSet.has(h[1])) continue;
      const text = readFile(m[1]);
      const lines = text.split('\n');
      add(mongoHits, h[1], m[1], classifyMongo(text, Number(m[2]) - 1, lines));
    }
  }
  // 2. Mongo: string constants that name a registered collection, used as `.collection(CONST)`.
  const consts = new Map(); // CONST -> Set(values)
  const defs = git(['grep', '-n', '-I', '-E', "(const|let|var)\\s+[A-Za-z_$][A-Za-z0-9_$]*\\s*(:\\s*[A-Za-z]+)?\\s*=\\s*['\"`][a-z][a-z0-9_]+['\"`]", '--', ...CODE_PATHS]);
  for (const row of defs.split('\n')) {
    const m = row.match(/^([^:]+):\d+:.*?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[A-Za-z]+)?\s*=\s*['"`]([a-z][a-z0-9_]+)['"`]/);
    if (!m || !isCode(m[1]) || !mongoSet.has(m[3])) continue;
    if (!consts.has(m[2])) consts.set(m[2], new Set());
    consts.get(m[2]).add(m[3]);
  }
  const uses = git(['grep', '-n', '-I', '-E', 'collection\\s*(<[^>]*>)?\\(\\s*[A-Za-z_$][A-Za-z0-9_$.]*\\s*[),]', '--', ...CODE_PATHS]);
  for (const row of uses.split('\n')) {
    const m = row.match(/^([^:]+):(\d+):(.*)$/);
    if (!m || !isCode(m[1])) continue;
    for (const h of m[3].matchAll(/collection\s*(?:<[^>]*>)?\(\s*([A-Za-z_$][\w$.]*)\s*[),]/g)) {
      const id = h[1].split('.').pop();
      const vals = consts.get(id);
      if (!vals || vals.size !== 1) continue; // ambiguous names (COLLECTION = 'a' in one file, 'b' in another) only count where defined
      const [name] = vals;
      const text = readFile(m[1]);
      // A constant defined in THIS file with another value wins over the global map.
      const local = text.match(new RegExp(`(?:const|let|var)\\s+${id.replace(/\$/g, '\\$')}\\s*(?::\\s*[A-Za-z]+)?\\s*=\\s*['"\`]([a-z][a-z0-9_]+)['"\`]`));
      const resolved = local ? local[1] : name;
      if (!mongoSet.has(resolved)) continue;
      add(mongoHits, resolved, m[1], classifyMongo(text, Number(m[2]) - 1, text.split('\n')));
    }
  }
  // Ambiguous constants: count them in the files that define them.
  for (const row of uses.split('\n')) {
    const m = row.match(/^([^:]+):(\d+):(.*)$/);
    if (!m || !isCode(m[1])) continue;
    for (const h of m[3].matchAll(/collection\s*(?:<[^>]*>)?\(\s*([A-Za-z_$][\w$]*)\s*[),]/g)) {
      const vals = consts.get(h[1]);
      if (!vals || vals.size === 1) continue;
      const text = readFile(m[1]);
      const local = text.match(new RegExp(`(?:const|let|var)\\s+${h[1].replace(/\$/g, '\\$')}\\s*(?::\\s*[A-Za-z]+)?\\s*=\\s*['"\`]([a-z][a-z0-9_]+)['"\`]`));
      if (local && mongoSet.has(local[1])) add(mongoHits, local[1], m[1], classifyMongo(text, Number(m[2]) - 1, text.split('\n')));
    }
  }

  // 3. Postgres: ONE grep for every table name in the contexts below, then each line is matched per name.
  if (pgSet.size) {
    const alt = [...pgSet].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|');
    const out = git(['grep', '-n', '-I', '-E', `from\\(\\s*['"\`](${alt})['"\`]|(FROM|JOIN|INTO|UPDATE|TABLE|COPY|VIEW|from|join|into|update|table|copy|view)\\s+(IF\\s+(NOT\\s+)?EXISTS\\s+|CONCURRENTLY\\s+|ONLY\\s+)?("?public"?\\.)?"?(${alt})"?([^A-Za-z0-9_]|$)`, '--', ...CODE_PATHS]);
    for (const row of out.split('\n')) {
      const m = row.match(/^([^:]+):(\d+):(.*)$/);
      if (!m || !isCode(m[1])) continue;
      const text = readFile(m[1]);
      if (!m[1].endsWith('.sql') && !PG_HINT.test(text)) continue;
      const lines = text.split('\n');
      for (const name of pgSet) {
        if (!m[3].includes(name)) continue;
        const kinds = classifyPg(lines, Number(m[2]) - 1, name);
        if (kinds.size) add(pgHits, name, m[1], kinds);
      }
    }
  }

  // 4. Names still without a hit: any exact quoted string literal in code (an index manifest row, a helper that
  //    takes the name, a list the backup walks). Counted as a bare ref, never as a writer or reader.
  for (const [set, hits] of [[mongoSet, mongoHits], [pgSet, pgHits]]) {
    for (const name of set) {
      if (hits.has(name)) continue;
      const out = git(['grep', '-l', '-I', '-E', `['"\`]${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`]`, '--', ...CODE_PATHS]);
      for (const f of out.split('\n').filter(Boolean)) if (isCode(f)) add(hits, name, f, new Set());
    }
  }

  const sched = scheduledFiles();
  const summarise = (hits) => {
    const files = [...(hits ?? new Map()).entries()].map(([f, k]) => ({ f, k: [...k], kind: fileKind(f), scheduled: sched.has(f) }));
    files.sort((a, b) => (KIND_RANK[a.kind] - KIND_RANK[b.kind]) || (b.scheduled - a.scheduled) || a.f.localeCompare(b.f));
    const live = files.filter((x) => x.kind !== 'archived');
    return {
      writes: live.filter((x) => x.k.includes('write')).map((x) => x.f),
      reads: live.filter((x) => x.k.includes('read') && !x.k.includes('write')).map((x) => x.f),
      refs: live.filter((x) => !x.k.includes('read') && !x.k.includes('write')).map((x) => x.f),
      archived: files.filter((x) => x.kind === 'archived').map((x) => x.f),
      scheduled: live.filter((x) => x.scheduled).map((x) => x.f),
      app: live.some((x) => ['api', 'app', 'mcp'].includes(x.kind)),
    };
  };
  return {
    mongo: Object.fromEntries(mongo.map((n) => [n, summarise(mongoHits.get(n))])),
    postgres: Object.fromEntries(postgres.map((n) => [n, summarise(pgHits.get(n))])),
  };
}

/** The registry's code columns for one row: at most `cap` paths each, and the full counts. */
export function codeColumns(r, cap = 6) {
  return {
    writes: r.writes.slice(0, cap),
    reads: r.reads.slice(0, cap),
    code: { writers: r.writes.length, readers: r.reads.length, other_refs: r.refs.length, archived_refs: r.archived.length, scheduled: r.scheduled.slice(0, 4), app: r.app },
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
  if (argv.includes('--registry')) {
    const file = path.join(ROOT, 'infrastructure/data-registry.json');
    const reg = JSON.parse(fs.readFileSync(file, 'utf8'));
    const names = { mongo: reg.rows.filter((r) => r.engine === 'mongo').map((r) => r.name), postgres: reg.rows.filter((r) => r.engine === 'postgres').map((r) => r.name) };
    const refs = scanRefs(names);
    for (const r of reg.rows) Object.assign(r, codeColumns(refs[r.engine][r.name]));
    reg.code_read_at = new Date().toISOString().slice(0, 10);
    fs.writeFileSync(file, `${JSON.stringify(reg, null, 2)}\n`);
    console.log(`[data-registry-refs] rewrote the code columns of ${reg.rows.length} rows in ${path.relative(ROOT, file)}`);
    return;
  }
  const names = JSON.parse(fs.readFileSync(arg('names'), 'utf8'));
  const refs = scanRefs(names);
  const out = arg('out');
  if (out) fs.writeFileSync(out, JSON.stringify(refs, null, 1));
  const none = (e) => Object.entries(refs[e]).filter(([, r]) => !r.writes.length && !r.reads.length && !r.refs.length).map(([n]) => n);
  console.log(`[data-registry-refs] mongo ${names.mongo.length}: no code ${none('mongo').length} · postgres ${names.postgres.length}: no code ${none('postgres').length}${out ? ` · wrote ${out}` : ''}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(`[data-registry-refs] FAILED: ${e.stack || e}`); process.exit(1); });
}
