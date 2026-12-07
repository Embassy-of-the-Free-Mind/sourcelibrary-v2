/* eslint-disable @typescript-eslint/no-explicit-any -- the plain-JS module under test is untyped */
/**
 * The relabel driver's e-rara fetch and its undo's book write (scripts/lib/erara-relabel-plan.mjs, v3#484). The fetch
 * goes through the door (scripts/lib/erara-fetch.mjs, v3#466) and ends the run on the first refusal; the undo leaves no
 * empty `archive_metadata` behind (trial gap 2 on v3#484, 2026-11-18).
 */
import { describe, it, expect, vi } from 'vitest';
// @ts-ignore -- plain .mjs
import { relabelEraraFetch, undoBookUpdate } from '../../scripts/lib/erara-relabel-plan.mjs';

class Stop extends Error {}
const stoppedErr = Object.assign(new Error('latched'), { code: 'ERARA_STOPPED' });
const make = (doorFetch: any) => {
  const seen: number[] = [];
  const f = relabelEraraFetch({ doorFetch, isStopped: (e: any) => e?.code === 'ERARA_STOPPED', StopError: Stop, onRequest: (s: number) => seen.push(s) });
  return { f, seen };
};
const res = (status: number) => new Response('x', { status });

describe('relabelEraraFetch', () => {
  it('passes a 200 through, once, and counts it', async () => {
    const door = vi.fn(async () => res(200));
    const { f, seen } = make(door);
    expect((await f('https://www.e-rara.ch/i3f/v21/1/full/full/0/default.jpg')).status).toBe(200);
    expect(door).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([200]);
  });
  it('hands the door a timeout signal', async () => {
    const door = vi.fn(async (_u: string, init: any) => { expect(init.signal).toBeInstanceOf(AbortSignal); return res(200); });
    await make(door).f('u', { timeout: 1000 });
  });
  it.each([403, 429])('without a control url, stops the run on ONE %i, with no retry', async (status) => {
    const door = vi.fn(async () => res(status));
    const { f } = make(door);
    await expect(f('u')).rejects.toBeInstanceOf(Stop);
    expect(door).toHaveBeenCalledTimes(1);
  });
  it('turns the door\'s latched stop into a run stop', async () => {
    const door = vi.fn(async () => { throw stoppedErr; });
    await expect(make(door).f('u')).rejects.toBeInstanceOf(Stop);
  });
  it('reports other failures as plain errors, not stops', async () => {
    await expect(make(async () => res(500)).f('u')).rejects.toThrow(/http 500/);
    const neterr = make(async () => { throw new Error('ECONNRESET'); }).f('u');
    await expect(neterr).rejects.toThrow('ECONNRESET');
    await expect(neterr).rejects.not.toBeInstanceOf(Stop);
  });
});

describe('relabelEraraFetch: one 403, then one control request (v3#484 inbox 2026-11-20)', () => {
  class Restricted extends Error {}
  const CONTROL = 'https://www.e-rara.ch/i3f/v21/13058182/full/400,/0/default.jpg';
  const withControl = (answers: Record<string, number | Error>) => {
    const calls: string[] = [];
    const door = vi.fn(async (u: string) => { calls.push(u); const a = answers[u] ?? 200; if (a instanceof Error) throw a; return res(a); });
    const seen: number[] = [];
    const f = relabelEraraFetch({ doorFetch: door, isStopped: (e: any) => e?.code === 'ERARA_STOPPED', StopError: Stop, RestrictedError: Restricted, controlUrl: CONTROL, onRequest: (s: number) => seen.push(s) });
    return { f, calls, seen };
  };
  it('control 200: the book is restricted, and nothing more is sent for it until the next book', async () => {
    const { f, calls, seen } = withControl({ a: 403 });
    await expect(f('a')).rejects.toBeInstanceOf(Restricted);
    expect(calls).toEqual(['a', CONTROL]);
    expect(seen).toEqual([403, 200]);
    expect(f.restricted()).toMatch(/403 for this book \(a\) and 200 for the control/);
    await expect(f('b')).rejects.toBeInstanceOf(Restricted);   // the gate's next sample: no network call
    expect(calls).toEqual(['a', CONTROL]);
    f.resetBook();
    expect(f.restricted()).toBeNull();
    expect((await f('b')).status).toBe(200);
    expect(calls).toEqual(['a', CONTROL, 'b']);
  });
  it.each([403, 429, 503])('control %i: the run stops', async (status) => {
    const { f, calls } = withControl({ a: 403, [CONTROL]: status });
    await expect(f('a')).rejects.toBeInstanceOf(Stop);
    expect(calls).toEqual(['a', CONTROL]);
  });
  it('a control that does not answer stops the run', async () => {
    await expect(withControl({ a: 403, [CONTROL]: new Error('ETIMEDOUT') }).f('a')).rejects.toBeInstanceOf(Stop);
  });
  it('a stop the door latches on the control stops the run', async () => {
    await expect(withControl({ a: 403, [CONTROL]: stoppedErr }).f('a')).rejects.toBeInstanceOf(Stop);
  });
  it('a 429 stops the run with no control request', async () => {
    const { f, calls } = withControl({ a: 429 });
    await expect(f('a')).rejects.toBeInstanceOf(Stop);
    expect(calls).toEqual(['a']);
  });
});

describe('undoBookUpdate', () => {
  const COVER = ['thumbnail', 'cover_page'];
  const now = new Date('2026-11-18T00:00:00Z');
  it('unsets the stamp a book did not have, and drops archive_metadata only while it is empty', () => {
    const u = undoBookUpdate({ book_before: { jp2_offset_repaired: null, jp2_offset_post_verdict: null, jp2_offset_method: null }, cover: false }, { coverFields: COVER, now });
    expect(u.update.$set).toEqual({ updated_at: now });
    expect(Object.keys(u.update.$unset).sort()).toEqual(['archive_metadata.jp2_offset_method', 'archive_metadata.jp2_offset_post_verdict', 'archive_metadata.jp2_offset_repaired']);
    expect(u.cleanup.filter).toEqual({ archive_metadata: {} });
    expect(u.cleanup.update).toEqual({ $unset: { archive_metadata: '' } });
  });
  it('restores a stamp the book had, and the cover when the relabel moved it', () => {
    const u = undoBookUpdate({
      book_before: { jp2_offset_repaired: false, jp2_offset_post_verdict: 'shifted', jp2_offset_method: null },
      cover: true, cover_before: { thumbnail: 'https://images.sourcelibrary.org/archived/b/1.jpg', cover_page: null, field_provenance_thumbnail: null },
    }, { coverFields: COVER, now });
    expect(u.update.$set).toMatchObject({ 'archive_metadata.jp2_offset_repaired': false, 'archive_metadata.jp2_offset_post_verdict': 'shifted', thumbnail: 'https://images.sourcelibrary.org/archived/b/1.jpg' });
    expect(u.update.$unset).toEqual({ 'archive_metadata.jp2_offset_method': '', cover_page: '', 'field_provenance.thumbnail': '' });
  });
});
