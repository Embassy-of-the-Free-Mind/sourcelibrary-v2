// job-where.sh and `claude-job.sh where`: each extra Claude login on a box is its own row (v3 #931).
// On 2026-11-24 gex45 held dereklomas@gmail.com at /root/.claude-dgmail with 0% of a fresh week, while
// job-where.sh, which saw one account per box, sent work to accounts at 78% and 92%. The meter had also read
// that login last at 07:00Z (67%, through its weekly reset) and job-where showed the old value as current.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WORKERS = path.resolve(__dirname, '../../scripts/workers');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jwl-'));

const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
type Acct = { email: string; week: number; minAgo?: number; resetH?: number };
const meter = (accts: Acct[]) => ({
  checked_at: iso(5),
  accounts: accts.map((a) => ({
    ok: true, email: a.email, checked_at: iso(a.minAgo ?? 5),
    limits: [{ key: 'weekly_all:all', percent: a.week, resets_at: inHours(a.resetH ?? 100) }],
  })),
});

// Runs job-where.sh with each box's `where` line given, and one meter file. Returns stdout.
const jobWhere = (where: Record<string, string>, accts: Acct[]) => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'latest.json'), JSON.stringify(meter(accts)));
  for (const [b, l] of Object.entries(where)) fs.writeFileSync(path.join(d, `${b}.where`), l + '\n');
  fs.writeFileSync(path.join(d, 'ask.sh'), `#!/bin/sh\ncat "${d}/$1.where"\n`, { mode: 0o755 });
  const boxes = Object.keys(where).map((b) => `${b}=root@${b}`).join(' ');
  const r = spawnSync('bash', [path.join(WORKERS, 'job-where.sh')], {
    encoding: 'utf8',
    env: { ...process.env, SL_JOB_BOXES: boxes, JOB_WHERE_ASK: path.join(d, 'ask.sh'), JOB_WHERE_LIMITS: path.join(d, 'latest.json') },
  });
  return r.stdout;
};
const box = (host: string, extra: Partial<Record<string, string>> = {}) => {
  const f: Record<string, string> = {
    host, cores: '20', load1: '4', load5: '4', mem_free_mb: '16000', job_disk_free_gb: '90', root_free_gb: '90',
    root_free_pct: '40', live_jobs: '1', weekly_pct: '20', account: `${host}@x.org`, ready: 'yes', pace: '-', ...extra,
  };
  return Object.entries(f).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${v}`).join(' ');
};
const rowOf = (out: string, label: string) => out.split('\n').find((l) => l.startsWith(label + ' ')) || '';

describe('job-where.sh: one row per login', () => {
  it('an extra login with more headroom wins, and the use: line carries JOB_CLAUDE_HOME and the Claude-home header', () => {
    const out = jobWhere(
      {
        main: box('hetzner', { account: 'milo@x.org' }),
        gex45: box('gex45', { account: 'derek@x.org', ready: 'no:weekly-92pct', logins: '/root/.claude-dgmail:dgmail@x.org:ok' }),
      },
      [{ email: 'milo@x.org', week: 78 }, { email: 'derek@x.org', week: 92 }, { email: 'dgmail@x.org', week: 0 }],
    );
    expect(rowOf(out, 'gex45')).toContain('skip: no:weekly-92pct');
    const row = rowOf(out, 'gex45+dgmail');
    expect(row).toContain('dgmail@x.org');
    expect(row).toMatch(/ ok$/);
    expect(out).toContain('use: gex45+dgmail (login /root/.claude-dgmail)');
    expect(out).toContain('ssh root@gex45 JOB_CLAUDE_HOME=/root/.claude-dgmail /root/bin/claude-job.sh start');
    expect(out).toContain("put 'Claude-home: /root/.claude-dgmail' in the brief's header lines, then /root/bin/box.sh gex45 start");
  });

  it('a box skipped for load is skipped for every login on it', () => {
    const out = jobWhere(
      {
        main: box('hetzner', { account: 'milo@x.org' }),
        gex45: box('gex45', { account: 'derek@x.org', load5: '41', ready: 'no:load-2.05-per-core,weekly-92pct', logins: '/root/.claude-dgmail:dgmail@x.org:ok' }),
      },
      [{ email: 'milo@x.org', week: 78 }, { email: 'derek@x.org', week: 92 }, { email: 'dgmail@x.org', week: 0 }],
    );
    expect(rowOf(out, 'gex45+dgmail')).toContain('skip: no:load-2.05-per-core');
    expect(rowOf(out, 'gex45+dgmail')).not.toContain('weekly');
    expect(out).toContain('use: main\n');
    expect(out).not.toContain('JOB_CLAUDE_HOME');
  });

  it('a login without the job permissions is shown and never picked', () => {
    const out = jobWhere(
      { gex45: box('gex45', { account: 'derek@x.org', logins: '/root/.claude-derek:other@x.org:noprofile' }) },
      [{ email: 'derek@x.org', week: 50 }, { email: 'other@x.org', week: 0 }],
    );
    expect(rowOf(out, 'gex45+derek')).toContain('skip: login lacks the job permissions');
    expect(out).toContain('use: gex45\n');
  });

  it('a reading older than 2 h shows as stale, not as its last value, and ranks after every fresh login', () => {
    const out = jobWhere(
      {
        main: box('hetzner', { account: 'milo@x.org' }),
        gex45: box('gex45', { account: 'derek@x.org', logins: '/root/.claude-dgmail:dgmail@x.org:ok' }),
      },
      [{ email: 'milo@x.org', week: 78 }, { email: 'derek@x.org', week: 85 }, { email: 'dgmail@x.org', week: 67, minAgo: 15 * 60 }],
    );
    const row = rowOf(out, 'gex45+dgmail');
    expect(row).toContain('stale 15h');
    expect(row).not.toContain('67%');
    expect(out).toContain('(stale:');
    expect(out).toMatch(/use: (main|gex45)\n/);
    // 2 h is the line: 119 min is a reading, 121 is not.
    const at = (m: number) => rowOf(jobWhere({ gex45: box('gex45', { account: 'd@x.org' }) }, [{ email: 'd@x.org', week: 40, minAgo: m }]), 'gex45');
    expect(at(119)).toContain('40%/');
    expect(at(121)).toContain('stale 2h');
  });

  it('a reading taken before its own weekly reset is stale whatever its stamp (the Mongo copy had no per-account stamp)', () => {
    // 2026-11-24 23:30Z: Mongo carried dgmail at 67% under the doc's 23:25 stamp; its week had reset at 11:00Z.
    const out = jobWhere(
      { gex45: box('gex45', { account: 'derek@x.org', logins: '/root/.claude-dgmail:dgmail@x.org:ok' }) },
      [{ email: 'derek@x.org', week: 50 }, { email: 'dgmail@x.org', week: 67, minAgo: 5, resetH: -12 }],
    );
    const row = rowOf(out, 'gex45+dgmail');
    expect(row).toContain('stale: pre-reset');
    expect(row).not.toContain('67%');
    expect(out).toContain('use: gex45\n');
  });

  it('a box whose wrapper predates logins= is read as before', () => {
    const out = jobWhere({ l7a: box('l7a', { account: 'team@x.org' }) }, [{ email: 'team@x.org', week: 6 }]);
    expect(rowOf(out, 'l7a')).toMatch(/ ok$/);
    expect(out).toContain('use: l7a\n');
  });
});

// claude-job.sh's side: `where` lists the logins, `start` takes one from a Claude-home header.
const lib = (body: string, env: Record<string, string>) =>
  spawnSync('bash', ['-c', `CLAUDE_JOB_LIB=1 source "${path.join(WORKERS, 'claude-job.sh')}" 2>/dev/null\n${body}`],
    { encoding: 'utf8', env: { ...process.env, ...env } }).stdout.trim();

describe('claude-job.sh: extra logins', () => {
  // Three login dirs: one logged in with the job permissions, one logged in without them, one logged out; and a
  // fourth on the box's own account. A stub `claude` answers `auth status` from a file in the dir.
  const setup = () => {
    const root = tmp(), bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\ncat "$CLAUDE_CONFIG_DIR/auth.json"\n', { mode: 0o755 });
    const ref = path.join(root, 'ref-settings.json');
    fs.writeFileSync(ref, JSON.stringify({ permissions: { allow: ['Bash', 'Read'] } }));
    const login = (name: string, email: string | null, perms: object | null) => {
      const d = path.join(root, `.claude-${name}`);
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, '.claude.json'), '{}');
      fs.writeFileSync(path.join(d, 'auth.json'), JSON.stringify(email ? { loggedIn: true, email } : { loggedIn: false }));
      if (perms) fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify(perms));
      return d;
    };
    const dg = login('dgmail', 'DerekLomas@gmail.com', { permissions: { allow: ['Bash', 'Read'] } });
    const de = login('derek', 'derek@x.org', { hooks: {} });
    login('limits', null, null);
    login('own', 'box@x.org', { permissions: { allow: ['Bash', 'Read'] } });
    const env = { PATH: `${bin}:${process.env.PATH}`, CLAUDE_LOGIN_DIRS: path.join(root, '.claude-*'), JOB_PROFILE_REF: ref };
    return { root, dg, de, env };
  };

  it('extra_logins prints dir:email:profile for each logged-in dir, leaving out the box account and logged-out dirs', () => {
    const { dg, de, env } = setup();
    const out = lib('extra_logins Box@x.org', env);
    expect(out.split(',').sort()).toEqual([`${de}:derek@x.org:noprofile`, `${dg}:dereklomas@gmail.com:ok`].sort());
  });

  it('a Claude-home header sets the login; JOB_CLAUDE_HOME wins; a dir that is not a login refuses', () => {
    const { root, dg, env } = setup();
    const brief = (h: string) => { const f = path.join(root, `b${Math.random()}.txt`); fs.writeFileSync(f, `Lands: #931\nPR: no\n${h}\n\nwork\n`); return f; };
    expect(lib(`brief_login_home "${brief(`Claude-home: ${dg}`)}"; echo "rc=$? home=\${JOB_CLAUDE_HOME:-}"`, env)).toContain(`rc=0 home=${dg}`);
    expect(lib(`export JOB_CLAUDE_HOME=/elsewhere; brief_login_home "${brief(`Claude-home: ${dg}`)}"; echo "rc=$? home=\${JOB_CLAUDE_HOME:-}"`, env)).toContain('rc=0 home=/elsewhere');
    expect(lib(`brief_login_home "${brief('Claude-home: /etc')}"; echo "rc=$?"`, env)).toMatch(/REFUSED[\s\S]*rc=1$/);
    expect(lib(`brief_login_home "${brief('')}"; echo "rc=$? home=\${JOB_CLAUDE_HOME:-}"`, env)).toBe('rc=0 home=');
  });
});
