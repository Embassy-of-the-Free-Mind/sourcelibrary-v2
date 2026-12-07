/**
 * The pure rules behind the R2 → IDrive e2 copy (v2#5989): which group a book folder
 * belongs to, the BPH group, and when the ledger or an e2 listing lets a copy be
 * skipped. The script itself is checked only for what it must never contain.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  BPH_PREFIXES,
  GROUPS,
  PREFIXES_BY_GROUP,
  assertE2Eligible,
  buildBookIndex,
  e2UsdPerMonth,
  groupForKey,
  objectNeedsCopy,
  parseKey,
  parseUnitLedger,
  unitAlreadyCopied,
} from '../../scripts/lib/e2-copy-plan.mjs';

const BOOKS = [
  { _id: 'oid-hidden', id: 'hidden1', visible: false, image_source: { provider: 'ia' } },
  { _id: 'oid-novis', id: 'novis1' }, // no `visible` field at all
  { _id: 'oid-visible', id: 'visible1', visible: true, image_source: { provider: 'gallica' } },
  { _id: 'oid-bph-hidden', id: 'bph-hidden', visible: false, image_source: { provider: 'bph' } },
  { _id: 'oid-bph-visible', id: 'bph-visible', visible: true, image_source: { provider: 'bph' } },
  { _id: 'reminted-oid', id: 'old-id', visible: true },
  { _id: 'only-oid', visible: false }, // no `id`: folder is named by _id
  { _id: 'oid-truthy', id: 'truthy1', visible: 'true' }, // a string is not `true`
];
const index = buildBookIndex(BOOKS, ['deleted-bph']);

describe('groups', () => {
  it('runs masters first (bph, visible-masters) then hidden, and walks only archive/, archived/ and pages/', () => {
    expect(GROUPS).toEqual(['bph', 'visible-masters', 'hidden']);
    expect(PREFIXES_BY_GROUP).toEqual({ bph: ['archive/', 'archived/', 'pages/'], 'visible-masters': ['archived/'], hidden: ['archived/', 'pages/'] });
  });

  it('hidden book: masters and display both move', () => {
    expect(groupForKey('archived/hidden1/', index).group).toBe('hidden');
    expect(groupForKey('pages/hidden1/', index).group).toBe('hidden');
    expect(groupForKey('archived/hidden1/0012.jpg', index).group).toBe('hidden');
  });

  it('visible != true counts as hidden (missing field, non-boolean)', () => {
    expect(groupForKey('archived/novis1/', index).group).toBe('hidden');
    expect(groupForKey('pages/truthy1/', index).group).toBe('hidden');
  });

  it('visible book: only archived/ moves; pages/ stays on R2', () => {
    expect(groupForKey('archived/visible1/3.jpg', index)).toEqual({ group: 'visible-masters', reason: 'visible-book-master' });
    expect(groupForKey('pages/visible1/0003.jpg', index)).toEqual({ group: null, reason: 'visible-display-stays-on-r2' });
  });

  it('finds a book by id OR _id', () => {
    expect(groupForKey('archived/old-id/', index).group).toBe('visible-masters');
    expect(groupForKey('archived/reminted-oid/', index).group).toBe('visible-masters');
    expect(groupForKey('pages/only-oid/', index).group).toBe('hidden');
  });

  it('a folder with no book record is not copied, and says why', () => {
    expect(groupForKey('archived/nobody/1.jpg', index)).toEqual({ group: null, reason: 'no-book-record' });
  });

  it('keys outside the two prefixes, and flat keys, are never selected', () => {
    for (const key of ['cropped/hidden1/1.jpg', 'thumbnails/hidden1/1.jpg', 'uploads/hidden1/a.pdf', 'deepzoom/hidden1/x']) {
      expect(groupForKey(key, index)).toEqual({ group: null, reason: 'prefix-not-in-scope' });
    }
    expect(groupForKey('archived/hidden1-0001.jpg', index).reason).toBe('flat-key-no-book-folder');
    expect(groupForKey('rootfile.jpg', index).group).toBeNull();
    expect(groupForKey('', index).group).toBeNull();
  });
});

describe('BPH (copied since 2026-11-22, v3 #163)', () => {
  it('archive/<id>/ JP2 masters are the bph group; other BPH prefixes and flat keys stay on R2', () => {
    expect(BPH_PREFIXES).toContain('archive/');
    expect(groupForKey('archive/hidden1/0001.jp2', index)).toEqual({ group: 'bph', reason: 'bph-master-folder' });
    expect(groupForKey('archive/some-folder/', index).group).toBe('bph');
    expect(groupForKey('archive/flat.jp2', index)).toEqual({ group: null, reason: 'flat-key-no-book-folder' });
    expect(groupForKey('bph-backups/2026-11-01/x.json', index)).toEqual({ group: null, reason: 'bph-not-page-images' });
  });

  it('a BPH book: masters and hidden display copies go with bph; a visible one keeps its display copies on R2', () => {
    for (const key of ['archived/bph-hidden/', 'pages/bph-hidden/', 'archived/bph-visible/', 'archived/oid-bph-hidden/1.jpg', 'archived/oid-bph-visible/']) {
      expect(groupForKey(key, index)).toEqual({ group: 'bph', reason: 'bph-book' });
    }
    expect(groupForKey('pages/bph-visible/1.jpg', index)).toEqual({ group: null, reason: 'visible-display-stays-on-r2' });
  });

  it('a deleted BPH book is copied with the bph group', () => {
    expect(groupForKey('archived/deleted-bph/1.jpg', index).group).toBe('bph');
  });

  it('BPH wins when two records claim one folder name', () => {
    const clash = buildBookIndex([
      { _id: 'shared', id: 'a', visible: false },
      { _id: 'shared', id: 'b', visible: true, image_source: { provider: 'bph' } },
    ]);
    expect(groupForKey('archived/shared/', clash).group).toBe('bph');
  });

  it('visible wins over hidden when two non-BPH records claim one folder name', () => {
    const clash = buildBookIndex([
      { _id: 'a', id: 'shared', visible: false },
      { _id: 'shared', id: 'b', visible: true },
    ]);
    expect(groupForKey('archived/shared/', clash).group).toBe('visible-masters');
    expect(groupForKey('pages/shared/', clash).group).toBeNull();
  });

  it('the write guard throws for a key in the wrong group or one that stays on R2', () => {
    expect(() => assertE2Eligible('archived/hidden1/1.jpg', 'hidden', index)).not.toThrow();
    expect(() => assertE2Eligible('archived/visible1/1.jpg', 'visible-masters', index)).not.toThrow();
    expect(() => assertE2Eligible('archived/bph-hidden/1.jpg', 'bph', index)).not.toThrow();
    expect(() => assertE2Eligible('archive/x/1.jp2', 'bph', index)).not.toThrow();
    expect(() => assertE2Eligible('archived/bph-hidden/1.jpg', 'hidden', index)).toThrow(/bph-book/);
    expect(() => assertE2Eligible('archive/x/1.jp2', 'hidden', index)).toThrow(/bph-master-folder/);
    expect(() => assertE2Eligible('pages/bph-visible/1.jpg', 'bph', index)).toThrow(/visible-display-stays-on-r2/);
    expect(() => assertE2Eligible('pages/visible1/1.jpg', 'visible-masters', index)).toThrow(/stay-on-R2/);
    expect(() => assertE2Eligible('archived/visible1/1.jpg', 'hidden', index)).toThrow(/visible-masters/);
    expect(() => assertE2Eligible('archived/nobody/1.jpg', 'hidden', index)).toThrow(/no-book-record/);
  });
});

describe('parseKey', () => {
  it('splits prefix and book folder', () => {
    expect(parseKey('archived/abc/12.jpg')).toEqual({ prefix: 'archived/', bookId: 'abc' });
    expect(parseKey('pages/abc/')).toEqual({ prefix: 'pages/', bookId: 'abc' });
    expect(parseKey('archived/abc-0001.jpg')).toEqual({ prefix: 'archived/', bookId: null });
    expect(parseKey('archived//1.jpg')).toEqual({ prefix: 'archived/', bookId: null });
    expect(parseKey(undefined as unknown as string)).toEqual({ prefix: null, bookId: null });
  });
});

describe('ledger skip logic', () => {
  const line = (o: Record<string, unknown>) => JSON.stringify({ ts: '2026-11-13T00:00:00Z', bucket: 'sl-cold', ...o });

  it('skips a folder only for the same bucket AND the same fingerprint', () => {
    const ledger = parseUnitLedger([line({ unit: 'archived/a/', status: 'done', fingerprint: 'f1' })].join('\n'));
    expect(unitAlreadyCopied(ledger, { bucket: 'sl-cold', unit: 'archived/a/', fingerprint: 'f1' })).toBe(true);
    expect(unitAlreadyCopied(ledger, { bucket: 'sl-cold', unit: 'archived/a/', fingerprint: 'f2' })).toBe(false); // a page was added
    expect(unitAlreadyCopied(ledger, { bucket: 'other', unit: 'archived/a/', fingerprint: 'f1' })).toBe(false);
    expect(unitAlreadyCopied(ledger, { bucket: 'sl-cold', unit: 'pages/a/', fingerprint: 'f1' })).toBe(false);
  });

  it('a failed line never counts as done, and the last done line wins', () => {
    const ledger = parseUnitLedger([
      line({ unit: 'archived/a/', status: 'failed', fingerprint: 'f1', error: 'x' }),
      line({ unit: 'archived/b/', status: 'done', fingerprint: 'old' }),
      line({ unit: 'archived/b/', status: 'done', fingerprint: 'new' }),
    ].join('\n'));
    expect(unitAlreadyCopied(ledger, { bucket: 'sl-cold', unit: 'archived/a/', fingerprint: 'f1' })).toBe(false);
    expect(unitAlreadyCopied(ledger, { bucket: 'sl-cold', unit: 'archived/b/', fingerprint: 'old' })).toBe(false);
    expect(unitAlreadyCopied(ledger, { bucket: 'sl-cold', unit: 'archived/b/', fingerprint: 'new' })).toBe(true);
  });

  it('survives a torn last line, blank lines and an empty or missing ledger', () => {
    const ledger = parseUnitLedger(`${line({ unit: 'archived/a/', status: 'done', fingerprint: 'f1' })}\n\n{"ts":"2026-11-13T00:00:01Z","bucket":"sl-co`);
    expect(ledger.size).toBe(1);
    expect(parseUnitLedger('').size).toBe(0);
    expect(parseUnitLedger(undefined).size).toBe(0);
  });

  it('a done line without a fingerprint, and a missing fingerprint, never skip', () => {
    const ledger = parseUnitLedger(line({ unit: 'archived/a/', status: 'done' }));
    expect(ledger.size).toBe(0);
    expect(unitAlreadyCopied(ledger, { bucket: 'sl-cold', unit: 'archived/a/', fingerprint: undefined as unknown as string })).toBe(false);
  });
});

describe('object skip logic', () => {
  const r2 = { key: 'archived/a/1.jpg', size: 100, etag: '"0123456789abcdef0123456789abcdef"' };

  it('accepts an e2 object only on equal size and equal plain MD5', () => {
    expect(objectNeedsCopy(r2, { size: 100, etag: '0123456789abcdef0123456789abcdef' })).toEqual({ copy: false, why: 'same-size-and-md5' });
  });

  it('copies when absent, when size differs, when MD5 differs', () => {
    expect(objectNeedsCopy(r2, undefined).why).toBe('absent-in-e2');
    expect(objectNeedsCopy(r2, { size: 99, etag: r2.etag })).toEqual({ copy: true, why: 'size-differs' });
    expect(objectNeedsCopy(r2, { size: 100, etag: '"ffffffffffffffffffffffffffffffff"' })).toEqual({ copy: true, why: 'md5-differs' });
  });

  it('never trusts a multipart ETag or a missing one', () => {
    const multi = { ...r2, etag: '"0123456789abcdef0123456789abcdef-3"' };
    expect(objectNeedsCopy(multi, { size: 100, etag: multi.etag }).why).toBe('multipart-etag-not-a-checksum');
    expect(objectNeedsCopy(r2, { size: 100, etag: '"abc-2"' }).why).toBe('multipart-etag-not-a-checksum');
    expect(objectNeedsCopy(r2, { size: 100, etag: undefined }).why).toBe('no-etag');
  });
});

describe('estimate', () => {
  it('prices decimal terabytes at $4 a month', () => {
    expect(e2UsdPerMonth(1e12)).toBe(4);
    expect(e2UsdPerMonth(18.6e12)).toBe(74.4);
    expect(e2UsdPerMonth(0)).toBe(0);
  });
});

describe('copy-r2-to-e2.mjs', () => {
  const src = readFileSync(path.resolve(__dirname, '../../scripts/maintenance/copy-r2-to-e2.mjs'), 'utf8');

  it('imports no Delete command: the script cannot delete from R2 or e2', () => {
    expect(src).not.toMatch(/Delete(Object|Objects|Bucket)\w*Command/);
    expect(src).not.toMatch(/\.delete(One|Many)\(/);
  });

  it('checks eligibility at the write boundary and reads e2 credentials from a file', () => {
    expect(src).toMatch(/assertE2Eligible\(o\.key, group, index\)/);
    expect(src).toMatch(/readEnvFile\(E2_ENV\)/);
    expect(src).not.toMatch(/process\.env\.(AWS_|E2_)/);
  });
});
