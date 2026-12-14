// #1431 / #1654 "an alarm pages once": a wake alarm that already sounded and has not cleared repeats at min while it
// keeps firing; the first firing sounds, and it sounds again after it clears. The SENDER says what a repeat is
// (repeatSince / NTFY_REPEAT_SINCE); the helper only applies it. Each rule has a negative control beside it.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error plain .mjs module
import { parseRepeatMarker, repeatMarker, repeatSinceMs } from '../../scripts/lib/alarm-streak.mjs';
// @ts-expect-error plain .mjs module
import { ntfyFetch, ntfyPost, ntfyCurlSync, pageOnceApply, ntfyRoute } from '../../scripts/lib/ntfy-send.mjs';
// @ts-expect-error plain .mjs module
import { groupAlarms, briefOf } from '../../scripts/maintenance/situation.mjs';
// @ts-expect-error plain .mjs module
import { pagedSince } from '../../scripts/uptime-monitor.mjs';

const NOW = Date.parse('2026-12-03T07:00:00Z');
const H = 3600;
let n = 0;
const msg = (hoursAgo: number, title: string, priority: number, message = 'body') =>
  ({ id: `m${n++}`, event: 'message', time: NOW / 1000 - hoursAgo * H, title, priority, message });

const REPO = path.resolve(__dirname, '../..');
const TOPIC = 'http://127.0.0.1:9/alarm-topic';

describe('marker', () => {
  it('repeatMarker writes what parseRepeatMarker reads', () => {
    const since = Date.parse('2026-12-01T05:00:00Z');
    const line = repeatMarker(since, 'high', NOW);
    expect(line).toMatch(/^— page-once \(#1431\): repeat, standing since 2026-12-01T05:00Z \(2 d\), was high;/);
    expect(parseRepeatMarker(`body\n${line}`)).toEqual({ since: since / 1000 });
    expect(parseRepeatMarker('an ordinary body')).toBeNull();
  });
  it('repeatSinceMs reads a Date, ISO, epoch s and ms; anything else is null', () => {
    const t = Date.parse('2026-12-01T05:00:00Z');
    expect(repeatSinceMs(new Date(t))).toBe(t);
    expect(repeatSinceMs('2026-12-01T05:00:00Z')).toBe(t);
    expect(repeatSinceMs(String(t / 1000))).toBe(t);
    expect(repeatSinceMs(t)).toBe(t);
    for (const v of [null, undefined, '', false, 'soon', new Date('x')]) expect(repeatSinceMs(v)).toBeNull();
  });
});

describe('the node helper applies only what the sender asserts', () => {
  const saved = { ...process.env };
  beforeEach(() => { process.env.NTFY_URL = TOPIC; process.env.NTFY_TOKEN = ''; process.env.NTFY_ENV_FILE = '/dev/null'; process.env.ALARM_LOG = path.join(os.tmpdir(), `po-${process.pid}.jsonl`); delete process.env.NTFY_PAGE_ONCE; });
  afterEach(() => { process.env = { ...saved }; });
  const fake = () => {
    const calls: { url: string; init: any }[] = [];
    const fetchImpl = async (url: string, init: any) => { calls.push({ url, init }); return new Response('{}'); };
    return { calls, fetchImpl };
  };
  const since = new Date(Date.now() - 3 * H * 1000);

  it('a wake alarm with repeatSince goes out at min with the marker; without it, high and unchanged; no topic read either way', async () => {
    const f = fake();
    await ntfyFetch(null, { method: 'POST', headers: { Title: 'Source Library DOWN', Priority: 'high' }, body: 'b' }, { fetchImpl: f.fetchImpl, wake: 'reader-down', repeatSince: since });
    await ntfyFetch(null, { method: 'POST', headers: { Title: 'Source Library DOWN', Priority: 'high' }, body: 'b' }, { fetchImpl: f.fetchImpl, wake: 'reader-down' });
    expect(f.calls).toHaveLength(2);
    expect(f.calls[0].init.headers.Priority).toBe('min');
    expect(f.calls[0].init.body).toMatch(/^b\n— page-once \(#1431\): repeat, standing since .* \(3 h\), was high;/);
    expect(f.calls[1].init.headers.Priority).toBe('high');
    expect(f.calls[1].init.body).toBe('b');
  });

  it('ntfyPost: the repeat is applied, the log line records min, the src tag stays', async () => {
    const f = fake();
    await ntfyPost(null, { headers: { Title: 'Source Library DOWN', Priority: 'high' }, body: 'x' }, { fetchImpl: f.fetchImpl, wake: 'reader-down', repeatSince: since, src: 't.mjs' });
    expect(f.calls[0].init.headers.Priority).toBe('min');
    expect(f.calls[0].init.body).toMatch(/page-once \(#1431\): repeat[^\n]*\n— src: t\.mjs@/);
    const logged = fs.readFileSync(process.env.ALARM_LOG!, 'utf8').trim().split('\n').pop()!;
    expect(JSON.parse(logged).priority).toBe('min');
  });

  it('never touched: no wake class (quiet topic), an all-clear, a summary, priority 5 or default, another url, a bad since, NTFY_PAGE_ONCE=0', async () => {
    const f = fake();
    const post = (headers: Record<string, string>, opts: Record<string, unknown>, url: string | null = null) =>
      ntfyFetch(url, { method: 'POST', headers, body: 'b' }, { fetchImpl: f.fetchImpl, repeatSince: since, ...opts });
    await post({ Priority: 'high' }, {});
    await post({ Priority: 'high' }, { wake: 'reader-down', cleared: true });
    await post({ Priority: 'high' }, { wake: 'summary' });
    await post({ Priority: 'urgent' }, { wake: 'reader-down' });
    await post({ Priority: '5' }, { wake: 'reader-down' });
    await post({ Priority: 'default' }, { wake: 'reader-down' });
    await post({ Priority: 'high' }, { wake: 'reader-down' }, 'http://127.0.0.1:9/page-channel');
    await post({ Priority: 'high' }, { wake: 'reader-down', repeatSince: 'soon' });
    await post({ Priority: 'high' }, { wake: 'reader-down', repeatSince: new Date(Date.now() + 3600_000) });
    process.env.NTFY_PAGE_ONCE = '0';
    await post({ Priority: 'high' }, { wake: 'reader-down' });
    expect(f.calls).toHaveLength(10);
    for (const c of f.calls) {
      expect(c.init.body).toBe('b');
      expect(c.init.headers.Priority).not.toBe('min');
    }
  });

  it('pageOnceApply is pure on the route: positive and negative control side by side', () => {
    const r = ntfyRoute(TOPIC, 'POST', { wake: 'database-down' });
    expect(pageOnceApply(r, { Priority: '4' }, 'm', since).headers.Priority).toBe('min');
    expect(pageOnceApply(r, { Priority: '4' }, 'm', null)).toMatchObject({ repeat: false, body: 'm' });
  });

  it('ntfyCurlSync passes repeatSince through to curl', () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'po-'));
    const rec = path.join(bin, 'rec.txt');
    fs.writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash\nfor a in "$@"; do printf '[%s]' "$a"; done >> "${rec}"\n`, { mode: 0o755 });
    const PATH = process.env.PATH;
    process.env.PATH = `${bin}:${PATH}`;
    try {
      ntfyCurlSync({ headers: { Priority: 'high' }, body: 'b', wake: 'reader-down', repeatSince: since });
    } finally { process.env.PATH = PATH; }
    const out = fs.readFileSync(rec, 'utf8');
    expect(out).toContain('[Priority: min]');
    expect(out).toMatch(/\[b\n— page-once \(#1431\): repeat/);
  });
});

describe('uptime-monitor pagedSince: per endpoint, from its own checks since its last OK', () => {
  // A tiny stand-in for the two findOne shapes pagedSince uses.
  const col = (rows: any[]) => ({
    findOne: async (q: any, o: any) => {
      const okish = (r: any) => (q.$or ? r.ok === true || (r.status >= 200 && r.status < 300 && /^slow:/.test(r.reason || '')) : r.ok === q.ok);
      const m = rows.filter((r) => r.endpoint === q.endpoint && okish(r) && (q.paged === undefined || r.paged === q.paged)
        && (!q.checked_at.$lt || r.checked_at < q.checked_at.$lt) && (!q.checked_at.$gt || r.checked_at > q.checked_at.$gt));
      m.sort((a, b) => (a.checked_at - b.checked_at) * o.sort.checked_at);
      return m[0] ?? null;
    },
  });
  const t = (h: number) => new Date(NOW - h * H * 1000);
  const rows = [
    { endpoint: 'home', ok: true, checked_at: t(10) },
    { endpoint: 'home', ok: false, paged: true, checked_at: t(5) },
    { endpoint: 'home', ok: false, checked_at: t(4) },
    { endpoint: 'book', ok: true, checked_at: t(1) },
  ];
  it('a later failure of the same endpoint in the same streak is a repeat, since the firing that sounded', async () => {
    expect(await pagedSince(col(rows), 'home', t(0))).toEqual(t(5));
  });
  it('a second endpoint failing under the same title is a first (negative control)', async () => {
    expect(await pagedSince(col(rows), 'book', t(0))).toBeNull();
  });
  it('an OK check in between clears it: the next failure is a first, whether or not an all-clear was sent', async () => {
    expect(await pagedSince(col([...rows, { endpoint: 'home', ok: true, checked_at: t(2) }]), 'home', t(0))).toBeNull();
  });
  it('a check that answered but slowly ends the streak too: the next hard failure sounds (negative: a 5xx does not)', async () => {
    expect(await pagedSince(col([...rows, { endpoint: 'home', ok: false, status: 200, reason: 'slow: 2100ms > 1000ms', checked_at: t(2) }]), 'home', t(0))).toBeNull();
    expect(await pagedSince(col([...rows, { endpoint: 'home', ok: false, status: 503, reason: 'HTTP 503', checked_at: t(2) }]), 'home', t(0))).toEqual(t(5));
  });
  it('a streak whose alert never reached ntfy (no paged mark) is still a first', async () => {
    expect(await pagedSince(col([rows[0], { ...rows[1], paged: undefined }]), 'home', t(0))).toBeNull();
  });
  it('a lookup that throws is a first', async () => {
    expect(await pagedSince({ findOne: async () => { throw new Error('down'); } }, 'home', t(0))).toBeNull();
  });
});

describe('shell senders with a fake curl', () => {
  const fakeCurl = () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'po-'));
    const rec = path.join(bin, 'rec.txt');
    fs.writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash
{ printf 'SEND'; for a in "$@"; do printf ' [%s]' "$a"; done; printf '\\n'; } >> "${rec}"
`, { mode: 0o755 });
    return { bin, rec, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, NTFY_URL: TOPIC, NTFY_TOKEN: '', NTFY_ENV_FILE: '/dev/null', ALARM_LOG: path.join(bin, 'a.jsonl') } as NodeJS.ProcessEnv };
  };
  const sh = (args: string[], env: NodeJS.ProcessEnv) => spawnSync('bash', args, { env, encoding: 'utf8' });
  const since = String(Math.round(Date.now() / 1000) - 7 * H);
  const lib = path.join(REPO, 'scripts/lib/ntfy.sh');

  it('ntfy.sh: NTFY_REPEAT_SINCE sends at min with the marker; without it, high and unchanged', () => {
    const c = fakeCurl();
    sh([lib, '-s', '-H', 'Title: database alarms: not running', '-H', 'Priority: 4', '-d', 'body'], { ...c.env, NTFY_WAKE: 'database-down', NTFY_REPEAT_SINCE: since });
    sh([lib, '-s', '-H', 'Title: database alarms: not running', '-H', 'Priority: 4', '-d', 'body'], { ...c.env, NTFY_WAKE: 'database-down' });
    const [rep, first] = fs.readFileSync(c.rec, 'utf8').split('SEND').filter(Boolean);
    expect(rep).toContain('[Priority: min]');
    expect(rep).toMatch(/\[body\n— page-once \(#1431\): repeat, standing since \d{4}-\d\d-\d\dT\d\d:\d\dZ \(7 h\), was 4;/);
    expect(parseRepeatMarker(rep.match(/\[(body\n[^\]]*)\]/)![1])).not.toBeNull();
    expect(first).toContain('[Priority: 4]');
    expect(first).not.toContain('page-once');
  });

  it('ntfy.sh: no wake class, an all-clear, priority 5, another url, a bad since, NTFY_PAGE_ONCE=0 are sent as given', () => {
    const c = fakeCurl();
    const post = (extra: string[], env: Record<string, string>) => sh([lib, ...extra, '-s', '-H', 'Priority: high', '-d', 'b'], { ...c.env, NTFY_REPEAT_SINCE: since, ...env });
    post([], {});
    post([], { NTFY_WAKE: 'reader-down', NTFY_CLEARED: '1' });
    post([], { NTFY_WAKE: 'reader-down', NTFY_REPEAT_SINCE: 'yesterday' });
    post([], { NTFY_WAKE: 'reader-down', NTFY_PAGE_ONCE: '0' });
    post(['--url=http://127.0.0.1:9/page-channel'], { NTFY_WAKE: 'reader-down' });
    sh([lib, '-s', '-H', 'Priority: urgent', '-d', 'b'], { ...c.env, NTFY_WAKE: 'reader-down', NTFY_REPEAT_SINCE: since });
    const rec = fs.readFileSync(c.rec, 'utf8');
    expect(rec.split('SEND').filter(Boolean)).toHaveLength(6);
    expect(rec).not.toContain('page-once');
    expect(rec).not.toContain('Priority: min');
  });

  it('watch-members.sh: first firing sounds, a re-notify of the same members is min, a new member sounds, clear resets', () => {
    const c = fakeCurl();
    const st = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-'));
    const servers = path.join(st, 'servers');
    // ssh stand-in: members listed in DOWN answer nothing (unreachable)
    fs.writeFileSync(path.join(c.bin, 'ssh'), `#!/usr/bin/env bash\nfor a in "$@"; do case "$a" in root@*) h=\${a#root@} ;; esac; done\ncase " $DOWN " in *" $h "*) exit 255 ;; esac\necho "$(date +%s) $(date +%s) active success 99999"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(c.bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(servers, 'sl-db-1 a1\nsl-db-2 a2\n');
    const run = (down: string) => sh([path.join(REPO, 'infrastructure/mongo-selfhost/alarms/watch-members.sh')],
      { ...c.env, SL_DB_SERVERS: servers, ALARM_STATE: st, REPEAT_H: '0', DOWN: down, NTFY_LIB: lib });
    // ...a2 recovers while a1 stays down, then fails again: a first for a2, so it sounds
    run('a1'); run('a1'); run('a1 a2'); run('a1 a2'); run('a1'); run('a1 a2'); run(''); run('a1');
    const sends = fs.readFileSync(c.rec, 'utf8').split('SEND').filter(Boolean);
    const prio = sends.map((s) => s.match(/\[Priority: (\w+)\]/)![1]);
    expect(prio).toEqual(['4', 'min', '4', 'min', 'min', '4', '2', '4']);
  });
});

describe('situation brief reads the repeats', () => {
  it('a min repeat counts as the high alarm it repeats, standing, with its age from the marker', () => {
    const rows = [msg(2, 'Source Library DOWN', 1, 'x\n— page-once (#1431): repeat, standing since 2026-11-28T01:30Z (5 d), was high; quiet')];
    const [g] = groupAlarms(rows, NOW, 24);
    expect(g).toMatchObject({ priority: 4, standing: true });
    expect(g.first).toBe(Date.parse('2026-11-28T01:30Z') / 1000);
    // negative control: an ordinary min message stays min and not standing
    const [plain] = groupAlarms([msg(2, 'Job done + landed: x', 1)], NOW, 24);
    expect(plain).toMatchObject({ priority: 1, standing: false });
  });
  it('the brief\'s Broke line says how long it has stood', () => {
    const s = { generated_at: new Date(NOW).toISOString(), boxes: [], pools: [], accounts: [], alarms: groupAlarms([msg(2, 'Laptop disk low', 1, '4%\n— page-once (#1431): repeat, standing since 2026-11-28T07:00Z (5 d), was high')], NOW, 24), decisions: [], stalls: [], line_sources: [], machines: null, ops: {} };
    const b = briefOf(s);
    expect(b.broke.map((x: any) => x.what)).toContain('standing alarm (5d): Laptop disk low');
  });
});
