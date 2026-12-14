/**
 * The pure rules behind the R2 → Hetzner Storage Box copy (#1614): which folders
 * go (the e2 ledger's done units, in group order), where a key lands on the box,
 * how the box's md5sum/stat output is read, and that a folder with any failed
 * object can never be written to the ledger as `done`. The script itself is
 * checked only for what it must never contain.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { parseUnitLedger, unitAlreadyCopied } from '../../scripts/lib/e2-copy-plan.mjs';
import {
  BOX_NAME,
  boxCheckTargets,
  boxPathFor,
  checkUnit,
  dirsOf,
  doneByUnit,
  foreignBuckets,
  heldBytes,
  isBoxName,
  skipReason,
  unitsFromFile,
  isPlainMd5Etag,
  parseHashOutput,
  parseStatOutput,
  unitLedgerEntry,
  unitsFromE2Ledger,
} from '../../scripts/lib/storage-box-copy-plan.mjs';

const e2line = (o: Record<string, unknown>) => JSON.stringify({ ts: '2026-11-21T00:00:00Z', bucket: 'sourcelibrary-cold-images', ...o });

describe('which folders, in which order', () => {
  const text = [
    e2line({ group: 'hidden', unit: 'archived/h1/', status: 'done', fingerprint: 'fh1', objects: 2, bytes: 20 }),
    e2line({ group: 'visible-masters', unit: 'archived/v1/', status: 'done', fingerprint: 'fv1', objects: 3, bytes: 30 }),
    e2line({ group: 'bph', unit: 'archive/b2/', status: 'done', fingerprint: 'fb2', objects: 1, bytes: 10 }),
    e2line({ group: 'visible-masters', unit: 'archived/v2/', status: 'failed', fingerprint: 'fv2' }),
    e2line({ group: 'bph', unit: 'archive/b1/', status: 'failed', fingerprint: 'x' }),
    e2line({ group: 'bph', unit: 'archive/b1/', status: 'done', fingerprint: 'fb1', objects: 4, bytes: 40 }),
    e2line({ group: 'visible-masters', unit: 'archived/v3/', status: 'done', fingerprint: 'fv3' }),
    e2line({ group: 'visible-masters', unit: 'archived/v3/', status: 'failed', fingerprint: 'fv3b' }),
    '{"torn',
  ].join('\n');

  it('takes only units whose LAST e2 line is done, bph → visible-masters → hidden, ledger order inside a group', () => {
    expect(unitsFromE2Ledger(text).map((u) => u.unit)).toEqual(['archive/b2/', 'archive/b1/', 'archived/v1/', 'archived/h1/']);
  });

  it('carries the fingerprint e2 verified, and filters by group', () => {
    const [b1] = unitsFromE2Ledger(text, { groups: ['bph'] }).filter((u) => u.unit === 'archive/b1/');
    expect(b1).toEqual({ group: 'bph', unit: 'archive/b1/', fingerprint: 'fb1', objects: 4, bytes: 40 });
    expect(unitsFromE2Ledger(text, { groups: ['hidden'] }).map((u) => u.unit)).toEqual(['archived/h1/']);
  });
});

describe('box paths', () => {
  it('puts R2 key K at r2/K', () => {
    expect(boxPathFor('archived/abc/7.jpg')).toBe('r2/archived/abc/7.jpg');
  });
  it('refuses keys that could escape r2/', () => {
    for (const k of ['', '/etc/passwd', 'archived/../../x', 'archived/./x', 'a\\b', 'a\nb']) expect(() => boxPathFor(k)).toThrow();
  });
  it('allows another root only under r2/_control', () => {
    expect(boxPathFor('archive/x/1.jp2', 'r2/_control/neg')).toBe('r2/_control/neg/archive/x/1.jp2');
    expect(() => boxPathFor('archive/x/1.jp2', 'backups')).toThrow();
    expect(() => boxPathFor('archive/x/1.jp2', 'r2/_controlled')).toThrow();
  });
  it('groups keys by directory', () => {
    expect(dirsOf(['a/b/1.jpg', 'a/b/2.jpg', 'a/b/c/3.jpg'])).toEqual(['a/b/', 'a/b/c/']);
  });
});

describe('reading the box', () => {
  it('parses md5sum and sha256sum lines, and drops escaped names', () => {
    const m = parseHashOutput([
      '15e0a23bf2a595a93d532246ba32adf7  r2/archive/x/0001.jp2',
      'f539782b2dccbe1f28532a4d22eac496819d8b64fd7b530f41aa3f182f1eaa35 *r2/archive/x/0002.jp2',
      '\\15e0a23bf2a595a93d532246ba32adf7  r2/archive/x/we\\nird.jp2',
      'md5sum: r2/archive/x/sub: Is a directory',
    ].join('\n'));
    expect([...m.keys()]).toEqual(['r2/archive/x/0001.jp2', 'r2/archive/x/0002.jp2']);
  });
  it('parses stat %s|%n lines, keeping names with spaces', () => {
    expect(parseStatOutput('584456|r2/a/b 1.jp2\n/usr/bin/stat: cannot statx …\n12|r2/a/c.jpg')).toEqual(new Map([['r2/a/b 1.jp2', 584456], ['r2/a/c.jpg', 12]]));
  });
  it('checks a small folder with one glob', () => {
    expect(boxCheckTargets('r2/archived/b/', ['1.jpg', '2.jpg'])).toEqual([['r2/archived/b/*']]);
  });
  it('never globs a folder the box shell refuses (Argument list too long at 14,374 files, #1613)', () => {
    const names = Array.from({ length: 14374 }, (_, i) => `${i + 1}.jpg`);
    const t = boxCheckTargets('r2/archived/b/', names);
    expect(t.length).toBe(29);
    expect(t.every((a) => a.length <= 500 && a.every((p) => !p.includes('*')))).toBe(true);
    expect(t.flat().length).toBe(14374);
    expect(t[0][0]).toBe("'r2/archived/b/1.jpg'");
  });
  it('quotes unsafe names and leaves out one it cannot quote (it then fails as missing)', () => {
    expect(boxCheckTargets('r2/archived/b/', ['a b.jpg', "it's.jpg"])).toEqual([["'r2/archived/b/a b.jpg'"]]);
  });
  it('knows a plain MD5 ETag from a multipart one', () => {
    expect(isPlainMd5Etag('"15e0a23bf2a595a93d532246ba32adf7"')).toBe(true);
    expect(isPlainMd5Etag('"15e0a23bf2a595a93d532246ba32adf7-12"')).toBe(false);
    expect(isPlainMd5Etag(undefined)).toBe(false);
  });
});

describe('a folder is done only when every object passed (#1614 control c)', () => {
  const objs = [
    { key: 'archive/x/1.jp2', size: 10, etag: '"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"' },
    { key: 'archive/x/2.jp2', size: 20, etag: '"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"' },
    { key: 'archive/x/3.jp2', size: 30, etag: '"cccccccccccccccccccccccccccccccc-2"' },
  ];
  const good = {
    sizes: new Map([['r2/archive/x/1.jp2', 10], ['r2/archive/x/2.jp2', 20], ['r2/archive/x/3.jp2', 30]]),
    md5s: new Map([['r2/archive/x/1.jp2', 'a'.repeat(32)], ['r2/archive/x/2.jp2', 'b'.repeat(32)], ['r2/archive/x/3.jp2', 'd'.repeat(32)]]),
    r2ByteMd5: new Map([['archive/x/3.jp2', 'd'.repeat(32)]]),
  };
  const entry = (check: ReturnType<typeof checkUnit>, fp = 'f') =>
    unitLedgerEntry({ group: 'bph', unit: 'archive/x/', e2Fingerprint: 'f', fingerprint: fp, check, objects: 3, bytes: 60 });

  it('all three pass (the multipart one against the MD5 of R2 bytes) → done', () => {
    const c = checkUnit(objs, good);
    expect(c.ok).toBe(true);
    expect(c.passed.map((p) => p.ref)).toEqual(['etag', 'etag', 'r2-bytes']);
    expect(entry(c)).toMatchObject({ bucket: BOX_NAME, status: 'done', objects: 3, bytes: 60 });
  });

  const cases: [string, Partial<typeof good>, RegExp][] = [
    ['altered bytes (same size)', { md5s: new Map([...good.md5s, ['r2/archive/x/2.jp2', 'e'.repeat(32)]]) }, /box MD5/],
    ['missing on the box', { sizes: new Map([...good.sizes].filter(([k]) => !k.endsWith('2.jp2'))) }, /not on the box/],
    ['truncated', { sizes: new Map([...good.sizes, ['r2/archive/x/1.jp2', 9]]) }, /box size 9/],
    ['box gave no hash', { md5s: new Map([...good.md5s].filter(([k]) => !k.endsWith('1.jp2'))) }, /no MD5/],
    ['multipart not hashed from R2', { r2ByteMd5: new Map() }, /multipart/],
  ];
  for (const [name, patch, why] of cases) {
    it(`${name} → failed, never done`, () => {
      const c = checkUnit(objs, { ...good, ...patch });
      expect(c.ok).toBe(false);
      expect(c.failed[0].why).toMatch(why);
      const e = entry(c);
      expect(e.status).toBe('failed');
      // …and a failed line never lets a later run skip the folder.
      const ledger = parseUnitLedger(JSON.stringify(e));
      expect(unitAlreadyCopied(ledger, { bucket: BOX_NAME, unit: 'archive/x/', fingerprint: 'f' })).toBe(false);
    });
  }

  it('a listing that changed since e2 is never done', () => {
    expect(entry(checkUnit(objs, good), 'other').status).toBe('changed-since-e2');
  });
  it('an empty folder or a missing check is never done', () => {
    expect(checkUnit([], good).ok).toBe(false);
    expect(unitLedgerEntry({ group: 'bph', unit: 'u/', e2Fingerprint: 'f', fingerprint: 'f', check: null, objects: 1, bytes: 1 }).status).toBe('failed');
  });
  it('counts held bytes only from this box’s done lines', () => {
    const ledger = parseUnitLedger([
      JSON.stringify({ bucket: BOX_NAME, unit: 'a/', status: 'done', fingerprint: 'f', bytes: 5 }),
      JSON.stringify({ bucket: 'sourcelibrary-cold-images', unit: 'b/', status: 'done', fingerprint: 'f', bytes: 7 }),
      JSON.stringify({ bucket: BOX_NAME, unit: 'c/', status: 'failed', fingerprint: 'f', bytes: 9 }),
    ].join('\n'));
    expect(heldBytes(ledger)).toBe(5);
  });
});

describe('the second box: a units file, its own ledger, no double with box 1 (#1818)', () => {
  const BOX2 = 'sl-masters-2';
  const file = [
    JSON.stringify({ group: 'hidden-r2only', unit: 'archived/r1/', objects: 3, bytes: 30 }),
    JSON.stringify({ group: 'hidden-r2only', unit: 'pages/p1/' }),
    JSON.stringify({ group: 'hidden-e2', unit: 'archived/h1/', fingerprint: 'fh1', objects: 2, bytes: 20 }),
    JSON.stringify({ group: 'hidden-r2only', unit: 'archived/r1/', fingerprint: 'dup' }),
    '',
  ].join('\n');

  it('reads the units file in file order; a unit named twice keeps its first line', () => {
    expect(unitsFromFile(file)).toEqual([
      { group: 'hidden-r2only', unit: 'archived/r1/', fingerprint: null, objects: 3, bytes: 30 },
      { group: 'hidden-r2only', unit: 'pages/p1/', fingerprint: null, objects: 0, bytes: 0 },
      { group: 'hidden-e2', unit: 'archived/h1/', fingerprint: 'fh1', objects: 2, bytes: 20 },
    ]);
  });
  it('refuses a unit that is not one folder under a book-scoped prefix', () => {
    for (const unit of ['archived/', 'archived/a/b/', 'cropped/x/', 'archived/x', '/archived/x/', 'archived/../', 'thumbnails/x/']) {
      expect(() => unitsFromFile(JSON.stringify({ group: 'g', unit }))).toThrow(/unit must be/);
    }
    expect(() => unitsFromFile('{"unit":"pages/x/"}')).toThrow(/no group/);
    expect(() => unitsFromFile('nope')).toThrow(/not JSON/);
  });
  it('names only sl-masters-N boxes', () => {
    expect(isBoxName('sl-masters-2')).toBe(true);
    for (const n of ['sl-masters-0', 'sl-masters', 'masters-2', '', undefined]) expect(isBoxName(n)).toBe(false);
  });
  it('an R2-only unit (no e2 fingerprint) is done at the listing it was checked against', () => {
    const objs = [{ key: 'pages/p1/0001.jpg', size: 4, etag: `"${'a'.repeat(32)}"` }];
    const check = checkUnit(objs, { sizes: new Map([['r2/pages/p1/0001.jpg', 4]]), md5s: new Map([['r2/pages/p1/0001.jpg', 'a'.repeat(32)]]) });
    const e = unitLedgerEntry({ group: 'hidden-r2only', unit: 'pages/p1/', e2Fingerprint: null, fingerprint: 'now', check, objects: 1, bytes: 4, boxName: BOX2 });
    expect(e).toMatchObject({ bucket: BOX2, status: 'done', fingerprint: 'now' });
    // …but never without a listing fingerprint, and a forgotten (undefined) e2 fingerprint is not "R2-only".
    expect(unitLedgerEntry({ group: 'g', unit: 'pages/p1/', e2Fingerprint: null, fingerprint: '', check, objects: 1, bytes: 4 }).status).toBe('failed');
    expect(unitLedgerEntry({ group: 'g', unit: 'pages/p1/', e2Fingerprint: undefined, fingerprint: 'now', check, objects: 1, bytes: 4 }).status).toBe('changed-since-e2');
    // …and a failed object still fails it.
    const bad = checkUnit(objs, { sizes: new Map(), md5s: new Map() });
    expect(unitLedgerEntry({ group: 'g', unit: 'pages/p1/', e2Fingerprint: null, fingerprint: 'now', check: bad, objects: 1, bytes: 4, boxName: BOX2 }).status).toBe('failed');
  });
  it('skips a folder done on this box, or done in box 1 with the same fingerprint; never a failed one', () => {
    const mine = parseUnitLedger([
      JSON.stringify({ bucket: BOX2, unit: 'pages/p1/', status: 'done', fingerprint: 'any' }),
      JSON.stringify({ bucket: BOX2, unit: 'archived/x/', status: 'failed', fingerprint: 'fx' }),
    ].join('\n'));
    const box1 = doneByUnit(parseUnitLedger([
      JSON.stringify({ bucket: BOX_NAME, unit: 'archived/h1/', status: 'done', fingerprint: 'fh1' }),
      JSON.stringify({ bucket: BOX_NAME, unit: 'archived/h2/', status: 'done', fingerprint: 'old' }),
      JSON.stringify({ bucket: BOX_NAME, unit: 'archived/h3/', status: 'failed', fingerprint: 'fh3' }),
      JSON.stringify({ bucket: BOX2, unit: 'archived/h4/', status: 'done', fingerprint: 'fh4' }),
    ].join('\n')), BOX2);
    const r = (unit: string, fingerprint: string | null) => skipReason({ unit, fingerprint }, { boxDone: mine, boxName: BOX2, elsewhere: box1 });
    expect(r('pages/p1/', null)).toBe('ledger');
    expect(r('archived/x/', 'fx')).toBe(null);
    expect(r('archived/h1/', 'fh1')).toBe('elsewhere');
    expect(r('archived/h2/', 'fh2')).toBe(null); // box 1 holds an older listing: box 2 copies today's
    expect(r('archived/h3/', 'fh3')).toBe(null); // box 1 failed it: box 2 takes it, so there is no gap
    expect(r('archived/h4/', 'fh4')).toBe(null); // this box's own lines are never "elsewhere"
  });
  it('counts held bytes per box, and sees a ledger holding another box’s lines', () => {
    const text = [
      JSON.stringify({ bucket: BOX2, unit: 'a/', status: 'done', fingerprint: 'f', bytes: 5 }),
      JSON.stringify({ bucket: BOX_NAME, unit: 'b/', status: 'done', fingerprint: 'f', bytes: 7 }),
    ].join('\n');
    expect(heldBytes(parseUnitLedger(text), BOX2)).toBe(5);
    expect(foreignBuckets(text, BOX2)).toEqual([BOX_NAME]);
    expect(foreignBuckets(text.split('\n')[0], BOX2)).toEqual([]);
  });
});

describe('the script copies only', () => {
  const src = readFileSync(path.join(__dirname, '../../scripts/maintenance/copy-r2-to-storage-box.mjs'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  it('imports no Delete command and runs no rm', () => {
    expect(code).not.toMatch(/Delete(Object|Objects)?Command/);
    expect(code).not.toMatch(/['`"]rm\b|\bunlink\b|\brmdir\b/);
  });
  it('runs rclone copy --immutable, never sync, move, purge or a --delete flag', () => {
    expect(code).toMatch(/\['copy',/);
    expect(code).toMatch(/'--immutable'/);
    expect(code).not.toMatch(/'(sync|move|moveto|purge|delete|deletefile|rmdirs)'/);
    expect(code).not.toMatch(/--delete/);
  });
  it('a second box never falls back to the first box’s env file or ledger', () => {
    expect(code).toMatch(/BOX_NAME !== FIRST_BOX && !\(has\('--box-env'\) && has\('--ledger'\)\)\) usage/);
    expect(code).toMatch(/foreignBuckets\(ledgerText, BOX_NAME\)/);
  });
});
