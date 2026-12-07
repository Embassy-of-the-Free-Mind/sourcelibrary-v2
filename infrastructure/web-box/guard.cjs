// Write guard for the reader-origin box (#8384). Preloaded with NODE_OPTIONS=--require.
//
// PRIOR ART: the #8374 shadow-run guard (job scratch, not in the repo); this is that file
// with a build mode and a Mongo command counter added.
//
// Refuses and logs: every Mongo write command (wire level, below the Collection API),
// every socket to a host that is not Atlas, our own replica set (GUARD_MONGO_HOSTS),
// Supabase, loopback or our own image host (IMAGE_HOSTS, #1561: public addresses only), every non-read
// HTTP request (Supabase: GET/HEAD and read-only RPCs; loopback: GET/HEAD only; image host: https GET/HEAD only).
// GUARD_MODE=build: loopback sockets only, so a `next build` reads no production data.
// GUARD_MONGO_READS (#1609, off unless set): a read outside the listed collections is refused too (below).
//
// Since #886 the box reads our own set as `webbox`, whose role allows only the reader-analytics writes, so the
// database enforces the scope. The guard stays on as a second wall and as the round-trip counter: it lets through
// exactly the writes in GUARD_MONGO_WRITES (the same scope as the role) and refuses every other one.
'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');
const tls = require('tls');
const http = require('http');
const https = require('https');

const LOG = process.env.GUARD_LOG || '/tmp/shadow-guard.jsonl';
const counts = { mongo_write: 0, socket: 0, http: 0 };
function log(kind, detail) {
  counts[kind] = (counts[kind] || 0) + 1;
  try { fs.appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), pid: process.pid, kind, ...detail }) + '\n'); } catch {}
}
function refusal(msg) { const e = new Error(`SL-WEB-GUARD refused: ${msg}`); e.code = 'SHADOW_GUARD'; return e; }

const SUPA = (() => { try { return new URL(process.env.SUPABASE_URL).hostname; } catch { return null; } })();
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const BUILD = process.env.GUARD_MODE === 'build';
// Our own image host (#1561): /api/image fetches page images from it and nothing else a box is sent (the Worker
// sends a box only image calls whose source is this host; every other provider stays on Vercel). Fixed here, not
// read from the environment, so no setting can widen it. Exact name only, https on 443, GET and HEAD only, and
// only to a PUBLIC address: the name is resolved through publicOnlyLookup(), which refuses the whole answer if any
// address in it is private, loopback, link-local or reserved. So neither a DNS answer nor a redirect can turn this
// into a way into the private network the box shares with the database. A redirect to any other host is refused
// as before, at the request and again at the socket. Never in build mode.
const IMAGE_HOSTS = new Set(['images.sourcelibrary.org']);
function isImageHost(h) { return !BUILD && IMAGE_HOSTS.has(String(h || '').toLowerCase()); }
/** A public unicast address: not private, loopback, link-local, CGNAT, multicast or reserved; IPv6 only 2000::/3. */
function isPublicAddress(addr) {
  const a = String(addr || '').toLowerCase().replace(/^\[|\]$/g, '');
  const v = net.isIP(a);
  if (v === 4) {
    const [p, q, r] = a.split('.').map(Number);
    if (p === 0 || p === 10 || p === 127 || p >= 224) return false; // this network, RFC1918, loopback, multicast/reserved
    if (p === 100 && q >= 64 && q <= 127) return false; // CGNAT
    if (p === 169 && q === 254) return false; // link-local: cloud metadata
    if (p === 172 && q >= 16 && q <= 31) return false; // RFC1918
    if (p === 192 && q === 168) return false; // RFC1918
    if (p === 192 && q === 0 && r === 0) return false; // IETF protocol assignments
    if (p === 198 && (q === 18 || q === 19)) return false; // benchmarking
    return true;
  }
  if (v === 6) {
    // Global unicast only. This leaves out ::, ::1, ::ffff:<v4> (a mapped private address), fc00::/7 (unique
    // local), fe80::/10 (link-local) and ff00::/8 (multicast) in one rule.
    const first = parseInt(a.split(':')[0] || '0', 16);
    if (!(first >= 0x2000 && first <= 0x3fff)) return false;
    return !a.startsWith('2001:db8:') && !a.startsWith('2001:0db8:');
  }
  return false;
}
/** A lookup for the image host that passes on only an all-public answer (any form: one address, or `all: true`). */
function publicOnlyLookup(inner) {
  const base = typeof inner === 'function' ? inner : require('dns').lookup;
  return function guardedLookup(hostname, options, cb) {
    if (typeof options === 'function') { cb = options; options = {}; }
    base(hostname, options, (err, address, family) => {
      if (err) return cb(err);
      const list = Array.isArray(address) ? address : [{ address, family }];
      const bad = list.length === 0 ? { address: '' } : list.find((x) => !isPublicAddress(x && x.address));
      if (bad) {
        log('socket', { host: hostname, address: String(bad.address).slice(0, 64), via: 'lookup' });
        return cb(refusal(`${hostname} resolved to a non-public address`));
      }
      cb(null, address, family);
    });
  };
}
// Our own replica set (#346 stage 3, #699): the members' private-network addresses, comma-separated, set in
// /etc/sl-web/env on the box only (this repo is public, so the addresses never live here). Empty: Atlas only.
// The driver also connects to every member the set announces, so list all of them, not just the seeds.
const MONGO_HOSTS = new Set(String(process.env.GUARD_MONGO_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean));
function isMongoHost(h) { return h.endsWith('.mongodb.net') || MONGO_HOSTS.has(h); }
function hostAllowed(h) {
  if (!h) return true; // unix sockets / pre-resolved: no host
  h = String(h).toLowerCase().replace(/^\[|\]$/g, '');
  if (BUILD) return LOOPBACK.has(h);
  return LOOPBACK.has(h) || isMongoHost(h) || (SUPA && h === SUPA);
}
const READ_RPC = /^(match_|search_|get_)/;
function methodAllowed(method, url) {
  const m = String(method || 'GET').toUpperCase();
  let u; try { u = new URL(url); } catch { return false; }
  if (u.protocol === 'data:' || u.protocol === 'blob:') return true; // inline, no network
  const h = u.hostname.replace(/^\[|\]$/g, '');
  if (LOOPBACK.has(h)) return m === 'GET' || m === 'HEAD';
  if (BUILD) return false;
  if (SUPA && h === SUPA) {
    if (m === 'GET' || m === 'HEAD') return true;
    const rpc = u.pathname.match(/^\/rest\/v1\/rpc\/([a-z0-9_]+)$/);
    return m === 'POST' && !!rpc && READ_RPC.test(rpc[1]);
  }
  if (isImageHost(h)) {
    return u.protocol === 'https:' && (u.port === '' || u.port === '443') && !u.username && !u.password && (m === 'GET' || m === 'HEAD');
  }
  return false;
}

// --- sockets ---------------------------------------------------------------
function hostOf(args) {
  const a = args[0];
  if (a && typeof a === 'object') return a.host || a.hostname || a.servername || (a.path ? null : 'localhost');
  if (typeof a === 'number') return typeof args[1] === 'string' ? args[1] : 'localhost';
  if (typeof a === 'string' && !/^\d+$/.test(a)) return null; // unix socket path
  return 'localhost';
}
// Byte accounting per destination class, for "bytes read from Mongo per request".
const STATS = process.env.GUARD_STATS;
const bytes = { mongo: { r: 0, w: 0 }, supabase: { r: 0, w: 0 }, loopback: { r: 0, w: 0 } };
// Mongo commands sent (every one is a round trip to the database), by command name.
const mongoCmds = { total: 0, by: {} };
const live = new Set();
function classOf(h) { h = String(h || '').toLowerCase().replace(/^\[|\]$/g, ''); return isMongoHost(h) ? 'mongo' : (SUPA && h === SUPA) ? 'supabase' : 'loopback'; }
function track(sock, cls) {
  if (!sock || typeof sock.on !== 'function' || cls === 'loopback') return sock;
  const rec = { sock, cls }; live.add(rec);
  sock.once('close', () => { bytes[cls].r += sock.bytesRead || 0; bytes[cls].w += sock.bytesWritten || 0; live.delete(rec); });
  return sock;
}
if (STATS) {
  const t = setInterval(() => {
    const snap = JSON.parse(JSON.stringify({ ...bytes, mongoCmds }));
    for (const { sock, cls } of live) { snap[cls].r += sock.bytesRead || 0; snap[cls].w += sock.bytesWritten || 0; }
    try { fs.writeFileSync(`${STATS}.${process.pid}`, JSON.stringify({ t: Date.now(), ...snap })); } catch {}
  }, 2000); t.unref();
}
for (const [mod, name] of [[net, 'connect'], [net, 'createConnection'], [tls, 'connect']]) {
  const orig = mod[name];
  mod[name] = function guardedConnect(...args) {
    const h = hostOf(args);
    if (isImageHost(h)) {
      // The image host (#1561): only as an options object on port 443, and only through publicOnlyLookup(), which
      // wraps any lookup the caller passed, so a private answer is refused whatever resolved it.
      const o = args[0];
      if (!o || typeof o !== 'object' || o.path || Number(o.port) !== 443) {
        log('socket', { host: h, via: name, port: o && typeof o === 'object' ? String(o.port) : '' });
        throw refusal(`socket to ${h} (port 443 as options only)`);
      }
      args[0] = { ...o, lookup: publicOnlyLookup(o.lookup) };
      return orig.apply(this, args);
    }
    if (!hostAllowed(h)) {
      log('socket', { host: h, via: name });
      throw refusal(`socket to ${h}`);
    }
    const sock = orig.apply(this, args);
    // A tls.connect wrapping an existing socket would count that socket twice.
    const wraps = mod === tls && args[0] && typeof args[0] === 'object' && args[0].socket;
    return wraps ? sock : track(sock, classOf(h));
  };
}

// --- http(s).request -------------------------------------------------------
for (const [mod, proto] of [[http, 'http:'], [https, 'https:']]) {
  for (const name of ['request', 'get']) {
    const orig = mod[name];
    mod[name] = function guardedRequest(...args) {
      let url, method;
      if (typeof args[0] === 'string' || args[0] instanceof URL) {
        url = String(args[0]);
        method = (args[1] && typeof args[1] === 'object' && args[1].method) || (name === 'get' ? 'GET' : 'GET');
      } else {
        const o = args[0] || {};
        url = `${o.protocol || proto}//${o.hostname || o.host || 'localhost'}${o.port ? ':' + o.port : ''}${o.path || '/'}`;
        method = o.method || 'GET';
      }
      if (!methodAllowed(method, url)) {
        log('http', { method, url: url.slice(0, 200), via: `${proto}${name}` });
        throw refusal(`${method} ${url.slice(0, 120)}`);
      }
      return orig.apply(this, args);
    };
  }
}

// --- fetch -----------------------------------------------------------------
const origFetch = globalThis.fetch;
if (origFetch) {
  globalThis.fetch = async function guardedFetch(input, init) {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input && input.url;
    const method = (init && init.method) || (input && typeof input === 'object' && input.method) || 'GET';
    if (!methodAllowed(method, url)) {
      log('http', { method, url: String(url).slice(0, 200), via: 'fetch' });
      throw refusal(`${method} ${String(url).slice(0, 120)}`);
    }
    return origFetch.call(this, input, init);
  };
}

// --- mongodb (wire level) --------------------------------------------------
const WRITE_CMDS = new Set(['insert', 'update', 'delete', 'findandmodify', 'createindexes', 'dropindexes', 'drop',
  'create', 'renamecollection', 'dropdatabase', 'collmod', 'mapreduce', 'bulkwrite', 'createuser', 'updateuser',
  'dropuser', 'applyops', 'commitTransaction'.toLowerCase(), 'abortTransaction'.toLowerCase(), 'clonecollectionascapped',
  'converttocapped', 'compact', 'shardcollection', 'createsearchindexes', 'updatesearchindex', 'dropsearchindex']);
function isWrite(cmd) {
  const first = Object.keys(cmd || {})[0] || '';
  const k = first.toLowerCase();
  if (WRITE_CMDS.has(k)) return first;
  if (k === 'aggregate' && Array.isArray(cmd.pipeline) && cmd.pipeline.some(s => s && (s.$out || s.$merge))) return 'aggregate($out/$merge)';
  return null;
}
// The writes the database login may make (#886): `db.collection:cmd,cmd;…`, e.g.
// `bookstore.api_usage:insert,createIndexes;bookstore.analytics_agent_requests:update`. Since the box reads our own
// set as `webbox`, the database refuses everything else (role slWebBox); this list lets exactly those writes
// through the guard, so a page view served by a box is counted, and keeps the guard refusing the rest as a second
// wall (and keeps its socket, HTTP and round-trip accounting). Empty: every write is refused, as before.
const WRITE_ALLOW = new Map();
for (const part of String(process.env.GUARD_MONGO_WRITES || '').split(';').map((x) => x.trim()).filter(Boolean)) {
  const [ns, cmds] = part.split(':');
  WRITE_ALLOW.set(ns.trim(), new Set(String(cmds || '').split(',').map((c) => c.trim().toLowerCase()).filter(Boolean)));
}
// The collections the process may READ (#1609): `db.coll,db.coll,…`, the list the webbox role grants `find` on
// (infrastructure/web-box/read-scope.mjs --guard). Unset (the default, and every box today): reads are not checked.
// Set: a read command (find, aggregate and every collection its pipeline names in $lookup, $graphLookup or
// $unionWith, count, distinct, getMore, listIndexes, explain of any of them) on an unlisted collection is refused,
// and so is any other command that is neither a write (above) nor connection bookkeeping (hello, ping, auth,
// endSessions, killCursors): the role grants nothing else either. pr-check.mjs runs the box-style build with it,
// so a page that reads an unlisted collection fails its pull request rather than a reader on a box.
// GUARD_MONGO_READS_MODE=log logs such a read and lets it through (a measurement, not a wall).
const READ_ALLOW = process.env.GUARD_MONGO_READS == null ? null
  : new Set(String(process.env.GUARD_MONGO_READS).split(',').map((x) => x.trim()).filter(Boolean));
const READ_LOG_ONLY = process.env.GUARD_MONGO_READS_MODE === 'log';
const NEUTRAL_CMDS = new Set(['hello', 'ismaster', 'ping', 'saslstart', 'saslcontinue', 'endsessions', 'killcursors', 'buildinfo']);
const COLL_READ_CMDS = new Set(['find', 'aggregate', 'count', 'distinct', 'listindexes']);
/** Collections a pipeline names besides its own: $lookup, $graphLookup, $unionWith, inside $facet and sub-pipelines. */
function pipelineForeign(pipeline, out) {
  if (!Array.isArray(pipeline)) return out;
  for (const st of pipeline) {
    if (!st || typeof st !== 'object') continue;
    for (const k of ['$lookup', '$graphLookup']) {
      const l = st[k];
      if (l && typeof l === 'object') { if (typeof l.from === 'string') out.push(l.from); pipelineForeign(l.pipeline, out); }
    }
    const u = st.$unionWith;
    if (typeof u === 'string') out.push(u);
    else if (u && typeof u === 'object') { if (typeof u.coll === 'string') out.push(u.coll); pipelineForeign(u.pipeline, out); }
    if (st.$facet && typeof st.$facet === 'object') for (const p of Object.values(st.$facet)) pipelineForeign(p, out);
  }
  return out;
}
/** What a non-write command reads: [] for bookkeeping, else `db.coll` names, or `db.$cmd.<name>` for anything else. */
function readTargets(db, cmd) {
  const first = Object.keys(cmd || {})[0] || '';
  const k = first.toLowerCase();
  if (NEUTRAL_CMDS.has(k)) return [];
  if (k === 'explain' && cmd.explain && typeof cmd.explain === 'object') return readTargets(db, cmd.explain);
  if (k === 'getmore') return [typeof cmd.collection === 'string' ? `${db}.${cmd.collection}` : `${db}.$cmd.getMore`];
  if (COLL_READ_CMDS.has(k)) {
    const own = typeof cmd[first] === 'string' ? [`${db}.${cmd[first]}`] : [`${db}.$cmd.${first}`];
    return k === 'aggregate' ? [...own, ...pipelineForeign(cmd.pipeline, []).map((c) => `${db}.${c}`)] : own;
  }
  return [`${db}.$cmd.${first}`];
}
const mongoWritesAllowed = {};
function writeAllowed(ns, cmd) {
  if (BUILD) return false;
  const first = Object.keys(cmd || {})[0] || '';
  const coll = cmd[first];
  const db = ns && (ns.db || String(ns).split('.')[0]);
  if (typeof coll !== 'string' || !db) return false;
  const cmds = WRITE_ALLOW.get(`${db}.${coll}`);
  return !!cmds && cmds.has(first.toLowerCase());
}
try {
  const appDir = process.env.GUARD_APP_DIR || process.cwd();
  const connPath = require.resolve('mongodb/lib/cmap/connection.js', { paths: [appDir] });
  const { Connection } = require(connPath);
  const orig = Connection.prototype.command;
  Connection.prototype.command = async function guardedCommand(ns, cmd, options, responseType) {
    const name = Object.keys(cmd || {})[0] || '?';
    if (!/^(hello|ismaster|isMaster|ping|saslStart|saslContinue|endSessions)$/.test(name)) {
      mongoCmds.total++; mongoCmds.by[name] = (mongoCmds.by[name] || 0) + 1;
    }
    const w = isWrite(cmd);
    if (w && writeAllowed(ns, cmd)) {
      const coll = cmd[Object.keys(cmd)[0]];
      mongoWritesAllowed[`${w} ${coll}`] = (mongoWritesAllowed[`${w} ${coll}`] || 0) + 1;
    } else if (w) {
      const coll = cmd && cmd[Object.keys(cmd)[0]];
      log('mongo_write', { cmd: w, db: ns && (ns.db || String(ns)), coll: typeof coll === 'string' ? coll : undefined });
      throw refusal(`mongo ${w} ${typeof coll === 'string' ? coll : ''}`);
    } else if (READ_ALLOW) {
      const db = ns && (ns.db || String(ns).split('.')[0]);
      const denied = readTargets(db, cmd).filter((t) => !READ_ALLOW.has(t));
      if (denied.length) {
        log('mongo_read', { cmd: name, db, colls: denied.map((t) => t.slice(String(db).length + 1)), refused: !READ_LOG_ONLY });
        if (!READ_LOG_ONLY) throw refusal(`mongo read ${name} ${denied.join(',')}`);
      }
    }
    return orig.call(this, ns, cmd, options, responseType);
  };
  log('armed', { mode: BUILD ? 'build' : 'serve', writes_allowed: BUILD ? [] : [...WRITE_ALLOW].map(([k, v]) => `${k}:${[...v]}`), reads_allowed: READ_ALLOW ? READ_ALLOW.size : 'all', reads_mode: READ_ALLOW ? (READ_LOG_ONLY ? 'log' : 'refuse') : 'off', mongodb: path.dirname(path.dirname(path.dirname(connPath))) });
} catch (e) {
  log('arm_failed', { error: String(e && e.message) });
  // Fail closed: without the Mongo hook the server must not start.
  console.error('[sl-web-guard] could not arm the Mongo hook:', e && e.message);
  process.exit(97);
}
process.on('exit', () => { try { fs.appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), pid: process.pid, kind: 'exit', counts, mongo_writes_allowed: mongoWritesAllowed }) + '\n'); } catch {} });
