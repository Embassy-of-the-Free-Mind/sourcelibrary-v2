import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import { existsSync, readFileSync, writeFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
// @ts-expect-error: a plain .mjs script, no types
import { classifyPr, findMissing, addsEntry, ledgerPrs, entryPrs } from '../../scripts/audit/update-log-missing.mjs';

/**
 * The check that lists merged changes with no entry in the public update log (#593 part 2). The fixture is seven real
 * merged PRs of 20 November to 9 December 2026, copied from GitHub with their full file lists, never written by hand.
 */
type Pr = { number: number; title: string; mergedAt: string; files: string[] };
const prs: Pr[] = JSON.parse(readFileSync(join('tests', 'fixtures', 'update-log-missing-prs.json'), 'utf8'));
const pr = (n: number) => prs.find((p) => p.number === n)!;
const SCRIPT = join('scripts', 'audit', 'update-log-missing.mjs');

describe('classifyPr on real merged PRs', () => {
  it('a reader-facing change: the reader settings panel', () => {
    expect(classifyPr(pr(1294))).toMatchObject({ reader: true });
  });

  it('a reader-facing change that only touches the API a page reads through: downloads', () => {
    expect(classifyPr(pr(1035))).toMatchObject({ reader: true });
  });

  it('an internal change: an eval with its scripts and results', () => {
    expect(classifyPr(pr(615))).toEqual({ reader: false, why: 'internal title' });
  });

  it('negative control: an admin page and an internal API, in folders a reader path would otherwise match', () => {
    // src/app/** and src/app/api/** are reader paths in general; the admin and pledge-funnel folders are not.
    expect(pr(705).files.some((f) => f.startsWith('src/app/'))).toBe(true);
    expect(classifyPr(pr(705))).toEqual({ reader: false, why: 'no reader path' });
  });

  it('negative control: an ops title wins over a reader path (presence polling in src/components)', () => {
    expect(pr(1377).files.some((f) => f.startsWith('src/components/'))).toBe(true);
    expect(classifyPr(pr(1377))).toEqual({ reader: false, why: 'internal title' });
  });
});

describe('findMissing', () => {
  const none = { entries: new Map(), ledger: new Map() };

  it('lists a reader-facing PR with no entry, and only those', () => {
    const { missing } = findMissing(prs, none);
    expect(missing.map((r: { number: number }) => r.number)).toEqual([1035, 1294]); // 2054 and 2050 added their own entry files
  });

  it('an entry naming the PR, the ledger, or the PR adding its own entry each account for it', () => {
    expect(addsEntry(pr(2050).files)).toBe(true);
    const { missing, all } = findMissing(prs, {
      entries: new Map([[2054, '2026-12-09-the-household-book']]),
      ledger: new Map<number, object>([[1035, { entry: '2026-11-26-english-text' }], [1294, { skip: 'a setting few will use' }]]),
    });
    expect(missing).toEqual([]);
    const status = (n: number) => all.find((r: { number: number }) => r.number === n).status;
    expect(status(2054)).toBe('entry 2026-12-09-the-household-book');
    expect(status(1035)).toBe('in entry 2026-11-26-english-text');
    expect(status(1294)).toBe('reviewed: a setting few will use');
    expect(status(2050)).toBe('adds its own entry');
  });

  it('the committed ledger and entries load, and the ledger only points at entries that exist', () => {
    const entries = entryPrs();
    const ledger = ledgerPrs() as Map<number, { entry?: string; skip?: string }>;
    for (const [n, v] of ledger) {
      if (v.entry) expect(existsSync(join('src', 'content', 'updates', `${v.entry}.json`)), `PR ${n} -> ${v.entry}`).toBe(true);
      // A PR is entered once: in an entry's own pr field or in the ledger, never both.
      expect(entries.has(n), `PR ${n} is in both an entry and the ledger`).toBe(false);
    }
  });
});

describe('the command', () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

  it('says so loudly, and does not exit 0, when it cannot read the pull requests', () => {
    const r = run('--fixture', join(tmpdir(), 'no-such-update-log-fixture.json'));
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/COULD NOT READ GITHUB/);
    expect(r.stdout).toBe('');
  });

  it('exits 0 with nothing printed when every PR is internal', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ulm-'));
    writeFileSync(join(dir, 'prs.json'), JSON.stringify([pr(615), pr(705)]));
    const r = run('--fixture', join(dir, 'prs.json'), '--since', '2026-11-20');
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });

  it('exits 1 and prints number, date and title for a missing PR', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ulm-'));
    // A real PR's title and files under a number no entry or ledger line will ever carry.
    writeFileSync(join(dir, 'prs.json'), JSON.stringify([{ ...pr(1294), number: 999_999 }]));
    const r = run('--fixture', join(dir, 'prs.json'), '--since', '2026-11-20');
    expect(r.status).toBe(1);
    expect(r.stdout.trim()).toBe(`#999999  ${pr(1294).mergedAt.slice(0, 10)}  ${pr(1294).title}`);
  });
});
