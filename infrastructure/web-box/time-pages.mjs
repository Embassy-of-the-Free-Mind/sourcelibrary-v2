#!/usr/bin/env node
// Time the same book pages on a web box and on production, warm, pass by pass (#699).
//
// PRIOR ART: stage0-check.mjs (one request per check, pass/fail, no timing) and the v2#8384 Helsinki timing
// (job scratch, not in the repo; the same method: one request at a time through Caddy on loopback, the guard's
// Mongo counter per request, cold requests left out). This file is that method kept, so the next box or the
// next commit is timed the same way.
//
//   # on a web box, through Caddy on loopback (needs SL_BOX_SECRET; reads the guard's counters):
//   SL_BOX_SECRET=… node time-pages.mjs --paths paths.txt --target box [--passes 3] [--out rows.jsonl]
//   # production, from wherever it runs (no counters):
//   node time-pages.mjs --paths paths.txt --target https://sourcelibrary.org [--connect <vercel edge address>] [--gap 1500]
//
// --connect: open the connection to that address while keeping the site's name for TLS and Host, so the request
// reaches Vercel's edge without Cloudflare. From a Hetzner address Cloudflare answers the reader-terms form and
// then a challenge (measured 2026-11-21), and a box reached on loopback skips Cloudflare too, so this keeps the
// comparison like with like. --gap: pause between requests in ms (production's crawl brake challenges an address
// past 60 /book loads a minute; keep under it).
// paths.txt: one /book path per line. A warm-up pass runs first and is not counted. Time is to the LAST byte
// (pages stream: headers come early, v2#8384 point 4). Round trips are Mongo commands sent while the page
// rendered, from the guard's per-process counters (GUARD_STATS), which flush every 2 s: so on a box the script
// waits 2.5 s after each page and reads the change. An error is any status other than 200, or a transport error.
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const paths = fs.readFileSync(arg('paths'), 'utf8').split('\n').map((s) => s.trim()).filter((s) => s.startsWith('/'));
const target = arg('target', 'box');
const passes = Number(arg('passes', '3'));
const out = arg('out');
const statsBase = arg('stats', '/srv/sl-web/log/stats/mongo');
const connect = arg('connect');
const gap = Number(arg('gap', '0'));
// --bust: add a fresh query string to every request, so a CDN cache cannot answer and the origin renders, as a
// box (no cache at all) does. Without it, production's numbers are what a reader of an already-cached page gets.
const bust = process.argv.includes('--bust');
const BOX = target === 'box';
const SECRET = process.env.SL_BOX_SECRET;
if (!paths.length || (BOX && !SECRET)) { console.error('usage: see header (no paths, or no SL_BOX_SECRET for --target box)'); process.exit(2); }
const base = BOX ? null : new URL(target);
const agent = new https.Agent({ keepAlive: true, rejectUnauthorized: !BOX });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function get(p) {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    let ttfb = null;
    const opts = BOX
      ? { host: '127.0.0.1', port: 8443, servername: 'box1.sourcelibrary.org', path: p, agent,
          headers: { Host: 'box1.sourcelibrary.org', 'User-Agent': 'sl-web-timing-699', 'X-SL-Origin-Secret': SECRET, 'X-SL-Client-IP': '198.51.100.84', 'X-SL-Client-Country': 'DE' } }
      : { host: connect || base.hostname, servername: base.hostname, port: base.port || 443, path: p, agent,
          headers: { Host: base.host, 'User-Agent': 'sl-web-timing-699', Accept: 'text/html' } };
    const req = https.request(opts, (res) => {
      ttfb = Number(process.hrtime.bigint() - t0) / 1e6;
      let bytes = 0;
      res.on('data', (c) => { bytes += c.length; });
      res.on('end', () => resolve({ status: res.statusCode, ms: Number(process.hrtime.bigint() - t0) / 1e6, ttfb, bytes,
        cache: res.headers['cf-cache-status'] || res.headers['x-vercel-cache'] || res.headers['x-nextjs-cache'] || null }));
    });
    req.on('error', (e) => resolve({ status: 0, error: e.code || e.message, ms: Number(process.hrtime.bigint() - t0) / 1e6, ttfb, bytes: 0 }));
    req.setTimeout(30000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

function mongoTotal() {
  const dir = path.dirname(statsBase), pre = path.basename(statsBase) + '.';
  let n = 0;
  for (const f of fs.readdirSync(dir)) {
    if (!f.startsWith(pre)) continue;
    try { n += JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).mongoCmds?.total || 0; } catch {}
  }
  return n;
}

const q = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const kind = (p) => /\/page\//.test(p) ? 'reader' : /\/read$/.test(p) ? 'read' : /^\/book\/[^/]+$/.test(p) ? 'landing' : 'other';
const rows = [];
for (let pass = 0; pass <= passes; pass++) {
  for (const p of paths) {
    const before = BOX ? mongoTotal() : null;
    const r = await get(bust ? `${p}${p.includes('?') ? '&' : '?'}sl_t=${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` : p);
    let rt = null;
    if (BOX) { await sleep(2500); rt = mongoTotal() - before; }
    if (gap) await sleep(gap);
    const row = { pass, path: p, kind: kind(p), ...r, rt };
    if (pass > 0) rows.push(row);
    if (out) fs.appendFileSync(out, JSON.stringify(row) + '\n');
  }
  if (pass > 0) {
    const pr = rows.filter((r) => r.pass === pass);
    console.error(`pass ${pass}: p50 ${q(pr.map((r) => r.ms), 0.5)?.toFixed(0)} ms, errors ${pr.filter((r) => r.status !== 200).length}`);
  }
}
const summary = (rs) => ({
  n: rs.length,
  p50: Math.round(q(rs.map((r) => r.ms), 0.5)), p95: Math.round(q(rs.map((r) => r.ms), 0.95)),
  ttfb_p50: Math.round(q(rs.map((r) => r.ttfb ?? r.ms), 0.5)),
  rt_mean: BOX ? +(rs.reduce((a, r) => a + (r.rt || 0), 0) / rs.length).toFixed(1) : null,
  rt_p50: BOX ? q(rs.map((r) => r.rt || 0), 0.5) : null,
  errors: rs.filter((r) => r.status !== 200).length,
  cache: Object.fromEntries(Object.entries(rs.reduce((a, r) => { a[r.cache || 'none'] = (a[r.cache || 'none'] || 0) + 1; return a; }, {}))),
});
const byKind = {};
for (const k of [...new Set(rows.map((r) => r.kind))]) byKind[k] = summary(rows.filter((r) => r.kind === k));
console.log(JSON.stringify({ target, passes, pages: paths.length, all: summary(rows), byKind }, null, 1));
