/**
 * Leftover-week translation (v3 #633): when a login may be used, which books and pages are taken, and what the check
 * before writing decides. Pure functions of scripts/workers/leftover-translate.mjs and spare-lane.py leftover_due().
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .mjs script, no types
import { leftoverGate, slotOf, onePerWork, rejected, enoughChecked, checkDraw, checkRow, bookState, pageLanguage, rowLanguage, paceRun, pppEstimate, pagesSinceReading, RUN_MAX_PAGES, RUN_PACE_MAX_PAGES, LEFTOVER_STOP_PCT, LEFTOVER_FROM_H, LEFTOVER_TO_H, SLOT_H } from '../../scripts/workers/leftover-translate.mjs';
// @ts-expect-error -- plain .mjs script, no types
import { boxLogins } from '../../scripts/workers/last-hour-lane.mjs';
// @ts-expect-error -- plain .mjs script, no types
import { translateLaneForBook } from '../../scripts/lib/translate-core.mjs';

const NOW = Date.parse('2026-12-13T12:00:00Z');
const at = (h: number) => new Date(NOW + h * 3600e3).toISOString();
const gate = (week: number | null, h: number, session: number | null = null) => leftoverGate({ week, session, resets_at: at(h) }, { now: NOW }).ok;

describe('when a login may be used', () => {
  it('only in its last 48 hours, and never in the final hour', () => {
    expect([49, 47, 2, 0.9, -1].map((h) => gate(40, h))).toEqual([false, true, true, false, false]);
  });
  it('never into the last 10% of a week, with two points to spare for an old reading (#1952)', () => {
    expect([87, 88, 90, 99].map((w) => gate(w, 20))).toEqual([true, false, false, false]);
  });
  it('not on an unknown reading, and not while a person uses the login', () => {
    expect(gate(null, 20)).toBe(false);
    expect(leftoverGate(null).ok).toBe(false);
    expect(gate(40, 20, 75)).toBe(false);
  });
  it('one slot every three hours', () => {
    expect([slotOf(NOW), slotOf(NOW + 2.9 * 3600e3), slotOf(NOW + 3 * 3600e3)]).toEqual(['2026-12-13T12', '2026-12-13T12', '2026-12-13T15']);
  });
  it('the scheduler holds the same bars as the runner', () => {
    const code = `
import importlib.util, json, datetime as dt
spec = importlib.util.spec_from_file_location("spare_lane", "scripts/workers/spare-lane.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.NOW = dt.datetime(2026, 12, 13, 13, 30, tzinfo=dt.timezone.utc)
rows = [("a@x", 40, 47), ("b@x", 40, 49), ("c@x", 88, 20), ("d@x", 40, 1), ("e@x", 40, 20), ("f@x", None, 20)]
poll = {"accounts": [{"email": e, "ok": True, "limits": [{"key": "weekly_all:all", "percent": p, "resets_at": (m.NOW + dt.timedelta(hours=h)).isoformat()}]} for e, p, h in rows]}
due = m.leftover_due([("/r/" + e, e) for e, p, h in rows], poll, {"e@x|2026-12-13T12": {}})
print(json.dumps({"act": {d["email"]: d["act"] for d in due}, "until": due[0]["until"], "bars": [m.LEFTOVER_STOP_PCT, m.LEFTOVER_FROM_S / 3600, m.LEFTOVER_TO_S / 3600, m.LEFTOVER_SLOT_H]}))`;
    const r = spawnSync('python3', ['-c', code], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    const o = JSON.parse(r.stdout.trim().split('\n').pop()!);
    expect(o.bars).toEqual([LEFTOVER_STOP_PCT, LEFTOVER_FROM_H, LEFTOVER_TO_H, SLOT_H]);
    expect(o.act).toEqual({ 'a@x': 'schedule', 'b@x': 'wait', 'c@x': 'wait', 'd@x': 'wait', 'e@x': 'done' });
    expect(Date.parse(o.until)).toBe(Date.parse('2026-12-15T11:30:00Z'));
  });
});

describe('how many pages a run takes (#1950 pace)', () => {
  it('more than the floor when the week cannot reach the stop at the floor, never past the ceiling', () => {
    // an account with no measured run of its own: the floor, whatever is left
    expect(paceRun({ week: 10, hoursLeft: 20, ppp: null }).pages).toBe(RUN_MAX_PAGES);
    expect(paceRun({ week: 86, hoursLeft: 20, ppp: null }).pages).toBe(56);
    // 26% used, 47 h left: 15 slots; 62 points at 35 a point = 2,170 pages, 145 a slot -> the floor
    expect(paceRun({ week: 26, hoursLeft: 47, ppp: 35 }).pages).toBe(RUN_MAX_PAGES);
    // 10% used, 20 h left: 6 slots; 78 points at 50 = 3,900 pages, 650 a slot -> the ceiling
    expect(paceRun({ week: 10, hoursLeft: 20, ppp: 50 }).pages).toBe(RUN_PACE_MAX_PAGES);
    // 40% used, 10 h left: 3 slots; 48 x 35 = 1,680 -> 560 a slot
    expect(paceRun({ week: 40, hoursLeft: 10, ppp: 35 }).pages).toBe(560);
  });
  it('never more than 80% of what its own estimate says is left below 88%, so an old reading cannot carry it into the reserve', () => {
    expect(paceRun({ week: 85, hoursLeft: 30, ppp: 35 }).pages).toBe(84);
    expect(paceRun({ week: 88, hoursLeft: 30, ppp: 35 }).pages).toBe(0);
    expect(paceRun({ week: 95, hoursLeft: 30, ppp: 35 }).pages).toBe(0);
  });
  it('pages per point from the lane\'s own runs (the lower median): recorded start and end, else consecutive runs of one account', () => {
    const t = (h: number) => new Date(Date.parse('2026-12-11T12:00:00Z') + h * 3600e3).toISOString();
    expect(pppEstimate([[{ at: t(0), week_pct: 78, written: 147 }, { at: t(2.5), week_pct: 82, written: 146 }, { at: t(5.5), week_pct: 87, written: 146 }]])).toBe(29);
    expect(pppEstimate([[{ at: t(0), week_start: 20, week_end: 24, written: 200 }]])).toBe(50);
    // a run 20 h after the last is not paired with it; nothing measured -> not measured
    expect(pppEstimate([[{ at: t(0), week_pct: 50, written: 100 }, { at: t(20), week_pct: 70, written: 100 }]])).toBeNull();
    expect(pppEstimate([])).toBeNull();
  });
  it('goes on only while the usage reading is no older than the last 150 pages', () => {
    const m = [{ at: '2026-12-13T12:00:00Z', taken: 0 }, { at: '2026-12-13T12:05:00Z', taken: 24 }, { at: '2026-12-13T12:10:00Z', taken: 48 }];
    expect(pagesSinceReading(m, 72, '2026-12-13T12:06:00Z')).toBe(48);
    expect(pagesSinceReading(m, 72, '2026-12-13T11:50:00Z')).toBe(72);
    expect(pagesSinceReading(m, 72, '2026-12-13T12:11:00Z')).toBe(24);
  });
});

describe('which login folder', () => {
  it('passes over a folder whose sign-in has run out, for the same account signed in elsewhere', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'logins-'));
    for (const [d, end] of [['.claude-derek', NOW - 1e10], ['.claude-team', Date.now() + 1e9], ['.claude-old', undefined]] as const) {
      fs.mkdirSync(path.join(home, d));
      fs.writeFileSync(path.join(home, d, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: d === '.claude-old' ? 'o@x' : 'd@x' } }));
      fs.writeFileSync(path.join(home, d, '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshTokenExpiresAt: end } }));
    }
    const want = [['.claude-old', 'o@x'], ['.claude-team', 'd@x']];
    expect(boxLogins(home).map((l: { dir: string; email: string }) => [path.basename(l.dir), l.email])).toEqual(want);
    const code = `import importlib.util, json, os
spec = importlib.util.spec_from_file_location("spare_lane", "scripts/workers/spare-lane.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
print(json.dumps([[os.path.basename(d), e] for d, e in m.box_logins(${JSON.stringify(home)})]))`;
    expect(JSON.parse(spawnSync('python3', ['-c', code], { encoding: 'utf8' }).stdout)).toEqual(want);
    fs.rmSync(home, { recursive: true });
  });
});

describe('which books', () => {
  it('only a row with a tested leftover reader: Latin and German (#1950 cell), not French or Greek, and not a BPH book', () => {
    const left = (b: Record<string, unknown>) => translateLaneForBook(b).row?.leftover?.engine ?? null;
    expect(left({ language: 'Latin', title: 'De musica' })).toBe('claude-opus-5-5');
    expect(translateLaneForBook({ language: 'Latin', title: 'De musica' }).engine).not.toBe('claude-opus-5-5');
    expect(left({ language: 'French', title: 'x' })).toBeNull();
    expect(left({ language: 'German', title: 'x' })).toBe('claude-opus-5-5');
    expect(translateLaneForBook({ language: 'German', title: 'x' }).engine).not.toBe('claude-opus-5-5');
    expect(left({ language: 'Greek', title: 'x' })).toBeNull();  // the Greek cell was NOT SHOWN (#1950)
    expect(left({ language: 'Latin', title: 'x', image_source: { provider: 'bph' } })).toBeNull();
  });
  it('held for the CLI lane or under no hold; never another hold, a loop quarantine, a failure, or attention for a reason about the text (#1950)', () => {
    const st = (pipeline_auto: Record<string, unknown> | undefined) => bookState({ pipeline_auto }, 'translate-cli-7075', 'held');
    expect(st({ status: 'held', hold: { reason: 'translate-cli-7075' } })).toMatchObject({ ok: true, kind: 'held' });
    expect(st(undefined)).toMatchObject({ ok: true, kind: 'unheld' });
    expect(st({ status: 'ocr_complete' })).toMatchObject({ ok: true, kind: 'unheld' });
    expect(st({ status: 'complete', hold: null })).toMatchObject({ ok: true, kind: 'unheld' });
    expect(st({ status: 'needs_attention', error: 'Very low OCR coverage: 19/540 (3.5%)' })).toMatchObject({ ok: true, kind: 'unheld' });
    expect(st({ status: 'held', hold: { reason: 'scans-only-publish-7176' } }).ok).toBe(false);
    expect(st({ status: 'ocr_complete', hold: { reason: 'leaf-shift-5021' } }).ok).toBe(false);
    expect(st({ status: 'held' }).ok).toBe(false);
    expect(st({ status: 'loop_quarantine_hold' }).ok).toBe(false);
    expect(st({ status: 'failed' }).ok).toBe(false);
    expect(st({ status: 'needs_attention', error: 'Translation loop detected' }).ok).toBe(false);
    expect(st({ status: 'needs_attention' }).ok).toBe(false);
  });
  it('only pages written in the language the reader was tested on, whatever the book is labelled (#1950)', () => {
    expect(pageLanguage('Verùm quia id sponte non faciunt, sed iussu dominorum, nec ipsis inde emolumentum prouenit, non censent eos esse')).toBe('latin');
    expect(pageLanguage('tranſacto, lite non ſopitâ, rata manet ſententia, quod ad ex ut tamen')).toBe('latin');
    expect(pageLanguage('[A large triangular diagram (pyramid) representing the first Metaphysical Class.] The figure shows the soul and its parts, which are ranged by the author')).toBe('english');
    expect(pageLanguage('les parties de la terre est augmentée, la terre se désagrège complètement, et cela par suite de l\'air qui écarte les molécules')).toBe('french');
    expect(pageLanguage('Ἄνδρα μοι ἔννεπε, Μοῦσα, πολύτροπον, ὃς μάλα πολλὰ πλάγχθη, ἐπεὶ Τροίης ἱερὸν πτολίεθρον ἔπερσεν')).toBe('greek');
    expect(pageLanguage('Die Wasser, welche aus den Quellen hervor brudeln, sind nicht alle von einer Art, und es wird auch gezeiget, dass sich')).toBe('german');
    expect(pageLanguage('Fortegnelse over de Bøger, som tilhøre Logen, og af hvilke en Deel ere skjænkede af Brødrene, samt efter Brødrenes Ønske paa ny ikke')).toBe('danish');
    expect(pageLanguage('Het is niet zoo, dat de mensch uit zijn natuur geen kennis van God heeft, maar hij wordt door de genade')).toBe('dutch');
    expect(pageLanguage('<page-type>blank')).toBeNull();
    expect(pageLanguage('DEVS A Animæ B')).toBeNull();
    expect(rowLanguage({ language: 'Latin; Greek' })).toBe('latin');
  });
  it('one scan per work, none already readable in another edition, fewest pages first', () => {
    const r = onePerWork([
      { book_id: 'big', work_id: 'w1', pages: 900 }, { book_id: 'scan1', work_id: 'w2', pages: 86, translated: 3 },
      { book_id: 'scan2', work_id: 'w2', pages: 80, translated: 9 }, { book_id: 'dup', work_id: 'w3', pages: 5 }, { book_id: 'solo', work_id: null, pages: 4 },
    ], new Map([['w3', new Set(['other'])], ['w1', new Set(['big'])]]));
    expect(r.books.map((b: { book_id: string }) => b.book_id)).toEqual(['solo', 'scan2', 'big']);
    expect(r.skipped).toEqual({ other_edition_readable: 1, second_scan: 1 });
  });
});

describe('the check before writing', () => {
  const v = (accept: boolean, ...d: Array<[string, string]>) => ({ accept, fidelity: 3, defects: d.map(([c, severity]) => ({ class: c, severity, quote: 'q', what: 'w' })), reader_note: 'n' });
  it('keeps out wrong text the judge would not publish, and any other leaf', () => {
    expect(rejected(v(false, ['T9', 'wrong_text']))).toBe(true);
    expect(rejected(v(true, ['T9', 'wrong_text']))).toBe(false);
    expect(rejected(v(false, ['T9', 'misleads']))).toBe(false);
    expect(rejected(v(true, ['I1', 'cosmetic']))).toBe(true);
  });
  it('one readable page of three does not vouch for a book', () => {
    const enough = (drawn: number, usable: number, judged: number) => enoughChecked({ drawn, usable, judged });
    expect([enough(3, 3, 3), enough(3, 2, 2), enough(3, 1, 1), enough(3, 3, 2), enough(1, 1, 1)]).toEqual([true, true, false, false, true]);
  });
  it('takes one page from each third, with a real body where there is one', () => {
    const pages = Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, chars: i % 2 ? 900 : 10 }));
    const d = checkDraw(pages).map((p: { id: string; chars: number }) => [Math.floor(Number(p.id.slice(1)) / 10), p.chars]);
    expect(d).toEqual([[0, 900], [1, 900], [2, 900]]);
    expect(checkDraw(pages.slice(0, 2))).toHaveLength(2);
  });
  it('records a row recordPageVerdicts accepts: serious exactly when it has a finding', () => {
    expect(checkRow({ page_id: 'p', verdict: v(true), ocr: 'o', text: 't' })).toMatchObject({ outcome: 'clean', page_verdict: 'show', errors: [] });
    expect(checkRow({ page_id: 'p', verdict: v(false, ['O6', 'wrong_text']), ocr: 'o', text: 't' })).toMatchObject({ outcome: 'serious', page_verdict: 'fix', note: 'not written: n' });
    expect(checkRow({ page_id: 'p', verdict: v(true, ['T6', 'cosmetic']), ocr: 'o', text: 't' })).toMatchObject({ outcome: 'minor', page_verdict: 'show' });
  });
});
