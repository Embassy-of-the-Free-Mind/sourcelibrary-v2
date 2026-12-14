/**
 * The last-hour runner (v3 #1950): which routes it runs, which stored drafts it corrects, when it may start and must
 * stop, and the line it leaves after a reset. Pure functions of scripts/workers/last-hour-lane.mjs.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .mjs script, no types
import { correctionDraft, draftMatches, opusCells, gate, limitsOf, deadline, rankBooks, outcomeLine, answeredIds, shelveIds } from '../../scripts/workers/last-hour-lane.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BULK = ['gemini-4-hydrogen-low', 'gemini-3.8-flash-low'];
const NOW = Date.parse('2026-12-08T13:00:00Z');
const reset = '2026-12-08T14:00:00Z';

describe('routes it runs', () => {
  it('runs only an Opus correction of a lite or 3 Flash draft', () => {
    expect(correctionDraft('lite>opus')).toBe('lite');
    expect(correctionDraft('3flash>opus')).toBe('flash3');
    for (const r of ['agy-h4-low@4-read', 'gpu>agy-flash-low', 'lite', null, 'opus', 'lite>agy-opus', 'paddle>opus']) expect(correctionDraft(r)).toBeNull();
  });
  it('takes the cells of the live table that bind such a route, and no HOLD or held cell', () => {
    const rows = new Map<string, Record<string, unknown>>([
      ['zh-lite/print', { decision: 'switch (Derek)', route: 'lite>opus', bound_route: 'lite>opus' }],
      ['german-flash3/print', { decision: 'keep', route: '3flash>opus' }],
      ['greek-flash3/print', { decision: 'held', route: '3flash>opus', bound_route: null }],
      ['latin-lite/print', { decision: 'switch', bound_route: 'agy-flash-low@4-read' }],
      ['arabic-flash3/print', { decision: 'HOLD (k/n)', route: '3flash>opus' }],
    ]);
    expect([...opusCells({ rows }).keys()].sort()).toEqual(['german-flash3/print', 'zh-lite/print']);
  });
  it('corrects only the draft the route was measured on: a 3 Flash read, never an agy bulk read', () => {
    expect(draftMatches('flash3', 'gemini-3-flash-preview', BULK)).toBe(true);
    expect(draftMatches('flash3', 'gemini-3.8-flash-low', BULK)).toBe(false);
    expect(draftMatches('flash3', 'gemini-3.1-flash-lite-preview', BULK)).toBe(false);
    expect(draftMatches('lite', 'gemini-3.1-flash-lite-preview', BULK)).toBe(true);
    expect(draftMatches('lite', 'claude-opus-5-5', BULK)).toBe(false);
    expect(draftMatches('lite', null, BULK)).toBe(false);
  });
});

describe('when it may start, and when it stops', () => {
  it('starts in the last hour with week and window room; past 88% only while nobody is on the login (#1950)', () => {
    expect(gate({ week: 80, session: null, resets_at: reset }, { now: NOW }).ok).toBe(true);
    expect(gate({ week: 91, session: null, resets_at: reset }, { now: NOW, check: { state: 'away', why: '' } }).ok).toBe(true);
    expect(gate({ week: 91, session: null, resets_at: reset }, { now: NOW }).ok).toBe(false);
  });
  it('does not start while someone uses the login (5-hour window above 70%)', () => {
    expect(gate({ week: 50, session: 71, resets_at: reset }, { now: NOW }).ok).toBe(false);
    expect(gate({ week: 50, session: 69, resets_at: reset }, { now: NOW, starting: false }).ok).toBe(true);
  });
  it('stops at 99% of the week, at 70% of the window, and once the week has reset', () => {
    expect(gate({ week: 99, session: 0, resets_at: reset }, { now: NOW, starting: false }).ok).toBe(false);
    expect(gate({ week: 50, session: 70, resets_at: reset }, { now: NOW, starting: false }).ok).toBe(false);
    expect(gate({ week: 50, session: 0, resets_at: reset }, { now: Date.parse(reset) + 1 }).ok).toBe(false);
    expect(gate(null).ok).toBe(false);
  });
  it('never runs past the reset, whatever --minutes says', () => {
    expect(deadline({ now: NOW, minutes: 120, resetsAt: reset })).toBe(Date.parse(reset));
    expect(deadline({ now: NOW, minutes: 30, resetsAt: reset })).toBe(NOW + 30 * 60e3);
    expect(deadline({ now: NOW })).toBeNull();
  });
  it('reads one login out of the shared poll', () => {
    const poll = { checked_at: 'x', accounts: [{ email: 'a@x', ok: true, limits: [{ key: 'weekly_all:all', percent: 91, resets_at: reset }, { key: 'weekly_scoped:Fable', percent: 9, resets_at: reset }] }] };
    expect(limitsOf(poll, 'A@x')).toMatchObject({ week: 91, session: null, fable: 9, resets_at: reset });
    expect(limitsOf(poll, 'b@x')).toBeNull();
  });
});

describe('order and outcome', () => {
  type E = { book_id: string; only: string };
  const ids = (r: E[]) => r.map((e) => `${e.book_id}:${e.only[0]}`);
  it('pages without English first, then the most read, the priority rank only as a tie-break', () => {
    const r = rankBooks([
      { book_id: 'c', read_count: 9, pages: 100, en_pages: 100 },
      { book_id: 'b', read_count: 1, pages: 100, en_pages: 90 },
      { book_id: 'a', read_count: 5, pages: 100, en_pages: 0 },
      { book_id: 'd', read_count: 5, pages: 100, en_pages: 50 },
    ], ['d', 'b']);
    expect(ids(r)).toEqual(['d:u', 'a:u', 'b:u', 'c:t', 'd:t', 'b:t']);
  });
  it('fragments, periodical issues and books with printed English wait behind fuller books', () => {
    const r = rankBooks([
      { book_id: 'issue', read_count: 50, pages: 9, en_pages: 0 },
      { book_id: 'paper', read_count: 40, pages: 200, en_pages: 0, title: 'Morgenblatt für gebildete Stände' },
      { book_id: 'bilingual', read_count: 30, pages: 200, en_pages: 0, title: 'Ganita-Sara-Sangraha, with English Translation' },
      { book_id: 'book', read_count: 1, pages: 200, en_pages: 0, title: 'Magia naturalis' },
    ]);
    expect(ids(r)).toEqual(['book:u', 'issue:u', 'paper:u', 'bilingual:u']);
  });
  it('writes the line read back after a reset', () => {
    expect(outcomeLine({ email: 't@x', week: 91, written: { 'opus-correct': 120 }, runId: 'r1', why: 'deadline' }))
      .toBe('last-hour t@x: left at reset 9%, pages written by kind: opus-correct 120 (run r1); ended: deadline');
  });
});

describe('answeredIds (12-10: an expired sign-in failed 2,952 pages and shelved them all)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-'));
  const put = (id: string, outcome: string) => fs.writeFileSync(path.join(dir, `${id}.meta.json`), JSON.stringify({ page_id: id, outcome }));
  put('a', 'corrected'); put('b', 'unchanged'); put('c', 'contain'); put('d', 'no-answer');
  fs.writeFileSync(path.join(dir, 'e.meta.json'), '{not json');
  fs.writeFileSync(path.join(dir, 'f.txt'), '');
  it('counts an answer of any kind, never a failed call or an unreadable meta', () => {
    expect([...answeredIds(dir)].sort()).toEqual(['a', 'b', 'c']);
  });
  it('a chunk where every call failed has no answered page', () => {
    const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-'));
    for (const id of ['x', 'y']) fs.writeFileSync(path.join(d2, `${id}.meta.json`), JSON.stringify({ outcome: 'no-answer' }));
    expect(answeredIds(d2).size).toBe(0);
    expect(shelveIds(d2).size).toBe(0);  // nothing shelved: the pages are read again by a later run
  });
  it('in a chunk where the reader answered, its no-answer pages are a page problem and are shelved too', () => {
    // (#2319 read: otherwise a genuinely unanswerable page is re-read by every run)
    expect([...shelveIds(dir)].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});
