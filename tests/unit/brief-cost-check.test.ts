// brief-cost-check.sh (#1863): a job estimated at 25% or more of a login's week needs Derek's yes before it starts.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(__dirname, '../../scripts/workers/brief-cost-check.sh');
const check = (brief: string) => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cost-')), 'b.txt');
  fs.writeFileSync(f, brief);
  return spawnSync('bash', [SCRIPT, f], { encoding: 'utf8' });
};

describe('brief-cost-check.sh', () => {
  it('passes a small estimate', () => {
    const r = check('Lands: #1\nCost: 8% week\n\n# t\n');
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^ok: 8% week \(8% of a week\)/);
  });
  it('refuses a large estimate with no approval line', () => {
    const r = check('Lands: #1\nCost: 60% week — 6,400 calls × 0.0094%\n\n# t\n');
    expect(r.status).toBe(11);
    expect(r.stdout).toMatch(/REFUSED: the brief estimates 60%/);
  });
  it('lets a large estimate through with Cost-approved', () => {
    const r = check('Lands: #1\nCost: 60% week\nCost-approved: Derek, laptop 2026-12-05\n\n# t\n');
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^ok: 60% week/);
  });
  it('notes, never refuses, a brief with no Cost line or no percentage', () => {
    for (const b of ['Lands: #1\n\n# t\n', 'Lands: #1\nCost: small\n\n# t\n']) {
      const r = check(b);
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/^note:/);
    }
  });
  it('reads only the first 15 lines, as the other header checks do', () => {
    const r = check('Lands: #1\n' + '\n'.repeat(20) + 'Cost: 90% week\n');
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^note:/);
  });
});
