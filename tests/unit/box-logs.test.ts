/**
 * The nightly log copy of the Postgres and web boxes, against a fake bucket (v3 #1000):
 *   infrastructure/postgres-selfhost/logs/collect.py      cuts logs into one object per source and UTC day
 *   infrastructure/postgres-selfhost/logs/ship-logs.sh    on a Postgres box, and the relay verbs sl-web-4 runs
 *   infrastructure/web-box/ship-logs-from-main.sh         main carrying a web box's logs to the relay
 *   scripts/audit/web-box-errors.mjs                      the 5-minute 5xx / error-line check
 *
 * Why: these run unattended, write to a bucket and remove objects there, and the logs hold readers' addresses
 * and statements. What must hold: each day is sent once, today never (it is not finished), a missed night is
 * sent the next night, retention touches only this box's prefix and keeps access logs 30 days and the rest 90,
 * the relay accepts nothing outside the box's own prefix, every way of having nothing to show pages instead of
 * stamping "ok", and the error check fires on a seeded burst and stays quiet on a day like the measured one.
 *
 * PRIOR ART: tests/unit/ship-logs.test.ts (the Mongo shipper): the same `aws` stub, whose bucket is a directory.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync, readdirSync, appendFileSync, symlinkSync } from 'fs';
import { gzipSync, gunzipSync } from 'zlib';
import { tmpdir } from 'os';
import path from 'path';
import { judge, windowSum, pagesFor, selfTest, PROBE, logshipAgeH, unknownPage } from '../../scripts/audit/web-box-errors.mjs';

const ROOT = path.resolve(__dirname, '../..');
const COLLECT = path.join(ROOT, 'infrastructure/postgres-selfhost/logs/collect.py');
const SHIP = path.join(ROOT, 'infrastructure/postgres-selfhost/logs/ship-logs.sh');
const FROM_MAIN = path.join(ROOT, 'infrastructure/web-box/ship-logs-from-main.sh');

const AWS_STUB = `#!/bin/bash
# aws --endpoint-url X (s3|s3api) ...   the bucket is the directory $STUB_DIR/bucket/<bucket name>/<key>
shift 2; kind=$1; shift
echo "$kind $*" >> "$STUB_DIR/calls.log"
arg() { local want=$1; shift; while [ $# -gt 0 ]; do [ "$1" = "$want" ] && { echo "$2"; return; }; shift; done; }
case "$kind $1" in
  "s3api list-objects-v2") [ -n "\${STUB_LIST_RC:-}" ] && exit "$STUB_LIST_RC"
    b=$(arg --bucket "$@"); p=$(arg --prefix "$@")
    keys=$(cd "$STUB_DIR/bucket/$b" 2>/dev/null && find . -type f | sed 's|^[.]/||' | grep "^$p" | sort | paste -s -d '\\t' -)
    [ -n "\${STUB_LIST_EXTRA:-}" ] && keys="\${keys:+$keys\t}$STUB_LIST_EXTRA"
    printf '%b\\n' "\${keys:-None}" ;;
  "s3api head-object") f="$STUB_DIR/bucket/$(arg --bucket "$@")/$(arg --key "$@")"
    [ -f "$f" ] || exit 254; wc -c < "$f" | tr -d ' ' ;;
  "s3 cp") src=\${@: -2:1}; dst=\${@: -1}
    case "$dst" in *"\${STUB_CP_FAIL:-no-such-name}"*) exit 1 ;; esac
    if [ "$dst" = - ]; then cat "$STUB_DIR/bucket/\${src#s3://}"; exit; fi
    f="$STUB_DIR/bucket/\${dst#s3://}"; mkdir -p "$(dirname "$f")"; if [ "$src" = - ]; then cat > "$f"; else cp "$src" "$f"; fi ;;
  "s3 rm") dst=\${@: -1}; rm "$STUB_DIR/bucket/\${dst#s3://}" ;;
  *) exit 9 ;;
esac
`;
// journalctl --since '<day> 00:00:00' ...: one line on 2026-11-24 and 2026-11-23, nothing on other days
const JOURNAL_STUB = `#!/bin/bash
while [ $# -gt 0 ]; do [ "$1" = --since ] && d=$2; shift; done
case "$d" in "2026-11-24 "*|"2026-11-23 "*) echo "\${d% *}T10:00:00.000000+00:00 box caddy[1]: started" ;; esac
`;
const NTFY_STUB = `#!/bin/bash
printf '%s|' "$@" >> "$STUB_DIR/pages.log"; echo >> "$STUB_DIR/pages.log"
`;

const pgLine = (day: string, hh = '10', msg = 'LOG:  checkpoint complete') => `${day} ${hh}:00:00.123 UTC [100] ${msg}\n`;
const caddyLine = (iso: string, status = 200) => `${JSON.stringify({ level: 'info', ts: Date.parse(iso) / 1000, status })}\n`;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'box-logs-'));
  for (const d of ['bucket/bkt', 'logs', 'state', 'tmp']) mkdirSync(path.join(dir, d), { recursive: true });
  for (const [n, body] of [['aws', AWS_STUB], ['journalctl', JOURNAL_STUB], ['ntfy.sh', NTFY_STUB]] as const) {
    writeFileSync(path.join(dir, n), body);
    chmodSync(path.join(dir, n), 0o755);
  }
  writeFileSync(path.join(dir, 's3.env'), 'S3_BUCKET=bkt\nS3_ENDPOINT=http://stub\nS3_REGION=x\nS3_KEY=k\nS3_KEY_SECRET=s\n');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const read = (f: string) => (existsSync(path.join(dir, f)) ? readFileSync(path.join(dir, f), 'utf8') : '');
const bucketKeys = (prefix: string) => {
  const b = path.join(dir, 'bucket', 'bkt');
  const out: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(path.relative(b, p)); } };
  if (existsSync(b)) walk(b);
  return out.filter((k) => k.startsWith(prefix)).sort();
};
const object = (key: string) => gunzipSync(readFileSync(path.join(dir, 'bucket', 'bkt', key))).toString();
const put = (key: string, body = 'old') => { const f = path.join(dir, 'bucket', 'bkt', key); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, gzipSync(body)); };

function env(extra: Record<string, string> = {}) {
  return { ...process.env, STUB_DIR: dir, S3_ENV: path.join(dir, 's3.env'), AWS: path.join(dir, 'aws'), NTFY_LIB: path.join(dir, 'ntfy.sh'), SL_JOURNALCTL: path.join(dir, 'journalctl'), TMPDIR: path.join(dir, 'tmp'), ...extra };
}

describe('collect.py', () => {
  function collect(args: string[], input = '') {
    const out = path.join(dir, 'out');
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out);
    const r = spawnSync('python3', ['-I', COLLECT, '--host', 'sl-pg-9', '--today', '2026-11-25', '--lookback', '5', '--out-dir', out, '--have', '-', ...args], { input, encoding: 'utf8', env: env() });
    const keys: string[] = [];
    const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else keys.push(path.relative(out, p)); } };
    walk(out);
    return { code: r.status, err: r.stderr, keys: keys.filter((k) => k !== '_summary.json').sort(), summary: JSON.parse(readFileSync(path.join(out, '_summary.json'), 'utf8')), obj: (k: string) => gunzipSync(readFileSync(path.join(out, k))).toString() };
  }

  it('cuts a Postgres log by UTC day across rotated files, keeps a statement\'s next line with it, and never cuts today', () => {
    const logs = path.join(dir, 'logs');
    writeFileSync(path.join(logs, 'pg.log.1'), pgLine('2026-11-22') + pgLine('2026-11-23', '23', 'LOG:  duration: 2500 ms  statement: select 1') + '\tfrom books\n');
    writeFileSync(path.join(logs, 'pg.log'), pgLine('2026-11-24') + pgLine('2026-11-25'));
    // the rotated file is older
    spawnSync('touch', ['-d', '2026-11-24 00:00', path.join(logs, 'pg.log.1')]);
    const r = collect(['--source', `postgres=pg:${logs}/pg.log*`]);
    expect(r.code).toBe(0);
    expect(r.keys).toEqual(['logs/sl-pg-9/postgres/2026-11-22.log.gz', 'logs/sl-pg-9/postgres/2026-11-23.log.gz', 'logs/sl-pg-9/postgres/2026-11-24.log.gz']);
    expect(r.obj('logs/sl-pg-9/postgres/2026-11-23.log.gz')).toContain('\tfrom books\n');
    expect(r.obj('logs/sl-pg-9/postgres/2026-11-24.log.gz')).not.toContain('2026-11-25');
    expect(r.summary.sources.postgres).toMatchObject({ yesterday: 1, already: 0 });
  });

  it('skips a day already in the bucket', () => {
    writeFileSync(path.join(dir, 'logs', 'pg.log'), pgLine('2026-11-23') + pgLine('2026-11-24'));
    const r = collect(['--source', `postgres=pg:${dir}/logs/pg.log*`], 'logs/sl-pg-9/postgres/2026-11-23.log.gz\n');
    expect(r.keys).toEqual(['logs/sl-pg-9/postgres/2026-11-24.log.gz']);
    expect(r.summary.sources.postgres.already).toBe(1);
  });

  it('cuts a Caddy JSON log by the day of "ts", reading rolled gzip files too', () => {
    writeFileSync(path.join(dir, 'logs', 'sl-web-2026-11-23T10-00-00.000.log.gz'), gzipSync(caddyLine('2026-11-23T09:00:00Z')));
    writeFileSync(path.join(dir, 'logs', 'sl-web.log'), caddyLine('2026-11-23T23:59:59Z', 503) + caddyLine('2026-11-24T00:00:01Z') + caddyLine('2026-11-25T01:00:00Z'));
    spawnSync('touch', ['-d', '2026-11-23 12:00', path.join(dir, 'logs', 'sl-web-2026-11-23T10-00-00.000.log.gz')]);
    const r = collect(['--source', `access=caddy:${dir}/logs/sl-web*.log*`]);
    expect(r.keys).toEqual(['logs/sl-pg-9/access/2026-11-23.log.gz', 'logs/sl-pg-9/access/2026-11-24.log.gz']);
    expect(r.obj('logs/sl-pg-9/access/2026-11-23.log.gz').trim().split('\n')).toHaveLength(2);
  });

  it('sends a dateext file as it is, and the same key once logrotate has compressed it', () => {
    writeFileSync(path.join(dir, 'logs', 'next-3101.log-20261124'), 'plain night\n');
    writeFileSync(path.join(dir, 'logs', 'next-3101.log-20261123.gz'), gzipSync('older night\n'));
    writeFileSync(path.join(dir, 'logs', 'next-3101.log'), 'live, never sent\n');
    const r = collect(['--source', `next-3101=rotated:${dir}/logs/next-3101.log-*`]);
    expect(r.keys).toEqual(['logs/sl-pg-9/next-3101/2026-11-23.log.gz', 'logs/sl-pg-9/next-3101/2026-11-24.log.gz']);
    expect(r.obj('logs/sl-pg-9/next-3101/2026-11-24.log.gz')).toBe('plain night\n');
    // the next night: .gz, same key, already there
    rmSync(path.join(dir, 'logs', 'next-3101.log-20261124'));
    writeFileSync(path.join(dir, 'logs', 'next-3101.log-20261124.gz'), gzipSync('plain night\n'));
    const again = collect(['--source', `next-3101=rotated:${dir}/logs/next-3101.log-*`], r.keys.join('\n'));
    expect(again.keys).toEqual([]);
  });

  it('cuts the journal per day and makes no object for an empty day', () => {
    const r = collect(['--source', 'journal=journal:caddy,postgrest']);
    expect(r.keys).toEqual(['logs/sl-pg-9/journal/2026-11-23.log.gz', 'logs/sl-pg-9/journal/2026-11-24.log.gz']);
    expect(r.summary.sources.journal.yesterday).toBe(1);
    // already in the bucket: not cut again, but yesterday is still counted (a re-run must not read as silence)
    const again = collect(['--source', 'journal=journal:caddy,postgrest'], r.keys.join('\n'));
    expect(again.keys).toEqual([]);
    expect(again.summary.sources.journal.yesterday).toBe(1);
  });
});

describe('ship-logs.sh on a Postgres box', () => {
  function ship(args: string[] = [], extra: Record<string, string> = {}) {
    const r = spawnSync('bash', [SHIP, ...args], {
      encoding: 'utf8',
      env: env({ SL_LOG_HOST: 'sl-pg-9', SL_LOG_STATE: path.join(dir, 'state'), SL_TODAY: '2026-11-25', LOOKBACK: '5',
        SL_PG_LOGS: `${dir}/logs/pg.log*`, SL_FRONT_LOGS: `${dir}/logs/front.log*`, ...extra }),
    });
    const stampF = path.join(dir, 'state', 'last-logship.json');
    return { code: r.status, out: r.stdout + r.stderr, pages: read('pages.log'), calls: read('calls.log'), stamp: existsSync(stampF) ? JSON.parse(readFileSync(stampF, 'utf8')) : null };
  }
  beforeEach(() => {
    writeFileSync(path.join(dir, 'logs', 'pg.log'), pgLine('2026-11-23') + pgLine('2026-11-24') + pgLine('2026-11-25'));
    writeFileSync(path.join(dir, 'logs', 'front.log'), caddyLine('2026-11-24T08:00:00Z'));
  });

  it('sends each finished day once; a second run sends nothing', () => {
    const r = ship();
    expect(r.out).not.toContain('FAILED');
    expect(r.code).toBe(0);
    expect(bucketKeys('logs/sl-pg-9/')).toEqual([
      'logs/sl-pg-9/front-access/2026-11-24.log.gz',
      'logs/sl-pg-9/journal/2026-11-23.log.gz', 'logs/sl-pg-9/journal/2026-11-24.log.gz',
      'logs/sl-pg-9/postgres/2026-11-23.log.gz', 'logs/sl-pg-9/postgres/2026-11-24.log.gz',
    ]);
    expect(object('logs/sl-pg-9/postgres/2026-11-24.log.gz')).toBe(pgLine('2026-11-24'));
    expect(r.stamp).toMatchObject({ ok: true, sent: 5, already: 0, removed: 0 });
    expect(r.pages).toBe('');
    const again = ship();
    expect(again.code).toBe(0);
    expect(again.stamp).toMatchObject({ sent: 0, already: 5 });
    expect(again.calls.match(/^s3 cp /gm)?.length).toBe(5);
  });

  it('a missed night is sent the next night', () => {
    ship([], { SL_TODAY: '2026-11-24' }); // ran on the 24th: the 23rd went
    // the run on the 25th never happened; on the 26th both the 24th and the 25th go
    const r = ship([], { SL_TODAY: '2026-11-26' });
    expect(r.code).toBe(0);
    expect(bucketKeys('logs/sl-pg-9/postgres/')).toEqual(['logs/sl-pg-9/postgres/2026-11-23.log.gz', 'logs/sl-pg-9/postgres/2026-11-24.log.gz', 'logs/sl-pg-9/postgres/2026-11-25.log.gz']);
  });

  it('keeps access logs 30 days and the rest 90, and removes nothing outside its own prefix', () => {
    const d = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
    put(`logs/sl-pg-9/front-access/${d(40)}.log.gz`);
    put(`logs/sl-pg-9/postgres/${d(40)}.log.gz`);
    put(`logs/sl-pg-9/postgres/${d(100)}.log.gz`);
    put(`logs/sl-pg-8/postgres/${d(100)}.log.gz`);
    put(`sl/archive/${d(100)}.log.gz`);
    const r = ship([], { STUB_LIST_EXTRA: `logs/sl-pg-8/postgres/${d(100)}.log.gz\\tsl/archive/${d(100)}.log.gz` });
    expect(r.code).toBe(0);
    const keys = bucketKeys('');
    expect(keys).not.toContain(`logs/sl-pg-9/front-access/${d(40)}.log.gz`);
    expect(keys).toContain(`logs/sl-pg-9/postgres/${d(40)}.log.gz`);
    expect(keys).not.toContain(`logs/sl-pg-9/postgres/${d(100)}.log.gz`);
    expect(keys).toContain(`logs/sl-pg-8/postgres/${d(100)}.log.gz`);
    expect(keys).toContain(`sl/archive/${d(100)}.log.gz`);
    expect(r.stamp).toMatchObject({ removed: 2 });
  });

  it('--dry-run writes nothing', () => {
    const r = ship(['--dry-run']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('would send logs/sl-pg-9/postgres/2026-11-24.log.gz');
    expect(bucketKeys('logs/')).toEqual([]);
    expect(r.stamp).toBeNull();
  });

  it('pages and leaves no stamp when the bucket cannot be listed', () => {
    const r = ship([], { STUB_LIST_RC: '255' });
    expect(r.code).toBe(1);
    expect(r.pages).toContain('log copy failed');
    expect(r.pages).toContain('could not list');
    expect(r.stamp).toBeNull();
  });

  it('pages when an upload fails, and the next run sends that day', () => {
    const r = ship([], { STUB_CP_FAIL: 'postgres/2026-11-24' });
    expect(r.code).toBe(1);
    expect(r.pages).toContain('sending logs/sl-pg-9/postgres/2026-11-24.log.gz');
    expect(r.stamp).toBeNull();
    const again = ship();
    expect(again.code).toBe(0);
    expect(bucketKeys('logs/sl-pg-9/postgres/')).toContain('logs/sl-pg-9/postgres/2026-11-24.log.gz');
  });

  it('pages when nothing was written yesterday: an empty night is not a good night', () => {
    writeFileSync(path.join(dir, 'logs', 'pg.log'), pgLine('2026-11-20'));
    rmSync(path.join(dir, 'logs', 'front.log'));
    const r = ship([], { SL_TODAY: '2026-11-27' }); // the journal stub has lines on the 23rd and 24th only
    expect(r.code).toBe(1);
    expect(r.pages).toContain('no line for yesterday');
    expect(r.stamp).toBeNull();
  });
});

describe('the relay and ship-logs-from-main.sh (web boxes)', () => {
  const relayCmd = () => `env STUB_DIR=${dir} S3_ENV=${dir}/s3.env AWS=${dir}/aws TMPDIR=${dir}/tmp bash ${SHIP}`;
  function fromMain(args: string[], extra: Record<string, string> = {}) {
    const r = spawnSync('bash', [FROM_MAIN, ...args], {
      encoding: 'utf8',
      env: env({ SSH_BOX: 'bash -c', SSH_RELAY: 'bash -c', RELAY_SHIP: relayCmd(), SL_STATE_DIR: path.join(dir, 'state'), SL_WEB_LOG_ROOT: path.join(dir, 'box'), SL_TODAY: '2026-11-25', LOOKBACK: '5', LOGROTATE_CHECK: '0', HCLOUD_TOKEN: 'x', ...extra }),
    });
    const f = path.join(dir, 'state', 'web-logship-sl-web-9.json');
    return { code: r.status, out: r.stdout + r.stderr, pages: read('pages.log'), stamp: existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null };
  }
  beforeEach(() => {
    mkdirSync(path.join(dir, 'box/var/log/caddy'), { recursive: true });
    mkdirSync(path.join(dir, 'box/srv/sl-web/log'), { recursive: true });
    writeFileSync(path.join(dir, 'box/var/log/caddy/sl-web.log'), caddyLine('2026-11-24T08:00:00Z') + caddyLine('2026-11-25T08:00:00Z'));
    writeFileSync(path.join(dir, 'box/srv/sl-web/log/next-3101.log-20261125'), 'process lines\n');
    writeFileSync(path.join(dir, 'box/srv/sl-web/log/deploy.log-20261124.gz'), gzipSync('deploy lines\n'));
  });

  it('carries the box\'s logs to the bucket under its own prefix; a second run sends nothing; the object equals the file', () => {
    const r = fromMain(['sl-web-9']);
    expect(r.out).not.toMatch(/FAILED|exited/);
    expect(r.code).toBe(0);
    expect(bucketKeys('logs/sl-web-9/')).toEqual([
      'logs/sl-web-9/access/2026-11-24.log.gz', 'logs/sl-web-9/deploy/2026-11-24.log.gz',
      'logs/sl-web-9/journal/2026-11-23.log.gz', 'logs/sl-web-9/journal/2026-11-24.log.gz',
      'logs/sl-web-9/next-3101/2026-11-25.log.gz',
    ]);
    expect(object('logs/sl-web-9/next-3101/2026-11-25.log.gz')).toBe('process lines\n');
    expect(r.stamp).toMatchObject({ ok: true, sent: 5, already: 0 });
    const again = fromMain(['sl-web-9']);
    expect(again.code).toBe(0);
    expect(again.stamp).toMatchObject({ sent: 0, already: 5 });
    // the read-back verb
    const g = spawnSync('bash', ['-c', `${relayCmd()} --relay get sl-web-9 logs/sl-web-9/next-3101/2026-11-25.log.gz`], { encoding: 'utf8' });
    expect(g.stdout).toBe('process lines\n');
  });

  it('pages and leaves no stamp when the box side fails', () => {
    const r = fromMain(['sl-web-9'], { SSH_BOX: 'false' });
    expect(r.code).toBe(1);
    expect(r.pages).toContain('web-box log copy failed');
    expect(r.stamp).toBeNull();
  });

  it('the relay refuses a member outside the box\'s own prefix', () => {
    const t = path.join(dir, 'evil');
    mkdirSync(path.join(t, 'logs/sl-db-2/mongod'), { recursive: true });
    writeFileSync(path.join(t, 'logs/sl-db-2/mongod/2026-11-24.log.gz'), gzipSync('x'));
    writeFileSync(path.join(t, '_summary.json'), '{"sources":{}}');
    const tar = spawnSync('tar', ['-c', '-C', t, '.'], { env: env() });
    const r = spawnSync('bash', ['-c', `${relayCmd()} --relay put sl-web-9`], { input: tar.stdout, encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('refused');
    expect(bucketKeys('logs/')).toEqual([]);
  });

  it('the relay checks the member list before it unpacks: a link is refused, and so is a stream over the cap', () => {
    // a compromised reader box could send a link and then a file through it; nothing may be written before the check
    const t = path.join(dir, 'evil-link');
    mkdirSync(path.join(t, 'logs/sl-web-9'), { recursive: true });
    symlinkSync('/etc', path.join(t, 'logs/sl-web-9/access'));
    writeFileSync(path.join(t, '_summary.json'), '{"sources":{}}');
    const tar = spawnSync('tar', ['-c', '-C', t, '.'], { env: env() });
    const r = spawnSync('bash', ['-c', `${relayCmd()} --relay put sl-web-9`], { input: tar.stdout, encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('not a plain file');
    expect(bucketKeys('logs/')).toEqual([]);
    const big = spawnSync('bash', ['-c', `RELAY_MAX_BYTES=100 ${relayCmd()} --relay put sl-web-9`], { input: tar.stdout, encoding: 'utf8' });
    expect(big.status).toBe(1);
    expect(big.stderr).toContain('over 100 bytes');
  });
});

describe('web-box-errors.mjs', () => {
  it('fires on a burst, stays quiet on the measured day, and holds until well under the line', () => {
    expect(selfTest()).toBe(true);
    // the worst 15 minutes of 2026-11-25: 2 5xx, 484 requests
    expect(judge({ req: 484, s5xx: 2, errors: 0 })).toMatchObject({ s5xx: false, errors: false });
    expect(judge({ req: 100, s5xx: 10, errors: 0 }).s5xx).toBe(true);
    expect(judge({ req: 1000, s5xx: 10, errors: 0 }).s5xx).toBe(false); // 1%: a busy box, not a failing one
    expect(judge({ req: 0, s5xx: 0, errors: 10 }).errors).toBe(true);
    expect(judge({ req: 100, s5xx: 6, errors: 5 }, { s5xx: true, errors: true })).toMatchObject({ s5xx: true, errors: true });
    expect(judge({ req: 100, s5xx: 4, errors: 4 }, { s5xx: true, errors: true })).toMatchObject({ s5xx: false, errors: false });
  });

  it('a flood does not hide a storm: 150 failures in 4,500 requests fire, and do not clear while the count is high', () => {
    // 2026-11-25 20:57 UTC, #916: about 4,500 pages reached the two boxes in five minutes
    expect(judge({ req: 4500, s5xx: 4, errors: 0 }).s5xx).toBe(false); // what happened: a handful, quiet
    expect(judge({ req: 4500, s5xx: 150, errors: 0 }).s5xx).toBe(true); // 3.3%, under the share
    expect(judge({ req: 20000, s5xx: 300, errors: 0 }, { s5xx: true }).s5xx).toBe(true); // 1.5%: the share alone must not clear it
    expect(judge({ req: 20000, s5xx: 8, errors: 0 }, { s5xx: true }).s5xx).toBe(false); // under the line and under the share
    expect(judge({ req: 100, s5xx: 8, errors: 0 }, { s5xx: true }).s5xx).toBe(true); // 8%: still failing
  });

  it('a run that read nothing cannot clear an alarm; the next run that read lines can', () => {
    const nothing = { req: 0, s5xx: 0, errors: 0 };
    expect(judge(nothing, { s5xx: true, errors: true }, false)).toMatchObject({ s5xx: true, errors: true });
    expect(judge(nothing, { s5xx: true, errors: true }, true)).toMatchObject({ s5xx: false, errors: false });
    expect(judge({ req: 50, s5xx: 20, errors: 0 }, {}, false).s5xx).toBe(true); // it may still start one
  });

  it('pages once at the third unreadable run, once when readable again, and when a log is missing', () => {
    expect(unknownPage('sl-web-9', 1, 'timed out')).toBeNull();
    expect(unknownPage('sl-web-9', 2, 'timed out')).toBeNull();
    expect(unknownPage('sl-web-9', 3, 'timed out')?.title).toBe('sl-web-9: cannot read the logs');
    expect(unknownPage('sl-web-9', 4, 'timed out')).toBeNull();
    const quiet = { req: 100, s5xx: 0, errors: 0, seeded: false };
    expect(pagesFor('sl-web-9', { unknown: 2 }, judge(quiet), quiet, 1).pages).toEqual([]);
    const back = pagesFor('sl-web-9', { unknown: 5 }, judge(quiet), quiet, 1);
    expect(back.pages.map((p) => p.title)).toEqual(['sl-web-9: logs readable again']);
    expect('unknown' in back.state).toBe(false); // the count starts again
    const gone = pagesFor('sl-web-9', {}, { ...judge(quiet), missing: true, missingWhat: 'the access log' }, quiet, 1);
    expect(gone.pages.map((p) => p.title)).toEqual(['sl-web-9: a log this check reads is missing']);
    expect(pagesFor('sl-web-9', gone.state, { ...judge(quiet), missing: true }, quiet, 1).pages).toEqual([]);
    expect(pagesFor('sl-web-9', gone.state, judge(quiet), quiet, 1).pages.map((p) => p.title)).toEqual(['sl-web-9: logs found again']);
  });

  it('pages once when a condition starts, not again while it lasts, once when it clears', () => {
    const sum = { req: 100, s5xx: 20, errors: 0, seeded: true };
    const a = pagesFor('sl-web-9', {}, judge(sum), sum, 1);
    expect(a.pages.map((p) => p.title)).toEqual(['sl-web-9: 5xx answers']);
    expect(a.pages[0].body).toContain('TEST (seed file present');
    expect(pagesFor('sl-web-9', a.state, judge(sum, a.state), sum, 1).pages).toEqual([]);
    const quiet = { req: 100, s5xx: 0, errors: 0, seeded: false };
    expect(pagesFor('sl-web-9', a.state, judge(quiet, a.state), quiet, 1).pages.map((p) => p.title)).toEqual(['sl-web-9: 5xx answers cleared']);
    // the log copy: none until it has run once, then over 50 h
    expect(pagesFor('sl-web-9', {}, judge(quiet), quiet, null).pages).toEqual([]);
    expect(pagesFor('sl-web-9', {}, judge(quiet), quiet, 51).pages.map((p) => p.title)).toEqual(['sl-web-9: nightly log copy is old']);
  });

  it('sums only the runs inside 15 minutes', () => {
    const now = 10_000;
    expect(windowSum([{ at: now - 1000, req: 5, s5xx: 5, errors: 5 }, { at: now - 300, req: 2, s5xx: 1, errors: 0 }], now)).toMatchObject({ req: 2, s5xx: 1, errors: 0 });
  });

  it('reads an old or broken stamp as old', () => {
    writeFileSync(path.join(dir, 'state', 'web-logship-sl-web-9.json'), JSON.stringify({ at: new Date(Date.now() - 60 * 3600_000).toISOString() }));
    expect(logshipAgeH('sl-web-9', Date.now() / 1000, path.join(dir, 'state'))).toBeGreaterThan(59);
    writeFileSync(path.join(dir, 'state', 'web-logship-sl-web-9.json'), 'not json');
    expect(logshipAgeH('sl-web-9', Date.now() / 1000, path.join(dir, 'state'))).toBe(Infinity);
    expect(logshipAgeH('sl-web-8', Date.now() / 1000, path.join(dir, 'state'))).toBeNull();
  });

  it('the probe counts only new bytes: 5xx with a recent ts, error events, not stack lines; and starts at the end when fresh', () => {
    const caddy = path.join(dir, 'sl-web.log');
    const nextLog = path.join(dir, 'next-3101.log');
    const probe = PROBE.replace("'/var/log/caddy/sl-web.log'", `'${caddy}'`).replace("'/srv/sl-web/log/next-*.log'", `'${dir}/next-*.log'`)
      .replaceAll('/var/tmp/sl-errcheck-seed', `${dir}/seed`);
    const now = new Date().toISOString();
    writeFileSync(caddy, caddyLine(now, 200) + caddyLine(now, 503) + caddyLine('2026-01-01T00:00:00Z', 500));
    writeFileSync(nextLog, ' ⨯ Error: failed to pipe response\n    at tp (.next/x.js:1:1)\n[onRequestError] {"x":1}\n ✓ Ready in 300ms\n');
    const run = (st: object) => JSON.parse(spawnSync('python3', ['-', JSON.stringify(st)], { input: probe, encoding: 'utf8' }).stdout);
    const first = run({});
    expect(first).toMatchObject({ req: 2, s5xx: 1, errors: 2, seeded: false });
    expect(run(first.files)).toMatchObject({ req: 0, s5xx: 0, errors: 0 });
    appendFileSync(nextLog, 'Unhandled Rejection: boom\n');
    writeFileSync(path.join(dir, 'seed-caddy.jsonl'), caddyLine(now, 503).repeat(3));
    const second = run(first.files);
    expect(second).toMatchObject({ s5xx: 3, errors: 1, seeded: true });
    expect(run({ __fresh__: true })).toMatchObject({ req: 0, s5xx: 0, errors: 0 });
  });
});
