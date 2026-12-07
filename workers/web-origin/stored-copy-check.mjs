#!/usr/bin/env node
// The stored-copy check (#1602, the on-purpose test #902 asks for): with the staff cookie ONLY, both
// origins are treated as failed for one test URL, and a stored page is still served.
//
//   WEB_ORIGIN_STAFF_TOKEN=… SL_EDGE_OPERATOR_PASS=… node workers/web-origin/stored-copy-check.mjs [/book/<slug>]
//
// Run it from the laptop or main (under secret-lover for both values), after a Worker deploy with
// STORED_COPY = "staff" or "1" (README, "The stored copy"). Four requests, one test URL with a unique
// query (`?stored-check=<n>`), so no reader's copy is read or written:
//   1. staff, no test header: a box renders the page (X-SL-Origin: box); the Worker keeps a stored copy.
//   2. staff + X-SL-Outage-Test: 1: no box and no Vercel are asked; the stored copy comes back, 200,
//      X-SL-Origin: stored, X-SL-Stored-Age a few seconds, Cache-Control: no-store.
//   3. the test header WITHOUT the staff cookie: ignored, a box answers (no reader can force an outage).
//   4. staff + test header on a URL never rendered: 503, X-SL-Origin: stored-none.
// Requests 1, 2 and 4 must reach the same Cloudflare data centre (the Cache API is per data centre):
// the script prints each answer's colo and says so when they differ. It prints status, X-SL-Origin,
// X-SL-Stored-Age and the colo, never a token, a cookie or a body. Exit 0 when every step passed.
// The operator pass gets the requests past the edge's bot rules (as scripts/qa/by-eye.mjs); the Worker
// drops it before a box. Values travel in request headers only, never on a command line.

const ORIGIN = 'https://sourcelibrary.org';
const path = process.argv[2] || '/book/works-and-days-hesiod';
const token = process.env.WEB_ORIGIN_STAFF_TOKEN || '';
const pass = process.env.SL_EDGE_OPERATOR_PASS || '';
if (!token || !path.startsWith('/')) {
  console.error('usage: WEB_ORIGIN_STAFF_TOKEN=… [SL_EDGE_OPERATOR_PASS=…] node workers/web-origin/stored-copy-check.mjs [/book/<slug>]');
  process.exit(2);
}
if (!pass) console.error('note: no SL_EDGE_OPERATOR_PASS; the edge bot rules may challenge these requests');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 sl-stored-copy-check';
const n = `${Date.now()}`;
const sep = path.includes('?') ? '&' : '?';
const testUrl = `${ORIGIN}${path}${sep}stored-check=${n}`;
const neverUrl = `${ORIGIN}${path}${sep}stored-check=${n}-never`;

async function get(url, { staff = false, outage = false } = {}) {
  const headers = { 'User-Agent': UA, Accept: 'text/html' };
  if (staff) headers.Cookie = `sl_box_staff=${token}`;
  if (outage) headers['X-SL-Outage-Test'] = '1';
  if (pass) headers['X-SL-Operator-Pass'] = pass;
  try {
    const res = await fetch(url, { headers, redirect: 'manual' });
    await res.arrayBuffer(); // read and drop: the body is never printed
    const ray = res.headers.get('cf-ray') || '';
    return {
      status: res.status,
      origin: res.headers.get('x-sl-origin') || '-',
      age: res.headers.get('x-sl-stored-age'),
      cc: res.headers.get('cache-control') || '',
      colo: ray.includes('-') ? ray.split('-').pop() : '?',
    };
  } catch (e) {
    return { status: 0, origin: `error ${e.code || e.message}`, age: null, cc: '', colo: '?' };
  }
}

let ok = true;
const line = (step, r, pass_, want) => {
  ok &&= pass_;
  console.log(`${pass_ ? 'PASS' : 'FAIL'}  ${step}: ${r.status} X-SL-Origin=${r.origin} X-SL-Stored-Age=${r.age ?? '-'} colo=${r.colo}${pass_ ? '' : `  (want ${want})`}`);
};

console.log(`test URL: ${path}${sep}stored-check=${n}`);
const r1 = await get(testUrl, { staff: true });
line('1 staff, a box renders', r1, r1.status === 200 && r1.origin === 'box', '200 box');
// The copy is written after the answer (ctx.waitUntil): give it a moment.
await new Promise((r) => setTimeout(r, 3000));
const r2 = await get(testUrl, { staff: true, outage: true });
const age = Number(r2.age);
line('2 staff + outage test, the stored copy', r2,
  r2.status === 200 && r2.origin === 'stored' && Number.isFinite(age) && age >= 0 && age < 600 && /\bno-store\b/.test(r2.cc),
  '200 stored, an age under 600 s, Cache-Control no-store');
const r3 = await get(testUrl, { outage: true });
line('3 outage test without the staff cookie, ignored', r3, r3.status !== 0 && r3.origin !== 'stored' && r3.origin !== 'stored-none',
  'any answer but a stored one');
const r4 = await get(neverUrl, { staff: true, outage: true });
line('4 staff + outage test, nothing stored', r4, r4.status === 503 && r4.origin === 'stored-none', '503 stored-none');
if (new Set([r1.colo, r2.colo, r4.colo]).size > 1) {
  console.log(`note: the requests reached different data centres (${r1.colo}, ${r2.colo}, ${r4.colo}); the Cache API is per data centre, so step 2 can miss. Run again.`);
}
console.log(ok ? 'stored-copy check: PASS' : 'stored-copy check: FAIL');
process.exit(ok ? 0 : 1);
