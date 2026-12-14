// Pins the self-locating-alarm contract of scripts/lib/ntfy-send.mjs (#6181), the topic + token
// resolution of it and its shell twin scripts/lib/ntfy.sh (#444), and that a missing NTFY_URL fails at the
// call instead of posting to a built-in topic (#1793). No test reaches a real ntfy server:
// urls are fake, the env file is a temp file (never the box's), and curl is a fake on PATH.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
// @ts-expect-error plain .mjs helper
import { ntfyPost, srcTag, ntfyUrl, ntfyAuthHeaders, ntfyFetch, ntfyCurlSync, ntfyEnv } from '../../scripts/lib/ntfy-send.mjs';

const topic = 'http://127.0.0.1:9/fake-topic';
const mkFetch = () => vi.fn(async (..._a: unknown[]) => ({ ok: true, status: 200 }));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntfy-'));
const REPO = path.resolve(__dirname, '../..');
const LIB_SH = path.join(REPO, 'scripts/lib/ntfy.sh');

const saved: Record<string, string | undefined> = {};
const KEYS = ['NTFY_URL', 'NTFY_TOKEN', 'NTFY_ENV_FILE'];
beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  delete process.env.NTFY_URL;
  delete process.env.NTFY_TOKEN;
  // An empty, readable env file: the first readable file wins, so the box's own is never read.
  const f = path.join(tmp(), 'empty.env');
  fs.writeFileSync(f, '');
  process.env.NTFY_ENV_FILE = f;
});
afterEach(() => {
  for (const k of KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});

describe('ntfyPost', () => {
  it('appends the src tag to the body and keeps title/priority', async () => {
    const fetchImpl = mkFetch();
    const logPath = path.join(tmp(), 'a.jsonl');
    await ntfyPost(topic, { headers: { Title: 'T', Priority: 'high' }, body: 'hello' }, { src: 'x.mjs', fetchImpl, logPath });
    const [url, init] = fetchImpl.mock.calls[0] as [string, any];
    expect(url).toBe(topic);
    expect(init.method).toBe('POST');
    expect(init.headers.Title).toBe('T');
    expect(init.headers.Authorization).toBeUndefined();
    expect(init.body).toBe(`hello\n— src: ${srcTag('x.mjs')}`);
    expect(init.body).toContain(`x.mjs@${os.hostname()}`);
  });

  it('writes one JSONL line per alarm', async () => {
    const fetchImpl = mkFetch();
    const logPath = path.join(tmp(), 'sub', 'a.jsonl');
    await ntfyPost(topic, { headers: { Title: 'vector service: down', Priority: 'high' }, body: 'b' }, { src: 'freshness-check.mjs', fetchImpl, logPath });
    await ntfyPost(topic, { headers: { Title: 'second' }, body: 'c' }, { src: 'freshness-check.mjs', fetchImpl, logPath });
    const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ title: 'vector service: down', priority: 'high', topic: 'fake-topic' });
    expect(lines[0].src).toContain('freshness-check.mjs@');
  });

  it('still sends when the log path is unwritable', async () => {
    const fetchImpl = mkFetch();
    const file = path.join(tmp(), 'f');
    fs.writeFileSync(file, '');
    const res = await ntfyPost(topic, { body: 'b' }, { src: 's', fetchImpl, logPath: path.join(file, 'nope', 'a.jsonl') });
    expect(res.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('null url = NTFY_URL, with the token as a Bearer header (#444)', async () => {
    process.env.NTFY_URL = topic;
    process.env.NTFY_TOKEN = 'tk_test';
    const fetchImpl = mkFetch();
    await ntfyPost(null, { headers: { Title: 'T', Priority: 'high', Tags: 'warning' }, body: 'b' }, { src: 's', fetchImpl, logPath: path.join(tmp(), 'a.jsonl') });
    const [url, init] = fetchImpl.mock.calls[0] as [string, any];
    expect(url).toBe(`${topic}-quiet`); // no wake class: the quiet topic (#1431)
    expect(init.headers).toEqual({ Title: 'T', Priority: 'high', Tags: 'warning', Authorization: 'Bearer tk_test' });
  });
});

describe('topic + token resolution (#444)', () => {
  it('reads NTFY_URL / NTFY_TOKEN from the env file when the environment has none', () => {
    const f = path.join(tmp(), 'box.env');
    fs.writeFileSync(f, `OTHER=1\nNTFY_URL="${topic}"\nexport NTFY_TOKEN='tk_file'\n`);
    process.env.NTFY_ENV_FILE = f;
    expect(ntfyEnv()).toEqual({ url: topic, token: 'tk_file' });
    expect(ntfyUrl()).toBe(topic);
    expect(ntfyAuthHeaders()).toEqual({ Authorization: 'Bearer tk_file' });
  });

  it('the environment wins over the env file', () => {
    const f = path.join(tmp(), 'box.env');
    fs.writeFileSync(f, 'NTFY_URL=http://127.0.0.1:9/from-file\nNTFY_TOKEN=tk_file\n');
    process.env.NTFY_ENV_FILE = f;
    process.env.NTFY_URL = topic;
    process.env.NTFY_TOKEN = 'tk_env';
    expect(ntfyEnv()).toEqual({ url: topic, token: 'tk_env' });
  });

  it('never sends the token to another server', () => {
    process.env.NTFY_URL = topic;
    process.env.NTFY_TOKEN = 'tk_test';
    expect(ntfyAuthHeaders(`${topic}/json?poll=1`)).toEqual({ Authorization: 'Bearer tk_test' });
    expect(ntfyAuthHeaders('http://127.0.0.2:9/fake-topic')).toEqual({});
    expect(ntfyAuthHeaders('https://example.org/x')).toEqual({});
  });

  it('without NTFY_URL: ntfyUrl() is empty and says so on stderr, once; there is no built-in topic (#1793)', () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(ntfyUrl()).toBe('');
    ntfyUrl();
    const lines = err.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('NTFY_URL is not set'));
    expect(lines.length).toBeLessThanOrEqual(1); // once per process (an earlier test may have printed it)
    expect(ntfyAuthHeaders()).toEqual({});
    err.mockRestore();
  });

  it('without NTFY_URL every send fails at the call: ntfyFetch and ntfyPost reject, nothing is fetched (#1793)', async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    process.env.NTFY_TOKEN = 'tk_test';
    const fetchImpl = mkFetch();
    const logPath = path.join(tmp(), 'a.jsonl');
    await expect(ntfyFetch(null, { method: 'POST', body: 'x' }, { fetchImpl })).rejects.toThrow(/NTFY_URL is not set.*NOT sent/);
    await expect(ntfyPost(null, { headers: { Title: 'T' }, body: 'the alarm text' }, { src: 's', fetchImpl, logPath })).rejects.toThrow(/NOT sent/);
    await expect(ntfyPost('', { body: 'b' }, { src: 's', fetchImpl, logPath })).rejects.toThrow(/NOT sent/);
    expect(fetchImpl).not.toHaveBeenCalled();
    // the alarm's text is still logged, marked unsent
    const row = JSON.parse(fs.readFileSync(logPath, 'utf8').split('\n')[0]);
    expect(row).toMatchObject({ title: 'T', body: 'the alarm text', topic: null, unsent: 'NTFY_URL not set' });
    expect(err.mock.calls.map((c) => String(c[0])).some((l) => l.includes('NOT sent'))).toBe(true);
    err.mockRestore();
  });

  it('without NTFY_URL a caller\'s own url is still sent to, without the token', async () => {
    process.env.NTFY_TOKEN = 'tk_test';
    const fetchImpl = mkFetch();
    await ntfyFetch('http://127.0.0.2:9/other', { method: 'POST', body: 'x' }, { fetchImpl });
    const [url, init] = fetchImpl.mock.calls[0] as [string, any];
    expect(url).toBe('http://127.0.0.2:9/other');
    expect(init.headers).toEqual({});
  });

  it('ntfyFetch keeps headers and body as given and adds the token (readers too)', async () => {
    process.env.NTFY_URL = topic;
    process.env.NTFY_TOKEN = 'tk_test';
    const fetchImpl = mkFetch();
    await ntfyFetch(`${topic}/json?poll=1&since=24h`, { signal: undefined }, { fetchImpl });
    await ntfyFetch(null, { method: 'POST', headers: { Title: 'T' }, body: 'raw' }, { fetchImpl });
    const [u1, i1] = fetchImpl.mock.calls[0] as [string, any];
    const [u2, i2] = fetchImpl.mock.calls[1] as [string, any];
    expect(u1).toBe(`${topic}/json?poll=1&since=24h`);
    expect(i1.headers).toEqual({ Authorization: 'Bearer tk_test' });
    expect(u2).toBe(`${topic}-quiet`); // a post with no wake class: the quiet topic (#1431)
    expect(i2).toMatchObject({ method: 'POST', body: 'raw', headers: { Title: 'T', Authorization: 'Bearer tk_test' } });
  });
});

/** A fake curl on PATH that records its argv and stdin, so the token's route can be checked. */
function fakeCurl() {
  const bin = tmp();
  const rec = path.join(bin, 'rec.txt');
  fs.writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash
{ printf 'ARGV'; for a in "$@"; do printf ' [%s]' "$a"; done; printf '\\n'
  for a in "$@"; do case "$a" in @/dev/fd/*) printf 'HFILE %s\\n' "$(cat "\${a#@}")" ;; esac; done
  if printf '%s\\n' "$@" | grep -qx -- '@-'; then printf 'STDIN %s\\n' "$(cat)"; fi
} >> "${rec}"
`, { mode: 0o755 });
  return { bin, rec, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } };
}

describe('ntfyCurlSync', () => {
  it('passes the token on stdin, never in argv, and keeps title/priority/body', () => {
    const c = fakeCurl();
    process.env.NTFY_URL = topic;
    process.env.NTFY_TOKEN = 'tk_secret';
    const oldPath = process.env.PATH;
    process.env.PATH = c.env.PATH;
    try {
      ntfyCurlSync({ headers: { Title: 'Reader-request lane stalled', Priority: 'high', Tags: 'hourglass' }, body: 'msg', stdio: 'ignore' });
      ntfyCurlSync({ headers: { Title: 'x' }, body: 'm2', timeoutSec: null });
    } finally { process.env.PATH = oldPath; }
    const rec = fs.readFileSync(c.rec, 'utf8');
    const argv = rec.split('\n').filter((l) => l.startsWith('ARGV'));
    expect(argv[0]).toBe(`ARGV [-s] [-m] [20] [-H] [Title: Reader-request lane stalled] [-H] [Priority: high] [-H] [Tags: hourglass] [-H] [@-] [-d] [msg] [${topic}-quiet]`);
    expect(argv[1]).toBe(`ARGV [-s] [-H] [Title: x] [-H] [@-] [-d] [m2] [${topic}-quiet]`);
    expect(rec).toContain('STDIN Authorization: Bearer tk_secret');
    expect(argv.join('\n')).not.toContain('tk_secret');
  });

  it('without NTFY_URL runs no curl and returns status 78 with the reason (#1793)', () => {
    const c = fakeCurl();
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const oldPath = process.env.PATH;
    process.env.PATH = c.env.PATH;
    let r;
    try { r = ntfyCurlSync({ headers: { Title: 'x' }, body: 'm' }); } finally { process.env.PATH = oldPath; err.mockRestore(); }
    expect(r.status).toBe(78);
    expect(String(r.error)).toMatch(/NTFY_URL is not set/);
    expect(fs.existsSync(c.rec)).toBe(false);
  });
});

describe('scripts/lib/ntfy.sh', () => {
  const run = (args: string[], env: Record<string, string | undefined>) => spawnSync('bash', [LIB_SH, ...args], { env: env as NodeJS.ProcessEnv, encoding: 'utf8', input: 'stdin-body' });

  it('appends the topic url, adds the token through a file descriptor, keeps stdin for the body', () => {
    const c = fakeCurl();
    const r = run(['-s', '-H', 'Title: T', '--data-binary', '@-'], { ...c.env, NTFY_URL: topic, NTFY_TOKEN: 'tk_secret', NTFY_ENV_FILE: process.env.NTFY_ENV_FILE });
    expect(r.status).toBe(0);
    const rec = fs.readFileSync(c.rec, 'utf8');
    expect(rec).toMatch(/^ARGV \[-H\] \[@\/dev\/fd\/\d+\] \[-s\] \[-H\] \[Title: T\] \[--data-binary\] \[@-\] \[http:\/\/127\.0\.0\.1:9\/fake-topic-quiet\]$/m);
    expect(rec).toContain('HFILE Authorization: Bearer tk_secret');
    expect(rec).toContain('STDIN stdin-body');
    expect(rec.split('\n').filter((l) => l.startsWith('ARGV')).join('\n')).not.toContain('tk_secret');
  });

  it('--path= appends to the topic; --url= on another server gets no token', () => {
    const c = fakeCurl();
    const env = { ...c.env, NTFY_URL: topic, NTFY_TOKEN: 'tk_secret', NTFY_ENV_FILE: process.env.NTFY_ENV_FILE };
    run(['--path=/json?poll=1', '-s'], env);
    run(['--url=http://127.0.0.2:9/other', '-s', '-d', 'x'], env);
    const argv = fs.readFileSync(c.rec, 'utf8').split('\n').filter((l) => l.startsWith('ARGV'));
    expect(argv[0]).toMatch(/\[-s\] \[http:\/\/127\.0\.0\.1:9\/fake-topic\/json\?poll=1\]$/);
    expect(argv[0]).toContain('[@/dev/fd/');
    expect(argv[1]).toBe('ARGV [-s] [-d] [x] [http://127.0.0.2:9/other]');
  });

  it('reads the env file when the environment has nothing (export and quotes allowed)', () => {
    const c = fakeCurl();
    const f = path.join(tmp(), 'box.env');
    fs.writeFileSync(f, `NTFY_URL='${topic}'\nexport NTFY_TOKEN="tk_file"\n`);
    const env = { ...c.env, NTFY_ENV_FILE: f };
    delete env.NTFY_URL; delete env.NTFY_TOKEN;
    run(['-s', '-d', 'y'], env);
    const rec = fs.readFileSync(c.rec, 'utf8');
    expect(rec).toContain(`[-d] [y] [${topic}-quiet]`);
    expect(rec).toContain('HFILE Authorization: Bearer tk_file');
  });

  it('without NTFY_URL: one stderr line, exit 78, no curl at all (#1793)', () => {
    const c = fakeCurl();
    const env = { ...c.env, NTFY_ENV_FILE: process.env.NTFY_ENV_FILE, NTFY_TOKEN: 'tk_secret' };
    delete env.NTFY_URL;
    const r = run(['-s', '-d', 'z'], env);
    expect(r.status).toBe(78);
    expect(r.stderr.trim().split('\n')).toEqual(['ntfy: NTFY_URL is not set (environment, NTFY_ENV_FILE or the box env file); this alarm was NOT sent (#1793)']);
    expect(fs.existsSync(c.rec)).toBe(false);
  });

  it('without NTFY_URL, --url= still sends there, with no token', () => {
    const c = fakeCurl();
    const env = { ...c.env, NTFY_ENV_FILE: process.env.NTFY_ENV_FILE, NTFY_TOKEN: 'tk_secret' };
    delete env.NTFY_URL;
    const r = run(['--url=http://127.0.0.2:9/other', '-s', '-d', 'x'], env);
    expect(r.status).toBe(0);
    expect(fs.readFileSync(c.rec, 'utf8')).toBe('ARGV [-s] [-d] [x] [http://127.0.0.2:9/other]\n');
  });

  it('ntfy-send.sh without NTFY_URL exits non-zero and sends nothing (#1793)', () => {
    const c = fakeCurl();
    const env = { ...c.env, NTFY_ENV_FILE: process.env.NTFY_ENV_FILE, NTFY_SRC: 't.sh', ALARM_LOG: path.join(tmp(), 'a.jsonl') };
    delete env.NTFY_URL; delete env.NTFY_TOKEN;
    const r = spawnSync('bash', [path.join(REPO, 'scripts/workers/ntfy-send.sh'), '', 'Title x', 'high', 'warning', 'hello'], { env, encoding: 'utf8' });
    expect(r.status).toBe(78);
    expect(r.stderr).toContain('NOT sent');
    expect(fs.existsSync(c.rec)).toBe(false);
  });

  it('ntfy-send.sh with an empty topic goes to NTFY_URL with the token and the src tag', () => {
    const c = fakeCurl();
    const r = spawnSync('bash', [path.join(REPO, 'scripts/workers/ntfy-send.sh'), '', 'Title x', 'high', 'warning', 'hello'], {
      env: { ...c.env, NTFY_URL: topic, NTFY_TOKEN: 'tk_secret', NTFY_ENV_FILE: process.env.NTFY_ENV_FILE, NTFY_SRC: 't.sh', ALARM_LOG: path.join(tmp(), 'a.jsonl') },
      encoding: 'utf8',
    });
    expect(r.status).toBe(0);
    const rec = fs.readFileSync(c.rec, 'utf8');
    const argv = rec.split('\n').filter((l) => l.startsWith('ARGV'));
    expect(argv).toHaveLength(1);
    expect(argv[0]).toContain('[-H] [Title: Title x] [-H] [Priority: high] [-H] [Tags: warning] [-d] [hello');
    expect(rec).toContain(`— src: t.sh@${os.hostname()}] [${topic}-quiet]`); // the body is two lines, so its argv record is too
    expect(rec).toContain('HFILE Authorization: Bearer tk_secret');
  });
});

describe('the self-hosted database senders without their helper (#1793)', () => {
  // check.sh and common.sh send through /opt/sl-mongo/ntfy.sh; without it they used to post to a built-in topic.
  const sender = (file: string) => {
    const src = fs.readFileSync(path.join(REPO, file), 'utf8');
    const m = src.match(/ntfy_send\(\) \{[\s\S]*?fi; \}/);
    if (!m) throw new Error(`no ntfy_send() in ${file}`);
    return m[0];
  };
  for (const file of ['infrastructure/mongo-selfhost/alarms/check.sh', 'infrastructure/mongo-selfhost/backup/common.sh']) {
    it(`${file}: no helper and no NTFY: stderr, status 78, no curl`, () => {
      const c = fakeCurl();
      const r = spawnSync('bash', ['-c', `${sender(file)}\nntfy_send -s -d x`], {
        env: { ...c.env, NTFY_LIB: path.join(tmp(), 'missing.sh'), NTFY: '' }, encoding: 'utf8',
      });
      expect(r.status).toBe(78);
      expect(r.stderr).toContain('this alarm was NOT sent');
      expect(fs.existsSync(c.rec)).toBe(false);
    });
    it(`${file}: no helper, NTFY set (a dry run): curl to that url`, () => {
      const c = fakeCurl();
      const r = spawnSync('bash', ['-c', `${sender(file)}\nntfy_send -s -d x`], {
        env: { ...c.env, NTFY_LIB: path.join(tmp(), 'missing.sh'), NTFY: 'http://127.0.0.1:9/x' }, encoding: 'utf8',
      });
      expect(r.status).toBe(0);
      expect(fs.readFileSync(c.rec, 'utf8')).toBe('ARGV [-s] [-d] [x] [http://127.0.0.1:9/x]\n');
    });
  }
  it('none of the five files carries a built-in ntfy.sh topic', () => {
    for (const f of ['infrastructure/mongo-selfhost/alarms/check.sh', 'infrastructure/mongo-selfhost/backup/common.sh',
      'scripts/lib/ntfy-send.mjs', 'scripts/lib/ntfy.sh', 'src/lib/ntfy.ts']) {
      expect(fs.readFileSync(path.join(REPO, f), 'utf8')).not.toMatch(/https:\/\/ntfy\.sh\/[a-z0-9]/i);
    }
  });
});
