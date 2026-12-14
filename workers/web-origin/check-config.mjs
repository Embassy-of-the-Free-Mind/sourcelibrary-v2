#!/usr/bin/env node
/**
 * check-config — refuse a web-origin deploy that would silently have no box (#919).
 *
 * PRIOR ART: none — looked in workers/ (image-resize has no deploy check), scripts/maintenance/
 * and scripts/audit/ (nothing reads a wrangler.toml). src/index.ts parseBoxBindings() reads
 * BOX_BINDINGS at run time with the same rules; this reads the file before it is deployed.
 *
 * wrangler.toml runs it as the custom build ([build] command), so `npx wrangler deploy` and
 * `npx wrangler dev` stop on a non-zero exit before anything is uploaded. It fails when:
 *   - a [[vpc_services]] service_id is not a UUID (the placeholders the repo ships with);
 *   - two services share one service_id (both "boxes" would be one box);
 *   - a box in [vars] BOX_BINDINGS has no [[vpc_services]] entry, or a service is in no box;
 *   - BOX_BINDINGS names no box, or an entry is malformed;
 *   - an app box in APP_BINDINGS (#1987) has no [[vpc_services]] entry, or is also a reader box in BOX_BINDINGS;
 *   - APP_PERCENT is not "0", "staff" or 1-100, or is on while APP_BINDINGS names no app box;
 *   - `routes` is not a top-level key (a key below a [table] header belongs to that table: on
 *     main before #919 `routes` sat under [observability], so the Worker had no route).
 * A Worker deployed with a placeholder id would find no binding and send every reader to
 * Vercel without a word; a deploy that stops here says why.
 *
 * Usage: node check-config.mjs [path/to/wrangler.toml]   (default: beside this file)
 * Exit: 0 ok, 1 refused.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BINDING_NAME_RE = /^[A-Z][A-Z0-9_]*$/;

/**
 * The subset of TOML this file uses: [table], [[array-of-tables]], `key = "string"`,
 * true/false, numbers, and arrays (kept as raw text, possibly over several lines). Returns
 * { root, tables: {name: {}}, arrays: {name: [{}]} }. Anything it cannot read is an error,
 * so a check never passes on a file it misread.
 */
export function readToml(text) {
  const root = {};
  const tables = {};
  const arrays = {};
  let cur = root;
  let depth = 0; // inside a multi-line array
  let pending = null; // { obj, key, raw }
  const lines = String(text).split('\n');
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n].replace(/\s+#.*$|^\s*#.*$/, '').trimEnd();
    if (depth > 0) {
      pending.raw += `\n${line}`;
      depth += (line.match(/\[/g) || []).length - (line.match(/\]/g) || []).length;
      if (depth <= 0) {
        pending.obj[pending.key] = { array: pending.raw };
        pending = null;
        depth = 0;
      }
      continue;
    }
    if (!line.trim()) continue;
    let m;
    if ((m = /^\s*\[\[\s*([A-Za-z0-9_.-]+)\s*\]\]\s*$/.exec(line))) {
      cur = {};
      (arrays[m[1]] ??= []).push(cur);
      continue;
    }
    if ((m = /^\s*\[\s*([A-Za-z0-9_.-]+)\s*\]\s*$/.exec(line))) {
      cur = tables[m[1]] ??= {};
      continue;
    }
    if (!(m = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line))) throw new Error(`line ${n + 1}: cannot read ${JSON.stringify(line)}`);
    const [, key, value] = m;
    if (value.startsWith('[')) {
      depth = (value.match(/\[/g) || []).length - (value.match(/\]/g) || []).length;
      if (depth > 0) pending = { obj: cur, key, raw: value };
      else cur[key] = { array: value };
      continue;
    }
    let v;
    if ((m = /^"((?:[^"\\]|\\.)*)"$/.exec(value))) v = JSON.parse(`"${m[1]}"`);
    else if (value === 'true' || value === 'false') v = value === 'true';
    else if (/^-?\d+(\.\d+)?$/.test(value)) v = Number(value);
    else throw new Error(`line ${n + 1}: cannot read the value of ${key}`);
    cur[key] = v;
  }
  if (depth > 0) throw new Error('an array is never closed');
  return { root, tables, arrays };
}

/** BOX_BINDINGS → [{binding, origin, label}] with the problems found. Mirrors src/index.ts. */
export function readBoxBindings(value) {
  const boxes = [];
  const problems = [];
  for (const raw of String(value ?? '').split(/[,\s]+/)) {
    if (!raw) continue;
    const i = raw.indexOf('=');
    const binding = i > 0 ? raw.slice(0, i) : '';
    if (!BINDING_NAME_RE.test(binding)) {
      problems.push(`BOX_BINDINGS entry ${JSON.stringify(raw)} is not BINDING=origin`);
      continue;
    }
    let u;
    try {
      u = new URL(raw.slice(i + 1));
    } catch {
      problems.push(`BOX_BINDINGS entry ${binding}: ${JSON.stringify(raw.slice(i + 1))} is not a URL`);
      continue;
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      problems.push(`BOX_BINDINGS entry ${binding}: scheme must be http or https`);
      continue;
    }
    const label = binding.replace(/^BOX_/, '').toLowerCase(); // src/index.ts bindingLabel()
    if (boxes.some((b) => b.binding === binding || b.label === label)) {
      problems.push(`BOX_BINDINGS names ${binding} (${label}) twice`);
      continue;
    }
    boxes.push({ binding, origin: u.origin, label });
  }
  return { boxes, problems };
}

/** Every reason this wrangler.toml must not be deployed; [] when it may. Pure. */
export function checkConfig(text) {
  let toml;
  try {
    toml = readToml(text);
  } catch (e) {
    return [`wrangler.toml: ${e.message}`];
  }
  const problems = [];
  if (!toml.root.routes) {
    const under = Object.entries(toml.tables).find(([, t]) => 'routes' in t);
    problems.push(
      under
        ? `routes is under [${under[0]}], not at the top level: the Worker would deploy with no route; move the table below routes`
        : 'no routes: the Worker would answer nothing',
    );
  }
  const services = toml.arrays.vpc_services ?? [];
  const seen = new Map();
  for (const s of services) {
    const name = typeof s.binding === 'string' ? s.binding : '(no binding)';
    if (!BINDING_NAME_RE.test(name)) problems.push(`[[vpc_services]] binding ${JSON.stringify(name)} is not a binding name`);
    const id = typeof s.service_id === 'string' ? s.service_id : '';
    if (!UUID_RE.test(id)) {
      problems.push(`[[vpc_services]] ${name}: service_id ${JSON.stringify(id)} is a placeholder, not a VPC service id (create the service, #920, and put its id here)`);
    } else if (seen.has(id.toLowerCase())) {
      problems.push(`[[vpc_services]] ${name} and ${seen.get(id.toLowerCase())} share service_id ${id}: both would be one box`);
    } else {
      seen.set(id.toLowerCase(), name);
    }
  }
  const { boxes, problems: bp } = readBoxBindings(toml.tables.vars?.BOX_BINDINGS);
  problems.push(...bp);
  if (boxes.length === 0) problems.push('[vars] BOX_BINDINGS names no box');
  const bound = new Set(services.map((s) => s.binding));
  for (const b of boxes) if (!bound.has(b.binding)) problems.push(`box ${b.label} (${b.binding}) has no [[vpc_services]] entry: it would never be reached`);
  // The app box (#1987): APP_BINDINGS as BOX_BINDINGS, each with its own [[vpc_services]] entry, never a reader box.
  const { boxes: apps, problems: ap } = readBoxBindings(toml.tables.vars?.APP_BINDINGS);
  problems.push(...ap.map((p) => p.replace(/^BOX_BINDINGS/, 'APP_BINDINGS')));
  for (const a of apps) {
    if (!bound.has(a.binding)) problems.push(`app box ${a.binding} has no [[vpc_services]] entry: it would never be reached`);
    if (boxes.some((b) => b.binding === a.binding)) problems.push(`${a.binding} is in both BOX_BINDINGS and APP_BINDINGS: a reader box must never take an app request`);
  }
  const named = new Set([...boxes, ...apps].map((b) => b.binding));
  for (const s of services) if (s.binding && !named.has(s.binding)) problems.push(`[[vpc_services]] ${s.binding} is in no BOX_BINDINGS or APP_BINDINGS entry`);
  // APP_PERCENT: "0", "staff" or 1-100; anything else is read as off, so a typo would leave the app box dark while
  // the file says otherwise. On, it needs an app box, or every app request would silently stay on Vercel.
  const app = String(toml.tables.vars?.APP_PERCENT ?? '').trim().toLowerCase();
  const appN = Number(app);
  if (!(app === '' || app === 'staff' || (/^\d+$/.test(app) && appN >= 0 && appN <= 100))) {
    problems.push(`[vars] APP_PERCENT is ${JSON.stringify(app)}: use "0" (off), "staff" or 1-100`);
  } else if ((app === 'staff' || appN > 0) && apps.length === 0) {
    problems.push(`[vars] APP_PERCENT is ${app} but APP_BINDINGS names no app box: every app request would stay on Vercel`);
  }
  // The shared copy (#1111): on, it needs an origin the Worker will accept (src/index.ts sharedOrigin()),
  // or every box page would silently take the old path while the file says otherwise.
  const shared = String(toml.tables.vars?.BOX_SHARED ?? '').trim().toLowerCase();
  if (shared === '1' || shared === 'staff') {
    const o = String(toml.tables.vars?.BOX_SHARED_ORIGIN ?? '');
    let u = null;
    try { u = new URL(o); } catch { /* reported below */ }
    const fine = u && u.protocol === 'https:' && !u.port && !u.username && !u.password && u.pathname === '/' && !u.search &&
      u.hostname !== 'sourcelibrary.org' && u.hostname.endsWith('.sourcelibrary.org');
    if (!fine) problems.push(`[vars] BOX_SHARED is ${shared} but BOX_SHARED_ORIGIN ${JSON.stringify(o)} is not https://<name>.sourcelibrary.org: the shared copy would be off`);
  }
  // The stored copy (#1602): any value but these is read as off, so a typo ("on", "true") would leave
  // readers without it in an outage while the file says otherwise.
  const stored = String(toml.tables.vars?.STORED_COPY ?? '').trim().toLowerCase();
  if (!['', '0', '1', 'staff'].includes(stored)) {
    problems.push(`[vars] STORED_COPY is ${JSON.stringify(stored)}: use "0" (off), "staff" or "1"; anything else is off`);
  }
  // The crawlers' copy (#1717): only "1" is on, so "on" or "true" would leave every crawler page a box render
  // while the file says otherwise.
  const botCopy = String(toml.tables.vars?.BOT_EDGE_COPY ?? '').trim();
  if (!['', '0', '1'].includes(botCopy)) {
    problems.push(`[vars] BOT_EDGE_COPY is ${JSON.stringify(botCopy)}: use "0" (off) or "1"; anything else is off`);
  }
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const path = process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), 'wrangler.toml');
  const problems = checkConfig(readFileSync(path, 'utf8'));
  if (problems.length) {
    console.error(`web-origin: REFUSING to build ${path} (#919):`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`web-origin: ${path} ok (every box has a VPC service with a real id)`);
}
