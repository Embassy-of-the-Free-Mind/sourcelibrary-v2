/**
 * The BPH integrity monitor fingerprints every catalogue record with bph_row_hashes()
 * (.claude/docs/bph-catalogue-disaster-recovery.md). Each migration that adds a watched column
 * re-creates the WHOLE function, so a migration written from an old copy silently drops the
 * columns added since.
 *
 * That nearly happened (2026-11-25): add-bph-soft-delete-and-ubn-change.sql added four columns
 * without updating add-bph-integrity-monitor.sql, and the next migration copied its function from
 * that file. Run as written, it would have stopped the monitor seeing deletes and UBN changes.
 *
 * The rule this pins: add-bph-integrity-monitor.sql holds the newest definition, so it names every
 * column any migration's definition names. Copy from it and nothing is lost.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(process.cwd(), 'scripts/migration');
const CANONICAL = 'add-bph-integrity-monitor.sql';

/** The columns each `CREATE OR REPLACE FUNCTION public.bph_row_hashes` in a file hashes. */
function definitions(sql: string): string[][] {
  const out: string[][] = [];
  const start = /CREATE OR REPLACE FUNCTION public\.bph_row_hashes/g;
  for (let m = start.exec(sql); m; m = start.exec(sql)) {
    const rest = sql.slice(m.index);
    const open = /\$(function)?\$/.exec(rest);
    if (!open) continue;
    const bodyStart = open.index + open[0].length;
    const close = rest.indexOf(open[0], bodyStart);
    const body = rest.slice(bodyStart, close === -1 ? undefined : close);
    out.push([...body.matchAll(/\br\.([a-z_0-9]+)/g)].map((c) => c[1]));
  }
  return out;
}

const files = readdirSync(DIR).filter((f) => f.endsWith('.sql'));
const byFile = new Map(files.map((f) => [f, definitions(readFileSync(join(DIR, f), 'utf8'))] as const));

describe('bph_row_hashes: one newest definition', () => {
  it('finds the definitions it is meant to compare', () => {
    expect(byFile.get(CANONICAL)?.length).toBe(1);
    expect([...byFile.values()].filter((d) => d.length > 0).length).toBeGreaterThanOrEqual(3);
  });

  it(`${CANONICAL} names every column that any migration's definition names`, () => {
    const canonical = new Set(byFile.get(CANONICAL)![0]);
    const missing: string[] = [];
    for (const [file, defs] of byFile) {
      for (const cols of defs) {
        for (const c of cols) if (!canonical.has(c)) missing.push(`${c} (${file})`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('hashes no column twice', () => {
    const cols = byFile.get(CANONICAL)![0];
    expect(cols.filter((c, i) => cols.indexOf(c) !== i)).toEqual([]);
  });

  it('the digital-copy migration is the newest definition, not an older copy', () => {
    expect(byFile.get('add-bph-digital-copy-url.sql')![0]).toEqual(byFile.get(CANONICAL)![0]);
  });
});
