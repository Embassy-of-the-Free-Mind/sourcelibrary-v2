// The branch-safety hook (.claude/hooks/branch-guard.sh) keeps every session's shared `main` checkout and `main` ref
// where they are. It fails open by design and discards its own python errors, so a slip in an edit turns it into a
// guard that allows everything and says nothing. This runs its controls (.claude/hooks/test-branch-guard.sh: what must
// block, what must pass, what must fail open) in CI, so the hook cannot change without them (#2185).
// PRIOR ART: tests/unit/agy-guard-tos-release.test.ts — same idea (run the real script), for agy-guard.sh.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CONTROLS = path.resolve(__dirname, '../../.claude/hooks/test-branch-guard.sh');
// The public mirror ships without .claude/, so there the suite is skipped. Where the hook exists, a machine without
// bash, python3 or git fails the test below; it is never skipped, so the suite cannot go green without running.
describe.skipIf(!fs.existsSync(CONTROLS))('branch-guard hook controls', () => {
  it('blocks every move of main, allows what moves nothing, fails open on bad input', () => {
    const run = spawnSync('bash', [CONTROLS], { encoding: 'utf8' });
    const failed = run.stdout.split('\n').filter((l) => l.startsWith('  FAIL  '));
    expect(failed, run.stdout.slice(-2000)).toEqual([]);
    expect(run.stdout).toMatch(/passed \d{2,}, failed 0/);
    expect(run.status).toBe(0);
  }, 180_000);
});
