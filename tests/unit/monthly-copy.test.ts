/**
 * infrastructure/mongo-selfhost/backup/monthly-copy.sh against a fake bucket (v3 #942).
 *
 * Why: the script runs unattended on the backup member once a month and is the
 * only thing that keeps a copy of the database older than a week. What must
 * hold: it copies the newest dump that has its manifest (never one still being
 * written), into the dump's own month, in the cold class; it never overwrites a
 * month that already holds a dump; and a stale newest dump, a missing source or
 * a copy that differs from its source ends in a page and an ok:false stamp,
 * which the monthly-copy-missing alarm reads, rather than a quiet success.
 *
 * `aws` is a shell stub whose bucket is a directory (ETag = md5 of the bytes,
 * storage class kept in a side directory); common.sh is replaced by a small
 * file that points S3/S3API at the stub and records page() calls.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync, readdirSync, statSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

const SCRIPT = path.resolve(__dirname, '../../infrastructure/mongo-selfhost/backup/monthly-copy.sh');

const AWS_STUB = `#!/bin/bash
# aws --endpoint-url X (s3|s3api) ...   bucket = $STUB_DIR/bucket/<bucket>/<key>; class = $STUB_DIR/class/<bucket>/<key>
shift 2; kind=$1; shift
echo "$kind $*" >> "$STUB_DIR/calls.log"
arg() { local want=$1; shift; while [ $# -gt 0 ]; do [ "$1" = "$want" ] && { echo "$2"; return; }; shift; done; }
case "$kind $1" in
  "s3 ls") p=\${@: -1}; p=\${p#s3://}; d="$STUB_DIR/bucket/$p"
    [ -d "$d" ] || exit 1
    for f in $(ls "$d"); do [ -f "$d/$f" ] && echo "2026-11-24 23:00:00 $(wc -c < "$d/$f" | tr -d ' ') $f"; done ;;
  "s3api head-object") k="$(arg --bucket "$@")/$(arg --key "$@")"; f="$STUB_DIR/bucket/$k"
    [ -f "$f" ] || exit 254
    case "$*" in *VersionId*) printf '%s\\t%s\\n' "$(date -u -r "$f" +%FT%T+00:00)" "\${STUB_NO_VERSION:-v1}"; exit 0 ;; esac
    printf '%s\\t"%s"\\t%s\\n' "$(wc -c < "$f" | tr -d ' ')" "$(md5sum < "$f" | cut -c1-32)" "$(cat "$STUB_DIR/class/$k" 2>/dev/null || echo None)" ;;
  "s3 cp") src=\${@: -2:1}; dst=\${@: -1}; k=\${dst#s3://}; f="$STUB_DIR/bucket/$k"
    mkdir -p "$(dirname "$f")" "$(dirname "$STUB_DIR/class/$k")"
    case "$src" in s3://*) cp "$STUB_DIR/bucket/\${src#s3://}" "$f" ;; *) cp "$src" "$f" ;; esac
    [ -n "\${STUB_CORRUPT:-}" ] && case "$k" in *.archive.gz) echo x >> "$f" ;; esac
    c=$(arg --storage-class "$@"); echo "\${STUB_CLASS_OVERRIDE:-\${c:-STANDARD}}" > "$STUB_DIR/class/$k" ;;
  # Object Lock: one "<mode> <date>" per key, strict like the provider's (a COMPLIANCE lock is never replaced)
  "s3api put-object-retention") [ -n "\${STUB_NO_LOCK:-}" ] && { echo "InvalidRequest: no Object Lock on this bucket" >&2; exit 254; }
    l="$STUB_DIR/lock/$(arg --key "$@")"; [ -f "$l" ] && exit 254
    [ -n "\${STUB_LOCK_LOST:-}" ] && exit 0
    r=$(arg --retention "$@"); r=\${r#Mode=}; mkdir -p "$(dirname "$l")"
    printf '%s\\t%s\\n' "\${r%%,*}" "\${r##*=}" > "$l" ;;
  "s3api get-object-retention") cat "$STUB_DIR/lock/$(arg --key "$@")" 2>/dev/null || exit 254 ;;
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

let dir: string;
const B = () => path.join(dir, 'bucket', 'bkt');
const put = (key: string, body: string) => {
  mkdirSync(path.dirname(path.join(B(), key)), { recursive: true });
  writeFileSync(path.join(B(), key), body);
};
// a dump as fallback-dump.sh leaves it: archive, count manifest, search definitions
const dump = (name: string, opts: { manifest?: boolean; defs?: boolean } = {}) => {
  put(`fallback/${name}.archive.gz`, `archive ${name}`);
  if (opts.manifest !== false) put(`manifests/fallback-${name}.json`, `{"backup":"fallback/${name}"}`);
  if (opts.defs !== false) put(`manifests/search-defs-${name}.json`, '[{"name":"books_search"}]');
};
// a name 'h' hours before now, in fallback-dump.sh's format (2026-11-24T223048Z)
const ago = (h: number) => new Date(Date.now() - h * 3600e3).toISOString().replace(/[:]/g, '').replace(/\.\d+Z$/, 'Z')
  .replace(/^(\d{4}-\d{2}-\d{2}T)(\d{6})Z$/, '$1$2Z');

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'monthly-copy-'));
  mkdirSync(B(), { recursive: true });
  writeFileSync(path.join(dir, 'aws'), AWS_STUB);
  chmodSync(path.join(dir, 'aws'), 0o755);
  writeFileSync(path.join(dir, 'lib.sh'), LIB_STUB);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(env: Record<string, string> = {}) {
  const r = spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: { ...process.env, STUB_DIR: dir, SL_BACKUP_LIB: path.join(dir, 'lib.sh'), WAIT_S: '0', ...env },
  });
  const read = (f: string) => (existsSync(path.join(dir, f)) ? readFileSync(path.join(dir, f), 'utf8') : '');
  const stampFile = path.join(dir, 'state', 'last-monthly.json');
  return {
    code: r.status, out: r.stdout + r.stderr, pages: read('pages.log'), calls: read('calls.log'),
    stamp: existsSync(stampFile) ? JSON.parse(readFileSync(stampFile, 'utf8')) : null,
    monthly: (m: string) => (existsSync(path.join(B(), 'monthly', m)) ? readdirSync(path.join(B(), 'monthly', m)).sort() : []),
    lock: (key: string) => read(path.join('lock', key)).trim().split('\t'),
    cls: (key: string) => readFileSync(path.join(dir, 'class', 'bkt', key), 'utf8').trim(),
  };
}

describe('monthly-copy.sh', () => {
  it('copies the newest complete dump, its manifest and search definitions into its month, cold', () => {
    const old = ago(30), cur = ago(2), writing = ago(0.1);
    dump(old); dump(cur); dump(writing, { manifest: false, defs: false }); // the newest is still being written
    const r = run();
    expect(r.out).not.toContain('FAILED');
    expect(r.code).toBe(0);
    const m = cur.slice(0, 7);
    expect(r.monthly(m)).toEqual([`${cur}.archive.gz`, 'copy.json', `fallback-${cur}.json`, `search-defs-${cur}.json`]);
    expect(r.cls(`monthly/${m}/${cur}.archive.gz`)).toBe('GLACIER');
    expect(r.cls(`monthly/${m}/copy.json`)).toBe('ONEZONE_IA');
    expect(r.stamp).toMatchObject({ ok: true, month: m, backup: cur, class: 'GLACIER' });
    expect(r.stamp.size).toBe(`archive ${cur}`.length);
    expect(r.pages).toBe('');
    // the sources stay where they are
    expect(existsSync(path.join(B(), 'fallback', `${cur}.archive.gz`))).toBe(true);
    expect(r.calls).not.toMatch(/^s3 rm /m);
  });

  it('never overwrites a month that already holds a dump: checks it and copies nothing', () => {
    const first = ago(3);
    dump(first);
    expect(run().code).toBe(0);
    const later = ago(1);
    dump(later);
    const r = run({ MONTH: first.slice(0, 7) });
    expect(r.code).toBe(0);
    expect(r.monthly(first.slice(0, 7))).toContain(`${first}.archive.gz`);
    expect(r.monthly(first.slice(0, 7))).not.toContain(`${later}.archive.gz`);
    expect(r.stamp).toMatchObject({ ok: true, backup: first });
    expect(r.stamp.note).toContain('0 copied');
  });

  it('a rerun after the month\'s source dump was pruned keeps the copy and does not page', () => {
    const first = ago(3);
    dump(first);
    expect(run().code).toBe(0);
    for (const k of [`fallback/${first}.archive.gz`, `manifests/fallback-${first}.json`, `manifests/search-defs-${first}.json`])
      rmSync(path.join(B(), k));
    const later = ago(1);
    dump(later);
    const r = run({ MONTH: first.slice(0, 7) });
    expect(r.out).not.toContain('FAILED');
    expect(r.code).toBe(0);
    expect(r.pages).toBe('');
    expect(r.stamp).toMatchObject({ ok: true, backup: first, size: `archive ${first}`.length });
  });

  it('a stale newest dump pages and stamps ok:false (last night\'s dump failed)', () => {
    dump(ago(50));
    const r = run();
    expect(r.code).toBe(1);
    expect(r.pages).toContain('monthly backup copy failed');
    expect(r.stamp).toMatchObject({ ok: false });
    expect(r.calls).not.toMatch(/^s3 cp /m);
  });

  it('a copy that differs from its source pages, by size and ETag', () => {
    dump(ago(2));
    const r = run({ STUB_CORRUPT: '1' });
    expect(r.code).toBe(1);
    expect(r.stamp.ok).toBe(false);
    expect(r.stamp.note).toMatch(/bytes, its source/);
    expect(r.pages).toContain('monthly backup copy failed');
  });

  it('a copy that landed in the wrong storage class pages', () => {
    dump(ago(2));
    const r = run({ STUB_CLASS_OVERRIDE: 'STANDARD' });
    expect(r.code).toBe(1);
    expect(r.stamp.note).toContain('not GLACIER');
  });

  it('a dump without search definitions is still copied, with the rest', () => {
    const cur = ago(2);
    dump(cur, { defs: false });
    const r = run();
    expect(r.code).toBe(0);
    expect(r.monthly(cur.slice(0, 7))).toEqual([`${cur}.archive.gz`, 'copy.json', `fallback-${cur}.json`]);
  });

  it('no dump with a manifest at all pages', () => {
    dump(ago(1), { manifest: false });
    const r = run();
    expect(r.code).toBe(1);
    expect(r.stamp.note).toContain('no fallback dump with a manifest');
  });

  // v3 #2246: the cold copies are locked so that no key can delete them
  it('locks the dump and its manifest, COMPLIANCE, 390 days from each copy, and nothing else', () => {
    const cur = ago(2);
    dump(cur);
    const r = run();
    expect(r.code).toBe(0);
    const m = `monthly/${cur.slice(0, 7)}`;
    for (const k of [`${m}/${cur}.archive.gz`, `${m}/fallback-${cur}.json`]) {
      const [mode, until] = r.lock(k);
      expect(mode).toBe('COMPLIANCE');
      const made = Math.floor(statSync(path.join(B(), k)).mtimeMs / 1000);
      expect(Date.parse(until) / 1000).toBe(made + 390 * 86400);
    }
    expect(r.calls.match(/^s3api put-object-retention /gm)).toHaveLength(2);
    expect(r.calls).not.toContain('put-object-lock-configuration');
  });

  it('a rerun checks the lock and does not set it again', () => {
    dump(ago(2));
    expect(run().code).toBe(0);
    const r = run();
    expect(r.code).toBe(0);
    expect(r.calls.match(/^s3api put-object-retention /gm)).toHaveLength(2); // both from the first run
  });

  it.each([
    ['the bucket refuses the lock', { STUB_NO_LOCK: '1' }, 'could NOT be locked'],
    ['the lock does not read back', { STUB_LOCK_LOST: '1' }, 'its lock reads'],
    ['the copy has no version id', { STUB_NO_VERSION: 'None' }, 'no version id'],
  ])('pages when %s; the copy itself stays', (_why, env, note) => {
    const cur = ago(2);
    dump(cur);
    const r = run(env as Record<string, string>);
    expect(r.code).toBe(1);
    expect(r.stamp.ok).toBe(false);
    expect(r.stamp.note).toContain(note);
    expect(r.pages).toContain('monthly backup copy failed');
    expect(r.monthly(cur.slice(0, 7))).toContain(`${cur}.archive.gz`);
  });

  it('a lock with another date than this script sets pages', () => {
    const cur = ago(2);
    dump(cur);
    const k = `monthly/${cur.slice(0, 7)}/${cur}.archive.gz`;
    mkdirSync(path.dirname(path.join(dir, 'lock', k)), { recursive: true });
    writeFileSync(path.join(dir, 'lock', k), 'COMPLIANCE\t2036-01-01T00:00:00+00:00\n');
    const r = run();
    expect(r.code).toBe(1);
    expect(r.stamp.note).toContain('2036-01-01');
  });
});
