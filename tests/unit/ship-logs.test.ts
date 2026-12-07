/**
 * infrastructure/mongo-selfhost/backup/ship-logs.sh against a fake bucket (v3 #833 item 4).
 *
 * Why: the script runs unattended on every database member, writes to the
 * backup bucket and removes objects there. What must hold: each rotated log is
 * sent once under a name that survives logrotate's renumbering, the live log
 * is never sent, retention touches only this member's own old logs, and every
 * way of having nothing to show (listing failed, upload failed, logrotate
 * stopped) ends in a page and no "ok" stamp rather than a quiet success.
 *
 * `aws` is a shell stub whose bucket is a directory; common.sh is replaced by
 * a small file that points S3/S3API at the stub and records page() calls.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync, readdirSync, utimesSync } from 'fs';
import { gzipSync, gunzipSync } from 'zlib';
import { tmpdir } from 'os';
import path from 'path';

const SCRIPT = path.resolve(__dirname, '../../infrastructure/mongo-selfhost/backup/ship-logs.sh');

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
  "s3 cp") src=\${@: -2:1}; dst=\${@: -1}; f="$STUB_DIR/bucket/\${dst#s3://}"
    case "$dst" in *"\${STUB_CP_FAIL:-no-such-name}"*) exit 1 ;; esac
    mkdir -p "$(dirname "$f")"; if [ "$src" = - ]; then cat > "$f"; else cp "$src" "$f"; fi ;;
  "s3 rm") dst=\${@: -1}; rm "$STUB_DIR/bucket/\${dst#s3://}" ;;
  *) exit 9 ;;
esac
`;

const LIB_STUB = `set -uo pipefail
STATE=$STUB_DIR/state; mkdir -p "$STATE"
S3_BUCKET=bkt; S3_ENDPOINT=http://stub
S3="$STUB_DIR/aws --endpoint-url $S3_ENDPOINT s3"
S3API="$STUB_DIR/aws --endpoint-url $S3_ENDPOINT s3api"
HOST=sl-db-9
log() { echo "$*"; }
page() { echo "$1|$2|$3" >> "$STUB_DIR/pages.log"; }
`;

const line = (iso: string, msg = 'x') => `{"t":{"$date":"${iso}.123+00:00"},"s":"I","c":"NETWORK","msg":"${msg}"}\n`;
const PREFIX = 'logs/sl-db-9/mongod';

let dir: string;
let logs: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'ship-logs-'));
  logs = path.join(dir, 'logs');
  mkdirSync(logs);
  mkdirSync(path.join(dir, 'bucket', 'bkt'), { recursive: true });
  writeFileSync(path.join(dir, 'aws'), AWS_STUB);
  chmodSync(path.join(dir, 'aws'), 0o755);
  writeFileSync(path.join(dir, 'lib.sh'), LIB_STUB);
  // a live log and two rotated ones, as logrotate leaves them (delaycompress: .1 plain, .2 gzipped)
  writeFileSync(path.join(logs, 'mongod.log'), line('2026-11-24T00:00:05', 'live'));
  writeFileSync(path.join(logs, 'mongod.log.1'), line('2026-11-23T00:00:04', 'yesterday').repeat(50));
  writeFileSync(path.join(logs, 'mongod.log.2.gz'), gzipSync(line('2026-11-22T00:00:06', 'day before').repeat(50)));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(args: string[] = [], env: Record<string, string> = {}) {
  const r = spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, STUB_DIR: dir, SL_BACKUP_LIB: path.join(dir, 'lib.sh'), SL_LOG_DIR: logs, ...env },
  });
  const read = (f: string) => (existsSync(path.join(dir, f)) ? readFileSync(path.join(dir, f), 'utf8') : '');
  const bucketDir = path.join(dir, 'bucket', 'bkt', PREFIX);
  return {
    code: r.status, out: r.stdout + r.stderr,
    pages: read('pages.log'), calls: read('calls.log'),
    keys: existsSync(bucketDir) ? readdirSync(bucketDir).sort() : [],
    stamp: existsSync(path.join(dir, 'state', 'last-logship.json')) ? JSON.parse(read('state/last-logship.json')) : null,
    object: (name: string) => gunzipSync(readFileSync(path.join(bucketDir, name))).toString(),
  };
}
const put = (name: string) => {
  mkdirSync(path.join(dir, 'bucket', 'bkt', PREFIX), { recursive: true });
  writeFileSync(path.join(dir, 'bucket', 'bkt', PREFIX, name), gzipSync('old'));
};

describe('ship-logs.sh', () => {
  it('sends each rotated log once, named by its first line, and never the live log', () => {
    const r = run();
    expect(r.out).not.toContain('FAILED');
    expect(r.code).toBe(0);
    expect(r.keys).toEqual(['2026-11-22T000006.log.gz', '2026-11-23T000004.log.gz']);
    // the plain file was compressed on the way; the gzipped one went as it was
    expect(r.object('2026-11-23T000004.log.gz')).toContain('yesterday');
    expect(r.object('2026-11-22T000006.log.gz')).toContain('day before');
    expect(r.stamp).toMatchObject({ ok: true, sent: 2, already: 0, removed: 0 });
    expect(r.stamp.bytes).toBeGreaterThan(0);
    expect(r.pages).toBe('');
  });

  it('sends nothing twice, also after logrotate compresses and renumbers a file', () => {
    run();
    // the next night: .1 becomes .2.gz, .2.gz becomes .3.gz, and a new .1 appears
    const y = readFileSync(path.join(logs, 'mongod.log.1'));
    const d = readFileSync(path.join(logs, 'mongod.log.2.gz'));
    writeFileSync(path.join(logs, 'mongod.log.3.gz'), d);
    writeFileSync(path.join(logs, 'mongod.log.2.gz'), gzipSync(y));
    writeFileSync(path.join(logs, 'mongod.log.1'), line('2026-11-24T00:00:05', 'today').repeat(10));
    const r = run();
    expect(r.code).toBe(0);
    expect(r.keys).toEqual(['2026-11-22T000006.log.gz', '2026-11-23T000004.log.gz', '2026-11-24T000005.log.gz']);
    expect(r.stamp).toMatchObject({ sent: 1, already: 2 });
    expect(r.calls.match(/^s3 cp /gm)?.length).toBe(3); // two the first night, one the second
  });

  it('removes only this member\'s own logs older than the keep window', () => {
    put('2026-01-05T000001.log.gz'); // long past 90 days
    put('2026-11-20T000001.log.gz'); // inside
    const other = path.join(dir, 'bucket', 'bkt', 'logs', 'sl-db-8', 'mongod');
    mkdirSync(other, { recursive: true });
    writeFileSync(path.join(other, '2026-01-05T000001.log.gz'), 'another member');
    const fallback = path.join(dir, 'bucket', 'bkt', 'fallback');
    mkdirSync(fallback);
    writeFileSync(path.join(fallback, '2026-01-05T000001Z.archive.gz'), 'a backup');
    const r = run();
    expect(r.code).toBe(0);
    expect(r.keys).not.toContain('2026-01-05T000001.log.gz');
    expect(r.keys).toContain('2026-11-20T000001.log.gz');
    expect(r.stamp).toMatchObject({ removed: 1 });
    expect(existsSync(path.join(other, '2026-01-05T000001.log.gz'))).toBe(true);
    expect(existsSync(path.join(fallback, '2026-01-05T000001Z.archive.gz'))).toBe(true);
    expect(r.calls.match(/^s3 rm /gm)?.length).toBe(1);
  });

  it('removes nothing outside its own prefix even when the listing returns more than was asked for', () => {
    const other = path.join(dir, 'bucket', 'bkt', 'logs', 'sl-db-8', 'mongod');
    mkdirSync(other, { recursive: true });
    writeFileSync(path.join(other, '2026-01-05T000001.log.gz'), 'another member');
    const fallback = path.join(dir, 'bucket', 'bkt', 'fallback');
    mkdirSync(fallback);
    writeFileSync(path.join(fallback, '2026-01-05T000001Z.archive.gz'), 'a backup');
    const r = run([], { STUB_LIST_EXTRA: 'logs/sl-db-8/mongod/2026-01-05T000001.log.gz\\tfallback/2026-01-05T000001Z.archive.gz' });
    expect(r.code).toBe(0);
    expect(r.calls).not.toMatch(/^s3 rm /m);
    expect(existsSync(path.join(other, '2026-01-05T000001.log.gz'))).toBe(true);
    expect(existsSync(path.join(fallback, '2026-01-05T000001Z.archive.gz'))).toBe(true);
    expect(r.stamp).toMatchObject({ removed: 0 });
  });

  it('--dry-run says what it would do and writes nothing', () => {
    put('2026-01-05T000001.log.gz');
    const r = run(['--dry-run']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('would send mongod.log.1');
    expect(r.out).toContain('would send mongod.log.2.gz');
    expect(r.out).toContain('would remove logs/sl-db-9/mongod/2026-01-05T000001.log.gz');
    expect(r.keys).toEqual(['2026-01-05T000001.log.gz']);
    expect(r.stamp).toBeNull();
    expect(r.calls).not.toMatch(/^s3 (cp|rm) /m);
    expect(r.pages).toBe('');
  });

  it('pages and leaves no stamp when the bucket cannot be listed', () => {
    const r = run([], { STUB_LIST_RC: '255' });
    expect(r.code).toBe(1);
    expect(r.pages).toContain('log copy failed');
    expect(r.pages).toContain('could not list');
    expect(r.stamp).toBeNull();
    expect(r.calls).not.toMatch(/^s3 cp /m);
  });

  it('pages and leaves no stamp when an upload fails, and the next run sends that file', () => {
    const r = run([], { STUB_CP_FAIL: '2026-11-23T000004' });
    expect(r.code).toBe(1);
    expect(r.pages).toContain('sending mongod.log.1 exited');
    expect(r.stamp).toBeNull();
    const again = run();
    expect(again.code).toBe(0);
    expect(again.keys).toEqual(['2026-11-22T000006.log.gz', '2026-11-23T000004.log.gz']);
  });

  it('pages when there is no rotated log at all: an empty night is not a good night', () => {
    rmSync(path.join(logs, 'mongod.log.1'));
    rmSync(path.join(logs, 'mongod.log.2.gz'));
    const r = run();
    expect(r.code).toBe(1);
    expect(r.pages).toContain('no rotated mongod log');
    expect(r.stamp).toBeNull();
  });

  it('pages when the newest rotated log is days old: logrotate has stopped', () => {
    run(); // everything is in the bucket already
    const old = new Date(Date.now() - 4 * 86400 * 1000);
    utimesSync(path.join(logs, 'mongod.log.1'), old, old);
    utimesSync(path.join(logs, 'mongod.log.2.gz'), old, old);
    rmSync(path.join(dir, 'state', 'last-logship.json'));
    const r = run();
    expect(r.code).toBe(1);
    expect(r.pages).toContain('logrotate has stopped');
    expect(r.stamp).toBeNull();
  });

  it('still sends a file whose first line is not a mongod log line, named by when it was rotated', () => {
    writeFileSync(path.join(logs, 'mongod.log.3.gz'), gzipSync('not json at all\n'));
    const r = run();
    expect(r.code).toBe(0);
    expect(r.keys.some((k) => /^rotated-\d{4}-\d{2}-\d{2}T\d{6}\.log\.gz$/.test(k))).toBe(true);
    expect(r.stamp).toMatchObject({ sent: 3 });
  });
});
