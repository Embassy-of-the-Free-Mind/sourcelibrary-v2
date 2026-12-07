/* eslint-disable @typescript-eslint/no-explicit-any -- the plain-JS modules under test are untyped */
/**
 * The relabel's post-write check (scripts/maintenance/erara-relabel-484.mjs verifyBook, v3#484): the three ways it
 * failed books that were right on 2026-11-18, each seen by eye on 2026-11-20.
 *   - a sample whose canvas sits within HASH_MATCH of BOTH stored leaves (two versos of one layout) voted `shift`;
 *   - the first-read lane rewrote row 1's page_type while the row stayed hidden;
 *   - a check that fetched no sample at all said `unknown` and failed the book.
 */
import { describe, it, expect } from 'vitest';
// @ts-ignore -- plain .mjs
import { imageSetVerdict, SHIFT_PRONE_WRITERS } from '../../scripts/lib/image-set-gate.mjs';
// @ts-ignore -- plain .mjs
import { row1Problem, checkDecidedNothing } from '../../scripts/lib/erara-relabel-plan.mjs';

const leafHash = (n: number) => ((BigInt(n + 1) * 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn).toString(16).padStart(16, '0');
const flip = (hex: string, bits: number) => (BigInt('0x' + hex) ^ ((1n << BigInt(bits)) - 1n)).toString(16).padStart(16, '0');
const SOURCE = (n: number) => `https://www.e-rara.ch/i3f/v21/${1000 + n}/full/1000,/0/default.jpg`;
const ARCHIVED = (n: number) => `https://images.example/archived/book/${n}.jpg`;

/** An aligned book of 40 rows (samples fall on rows 8, 15, 21, 28, 34) where row 16's stored image is 3 bits from
 *  row 15's canvas and row 15's own is 4 bits from it: the shape of 69b635a01c1c21a373828b01 rows 67 and 68. */
function alignedWithLookAlike() {
  const pages = Array.from({ length: 40 }, (_, i) => ({ page_number: i + 1, photo: SOURCE(i + 1), archived_photo: ARCHIVED(i + 1), archive_metadata: { source: 'erara_pdf' } }));
  const hash = new Map<string, string>();
  for (const p of pages) { hash.set(SHIFT_PRONE_WRITERS.erara_pdf.small(p.photo), leafHash(p.page_number)); hash.set(p.archived_photo, leafHash(p.page_number)); }
  hash.set(ARCHIVED(15), flip(leafHash(15), 4));
  hash.set(ARCHIVED(16), flip(leafHash(15), 3));
  return { pages, hashUrl: async (u: string) => hash.get(u)! };
}

describe('tiesAbstain', () => {
  it('by default a look-alike next leaf votes shift and the book reads mixed (the rule the planner keeps)', async () => {
    const b = alignedWithLookAlike();
    const v = await imageSetVerdict(b.pages, null, { hashUrl: b.hashUrl });
    expect(v.verdict).toBe('mixed');
    expect(v.writers.erara_pdf.votes).toEqual({ aligned: 4, shift: 1, checked: 5 });
  });
  it('with tiesAbstain the sample casts no vote and the book reads aligned', async () => {
    const b = alignedWithLookAlike();
    const v = await imageSetVerdict(b.pages, null, { hashUrl: b.hashUrl, tiesAbstain: true });
    expect(v.verdict).toBe('aligned');
    expect(v.writers.erara_pdf.votes).toEqual({ aligned: 4, shift: 0, checked: 5, tie: 1 });
  });
  it('a real shift is still a shift: the next leaf matches and its own does not', async () => {
    const pages = Array.from({ length: 40 }, (_, i) => ({ page_number: i + 1, photo: SOURCE(i + 1), archived_photo: ARCHIVED(i + 1), archive_metadata: { source: 'erara_pdf' } }));
    const hash = new Map<string, string>();
    for (const p of pages) { hash.set(SHIFT_PRONE_WRITERS.erara_pdf.small(p.photo), leafHash(p.page_number)); hash.set(p.archived_photo, leafHash(p.page_number - 1)); }
    const v = await imageSetVerdict(pages, null, { hashUrl: async (u: string) => hash.get(u)!, tiesAbstain: true });
    expect(v.verdict).toBe('shifted');
    expect(v.writers.erara_pdf.votes).toEqual({ aligned: 0, shift: 5, checked: 5, tie: 0 });
  });
});

describe('row1Problem', () => {
  it('passes the sheet as the relabel left it', () => expect(row1Problem({ hidden: true, page_type: 'digitizer-insert' })).toBeNull());
  it('passes the sheet after the first-read lane typed it `text`: it is still hidden', () => expect(row1Problem({ hidden: true, page_type: 'text' })).toBeNull());
  it('fails a sheet a reader can see', () => {
    expect(row1Problem({ hidden: false, page_type: 'digitizer-insert' })).toMatch(/not hidden/);
    expect(row1Problem({ page_type: 'text' })).toMatch(/not hidden \(page_type text\)/);
    expect(row1Problem(undefined)).toMatch(/not hidden/);
  });
});

describe('checkDecidedNothing', () => {
  const v = (verdict: string, votes: any) => ({ verdict, writers: { erara_pdf: { verdict, votes } } });
  it('is true when no sample could be fetched', () => expect(checkDecidedNothing(v('unknown', { aligned: 0, shift: 0, checked: 0 }))).toBe(true));
  it('is false when samples were fetched but did not decide (too alike), or on any other verdict', () => {
    expect(checkDecidedNothing(v('unknown', { aligned: 0, shift: 0, checked: 3, tie: 3 }))).toBe(false);
    expect(checkDecidedNothing(v('mixed', { aligned: 4, shift: 1, checked: 5 }))).toBe(false);
    expect(checkDecidedNothing(v('stopped', null))).toBe(false);
    expect(checkDecidedNothing(v('aligned', { aligned: 5, shift: 0, checked: 5 }))).toBe(false);
  });
});
