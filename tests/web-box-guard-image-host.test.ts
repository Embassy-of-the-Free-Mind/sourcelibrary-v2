// PRIOR ART: tests/web-box-guard-writes.test.ts checks the guard's Mongo write list against the role and the code,
// by spawning make-env.mjs; nothing ran guard.cjs itself on a socket before. This spawns a Node process with the
// real guard preloaded (as NODE_OPTIONS does on a box) and asks it to connect.
//
// The box's guard may let /api/image fetch from our own image host (#1561), and nothing else outside:
//   - images.sourcelibrary.org, exact name, https on 443, GET or HEAD, and only to a PUBLIC address: a lookup that
//     answers a private, loopback, link-local or mapped address is refused, whoever's lookup it was;
//   - any other outside host, a lookalike name, another port, plain http, a write method: refused before a socket;
//   - in build mode the image host is refused like every other host.
// No test here reaches the network: every lookup is a stub, and the one allowed connection is to a documentation
// address (TEST-NET-3) and is destroyed when the lookup succeeds.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = path.join(__dirname, '..');
const GUARD = path.join(ROOT, 'infrastructure/web-box/guard.cjs');

// The probe: each case prints one JSON line { name, result }. result is `refused: …`, `error: …`, `lookup-ok <addr>`
// (the guard let the lookup through and Node is about to connect), or `pending` (nothing happened in time).
const PROBE = String.raw`
const https = require('https'); const http = require('http'); const tls = require('tls'); const net = require('net');
const stub = (addr) => (host, opts, cb) => {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  const fam = addr.includes(':') ? 6 : 4;
  setImmediate(() => (opts && opts.all) ? cb(null, [{ address: addr, family: fam }]) : cb(null, addr, fam));
};
const out = (name, result) => console.log(JSON.stringify({ name, result }));
function viaSocket(name, make) {
  return new Promise((resolve) => {
    let s, done = false;
    const end = (r) => { if (done) return; done = true; out(name, r); try { s && s.destroy(); } catch {} resolve(); };
    try { s = make(); } catch (e) { return end('refused: ' + e.message); }
    s.on('lookup', (err, addr) => end(err ? (String(err.message).includes('SL-WEB-GUARD') ? 'refused: ' + err.message : 'error: ' + err.message) : 'lookup-ok ' + addr));
    s.on('error', (e) => end(String(e.message).includes('SL-WEB-GUARD') ? 'refused: ' + e.message : 'error: ' + e.message));
    setTimeout(() => end('pending'), 1500);
  });
}
function viaRequest(name, make) {
  return new Promise((resolve) => {
    let r, done = false;
    const end = (x) => { if (done) return; done = true; out(name, x); try { r && r.destroy(); } catch {} resolve(); };
    try { r = make(); } catch (e) { return end('refused: ' + e.message); }
    r.on('socket', (s) => s.on('lookup', (err, addr) => end(err ? 'refused: ' + err.message : 'lookup-ok ' + addr)));
    r.on('error', (e) => end(String(e.message).includes('SL-WEB-GUARD') ? 'refused: ' + e.message : 'error: ' + e.message));
    setTimeout(() => end('pending'), 1500);
  });
}
const IMG = 'images.sourcelibrary.org';
(async () => {
  for (const auto of [false, true]) {
    for (const addr of ['203.0.113.7', '2001:4860::7', '10.0.0.5', '172.16.1.1', '192.168.1.1', '127.0.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::ffff:10.0.0.5', 'fd00::1', 'fe80::1']) {
      await viaSocket('tls ' + addr + ' auto=' + auto, () => tls.connect({ host: IMG, port: 443, servername: IMG, lookup: stub(addr), autoSelectFamily: auto }));
    }
  }
  await viaRequest('https.get public', () => https.get({ hostname: IMG, path: '/a.jpg', lookup: stub('203.0.113.7'), agent: new https.Agent() }));
  await viaRequest('https.get private', () => https.get({ hostname: IMG, path: '/a.jpg', lookup: stub('10.1.2.3'), agent: new https.Agent() }));
  await viaRequest('https.get other host', () => https.get('https://evil.example.com/a.jpg'));
  await viaRequest('https.get lookalike', () => https.get('https://images.sourcelibrary.org.evil.example.com/a.jpg'));
  await viaRequest('https.get prefixed', () => https.get('https://ximages.sourcelibrary.org/a.jpg'));
  await viaRequest('https.get metadata', () => https.get('https://169.254.169.254/latest/meta-data/'));
  await viaRequest('https.get port 8443', () => https.get('https://images.sourcelibrary.org:8443/a.jpg'));
  await viaRequest('http.get', () => http.get('http://images.sourcelibrary.org/a.jpg'));
  await viaRequest('https POST', () => https.request('https://images.sourcelibrary.org/a.jpg', { method: 'POST' }));
  await viaSocket('net port 80', () => net.connect({ host: IMG, port: 80, lookup: stub('203.0.113.7') }));
  await viaSocket('net positional', () => net.connect(443, IMG));
  await viaSocket('tls other host', () => tls.connect({ host: 'evil.example.com', port: 443, lookup: stub('203.0.113.7') }));
  for (const [name, url, method] of [['fetch other host', 'https://evil.example.com/a.jpg', 'GET'], ['fetch PUT', 'https://images.sourcelibrary.org/a.jpg', 'PUT'], ['fetch http', 'http://images.sourcelibrary.org/a.jpg', 'GET']]) {
    try { await fetch(url, { method, signal: AbortSignal.timeout(1500) }); out(name, 'allowed'); } catch (e) { out(name, String(e.message).includes('SL-WEB-GUARD') ? 'refused: ' + e.message : 'error: ' + e.message); }
  }
  process.exit(0);
})();
`;

function probe(extraEnv: Record<string, string> = {}): Map<string, string> {
  const dir = mkdtempSync(path.join(tmpdir(), 'guard-image-'));
  try {
    const r = spawnSync(process.execPath, ['--require', GUARD, '-e', PROBE], {
      env: { PATH: process.env.PATH ?? '', GUARD_LOG: path.join(dir, 'guard.jsonl'), GUARD_APP_DIR: ROOT, ...extraEnv },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(r.status, r.stderr).toBe(0);
    const out = new Map<string, string>();
    for (const line of r.stdout.split('\n').filter(Boolean)) {
      const { name, result } = JSON.parse(line);
      out.set(name, result);
    }
    // Every refusal of the image host's lookup is written to the guard log, with the address it refused.
    const log = readFileSync(path.join(dir, 'guard.jsonl'), 'utf8');
    if ([...out.values()].some((v) => v.includes('non-public'))) expect(log).toMatch(/"via":"lookup"/);
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('the box guard and our own image host (#1561)', () => {
  const got = probe();

  it('lets a socket to images.sourcelibrary.org on 443 resolve to a public address, with or without autoSelectFamily', () => {
    for (const auto of [false, true]) {
      expect(got.get(`tls 203.0.113.7 auto=${auto}`)).toBe('lookup-ok 203.0.113.7');
      expect(got.get(`tls 2001:4860::7 auto=${auto}`)).toBe('lookup-ok 2001:4860::7');
    }
    expect(got.get('https.get public')).toBe('lookup-ok 203.0.113.7');
  });

  it('refuses the image host when its name resolves to any private, loopback, link-local or mapped address', () => {
    for (const auto of [false, true]) {
      for (const addr of ['10.0.0.5', '172.16.1.1', '192.168.1.1', '127.0.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::ffff:10.0.0.5', 'fd00::1', 'fe80::1']) {
        expect(got.get(`tls ${addr} auto=${auto}`), `${addr} auto=${auto}`).toMatch(/^refused: SL-WEB-GUARD refused: images\.sourcelibrary\.org resolved to a non-public address/);
      }
    }
    expect(got.get('https.get private')).toMatch(/^refused: .*non-public address/);
  });

  it('refuses every other outside host, a lookalike, a private address by literal, another port, http and a write', () => {
    for (const name of [
      'https.get other host', 'https.get lookalike', 'https.get prefixed', 'https.get metadata', 'https.get port 8443',
      'http.get', 'https POST', 'net port 80', 'net positional', 'tls other host', 'fetch other host', 'fetch PUT', 'fetch http',
    ]) expect(got.get(name), name).toMatch(/^refused: SL-WEB-GUARD refused/);
  });

  it('refuses the image host in build mode, like every other outside host', () => {
    const build = probe({ GUARD_MODE: 'build' });
    expect(build.get('tls 203.0.113.7 auto=false')).toMatch(/^refused: SL-WEB-GUARD refused: socket to images\.sourcelibrary\.org/);
    expect(build.get('https.get public')).toMatch(/^refused: SL-WEB-GUARD refused: GET https:\/\/images\.sourcelibrary\.org/);
  });

  it('names exactly one image host, in the file itself (no setting can widen it), and the Worker sends only that host', () => {
    const src = readFileSync(GUARD, 'utf8');
    expect(src).toMatch(/const IMAGE_HOSTS = new Set\(\['images\.sourcelibrary\.org'\]\);/);
    expect(src).not.toMatch(/IMAGE_HOSTS[^\n]*process\.env/);
    const worker = readFileSync(path.join(ROOT, 'workers/web-origin/src/index.ts'), 'utf8');
    expect(worker).toMatch(/export const IMAGE_SOURCE_HOST = 'images\.sourcelibrary\.org';/);
  });
});
