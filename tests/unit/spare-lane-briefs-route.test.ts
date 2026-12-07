/**
 * Every brief the spare lane can send must pass claude-job.sh's own Route check (brief-route-check.sh).
 * v3#930's repair waves were refused at launch 35 times on 11-26/27 because FIX_BRIEF's Route line had no
 * measured k/n, so the decided repair never ran and the window fell back to flagging. A lane whose brief
 * fails its launcher's check is a lane that silently does the other thing.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const NAMES = ['BRIEF', 'PF_BRIEF', 'REFLECT_BRIEF', 'FIX_BRIEF', 'REPAIR_BRIEF', 'ROUTE_BRIEF', 'RECHECK_BRIEF'];

function brief(name: string): string {
  const code = `
import importlib.util
spec = importlib.util.spec_from_file_location("spare_lane", "scripts/workers/spare-lane.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
print(getattr(m, "${name}"), end="")
`;
  const r = spawnSync('python3', ['-c', code], { encoding: 'utf8' });
  expect(r.stderr).toBe('');
  return r.stdout;
}

describe('spare-lane briefs pass the launcher Route check', () => {
  for (const name of NAMES) {
    it(name, () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spare-brief-'));
      const f = path.join(dir, 'brief.md');
      fs.writeFileSync(f, brief(name));
      fs.writeFileSync(path.join(dir, 'landings.txt'), '');
      const r = spawnSync('bash', ['scripts/workers/brief-route-check.sh', f], {
        encoding: 'utf8',
        env: { ...process.env, JOB_LANDINGS: path.join(dir, 'landings.txt') },
      });
      expect(r.stdout).not.toMatch(/REFUSED/);
      expect(r.status).toBe(0);
    });
  }
});
