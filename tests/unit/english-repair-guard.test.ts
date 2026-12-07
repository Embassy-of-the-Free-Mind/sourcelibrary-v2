/**
 * The English repair lane's guard (#342 step 1): the two pages a review made really worse handed back the source
 * untranslated; the guard must refuse that, and must not refuse a real correction or furniture restored from the page.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error — scripts-side module, no types
import { repairGuard, sourceOverlap, wordChangeShare, body, indexBlocks } from '../../scripts/lib/english-repair.mjs';
// @ts-expect-error — scripts-side module, no types
import { eligibleBook } from '../../scripts/batch/english-repair-lane.mjs';

const ocr = '<page-num>12</page-num> Dieses Buch handelt von der Alchemie und von den sieben Metallen, die der Künstler kennen muss.';
const stored = 'This book treats of alchemy and of the seven metals which the artist must know.';

describe('repairGuard', () => {
  it('refuses an output that is the transcription handed back', () => {
    const g = repairGuard({ out: ocr, stored, ocr });
    expect(g).toMatchObject({ ok: false, reason: 'source-overlap' });
    expect(g.measures.overlap_rise).toBeGreaterThan(0.3);
  });
  it('writes a real correction', () => {
    expect(repairGuard({ out: 'This book treats of alchemy and of the seven metals which the craftsman must know.', stored, ocr }).ok).toBe(true);
  });
  it('allows page furniture the transcription carries, refuses a tag kind neither has', () => {
    expect(repairGuard({ out: `<page-num>12</page-num> ${stored.replace('artist', 'craftsman')}`, stored, ocr }).ok).toBe(true);
    expect(repairGuard({ out: `<lang>English</lang> ${stored.replace('artist', 'craftsman')}`, stored, ocr }).reason).toBe('new-tags: lang');
  });
  it('does not write an unchanged page, ignoring the index blocks', () => {
    expect(repairGuard({ out: stored, stored: `${stored}\n<summary>s</summary>`, ocr }).reason).toBe('unchanged');
  });
  it('refuses chatter', () => {
    expect(repairGuard({ out: `Here is the corrected translation: ${stored}`, stored, ocr }).reason).toMatch(/^chatter/);
  });
});

describe('helpers', () => {
  it('measures overlap and change share', () => {
    expect(sourceOverlap(ocr, ocr)).toBe(1);
    expect(wordChangeShare('a b c d', 'a b x d')).toBe(0.25);
    expect(wordChangeShare('a b c d', 'a b c d')).toBe(0);
  });
  it('keeps the summary and keywords apart from the body', () => {
    const t = 'Body text.\n<summary>S</summary>\n<keywords>k</keywords>';
    expect(body(t)).toBe('Body text.');
    expect(indexBlocks(t)).toEqual(['<summary>S</summary>', '<keywords>k</keywords>']);
  });
});

describe('eligibleBook (#342): the lane never rewrites English on a held book', () => {
  const book = { id: 'b', visible: true, language: 'German' };
  it('takes a visible book that is not held', () => {
    expect(eligibleBook(book)).toBe(true);
  });
  it('refuses a book with a hold marker, the shape every hold has', () => {
    expect(eligibleBook({ ...book, pipeline_auto: { status: 'held', hold: { reason: 'bath-sb-cli-reads', issue: 437 } } })).toBe(false);
    expect(eligibleBook({ ...book, pipeline_auto: { hold: { reason: 'x' } } })).toBe(false);
  });
  it('still refuses hidden books and English originals', () => {
    expect(eligibleBook({ ...book, visible: false })).toBe(false);
    expect(eligibleBook({ ...book, language: 'English' })).toBe(false);
  });
});
