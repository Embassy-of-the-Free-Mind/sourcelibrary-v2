/**
 * The weekly watcher of the backup buckets' old versions (v3 #833):
 *   infrastructure/mongo-selfhost/alarms/watch-bucket-versions.sh
 *
 * Why: versioning keeps a deleted backup for 7 days, and a provider-run rule expires the old copies. If
 * either silently stops (versioning switched off, the rule lost, the expiry not running) nothing else
 * notices: the first means a deleted backup is gone at once, the second a bill that grows every day.
 * What must hold: a healthy reading pages nobody; each of the four bad readings pages; an unreadable
 * bucket is a finding, never a silent pass.
 *
 * PRIOR ART: tests/unit/web-box-rollback.test.ts: the same shape (a shell script with its ssh hop replaced).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

const SCRIPT = path.resolve(__dirname, '../../infrastructure/mongo-selfhost/alarms/watch-bucket-versions.sh');
let dir: string;

/** Run the watcher with each box's reading given as the line its ssh hop would print ('' = unreadable). */
function run(readings: Record<string, string>, extra: Record<string, string> = {}) {
  const hop = path.join(dir, 'hop');
  writeFileSync(hop, `#!/bin/bash\ncase "$1" in\n${Object.entries(readings).map(([b, l]) => `${b}) ${l ? `echo "${l}"` : 'exit 1'} ;;`).join('\n')}\nesac\n`);
  chmodSync(hop, 0o755);
  const ntfy = path.join(dir, 'ntfy.sh');
  writeFileSync(ntfy, `#!/bin/bash\necho "$*" >> "${path.join(dir, 'pages')}"\n`);
  const r = spawnSync('bash', [SCRIPT], { encoding: 'utf8', env: { ...process.env, SSH_BOX: hop, NTFY_LIB: ntfy, HCLOUD_TOKEN: 'unused', ...extra } });
  const pages = existsSync(path.join(dir, 'pages')) ? readFileSync(path.join(dir, 'pages'), 'utf8').trim().split('\n') : [];
  return { out: r.stdout, status: r.status, pages };
}
const OK = { 'sl-db-1': 'Enabled 7 610 4200 640', 'sl-pg-1': 'Enabled 7 380 91000 570' };

beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'bucket-versions-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('watch-bucket-versions.sh', () => {
  it('a healthy reading logs one line per bucket and pages nobody', () => {
    const r = run(OK);
    expect(r.status).toBe(0);
    expect(r.pages).toEqual([]);
    expect(r.out).toMatch(/sl-db-1 versioning=Enabled expire_days=7 old_gb=610 old_versions=4200 current_gb=640 limit_gb=1000\n/);
    expect(r.out).toMatch(/sl-pg-1 .*old_gb=380 .*limit_gb=700\n/);
  });
  it('pages when versioning is off', () => {
    const r = run({ ...OK, 'sl-pg-1': 'Suspended 7 380 91000 570' });
    expect(r.pages).toHaveLength(1);
    expect(r.pages[0]).toMatch(/Priority: 4.*sl-pg-1: versioning on its backup bucket is 'Suspended'/);
    expect(r.pages[0]).not.toMatch(/sl-db-1:/);
  });
  it('pages when no rule expires old versions', () => {
    const r = run({ ...OK, 'sl-db-1': 'Enabled None 610 4200 640' });
    expect(r.pages[0]).toMatch(/sl-db-1: no rule expires old versions/);
  });
  it('pages when the old versions weigh more than the limit, each bucket against its own', () => {
    const r = run({ 'sl-db-1': 'Enabled 7 900 4200 640', 'sl-pg-1': 'Enabled 7 900 91000 570' });
    expect(r.pages).toHaveLength(1);
    expect(r.pages[0]).toMatch(/sl-pg-1: 900 GB of old versions/);
    expect(r.pages[0]).not.toMatch(/sl-db-1:/);
    expect(r.out).toMatch(/sl-pg-1 .* PAGED\n/);
  });
  it('a bucket that cannot be read is a finding, not a pass', () => {
    const r = run({ ...OK, 'sl-db-1': '' });
    expect(r.pages[0]).toMatch(/sl-db-1: its backup bucket could not be read/);
    expect(r.out).toMatch(/sl-db-1 versioning=\? /);
  });
  it('TEST=1 sends one low-priority page marked as a test', () => {
    const r = run(OK, { TEST: '1' });
    expect(r.pages).toHaveLength(1);
    expect(r.pages[0]).toMatch(/Priority: 2.*TEST \(on purpose\)/);
  });
});
