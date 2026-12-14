// Pins Derek's 2026-12-11 rule (#1431): only three kinds of alarm may wake the phone (reader site down, production
// database down, security canary). A post to the alarm topic with no wake class goes to the quiet topic, which the
// morning digest and every other reader also poll, so nothing is lost. Node, shell and Vercel twins agree.
// No test reaches a real ntfy server: urls are fake, the env file is a temp file, curl is a fake on PATH.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
// @ts-expect-error plain .mjs helper
import { ntfyRoute, ntfyQuietUrl, ntfyFetch, ntfyPost, ntfyCurlSync, ntfyPollText, ntfyPollEach, WAKE_CLASSES } from '../../scripts/lib/ntfy-send.mjs';
// @ts-expect-error plain .mjs
import { classifyNtfy, formatDigest } from '../../scripts/maintenance/ntfy-morning-digest.mjs';
// @ts-expect-error plain .mjs
import { wakeFor as originWake } from '../../scripts/audit/web-origin-fallbacks.mjs';
// @ts-expect-error plain .mjs
import { pagesFor, judge } from '../../scripts/audit/web-box-errors.mjs';
import { WAKE_CLASSES as WEB_WAKE } from '../../src/lib/ntfy';

const topic = 'http://127.0.0.1:9/alarm-topic';
const quiet = `${topic}-quiet`;
const REPO = path.resolve(__dirname, '../..');
const LIB_SH = path.join(REPO, 'scripts/lib/ntfy.sh');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ntfy-wake-'));
const mkFetch = () => vi.fn(async (..._a: unknown[]) => ({ ok: true, status: 200, text: async () => '' }));

const KEYS = ['NTFY_URL', 'NTFY_TOKEN', 'NTFY_ENV_FILE', 'NTFY_QUIET_URL', 'ALARM_LOG'];
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  const f = path.join(tmp(), 'empty.env');
  fs.writeFileSync(f, '');
  process.env.NTFY_ENV_FILE = f;
  process.env.NTFY_URL = topic;
  process.env.NTFY_TOKEN = 'tk_test';
  delete process.env.NTFY_QUIET_URL;
  process.env.ALARM_LOG = path.join(tmp(), 'alarms.jsonl');
});
afterEach(() => {
  for (const k of KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});

describe('ntfyRoute: the one place the split is made (node)', () => {
  it('the three wake classes stay on the alarm topic; nothing else does', () => {
    expect(WAKE_CLASSES).toEqual(['reader-down', 'database-down', 'security-canary']);
    for (const c of WAKE_CLASSES) expect(ntfyRoute(topic, 'POST', { wake: c })).toMatchObject({ url: topic, capLow: false });
    expect(ntfyRoute(topic, 'POST')).toMatchObject({ url: quiet, moved: true });
    expect(ntfyRoute(topic, 'POST', { wake: 'disk-full' })).toMatchObject({ url: quiet, moved: true });
  });
  it('summary and an all-clear stay on the alarm topic but are capped at low', () => {
    expect(ntfyRoute(topic, 'POST', { wake: 'summary' })).toMatchObject({ url: topic, capLow: true });
    expect(ntfyRoute(topic, 'POST', { wake: 'database-down', cleared: true })).toMatchObject({ url: topic, capLow: true });
  });
  it('reads, and posts to any other url (page channel, control topic), are never moved', () => {
    expect(ntfyRoute(`${topic}/json?poll=1`, 'GET')).toMatchObject({ url: `${topic}/json?poll=1`, moved: false });
    expect(ntfyRoute(topic, 'GET')).toMatchObject({ url: topic, moved: false });
    expect(ntfyRoute('http://127.0.0.1:9/page-channel', 'POST')).toMatchObject({ url: 'http://127.0.0.1:9/page-channel', moved: false });
  });
  it('NTFY_QUIET_URL overrides the derived quiet topic', () => {
    process.env.NTFY_QUIET_URL = 'http://127.0.0.1:9/somewhere-else';
    expect(ntfyQuietUrl()).toBe('http://127.0.0.1:9/somewhere-else');
    expect(ntfyRoute(topic, 'POST').url).toBe('http://127.0.0.1:9/somewhere-else');
  });
});

describe('senders through the node helper', () => {
  it('ntfyPost: no class -> quiet topic with the token; logged with the topic it went to', async () => {
    const f = mkFetch();
    await ntfyPost(null, { headers: { Title: 'disk 91%', Priority: 'high' }, body: 'x' }, { fetchImpl: f });
    const [url, init] = f.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url).toBe(quiet);
    expect(init.headers).toMatchObject({ Title: 'disk 91%', Priority: 'high', Authorization: 'Bearer tk_test' });
    const row = JSON.parse(fs.readFileSync(process.env.ALARM_LOG!, 'utf8').trim());
    expect(row).toMatchObject({ topic: 'alarm-topic-quiet', wake: null });
  });
  it('ntfyPost: a wake class -> the alarm topic, priority as given', async () => {
    const f = mkFetch();
    await ntfyPost(null, { headers: { Title: 'Source Library DOWN', Priority: 'high' }, body: 'x' }, { fetchImpl: f, wake: 'reader-down' });
    const [url, init] = f.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url).toBe(topic);
    expect(init.headers.Priority).toBe('high');
  });
  it('ntfyFetch: summary is capped at low (2), and a missing Priority becomes 2', async () => {
    const f = mkFetch();
    await ntfyFetch(topic, { method: 'POST', headers: { Title: 'brief', Priority: 'default' }, body: 'b' }, { fetchImpl: f, wake: 'summary' });
    await ntfyFetch(topic, { method: 'POST', headers: { Title: 'brief' }, body: 'b' }, { fetchImpl: f, wake: 'summary' });
    await ntfyFetch(topic, { method: 'POST', headers: { Title: 'digest', Priority: 'min' }, body: 'b' }, { fetchImpl: f, wake: 'summary' });
    const pr = f.mock.calls.map((c) => (c[1] as { headers: Record<string, string> }).headers.Priority);
    expect(pr).toEqual(['2', '2', 'min']);
    expect(f.mock.calls.every((c) => c[0] === topic)).toBe(true);
  });
  it('ntfyPollText reads BOTH topics and throws when either read fails', async () => {
    const f = vi.fn(async (u: string) => ({ ok: true, status: 200, text: async () => (u.startsWith(quiet) ? '{"q":1}\n' : '{"a":1}\n') }));
    expect(await ntfyPollText('/json?poll=1&since=24h', {}, { fetchImpl: f })).toBe('{"a":1}\n{"q":1}');
    expect(f.mock.calls.map((c) => c[0])).toEqual([`${topic}/json?poll=1&since=24h`, `${quiet}/json?poll=1&since=24h`]);
    const bad = vi.fn(async (u: string) => ({ ok: !u.startsWith(quiet), status: u.startsWith(quiet) ? 502 : 200, text: async () => '' }));
    await expect(ntfyPollText('/json?poll=1', {}, { fetchImpl: bad })).rejects.toThrow(/quiet topic: HTTP 502/);
  });
  it('ntfyPollEach keeps the topic it could read and names the one it could not', async () => {
    const bad = vi.fn(async (u: string) => ({ ok: !u.startsWith(quiet), status: u.startsWith(quiet) ? 502 : 200, text: async () => '{"a":1}' }));
    const each = await ntfyPollEach('/json?poll=1', {}, { fetchImpl: bad });
    expect(each[0]).toEqual({ which: 'alarm', text: '{"a":1}' });
    expect(each[1].which).toBe('quiet');
    expect(String(each[1].error)).toMatch(/quiet topic: HTTP 502/);
  });
});

/** A fake curl on PATH that records its argv. */
function fakeCurl() {
  const bin = tmp();
  const rec = path.join(bin, 'rec.txt');
  fs.writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash\n{ printf 'ARGV'; for a in "$@"; do printf ' [%s]' "$a"; done; printf '\\n'; } >> "${rec}"\n`, { mode: 0o755 });
  return { rec, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } as NodeJS.ProcessEnv };
}

describe('shell twin: scripts/lib/ntfy.sh', () => {
  const run = (extra: Record<string, string>, args: string[]) => {
    const c = fakeCurl();
    const r = spawnSync('bash', [LIB_SH, ...args], { env: { ...c.env, ...extra }, encoding: 'utf8' });
    expect(r.status).toBe(0);
    return fs.readFileSync(c.rec, 'utf8').trim();
  };
  it('no NTFY_WAKE: the quiet topic', () => {
    expect(run({}, ['-s', '-H', 'Priority: 4', '-d', 'x'])).toMatch(/\[-d\] \[x\] \[http:\/\/127\.0\.0\.1:9\/alarm-topic-quiet\]$/);
  });
  it('NTFY_WAKE=database-down: the alarm topic, priority untouched', () => {
    const a = run({ NTFY_WAKE: 'database-down' }, ['-s', '-H', 'Priority: 5', '-d', 'x']);
    expect(a).toMatch(/\[Priority: 5\] \[-d\] \[x\] \[http:\/\/127\.0\.0\.1:9\/alarm-topic\]$/);
  });
  it('a cleared wake alarm and a summary: the alarm topic at 2', () => {
    expect(run({ NTFY_WAKE: 'database-down', NTFY_CLEARED: '1' }, ['-H', 'Priority: 3', '-d', 'x'])).toContain('[-H] [Priority: 2] [-d] [x] [http://127.0.0.1:9/alarm-topic]');
    expect(run({ NTFY_WAKE: 'summary' }, ['-H', 'Title: t', '-d', 'x'])).toContain('[-H] [Priority: 2] [-H] [Title: t] [-d] [x] [http://127.0.0.1:9/alarm-topic]');
    expect(run({ NTFY_WAKE: 'summary' }, ['-H', 'Priority: 1', '-d', 'x'])).toContain('[Priority: 1]');
  });
  it('reads (--path=) and other urls (--url=) are not moved, whatever NTFY_WAKE says', () => {
    expect(run({}, ['--path=/json?poll=1', '-s'])).toMatch(/\[http:\/\/127\.0\.0\.1:9\/alarm-topic\/json\?poll=1\]$/);
    expect(run({}, ['--url=http://127.0.0.1:9/page', '-d', 'x'])).toMatch(/\[http:\/\/127\.0\.0\.1:9\/page\]$/);
  });
  it('ntfyCurlSync (node, curl path) routes the same way', () => {
    const c = fakeCurl();
    const prev = process.env.PATH;
    process.env.PATH = c.env.PATH;
    try {
      ntfyCurlSync({ headers: { Title: 'a' }, body: 'q' });
      ntfyCurlSync({ headers: { Title: 'b' }, body: 'w', wake: 'security-canary' });
    } finally { process.env.PATH = prev; }
    const argv = fs.readFileSync(c.rec, 'utf8').trim().split('\n');
    expect(argv[0]).toMatch(/\[alarm-topic-quiet\]$|\/alarm-topic-quiet\]$/);
    expect(argv[1]).toMatch(/\/alarm-topic\]$/);
  });
  it('the twins list the same wake classes (node, shell, Vercel)', () => {
    const sh = fs.readFileSync(LIB_SH, 'utf8').match(/^WAKE_CLASSES="([^"]+)"/m)![1].split(' ');
    expect(sh).toEqual([...WAKE_CLASSES]);
    expect([...WEB_WAKE]).toEqual([...WAKE_CLASSES]);
  });
});

describe('the tagged senders', () => {
  it('web-origin: failing readers and silent wake; the app box, crawlers, canary and standby do not', () => {
    expect(originWake('ok', 'fail', {})).toEqual({ wake: 'reader-down' });
    expect(originWake('ok', 'fail', { imageOnly: true })).toEqual({ wake: 'reader-down' });
    expect(originWake('ok', 'silent', {})).toEqual({ wake: 'reader-down' });
    expect(originWake('ok', 'fail', { appOnly: true })).toEqual({});
    expect(originWake('ok', 'fail', { botsOnly: true })).toEqual({});
    expect(originWake('ok', 'canary', { percent: 50 })).toEqual({});
    expect(originWake('ok', 'unknown', {})).toEqual({});
    expect(originWake('fail', 'ok', {})).toEqual({ wake: 'reader-down', cleared: true });
  });
  it('web-box errors: only the 5xx page and its all-clear carry reader-down', () => {
    const bad = { req: 1000, s5xx: 200, errors: 50 };
    const a = pagesFor('sl-web-9', {}, judge(bad), bad, 1);
    const byTitle = Object.fromEntries(a.pages.map((p: { title: string; wake?: string }) => [p.title, p.wake ?? null]));
    expect(byTitle['sl-web-9: 5xx answers']).toBe('reader-down');
    expect(byTitle['sl-web-9: error lines in the site processes']).toBeNull();
  });
});

describe('the morning digest lists what no longer makes a sound', () => {
  it('counts quiet-topic messages at default or louder, by title', () => {
    const m = (topicName: string, title: string, priority: number) => JSON.stringify({ event: 'message', time: 1, topic: topicName, title, priority });
    const jsonl = [
      m('alarm-topic', 'Source Library DOWN', 4),
      m('alarm-topic-quiet', 'Laptop disk low', 4),
      m('alarm-topic-quiet', 'Laptop disk low', 4),
      m('alarm-topic-quiet', 'Traffic anomaly', 3),
      m('alarm-topic-quiet', 'Job done + landed: x (main)', 1),
    ].join('\n');
    const n = classifyNtfy(jsonl, 'alarm-topic-quiet');
    expect(n.quiet).toEqual({ n: 3, high: 2, titles: { 'Laptop disk low': 2, 'Traffic anomaly': 1 }, top: { 'Laptop disk low': 4, 'Traffic anomaly': 3 } });
    expect(n.landed).toEqual(['x (main)']);
    const text = formatDigest({ ntfy: n, spend: { error: 'x' }, spendDaily: { error: 'x' }, decisions: { error: 'x' }, stuck: { error: 'x' }, holds: { error: 'x' } });
    expect(text).toContain('Quiet alarms (no sound, #1431): 3, 2 high: Laptop disk low ×2, Traffic anomaly');
  });

  it('names every high title, however rare, before the frequent quiet ones', () => {
    const m = (title: string, priority: number) => JSON.stringify({ event: 'message', time: 1, topic: 'q', title, priority });
    const jsonl = [
      ...Array.from({ length: 9 }, (_, i) => m(`noise ${i}`, 3)), ...Array.from({ length: 9 }, () => m('noise 0', 3)),
      m('Mongo follower stopped', 5), m('Disk 75%', 4),
    ].join('\n');
    const text = formatDigest({ ntfy: classifyNtfy(jsonl, 'q'), spend: { error: 'x' }, spendDaily: { error: 'x' }, decisions: { error: 'x' }, stuck: { error: 'x' }, holds: { error: 'x' } });
    const part = formatDigest({ ntfy: { ...classifyNtfy('', 'q'), pollError: 'quiet topic: HTTP 502' }, spend: { error: 'x' }, spendDaily: { error: 'x' }, decisions: { error: 'x' }, stuck: { error: 'x' }, holds: { error: 'x' } });
    expect(part).toContain('ntfy (part): unreadable (quiet topic: HTTP 502)');
    expect(text).toContain('Quiet alarms (no sound, #1431): 20, 2 high: Mongo follower stopped (urgent), Disk 75%, noise 0 ×10, noise 1, noise 2 +6');
  });
});
