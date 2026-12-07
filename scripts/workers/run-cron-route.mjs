#!/usr/bin/env node
// Run a /api/cron/<name> route's handler in-process on a box, with no web server in between (#1447).
//
// PRIOR ART: scripts/workers/cron-caller.mjs — calls a route over HTTP, so it needs a server that can
// write; once Vercel is gone the only servers are the web boxes, which are read-only by design (write
// guard + `webbox` role, infrastructure/web-box/README.md) and hold no CRON_SECRET. scripts/eval/
// search-recall/local/route.harness.ts — runs a route under vitest with mocks, for an eval; these cron
// routes import tsx cleanly, so no mocks. A script copy of a route (scripts/cron/collection-health.mjs)
// drifts from it (its scoring already differs), so this imports the route itself: one code path.
//
// Usage (from the checkout, production env loaded):
//   node --import tsx scripts/workers/run-cron-route.mjs <name> [key=value ...]
//   e.g. … run-cron-route.mjs dashboard-snapshot
//        … run-cron-route.mjs scheduler-liveness test=1     # the route's own positive control
// Calls GET (POST if the route has no GET) with `Authorization: Bearer $CRON_SECRET`, prints the status
// and the start of the body, exits 0 on 2xx, 1 otherwise, 2 on bad usage. The caller bounds the run
// (`timeout` on the cron line); Vercel's maxDuration does not apply here.

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const [name, ...params] = process.argv.slice(2);
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

if (!name || !/^[a-z0-9-]+$/.test(name)) {
  console.error('usage: node --import tsx scripts/workers/run-cron-route.mjs <cron-name> [key=value ...]');
  process.exit(2);
}
if (!existsSync(join(root, 'src/app/api/cron', name, 'route.ts'))) {
  console.error(`no route at src/app/api/cron/${name}/route.ts`);
  process.exit(2);
}
if (!process.env.CRON_SECRET) {
  // Without it verifyCronAuth lets anything through outside production; refuse rather than run unlike Vercel.
  console.error('CRON_SECRET is not set (load .env.production.local)');
  process.exit(2);
}

const started = new Date();
const tag = `[${started.toISOString()}] ${name}`;
let code = 1;
try {
  const { NextRequest } = await import('next/server');
  const mod = await import(`@/app/api/cron/${name}/route`);
  const method = typeof mod.GET === 'function' ? 'GET' : typeof mod.POST === 'function' ? 'POST' : null;
  if (!method) throw new Error('route exports neither GET nor POST');
  const url = new URL(`http://localhost/api/cron/${name}`);
  for (const p of params) {
    const i = p.indexOf('=');
    if (i < 1) throw new Error(`bad parameter "${p}" (want key=value)`);
    url.searchParams.set(p.slice(0, i), p.slice(i + 1));
  }
  const req = new NextRequest(url, {
    method,
    headers: { authorization: `Bearer ${process.env.CRON_SECRET}`, 'user-agent': 'sl-box-cron/1 (run-cron-route)' },
  });
  const res = await mod[method](req, { params: Promise.resolve({}) });
  const body = await res.text();
  const ms = Date.now() - started.getTime();
  const line = `${tag} ${method} ${res.status} in ${ms}ms: ${body.slice(0, 500)}`;
  if (res.ok) {
    console.log(line);
    code = 0;
  } else {
    console.error(line);
  }
} catch (err) {
  console.error(`${tag} ERROR: ${err instanceof Error ? err.stack || err.message : String(err)}`);
}
// getDb() keeps a pooled Mongo client open; exit rather than wait for it.
process.exit(code);
