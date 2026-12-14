import { describe, it, expect } from 'vitest';
import {
  missingFromStderr, readErrorsFromStderr, callGroups, judgeGroup, keptSnapshots, snapshotVerdict, nextStreak, mergeSorted, indexStale, soleWaits, folderOf, nodeScriptLines,
  orphanFindings, lostLedgers,
  CONTROL_MD5, CONTROL_BODY, CONTROL_KEY,
} from '../../scripts/audit/storage-box-rehash.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const A = 'a'.repeat(32), B = 'b'.repeat(32);

describe('storage-box-rehash (#2282)', () => {
  it('reads md5sum\'s "No such file" lines, quoted or not', () => {
    const s = "md5sum: 'r2/archived/x/1.jpg': No such file or directory\nmd5sum: r2/archived/x/2.jpg: No such file or directory\nmd5sum: r2/archived/x/3.jpg: Permission denied";
    expect([...missingFromStderr(s)]).toEqual(['r2/archived/x/1.jpg', 'r2/archived/x/2.jpg']);
    // the Storage Box's own wording, read from sl-masters-1 on 2026-12-11
    expect([...missingFromStderr('/usr/bin/md5sum: r2/_control/rehash-2282/absent-on-purpose.txt: No such file or directory')]).toEqual(['r2/_control/rehash-2282/absent-on-purpose.txt']);
  });

  it('an object the box cannot read is a mismatch with the error, not a silence that stalls the walk', () => {
    const s = "/usr/bin/md5sum: r2/archived/x/rot.jpg: Input/output error\n/usr/bin/md5sum: r2/archived/x/gone.jpg: No such file or directory";
    expect([...readErrorsFromStderr(s)]).toEqual([['r2/archived/x/rot.jpg', 'Input/output error']]);
    const items = [{ key: 'archived/x/rot.jpg', md5: A }, { key: 'archived/x/gone.jpg', md5: A }];
    const j = judgeGroup(items, { md5s: new Map(), missing: missingFromStderr(s), errors: readErrorsFromStderr(s) });
    expect(j.mismatch).toMatchObject([{ key: 'archived/x/rot.jpg', got: null, err: 'Input/output error' }]);
    expect(j.missing.map((x) => x.key)).toEqual(['archived/x/gone.jpg']);
    expect(j.unanswered).toHaveLength(0);
  });

  it('cuts calls by file count and by bytes', () => {
    const items = Array.from({ length: 7 }, (_, i) => ({ key: `archived/x/${i}.jpg`, size: 100 }));
    expect(callGroups(items, { maxFiles: 3, maxBytes: 1e9 }).map((g) => g.length)).toEqual([3, 3, 1]);
    expect(callGroups(items, { maxFiles: 100, maxBytes: 250 }).map((g) => g.length)).toEqual([2, 2, 2, 1]);
    expect(callGroups([{ key: 'k', size: 5000 }], { maxBytes: 10 })).toHaveLength(1); // one big file is still one call
  });

  it('judges each object: ok, mismatch, missing (said so), unanswered (said nothing), no recorded MD5', () => {
    const items = [
      { key: 'archived/x/ok.jpg', md5: A }, { key: 'archived/x/bad.jpg', md5: A }, { key: 'archived/x/gone.jpg', md5: A },
      { key: 'archived/x/silent.jpg', md5: A }, { key: 'archived/x/nomd5.jpg', md5: '' },
    ];
    const md5s = new Map([['r2/archived/x/ok.jpg', A], ['r2/archived/x/bad.jpg', B], ['r2/archived/x/nomd5.jpg', B]]);
    const j = judgeGroup(items, { md5s, missing: new Set(['r2/archived/x/gone.jpg']) });
    expect(j.ok.map((x) => x.key)).toEqual(['archived/x/ok.jpg']);
    expect(j.mismatch).toMatchObject([{ key: 'archived/x/bad.jpg', got: B }]);
    expect(j.missing.map((x) => x.key)).toEqual(['archived/x/gone.jpg']);
    expect(j.unanswered.map((x) => x.key)).toEqual(['archived/x/silent.jpg']);
    expect(j.noMd5).toMatchObject([{ key: 'archived/x/nomd5.jpg', got: B }]);
  });

  it('a control under r2/_control is judged at its own root', () => {
    const it0 = { key: CONTROL_KEY, md5: '0'.repeat(32), root: 'r2/_control' };
    const j = judgeGroup([it0], { md5s: new Map([[`r2/_control/${CONTROL_KEY}`, CONTROL_MD5]]), missing: new Set() });
    expect(j.mismatch).toHaveLength(1);
    expect(CONTROL_MD5).toBe(createHash('md5').update(CONTROL_BODY).digest('hex'));
  });

  it('kept snapshots: seven, ~04:12Z, newest first', () => {
    const now = Date.parse('2026-12-11T17:00:00Z');
    const s = keptSnapshots(now);
    expect(s).toHaveLength(7);
    expect(new Date(s[0]).toISOString()).toBe('2026-12-11T04:12:00.000Z');
    expect(new Date(s[6]).toISOString()).toBe('2026-12-05T04:12:00.000Z');
    expect(new Date(keptSnapshots(Date.parse('2026-12-11T03:00:00Z'))[0]).toISOString()).toBe('2026-12-10T04:12:00.000Z');
  });

  it('a snapshot taken before the last good check is "likely" good; an older last good check is "unknown"', () => {
    const now = Date.parse('2026-12-11T17:00:00Z');
    const v = snapshotVerdict(Date.parse('2026-12-08T10:00:00Z'), now);
    expect(v.verdict).toBe('likely');
    expect(v.text).toMatch(/snapshot of ~2026-12-08T04:12Z.*kept until ~2026-12-15T04:12Z/);
    expect(snapshotVerdict(Date.parse('2026-11-20T00:00:00Z'), now).verdict).toBe('unknown');
    expect(snapshotVerdict(NaN, now).verdict).toBe('unknown');
  });

  it('blind streak pages on the third run in a row', () => {
    let s = nextStreak(null, 'blind'); s = nextStreak(s, 'blind');
    expect(s.page).toBe(false);
    expect(nextStreak(s, 'blind')).toEqual({ streak: 3, page: true });
    expect(nextStreak(s, 'measured').streak).toBe(0);
  });

  it('index merge: first line per key wins (ledger, newest), conflicts and missing MD5s are counted', () => {
    const lines = [
      `archived/a/1.jpg\t1\t0000000009\t10\t${A}\t2026-12-03\tcopy`,
      `archived/a/1.jpg\t1\t0000000002\t10\t${B}\t2026-12-02\tcopy`,
      `archived/a/1.jpg\t0\t0000000011\t10\t${A}\t\tbatch-1`,
      `archived/a/2.jpg\t1\t0000000003\t12\t\t2026-12-02\tcopy`,
      `archived/a/3.jpg\t0\t0000000012\t7\t${B}\t\tbatch-1`,
    ];
    type Row = { key: string; md5: string; src: string };
    const rows: Row[] = [];
    const st = mergeSorted(lines, (r: Row) => rows.push(r));
    expect(rows.map((r) => [r.key, r.md5, r.src])).toEqual([['archived/a/1.jpg', A, 'copy'], ['archived/a/2.jpg', '', 'copy'], ['archived/a/3.jpg', B, 'batch-1']]);
    expect(st).toMatchObject({ keys: 3, conflicts: 1, no_md5: 1 });
  });

  it('the index is rebuilt when a source that still exists changes, not when one is archived away', () => {
    const m = { sources: [{ file: 'a', size: 1, mtime: 1 }, { file: 'b', size: 2, mtime: 2 }] };
    expect(indexStale(m, [{ file: 'a', size: 1, mtime: 1 }, { file: 'b', gone: true }])).toBe(false);
    expect(indexStale(m, [{ file: 'a', size: 9, mtime: 1 }])).toBe(true);
    expect(indexStale(m, [{ file: 'c', size: 1, mtime: 1 }])).toBe(true);
    expect(indexStale(null, [])).toBe(true);
  });

  it('writes nowhere but r2/_control on a box, and never to R2 (read the source)', () => {
    const src = readFileSync('scripts/audit/storage-box-rehash.mjs', 'utf8');
    expect(src).not.toMatch(/PutObjectCommand|DeleteObject|CopyObjectCommand/);
    expect(src).not.toMatch(/\b(rm|mv|cp|chmod|touch)\s+'/);
    const puts = src.match(/`put \$\{tmp\} \$\{target\}`/g) ?? [];
    expect(puts).toHaveLength(1);
    expect(src).toMatch(/if \(!target\.startsWith\(`\$\{CONTROL_ROOT\}\/`\)\) throw/);
  });

  it('a sole-copy pass starts at most weekly; an unfinished pass never waits', () => {
    const now = Date.parse('2026-12-20T00:00:00Z');
    expect(soleWaits({ pass_started: null, after: null, last_pass_started: '2026-12-15T00:00:00Z' }, now)).toBe(true);
    expect(soleWaits({ pass_started: null, after: null, last_pass_started: '2026-12-12T00:00:00Z' }, now)).toBe(false);
    expect(soleWaits({ pass_started: '2026-12-19T00:00:00Z', after: 'archived/x/1.jpg', last_pass_started: '2026-12-15T00:00:00Z' }, now)).toBe(false);
    expect(soleWaits({ pass_started: null, after: null }, now)).toBe(false);
  });

  it('folderOf names the copy ledger unit for every prefix', () => {
    expect(folderOf('pages/abc/1.jpg')).toBe('pages/abc/');
    expect(folderOf('archived/abc/sub/1.jpg')).toBe('archived/abc/');
    expect(folderOf('x.jpg')).toBe('');
  });

  it('a running copy tool or delete unit is a node process, not a session whose prompt names the file', () => {
    const ps = ['/usr/bin/claude -p brief mentions copy-r2-to-storage-box.mjs', 'node --env-file=x scripts/maintenance/r2-delete-moved-masters.mjs --apply',
      '/usr/bin/node scripts/maintenance/copy-r2-to-storage-box.mjs --apply', 'bash -c node scripts/maintenance/copy-r2-to-storage-box.mjs'].join('\n');
    expect(nodeScriptLines(ps, /copy-r2-to-storage-box\.mjs/)).toEqual(['/usr/bin/node scripts/maintenance/copy-r2-to-storage-box.mjs --apply']);
    expect(nodeScriptLines(ps, /r2-delete-moved-masters\.mjs/)).toHaveLength(1);
  });

  it('a confirmed finding from a run that died before its run line is carried once (#2299 review)', () => {
    const lines = [
      { kind: 'confirmed', run: 'r1', box: 'sl-masters-1', key: 'archived/a/1.jpg' },
      { kind: 'confirmed', run: 'r1', box: 'sl-masters-2', key: 'archived/b/1.jpg' },
      { kind: 'run', run: 'r1', box: 'sl-masters-2' },
      { kind: 'confirmed', run: 'r2', box: 'sl-masters-1', key: 'archived/c/1.jpg' },
      { kind: 'carried', run: 'r3', of_run: 'r2', box: 'sl-masters-1' },
    ];
    expect(orphanFindings(lines).map((l: { key: string }) => l.key)).toEqual(['archived/a/1.jpg']);
    // a run line that says its page was not delivered keeps that run's findings open
    const undelivered = [
      { kind: 'confirmed', run: 'r3', box: 'b1', key: 'archived/c/1.jpg' },
      { kind: 'run', run: 'r3', box: 'b1', mismatch: 1, paged: false },
    ];
    expect(orphanFindings(undelivered).map((l: { key: string }) => l.key)).toEqual(['archived/c/1.jpg']);
    expect(orphanFindings([...undelivered, { kind: 'carried', of_run: 'r3', box: 'b1' }])).toHaveLength(0);
  });

  it('a rebuild refuses to drop a copy ledger the index was built from', () => {
    const m = { sources: [{ file: '/l1', size: 1, mtime: 1 }, { file: '/l2', gone: true }] };
    expect(lostLedgers(m, ['/l1', '/l2'], () => false)).toEqual(['/l1']);
    expect(lostLedgers(m, ['/l1', '/l2'], () => true)).toEqual([]);
    expect(lostLedgers(null, ['/l1'], () => false)).toEqual([]);
  });
});
