#!/usr/bin/env node
/**
 * Refuse a Postgres client built without TLS, and a NEW one built outside scripts/lib/pg-client.mjs (#508).
 *
 * PRIOR ART: scripts/audit/translation-data-readers.mjs — the same baseline-ratchet lint run in the
 * `static` CI job; this one watches `new pg.Client(` / `new pg.Pool(` instead of a field read.
 *
 * WHY. "Require TLS" can only be switched on at the database once no lane opens a plain-text
 * connection. On 2026-11-18, 21 files built a `pg` client with no TLS setting; they now use
 * newPgClient()/newPgPool() from scripts/lib/pg-client.mjs, which always sets it.
 *
 * TWO RULES, over every .js/.mjs/.cjs/.ts/.mts/.tsx file under src/ and scripts/ that loads `pg`
 * (import, require or dynamic import):
 *   1. Every `new X.Client(...)` / `new X.Pool(...)` / `new Client(...)` / `new Pool(...)` must name
 *      a truthy `ssl:` in its arguments. A config passed as a variable cannot be read, so it fails too:
 *      build it with pgConfig() from the helper instead. No exceptions, no allowlist.
 *   2. Files that build a client with inline `ssl:` instead of calling the helper are counted, and
 *      the count may only fall (baseline in scripts/lib/pg-client-tls-baseline.json). Moving one to
 *      the helper means lowering the number in the same PR; a new script uses the helper.
 * The `postgres` npm package is refused outright (rule 1 cannot read its options the same way).
 * Not scanned: tests/, `_archived/`, the helper itself and this file.
 *
 * USAGE
 *   node scripts/audit/pg-client-tls.mjs                  # exit 1 on a violation
 *   node scripts/audit/pg-client-tls.mjs --list           # every inline-TLS file and every violation
 *   node scripts/audit/pg-client-tls.mjs --write-baseline # record today's count (refuses to grow it)
 */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = process.cwd();
const BASELINE = 'scripts/lib/pg-client-tls-baseline.json';
const SCAN = ['src', 'scripts'];
const SKIP_DIR = new Set(['node_modules', '_archived', 'worktrees', '.next', 'output']);
const EXEMPT = new Set(['scripts/lib/pg-client.mjs', 'scripts/audit/pg-client-tls.mjs']);

const LOADS_PG = /from\s*['"]pg['"]|require\(\s*['"]pg['"]\s*\)|import\(\s*['"]pg['"]\s*\)|\)\(\s*['"]pg['"]\s*\)/;
const LOADS_POSTGRES_JS = /from\s*['"]postgres['"]|require\(\s*['"]postgres['"]\s*\)|import\(\s*['"]postgres['"]\s*\)/;
const ALIAS = /\b(?:Client|Pool)\s*:\s*([\w$]+)/g; // const { Client: PgClient } = pg

/** `new X.Client(`, `new Pool(`, and `new PgClient(` when PgClient was destructured from pg. */
function constructRegex(src) {
  const aliases = [...src.matchAll(ALIAS)].map((m) => m[1].replace(/\$/g, '\\$'));
  const names = ['Client', 'Pool', ...aliases].join('|');
  return new RegExp(`\\bnew\\s+(?:[\\w$]+\\.)?(?:${names})\\s*\\(`, 'g');
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(m?js|cjs|mts|ts|tsx)$/.test(name) && !/\.test\.|\.spec\./.test(name)) out.push(p);
  }
  return out;
}

/** The text between the `(` at `open` and its matching `)`, skipping quoted strings and comments. */
function argsAt(src, open) {
  let depth = 0;
  let quote = null;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue; }
    if (ch === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 1; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
}

/** True when a constructor's argument text sets a truthy `ssl`. */
export function argsHaveTls(args) {
  const m = args.match(/\bssl\s*:\s*([^,}\n]+)/);
  if (!m) return false;
  const v = m[1].trim();
  return !/^(false|null|undefined|0)\b/.test(v) && !/^(''|""|``)/.test(v);
}

/** Scan one file's source. Returns { constructs, noTls: [line…], postgresJs }. */
export function scanSource(src) {
  if (!LOADS_PG.test(src) && !LOADS_POSTGRES_JS.test(src)) return { constructs: 0, noTls: [], postgresJs: false };
  const noTls = [];
  let constructs = 0;
  if (LOADS_PG.test(src)) {
    for (const m of src.matchAll(constructRegex(src))) {
      constructs++;
      const open = m.index + m[0].length - 1;
      if (!argsHaveTls(argsAt(src, open))) noTls.push(src.slice(0, m.index).split('\n').length);
    }
  }
  return { constructs, noTls, postgresJs: LOADS_POSTGRES_JS.test(src) };
}

export function scan(root = ROOT) {
  const inline = [];
  const violations = [];
  for (const base of SCAN) {
    if (!existsSync(join(root, base))) continue;
    for (const f of walk(join(root, base))) {
      const rel = relative(root, f).split('\\').join('/');
      if (EXEMPT.has(rel)) continue;
      const r = scanSource(readFileSync(f, 'utf8'));
      if (r.postgresJs) violations.push(`${rel}: loads the \`postgres\` package; use newPgClient()/newPgPool() from scripts/lib/pg-client.mjs`);
      for (const line of r.noTls) violations.push(`${rel}:${line}: pg client built without TLS`);
      if (r.constructs) inline.push(rel);
    }
  }
  return { inline: inline.sort(), violations };
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const args = process.argv.slice(2);
  const { inline, violations } = scan();
  const baseline = existsSync(join(ROOT, BASELINE)) ? JSON.parse(readFileSync(join(ROOT, BASELINE), 'utf8')) : { count: 0 };
  const fix = 'Build the client with newPgClient() / newPgPool() from scripts/lib/pg-client.mjs (TLS always on, #508).';

  if (args.includes('--list')) {
    for (const f of inline) console.log(`  ${f}`);
    for (const v of violations) console.log(`✗ ${v}`);
    console.log(`\n${inline.length} file(s) build a pg client with inline TLS (baseline ${baseline.count}); ${violations.length} violation(s).`);
    process.exit(0);
  }
  if (args.includes('--write-baseline')) {
    if (inline.length > baseline.count) {
      console.error(`Refusing to grow the baseline from ${baseline.count} to ${inline.length}. ${fix}`);
      process.exit(1);
    }
    const out = {
      _comment: 'How many files under src/ and scripts/ build a pg client with inline `ssl:` instead of scripts/lib/pg-client.mjs (#508). A number to SHRINK; see the list with node scripts/audit/pg-client-tls.mjs --list.',
      count: inline.length,
    };
    writeFileSync(join(ROOT, BASELINE), JSON.stringify(out, null, 2) + '\n');
    console.log(`Wrote ${BASELINE}: ${inline.length} (was ${baseline.count}).`);
    process.exit(0);
  }

  let bad = false;
  if (violations.length) {
    console.error(`\n✗ ${violations.length} Postgres client(s) without TLS (#508):\n  ${violations.join('\n  ')}\n\n${fix}`);
    bad = true;
  }
  if (inline.length > baseline.count) {
    console.error(`\n✗ ${inline.length} files build a pg client outside the helper; the baseline allows ${baseline.count} (#508).\n` +
      `Run --list to see them. ${fix}`);
    bad = true;
  } else if (inline.length < baseline.count) {
    console.error(`\n✗ ${inline.length} files build a pg client outside the helper, below the baseline of ${baseline.count}. ` +
      `Lower it in the same PR: node scripts/audit/pg-client-tls.mjs --write-baseline`);
    bad = true;
  }
  if (bad) process.exit(1);
  console.log(`✓ pg clients: every one has TLS; ${inline.length} file(s) still build inline (baseline ${baseline.count}).`);
}
