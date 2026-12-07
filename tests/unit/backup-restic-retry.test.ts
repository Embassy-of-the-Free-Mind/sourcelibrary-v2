// The weekly restic backups survive a storage error partway through, clear the lock a crash leaves, and page when
// retention does not run (v3 #519). Runs the real scripts from a temp tree with stub restic, dump and ntfy.
// PRIOR ART: tests/unit/agy-guard-token-keep.test.ts — same shape (real script, stub CLI).
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WORKERS = path.resolve(__dirname, '../../scripts/workers');
const TABLES = JSON.stringify(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`public.t${i}`, 1])));

const RESTIC = `#!/bin/bash
echo "$1" >> "$STUB/calls"
case "$1" in
  backup)
    cat > /dev/null
    n=$(grep -c '^backup$' "$STUB/calls")
    if [ "$n" -le "\${RESTIC_FAIL_BACKUPS:-0}" ]; then echo "Fatal: unable to save snapshot" >&2; exit 1; fi
    echo '{"message_type":"summary","snapshot_id":"abc123"}' ;;
  forget) exit "\${RESTIC_FORGET_EXIT:-0}" ;;
esac
exit 0
`;

const scripts = [
  { name: 'backup-supabase.sh', dumper: 'pg_dump' },
  { name: 'backup-mongo-rest.sh', dumper: 'mongodump' },
];

const setup = (name: string) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-retry-'));
  const stub = path.join(root, 'stub');
  const workers = path.join(root, 'scripts/workers');
  fs.mkdirSync(stub, { recursive: true });
  fs.mkdirSync(path.join(workers, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts/lib'), { recursive: true });
  fs.copyFileSync(path.join(WORKERS, name), path.join(workers, name));
  const bin = (f: string, body: string) => fs.writeFileSync(path.join(stub, f), body, { mode: 0o755 });
  bin('restic', RESTIC);
  bin('pg_dump', '#!/bin/bash\necho "-- dump"\nexit "${DUMP_EXIT:-0}"\n');
  bin('mongodump', '#!/bin/bash\necho dump\nexit "${DUMP_EXIT:-0}"\n');
  bin('psql', `#!/bin/bash\necho '${TABLES}'\n`);
  fs.writeFileSync(path.join(root, 'scripts/lib/ntfy.sh'), 'echo "$*" >> "$STUB/pages"\n');
  fs.writeFileSync(path.join(workers, 'lib/pg-env-from-url.mjs'), "if (process.argv[2] === 'redact') process.stdin.pipe(process.stdout);\n");
  fs.writeFileSync(path.join(workers, 'lib/verify-dump-stream.mjs'), "process.stdin.resume(); process.stdin.on('end', () => console.log(JSON.stringify({ ok: true, problems: [] })));\n");
  fs.writeFileSync(path.join(workers, 'lib/mongo-collection-counts.mjs'), `console.log(${JSON.stringify(TABLES)});\n`);
  const covered = 'books deleted_books pages page_revisions chapter_texts entities first_translation_attempts gallery_images';
  fs.writeFileSync(path.join(workers, 'backup-books.sh'), `# ${covered}\n`);
  fs.writeFileSync(path.join(workers, 'backup-corpus-text.sh'), `# ${covered}\n`);
  fs.writeFileSync(path.join(root, '.env.production.local'), 'SUPABASE_DB_URL=postgres://stub\nMONGODB_URI=mongodb://stub\n');
  fs.writeFileSync(path.join(root, 'restic.env'), 'RESTIC_REPOSITORY=stub\n');
  const run = (env: NodeJS.ProcessEnv = {}) => spawnSync('bash', [path.join(workers, name)], { encoding: 'utf8', env: {
    PATH: `${stub}:${process.env.PATH}`, STUB: stub, REPO_DIR: root, LOG: path.join(root, 'backup.log'), TMPDIR: root,
    PG_DUMP: path.join(stub, 'pg_dump'), RESTIC_ENV_FILE: path.join(root, 'restic.env'),
    REHEARSAL_DIR: path.join(root, 'rehearsals'), BACKUP_RETRY_WAIT_S: '0', ...env } });
  const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
  return { run, calls: () => read(path.join(stub, 'calls')).trim().split('\n'), pages: () => read(path.join(stub, 'pages')), log: () => read(path.join(root, 'backup.log')) };
};

describe.each(scripts)('$name', ({ name }) => {
  it('retries after a storage error, clearing the crashed attempt\'s lock, and pages nothing', () => {
    const { run, calls, pages, log } = setup(name);
    expect(run({ RESTIC_FAIL_BACKUPS: '1' }).status).toBe(0);
    const c = calls();
    expect(c.filter((x) => x === 'backup')).toHaveLength(2);
    expect(c.indexOf('unlock')).toBeGreaterThan(c.indexOf('backup'));
    expect(c.indexOf('unlock')).toBeLessThan(c.lastIndexOf('backup'));
    expect(pages()).toBe('');
    expect(log()).toMatch(/backup OK/);
  });

  it('fails loudly once the attempts run out', () => {
    const { run, calls, pages, log } = setup(name);
    expect(run({ RESTIC_FAIL_BACKUPS: '9' }).status).toBe(1);
    expect(calls().filter((x) => x === 'backup')).toHaveLength(3);
    expect(pages()).toMatch(/backup FAILED/);
    expect(log()).toMatch(/attempt 3 of 3/);
  });

  it('does not retry a dump that failed by itself', () => {
    const { run, calls, pages } = setup(name);
    expect(run({ DUMP_EXIT: '2' }).status).toBe(1);
    expect(calls().filter((x) => x === 'backup')).toHaveLength(1);
    expect(pages()).toMatch(/backup FAILED/);
  });

  it('clears stale locks before pruning', () => {
    const { run, calls } = setup(name);
    expect(run().status).toBe(0);
    const c = calls();
    expect(c.lastIndexOf('unlock')).toBeLessThan(c.indexOf('forget'));
    expect(c.lastIndexOf('unlock')).toBeGreaterThan(c.indexOf('dump'));
  });

  it('pages, without calling the backup failed, when retention does not run', () => {
    const { run, pages, log } = setup(name);
    expect(run({ RESTIC_FORGET_EXIT: '1' }).status).toBe(0);
    expect(pages()).toMatch(/retention did not run/);
    expect(pages()).not.toMatch(/backup FAILED/);
    expect(log()).toMatch(/backup OK/);
  });
});
