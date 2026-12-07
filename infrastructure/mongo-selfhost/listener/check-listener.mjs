#!/usr/bin/env node
// Prove the public listener's rules from wherever this runs (#346 stage 2):
//   1. TLS + a password works, and replica-set discovery returns the listener names (never a private address)
//   2. no password: connected, but every read is refused (Unauthorized)
//   3. a wrong password is refused
//   4. no TLS: refused at the handshake
//   5. (with --pipeline-pw) the pipeline user signs in only from a pinned address: --expect-pipeline ok|refused
// PRIOR ART: none — alarms/check.sh checks members over the private network, never through a listener.
// Needs only the mongodb driver: on main run it from a checkout (node_modules); on a member from /opt/sl-follower.
//
//   node check-listener.mjs --seeds name:port,name:port --probe-pw <file> [--pipeline-pw <file> --expect-pipeline ok|refused]
// Passwords are read from files; nothing secret is printed. Exit 0 = every check passed.
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import os from 'node:os';

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const seeds = arg('seeds');
const probePw = arg('probe-pw');
if (!seeds || !probePw) { console.error('usage: check-listener.mjs --seeds h:p,h:p --probe-pw <file> [--pipeline-pw <file> --expect-pipeline ok|refused]'); process.exit(64); }
const opts = { replicaSet: 'rs0', authSource: 'admin', serverSelectionTimeoutMS: 8000, connectTimeoutMS: 8000, appName: 'sl-listener-check' };
const pw = (f) => fs.readFileSync(f, 'utf8').trim();
const mask = (s) => String(s).replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, '<addr>').replace(/[a-z0-9-]+\.sourcelibrary\.org/g, '<listener>').slice(0, 110);
let fails = 0;
const pass = (m) => console.log(`PASS  ${m}`);
const fail = (m) => { console.log(`FAIL  ${m}`); fails++; };
async function attempt(clientOpts, fn) {
  const c = new MongoClient(`mongodb://${seeds}/`, { ...opts, ...clientOpts });
  try { await c.connect(); return { ok: true, value: await fn(c) }; } catch (e) { return { ok: false, err: e }; } finally { await c.close().catch(() => {}); }
}

{ // 1
  const r = await attempt({ tls: true, auth: { username: 'probe', password: pw(probePw) } }, async (c) => {
    const h = await c.db('admin').command({ hello: 1 });
    const t0 = Date.now();
    const b = await c.db('bookstore').collection('books').findOne({ visible: true }, { projection: { _id: 1 } });
    return { hosts: h.hosts || [], primary: Boolean(h.primary), book: Boolean(b), ms: Date.now() - t0 };
  });
  if (!r.ok) fail(`TLS + password: ${mask(r.err.message)}`);
  else if (!r.value.book || r.value.hosts.some((x) => /^10\.|^127\./.test(x))) fail(`TLS + password: ${JSON.stringify(r.value).replace(/[a-z0-9-]+\.sourcelibrary\.org/g, '<listener>')}`);
  else pass(`TLS + password: read a book in ${r.value.ms} ms; the set is discovered as ${r.value.hosts.length} listener names; primary found ${r.value.primary}`);
}
{ // 2
  const r = await attempt({ tls: true }, (c) => c.db('bookstore').collection('books').findOne({}, { projection: { _id: 1 } }));
  if (!r.ok && r.err.codeName === 'Unauthorized') pass('no password: reads refused (Unauthorized)');
  else fail(`no password: ${r.ok ? 'READ ALLOWED' : mask(r.err.message)}`);
}
{ // 3
  const r = await attempt({ tls: true, auth: { username: 'probe', password: 'not-the-password' } }, (c) => c.db('admin').command({ ping: 1 }));
  if (!r.ok && /Authentication failed/i.test(r.err.message)) pass('wrong password: refused');
  else fail(`wrong password: ${r.ok ? 'SIGNED IN' : mask(r.err.message)}`);
}
{ // 4
  const r = await attempt({ tls: false, auth: { username: 'probe', password: pw(probePw) } }, (c) => c.db('admin').command({ ping: 1 }));
  if (!r.ok && /closed|reset|ECONNRESET|Server selection timed out|socket/i.test(r.err.message)) pass(`no TLS: refused (${r.err.name})`);
  else fail(`no TLS: ${r.ok ? 'CONNECTED WITHOUT TLS' : mask(r.err.message)}`);
}
if (arg('pipeline-pw')) { // 5
  const expect = arg('expect-pipeline') || 'ok';
  const r = await attempt({ tls: true, auth: { username: 'pipeline', password: pw(arg('pipeline-pw')) } }, (c) => c.db('bookstore').collection('books').findOne({}, { projection: { _id: 1 } }));
  if (expect === 'ok') r.ok ? pass('pipeline user from a pinned address: allowed') : fail(`pipeline user from a pinned address: ${mask(r.err.message)}`);
  else (!r.ok && /Authentication failed/i.test(r.err.message)) ? pass('pipeline user from an address that is not pinned: refused') : fail(`pipeline user from an address that is not pinned: ${r.ok ? 'ALLOWED' : mask(r.err.message)}`);
}
console.log(`${fails ? `LISTENER CHECK FAIL (${fails})` : 'LISTENER CHECK PASS'} from ${os.hostname()}`);
process.exit(fails ? 1 : 0);
