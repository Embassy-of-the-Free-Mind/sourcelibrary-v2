import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// #1447: each cron in vercel.json has a box line (staged or live) that runs its route in-process with
// scripts/workers/run-cron-route.mjs, or a recorded reason it gets none. Without this, removing the
// vercel.json entries later could silently drop a cron, which is the failure the issue is about.
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

// Crons that get no box line, and why. Evidence on #1447.
const RETIRED: Record<string, string> = {
  warm: 'warms Vercel functions and ISR via VERCEL_URL; writes nothing, nothing reads it; browse A-Z is prewarm-browse.mjs on main',
};

const SNAPSHOTS: Record<string, string> = {
  main: 'scripts/workers/crontab.production',
  gex45: 'infrastructure/gex45-crontab',
};

type Line = { box: string; name: string; text: string };
const lines: Line[] = Object.entries(SNAPSHOTS).flatMap(([box, file]) =>
  read(file)
    .split('\n')
    .map((l) => l.replace(/^#STAGED\(#\d+\) /, ''))
    .filter((l) => !l.startsWith('#'))
    .flatMap((text) => {
      const m = text.match(/run-cron-route\.mjs ([a-z0-9-]+)/);
      return m ? [{ box, name: m[1], text }] : [];
    }),
);

const vercelCrons: string[] = (JSON.parse(read('vercel.json')).crons ?? []).map((c: { path: string }) =>
  c.path.replace(/^\/api\/cron\//, ''),
);

describe('Vercel crons on the boxes (#1447)', () => {
  it('every vercel.json cron has a box line or a reason it has none', () => {
    for (const name of vercelCrons) {
      const covered = lines.some((l) => l.name === name) || name in RETIRED;
      expect(covered, `/api/cron/${name}: add a run-cron-route.mjs line to a box snapshot, or a RETIRED reason`).toBe(true);
    }
  });

  it('each line names a real route and is bounded: flock, timeout, a log under /var/log/sourcelibrary/', () => {
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) {
      expect(existsSync(join(root, 'src/app/api/cron', l.name, 'route.ts')), l.name).toBe(true);
      expect(l.text, l.name).toMatch(/flock -n \/tmp\/\S+\.lock/);
      expect(l.text, l.name).toMatch(/timeout \d+[sm] node --import tsx scripts\/workers\/run-cron-route\.mjs/);
      expect(l.text, l.name).toMatch(/>> \/var\/log\/sourcelibrary\/\S+\.log 2>&1$/);
      expect(l.name in RETIRED, `${l.name} is both retired and scheduled`).toBe(false);
    }
  });

  it('no cron runs on two boxes', () => {
    const boxes = new Map<string, Set<string>>();
    for (const l of lines) boxes.set(l.name, (boxes.get(l.name) ?? new Set()).add(l.box));
    for (const [name, set] of boxes) expect(set.size, `${name} on ${[...set].join(' and ')}`).toBe(1);
  });

  it("scheduler-liveness, the watchdog for main's cron, never runs on main (v2#4528)", () => {
    expect(lines.some((l) => l.name === 'scheduler-liveness' && l.box === 'main')).toBe(false);
  });
});
