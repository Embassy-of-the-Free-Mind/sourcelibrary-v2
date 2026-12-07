// #406: a page that was never read is not ledgered as tried for ever (cli-ocr-lane.mjs NOT READ IS NOT TRIED), a
// requested page the re-read never takes goes to the refused-page route, and the lane's closing line names a blocker
// for every book that wrote nothing.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { notRead, ledgerOutcome, ledgerApply, readerImageSetWait, NOT_READ_TRIES } from '../../scripts/batch/cli-ocr-lane.mjs';
import { rereadRefuses, closingBlockers, refusedRoute, serveRefused, ledgerSkip } from '../../scripts/batch/reader-request-lane.mjs';
import { ledgerYield } from '../../scripts/lib/router-binding.mjs';

describe('notRead / ledgerOutcome', () => {
  it('names the reasons that mean no read happened', () => {
    for (const why of ['not_read', 'cli exit -9', 'cli exit 3', 'no image fetched',
      'the model never opened the page image (every read_file/view_file denied): not a read of this leaf',
      'a denied image read (the model asked for the page image under another path): 13 of 14 such reads were invented pages (#5309)']) {
      expect(notRead(why), why).toBe(true);
      expect(ledgerOutcome(why, 'other')).toBe('not_read');
    }
  });
  it('leaves a read that happened to the mode', () => {
    for (const why of ['written', 'corrector: UNCHANGED (the draft stands)', 'empty read (refusal or blank)', "letters outside the book's scripts",
      'only 25% of its words are in the stored read: check by eye', 'not_read_by_eye', 'reply wrapper: reply cut before <<<END>>>']) {
      expect(notRead(why), why).toBe(false);
    }
    expect(ledgerOutcome('written', 'written')).toBe('written');
    expect(ledgerOutcome(undefined, 'other')).toBe('other');
  });
});

describe('ledgerApply', () => {
  const run = (rows: Array<Record<string, unknown>>) => { const set = new Set<string>(), counts = new Map<string, number>(); for (const r of rows) ledgerApply(set, counts, r); return set; };
  it('a tried page is skipped at once', () => {
    expect(run([{ page_id: 'a', outcome: 'other', why: 'x' }]).has('a')).toBe(true);
    expect(run([{ page_id: 'a', outcome: 'written' }]).has('a')).toBe(true);
  });
  it('a page never read is taken again until NOT_READ_TRIES runs said so', () => {
    const rows = Array.from({ length: NOT_READ_TRIES - 1 }, () => ({ page_id: 'a', outcome: 'not_read', why: 'cli exit -9' }));
    expect(run(rows).has('a')).toBe(false);
    expect(run([...rows, { page_id: 'a', outcome: 'not_read', why: 'cli exit -9' }]).has('a')).toBe(true);
  });
  it('released takes a page out and resets its not-read count', () => {
    const nr = { page_id: 'a', outcome: 'not_read', why: 'not_read' };
    expect(run([{ page_id: 'a', outcome: 'other', why: 'not_read' }, { page_id: 'a', outcome: 'released' }]).has('a')).toBe(false);
    expect(run([nr, nr, { page_id: 'a', outcome: 'released' }, nr, nr]).has('a')).toBe(false);
  });
  it('old rows that say not_read under outcome other stay ledgered (ended lanes are not rewritten)', () => {
    expect(run([{ page_id: 'a', outcome: 'other', why: 'not_read' }]).has('a')).toBe(true);
  });
  it('ignores a row with no page', () => {
    expect(run([{ outcome: 'other' }]).size).toBe(0);
  });
});

describe('readerImageSetWait', () => {
  it('reads the reader\'s kept verdict for the book', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'isw-'));
    expect(readerImageSetWait(dir, 'b1')).toBe(null);
    fs.writeFileSync(path.join(dir, 'image-set.json'), JSON.stringify({ b1: { verdict: 'stopped' }, b2: { verdict: 'aligned' } }));
    expect(readerImageSetWait(dir, 'b1')).toMatch(/e-rara's stop is latched/);
    expect(readerImageSetWait(dir, 'b2')).toBe(null);
    fs.rmSync(dir, { recursive: true });
  });
});

describe('ledgerYield skips not_read rows', () => {
  it('a page never read is not a page tried', () => {
    const text = [{ page_id: 'a', outcome: 'written' }, { page_id: 'b', outcome: 'not_read' }, { page_id: 'b', outcome: 'not_read' }, { page_id: 'c', outcome: 'other' }].map((r) => JSON.stringify(r)).join('\n');
    const y = ledgerYield(text);
    expect(y.tried).toBe(2);
    expect(y.written).toBe(1);
  });
});

describe('rereadRefuses (#406, Von zauberey p5)', () => {
  const body = 'x'.repeat(400);
  it('a page tagged handwritten, or short, is one the re-read never takes', () => {
    expect(rereadRefuses({ ocr: { data: `<script>handwritten</script>\n${body}` } })).toMatch(/handwritten/);
    expect(rereadRefuses({ ocr: { data: '<script>printed</script> short' } })).toMatch(/300/);
  });
  it('a printed or mixed page of any length the re-read takes is not', () => {
    expect(rereadRefuses({ ocr: { data: `<script>printed</script>\n${body}` } })).toBe(null);
    expect(rereadRefuses({ ocr: { data: `<script>mixed</script>\n${body}` } })).toBe(null);
  });
  it('the German manuscript leaf gets the untested route: agy, then Opus', () => {
    const r = refusedRoute({ book: { language: 'German' }, page: { ocr: { data: `<script>handwritten</script>\n${body}` } }, table: { rows: new Map() } });
    expect(r.cell).toBe('german-lite/manuscript');
    expect(r.readers).toEqual(['agy', 'opus']);
  });
});

describe('closingBlockers', () => {
  it('names every book that wrote nothing, with its reason', () => {
    const books = [
      { book: 'a', title: 'Trois traitez', ocr: 0, translated: 0, reread: 0, note: 'OCR-first gate: 5 page(s) still on Flash-Lite OCR: re-read held back: e-rara' },
      { book: 'b', title: 'Von zauberey', ocr: 0, translated: 0, reread: 0, lite_waiting: '3 page(s) still on Flash-Lite OCR' },
      { book: 'c', title: 'Prashna', ocr: 0, translated: 0, reread_skip: 'the re-read serves Latin, German and French print, not Sanskrit' },
      { book: 'd', title: 'Served', ocr: 1, translated: 1 },
      { book: 'e', title: 'Done already', ocr: 0, translated: 0, done_already: true },
      { book: 'f', title: 'Quiet', ocr: 0, translated: 0 },
    ];
    const out = closingBlockers(books);
    expect(out).toHaveLength(4);
    expect(out[0]).toMatch(/^Trois traitez: .*e-rara/);
    expect(out[1]).toMatch(/^Von zauberey: 3 page/);
    expect(out[2]).toMatch(/not Sanskrit/);
    expect(out[3]).toMatch(/no reason recorded/);
  });
});

describe('serveRefused asks the image-set gate first (#406)', () => {
  const call = async (verdict: string) => {
    const out: Record<string, unknown> = {};
    let ran = 0;
    const r = await serveRefused(null, [{ id: 'p5', page_number: 5 }], { book: { id: 'b' }, dir: '/nonexistent', out, exec: () => { ran++; return 0; }, job: 'j', APPLY: true, fromFeedback: '', label: 'b', imageSet: async () => ({ verdict }) });
    return { r, out, ran };
  };
  it('a book held for a latched source stop is not read, and says why', async () => {
    const { r, out, ran } = await call('stopped');
    expect(r).toBe('held');
    expect(ran).toBe(0);
    expect(out.refused_note).toMatch(/not read, the image-set check needs its source/);
  });
  it('a shifted book is not read either', async () => {
    const { r, ran } = await call('shifted');
    expect(r).toBe('held');
    expect(ran).toBe(0);
  });
});

describe('reader-request ledgerSkip honours released rows (#406)', () => {
  const now = Date.parse('2026-12-02T19:00:00Z');
  it('a released page is tried again at once; a later try ledgers it again', () => {
    const tried = { page_id: 'p5', at: '2026-12-02T18:35:03Z', stage: 'refused' };
    expect(ledgerSkip([tried], { now }).skip.has('p5')).toBe(true);
    const rel = { page_id: 'p5', outcome: 'released', at: '2026-12-02T18:40:00Z' };
    expect(ledgerSkip([tried, rel], { now }).skip.has('p5')).toBe(false);
    expect(ledgerSkip([rel, tried], { now }).skip.has('p5')).toBe(false);   // order in the file does not matter, the time does
    expect(ledgerSkip([tried, rel, { ...tried, at: '2026-12-02T18:50:00Z' }], { now }).skip.has('p5')).toBe(true);
  });
  it('a failed check is not a hold', async () => {
    const out: Record<string, unknown> = {};
    const r = await serveRefused(null, [], { book: { id: 'b' }, dir: '/nonexistent', out, exec: () => 0, job: 'j', APPLY: true, fromFeedback: '', label: 'b', imageSet: async () => { throw new Error('boom'); } }).catch((e: Error) => e);
    expect(r).not.toBe('held');
  });
});
