/**
 * The daily snapshot (v3#1657): Derek's one daily progress message. It printed "Gemini spend: $0.00" for three weeks
 * because it summed batch_jobs, which nothing has written since 2026-11-11, and a "Batch jobs" section that could only
 * read 0. These tests pin (1) that no section reads a retired collection, with a negative control that the detector
 * catches the old code; (2) the order and the arithmetic of the message from fixtures; (3) that node itself loads the
 * script (vitest's transform accepts code that node rejects at load, tests-that-are-not-guards.md).
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
// @ts-expect-error — .mjs without types
import * as S from '../../scripts/workers/daily-health-snapshot.mjs';
import { LIKELY_HUMAN_METHOD } from '../../scripts/lib/likely-human.mjs';

const SCRIPT = path.resolve(__dirname, '../../scripts/workers/daily-health-snapshot.mjs');

/** Every collection a source file opens by name: db.collection('x') / .collection("x"). */
function collectionsRead(src: string): string[] {
  return [...src.matchAll(/\.collection\(\s*['"`]([\w.-]+)['"`]\s*\)/g)].map((m) => m[1]);
}
const retiredIn = (src: string) => collectionsRead(src).filter((c) => c in S.RETIRED_SOURCES);

describe('no section reads a retired collection', () => {
  it('batch_jobs is listed as retired, with the reason', () => {
    expect(S.RETIRED_SOURCES.batch_jobs).toMatch(/2026-11-11/);
  });

  it('the script opens no retired collection', () => {
    // SNAPSHOT_SCRIPT_UNDER_TEST: point this one test at another copy (the negative control in the PR runs it on main's).
    const src = fs.readFileSync(process.env.SNAPSHOT_SCRIPT_UNDER_TEST || SCRIPT, 'utf8');
    expect(collectionsRead(src).length).toBeGreaterThan(3); // the detector sees the script's real reads
    expect(retiredIn(src)).toEqual([]);
  });

  it('negative control: the detector catches the code this PR removed', () => {
    // Verbatim from the script on main before #1657 (the Gemini line and the Batch jobs section).
    const old = `
      const [batchSaved, batchFailed] = await Promise.all([
        db.collection('batch_jobs').countDocuments({ status: 'saved', completed_at: { $gte: oneDayAgo } }),
      ]);
      const r = await db.collection('batch_jobs').aggregate([{ $match: { created_at: { $gte: since } } }]).toArray();`;
    expect(retiredIn(old)).toEqual(['batch_jobs', 'batch_jobs']);
  });
});

// ── the message from fixtures: the 2026-12-03 figures

const states = (c: number, r: number, o: number, s: number, n: number) => ({
  complete: { books: c, held: 3981 }, readable: { books: r, held: 5398 }, original: { books: o, held: 21658 },
  scans: { books: s, held: 17010 }, no_pages: { books: n, held: 1 },
});
const facts = (over: Record<string, unknown> = {}) => ({
  today: '2026-12-03',
  yesterday: '2026-12-02',
  readerStates: { day: '2026-12-03', total: 71741, states: states(18823, 10899, 24808, 17114, 97), change: { from_day: '2026-12-02', entered: 585, left: 2, net: 583 } },
  readerStatesPrev: { day: '2026-12-02', total: 71720, states: states(18240, 10889, 25319, 17175, 97) },
  pagesYesterday: { ocr: 109628, translated: 52533, source: 'corpus report' },
  catalogue: {
    records: 600879, noPages: 27490, allOcr: 11454362, allTranslated: 6444853,
    live: { books: 71741, pages: 17930586, ocr: 9438328, translated: 6127050 },
    hidden: { books: 87924, pages: 0, ocr: 0, translated: 0 }, notFetched: { books: 413724, pages: 0, ocr: 0, translated: 0 },
  },
  signups: { day: 81, verified: 32, total: 9494 },
  spend: { rows: [
    { day: '2026-12-01', status: 'PASS', line: 'spend check: PASS — $8.34 paid yesterday', checks: { ledger: { paid_usd: 8.34 } } },
    { day: '2026-12-02', status: 'PASS', line: 'spend check: PASS — $12.81 paid yesterday', checks: { ledger: { paid_usd: 12.81 } } },
  ] },
  crons: { failed: [] },
  uptime: { endpoints: [{ endpoint: 'api', ok: 288, total: 288 }, { endpoint: 'health', ok: 288, total: 288 }] },
  db: { grade: 'healthy', measuredAt: '07:56 UTC' },
  ...over,
});

describe('composeSnapshot', () => {
  const msg: string = S.composeSnapshot(facts());

  it('leads with yesterday, one UTC day: books complete, pages OCR\'d, pages translated', () => {
    expect(msg.split('\n')[0]).toBe("12-02: +583 books complete · 109,628 pages OCR'd · 52,533 translated");
  });

  it('puts the sections in the order of #1657: library, pages, catalogue, readers, money', () => {
    const at = (s: string) => msg.indexOf(s);
    const order = ['live books', 'Pages: 17,930,586', 'Whole catalogue', 'Signups', 'Gemini, metered'].map(at);
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('gives each reader state its change since the previous count', () => {
    expect(msg).toContain('Complete: 18,823 (+583)');
    expect(msg).toContain('Original text: 24,808 (−511)');
    expect(msg).toContain('Readable in English or complete: 29,722 (+593)');
    expect(msg).toContain('Held out of every lane: 48,048');
  });

  it('gives the live pages with their share of the live library, not of every record', () => {
    expect(msg).toContain("Pages: 17,930,586 · OCR'd 9,438,328 (53%) · in English 6,127,050 (34%)");
    expect(msg).not.toMatch(/Coverage|9\.3%/);
  });

  it('labels the catalogue by what each part is, and the parts add up', () => {
    expect(msg).toContain('600,879 records = 71,741 live · 87,924 hidden with pages · 413,724 listed, not yet fetched · 27,490 without pages');
    expect(71741 + 87924 + 413724 + 27490).toBe(600879);
  });

  it('says how many signups verified an email', () => {
    expect(msg).toContain('Signups 12-02: 81, 32 with a verified email · 9,494 accounts');
  });

  it('reads money from the spend check rows: yesterday and the month so far', () => {
    expect(msg).toContain('Gemini, metered: $12.81 on 12-02 · $21.15 in December so far');
    expect(msg).not.toMatch(/Batch|batch_jobs/);
  });

  it('is one line when everything is fine', () => {
    expect(msg).not.toContain('Not fine');
    expect(msg.trim().split('\n').at(-1)).toMatch(/all fine/);
  });

  it('lists what is not fine, each with its owner', () => {
    const bad = S.composeSnapshot(facts({
      crons: { failed: [{ cron: 'display-backfill', runs: 46, failed: 14 }, { cron: 'mystery', runs: 2, failed: 1 }] },
      uptime: { endpoints: [{ endpoint: 'embed_bph', ok: 287, total: 288 }] },
      db: { grade: 'degraded', measuredAt: '07:56 UTC' },
      spend: { rows: [{ day: '2026-12-02', status: 'FAIL', line: 'spend check: FAIL — $12.81 paid yesterday, 0.0% waste · R2 at ceiling', checks: { ledger: { paid_usd: 12.81 } } }] },
    }));
    expect(bad).toContain('⚠️ Not fine');
    expect(bad).toContain('display-backfill: 14 of 46 runs failed in 24 h (#1637)');
    expect(bad).toContain('mystery: 1 of 2 runs failed in 24 h (no owner issue)');
    expect(bad).toContain('site embed_bph: 287 of 288 checks OK in 24 h'); // 99.7 % no longer rounds to a ✓ 100 %
    expect(bad).toContain('DB grade degraded');
    expect(bad).toContain('spend check FAIL on 12-02: R2 at ceiling (v2#5743, /admin/work)');
    expect(bad).toContain('$12.81 in December so far, 1 of 2 days recorded');
  });

  it('prints a source it could not read as not read, never as 0', () => {
    const m = S.composeSnapshot(facts({ pagesYesterday: { error: 'timeout' }, spend: { rows: [] }, signups: { error: 'down' } }));
    expect(m.split('\n')[0]).toBe("12-02: +583 books complete · ? pages OCR'd · ? translated");
    expect(m).toContain('could not read pages per day: timeout');
    expect(m).toContain('no spend check row for 12-02');
    expect(m).toContain('Signups: not read');
    expect(m).not.toMatch(/\$0\.00/);
  });
});

describe('helpers', () => {
  it('takes yesterday from the corpus report only once the report has passed that day', () => {
    const rows = [{ day: '2026-12-02', pages: 100 }, { day: '2026-12-02', pages: 9 }, { day: '2026-12-03', pages: 5 }];
    expect(S.corpusPagesOn({ generated_at: '2026-12-03T02:50:00Z', ocr_per_day: rows, translated_per_day: rows }, '2026-12-02')).toEqual({ ocr: 109, translated: 109 });
    expect(S.corpusPagesOn({ generated_at: '2026-12-02T23:50:00Z', ocr_per_day: rows, translated_per_day: rows }, '2026-12-02')).toBeNull();
  });
  it('counts the month of yesterday, so on the 1st it gives the month just ended', () => {
    const r = S.monthToDate([{ day: '2026-11-29', checks: { ledger: { paid_usd: 3.49 } } }, { day: '2026-11-30', checks: { ledger: { paid_usd: 50.55 } } }], '2026-11-30');
    expect(r).toMatchObject({ month: 'November', usd: 54.04, days: 2, of: 30 });
    expect(S.dayBefore('2026-12-01')).toBe('2026-11-30');
  });
});

// ── v3#1683: read, requests, text, keep going, front door. Fixtures are the 2026-12-03 figures.

const series = (day: string, n: number, f: (d: string, i: number) => number) => Object.fromEntries(S.daysBefore(day, n).concat(day).map((d: string, i: number) => [d, f(d, i)]));
const more = (over: Record<string, unknown> = {}) => facts({
  readers: { day: '2026-12-02', people: 1147, pages: 16756, avg7: { people: 1341, pages: 16418 } },
  topBooks: { day: '2026-12-02', books: [{ id: 'a', title: 'Picatrix (Ghāyat al-Ḥakīm)', people: 16 }, { id: 'b', title: 'Utriusque Cosmi Historia Vol. 1', people: 14 }, { id: 'c', title: 'Liber C', people: 12 }] },
  feedback: { open: 78, counts: { routed: 67, waiting: 6, new: 3, untriaged: 2 }, closed: 4, declined: 0, closedAvg7: 14, oldest: '2026-07-09T11:18:53.316Z' },
  quality: { day: '2026-12-03', failed: 7, n: 90, avg7: 7, medians: { Latin: 0.012, 'Chinese MS': 0.064, English: 0.003 } },
  runway: { day: '2026-12-03', readyOcr: 586769, ocrPace: 44166, paceDays: 6, ocrDays: 13.3, ocrDaysAvg7: 14.1 },
  subs: { claude: { used: 0.382, gone: 0.6, accounts: 5, of: 5 }, agy: { used: 0.695, gone: 0.26, pools: 4 } },
  frontDoor: {
    day: '2026-12-02',
    peopleShare: series('2026-12-02', 14, () => 0.9),
    x5: series('2026-12-02', 14, () => 400),
    readerErrors: series('2026-12-02', 14, () => 200),
  },
  ...over,
});

describe('the v3#1683 lines', () => {
  const msg: string = S.composeSnapshot(more());
  const newLines = (m: string) => m.split('\n').filter((l) => /^(👀|  Most read|✉️|🔎|⏳)/.test(l) || /front door/.test(l));

  it('adds at most six lines, after the catalogue and before signups', () => {
    expect(newLines(msg).length).toBeLessThanOrEqual(6);
    expect(msg.indexOf('Whole catalogue')).toBeLessThan(msg.indexOf('👀 Read'));
    expect(msg.indexOf('⏳')).toBeLessThan(msg.indexOf('👥 Signups'));
    const withFrontDoor = S.composeSnapshot(more({ frontDoor: { day: '2026-12-02', peopleShare: { ...series('2026-12-02', 14, () => 0.9), '2026-12-02': 0.45 }, x5: {}, readerErrors: {} } }));
    expect(newLines(withFrontDoor).length).toBe(6);
  });

  it('readers: people and page views, each with its 7-day average; not read when the snapshot fails', () => {
    expect(msg).toContain('👀 Read 12-02: 1,147 likely people (avg 1,341) · 16,756 page views (avg 16,418)');
    const m = S.composeSnapshot(more({ readers: { error: 'metrics_snapshot last written 2026-12-01 05:45' } }));
    expect(m).toContain('👀 Readers: not read');
    expect(m).toContain('could not read readers: metrics_snapshot last written');
    expect(m).not.toMatch(/👀 Read 12-02: 0/);
  });

  it('most read: three books with their people; not read on error', () => {
    expect(msg).toContain('  Most read 12-02 (likely people): Picatrix (Ghāyat al-Ḥakīm) 16 · Utriusque Cosmi Historia Vol. 1 14 · Liber C 12');
    const m = S.composeSnapshot(more({ topBooks: { error: 'exceeded time limit' } }));
    expect(m).toContain('  Most read: not read');
    expect(m).toContain('could not read most read books: exceeded time limit');
  });

  it('requests: counts by state, closed yesterday with its average, oldest; never a reader\'s words', () => {
    expect(msg).toContain('✉️ Requests: 78 open = 67 routed · 6 waiting on you · 3 new · 2 untriaged · closed 12-02: 4 (avg 14.0), 0 declined · oldest open 146 days');
    const noStates = S.composeSnapshot(more({ feedback: { open: 78, counts: null, statesError: 'no issue repo readable', closed: 4, declined: 0, closedAvg7: 14, oldest: null } }));
    expect(noStates).toContain('✉️ Requests: 78 open (states not read)');
    expect(noStates).toContain('could not read feedback states: no issue repo readable');
    const m = S.composeSnapshot(more({ feedback: { error: 'down' } }));
    expect(m).toContain('✉️ Requests: not read');
    expect(m).not.toMatch(/Requests: 0/);
  });

  it('text panel: failures of n with the bar named and the medians; no panel check when the row is missing; not read on error', () => {
    expect(msg).toContain('🔎 Text panel 12-03, 90 fixed pages vs an AI key: 7 failed (avg 7.0; empty, refused or >30% error) · median error Latin 1.2%, Chinese MS 6.4%, English 0.3%');
    expect(S.composeSnapshot(more({ quality: { missing: '2026-12-03' } }))).toContain('🔎 Text panel: no panel check on 12-03');
    const m = S.composeSnapshot(more({ quality: { error: 'down' } }));
    expect(m).toContain('🔎 Text panel: not read');
  });

  it('keep going: days of OCR ready and the week used beside the week gone; each part not read on its own', () => {
    expect(msg).toContain("⏳ OCR ready: 13 days at last week's pace (avg 14) · week used: Claude 38% (60% of week gone), agy 70% (26% of week gone)");
    const m = S.composeSnapshot(more({ runway: { error: 'down' }, subs: { claude: { error: 'claude-limits last read 2026-12-02' }, agy: { used: 0.695, gone: 0.26 } } }));
    expect(m).toContain('⏳ OCR ready: not read · week used: Claude not read, agy 70% (26% of week gone)');
    expect(m).toContain('could not read Claude limits: claude-limits last read');
    expect(m).not.toMatch(/Claude 0%/);
    expect(S.composeSnapshot(more({ runway: { missing: '2026-12-03' } }))).toContain('⏳ no queue count on 12-03');
  });

  it('front door: absent when in range, one line under Not fine when out of range, not read on error', () => {
    expect(msg).not.toContain('front door');
    const bad = S.composeSnapshot(more({ frontDoor: { day: '2026-12-02', peopleShare: series('2026-12-02', 14, () => 0.9), x5: { ...series('2026-12-02', 14, () => 400), '2026-12-02': 25174 }, readerErrors: series('2026-12-02', 14, () => 200) } }));
    expect(bad).toContain('⚠️ Not fine');
    expect(bad).toContain('front door 12-02: likely people 90% of page views (14-day median 90%) · 5xx to visitors 25,174 (median 400) · reader error reports 200 (median 200)');
    expect(S.composeSnapshot(more({ frontDoor: { error: 'down' } }))).toContain('could not read front door: down');
  });
});

describe('v3#1683 helpers', () => {
  const now = new Date('2026-12-03T08:00:00Z');

  it('frontDoorOutOfRange: each of the three rules, with a negative control at the edge', () => {
    const base = { day: '2026-12-02', peopleShare: series('2026-12-02', 14, () => 0.86), x5: series('2026-12-02', 14, () => 500), readerErrors: series('2026-12-02', 14, () => 200) };
    expect(S.frontDoorOutOfRange(base)).toEqual([]);
    // people: 0.15 below the median trips, 0.14 below does not
    expect(S.frontDoorOutOfRange({ ...base, peopleShare: { ...base.peopleShare, '2026-12-02': 0.70 } })).toEqual(['people']);
    expect(S.frontDoorOutOfRange({ ...base, peopleShare: { ...base.peopleShare, '2026-12-02': 0.72 } })).toEqual([]);
    // 5xx: over 3x the median AND at least 1,000
    expect(S.frontDoorOutOfRange({ ...base, x5: { ...base.x5, '2026-12-02': 1501 } })).toEqual(['x5']);
    expect(S.frontDoorOutOfRange({ ...base, x5: { ...base.x5, '2026-12-02': 1500 } })).toEqual([]);
    expect(S.frontDoorOutOfRange({ ...base, x5: { ...series('2026-12-02', 14, () => 100), '2026-12-02': 900 } })).toEqual([]);
    // reader errors: over 3x the median of days with rows, at least 500, and only once 7 days have rows
    expect(S.frontDoorOutOfRange({ ...base, readerErrors: { ...base.readerErrors, '2026-12-02': 601 } })).toEqual(['errors']);
    const young = Object.fromEntries(Object.entries(base.readerErrors).map(([d, v], i) => [d, i < 9 ? 0 : v]));
    expect(S.frontDoorOutOfRange({ ...base, readerErrors: { ...young, '2026-12-02': 5000 } })).toEqual([]);
    // the real 2026-11-24 day: 71,060 5xx against a median near 1,000
    expect(S.frontDoorOutOfRange({ ...base, x5: { ...series('2026-11-24', 14, () => 1100), '2026-11-24': 71060 }, day: '2026-11-24' })).toContain('x5');
  });

  it('readersFromSnapshot refuses a snapshot not written after yesterday, or under another method', () => {
    const daily = S.daysBefore('2026-12-02', 7).concat('2026-12-02').map((d: string) => ({ date: d, likely: 1000, likelyPageviews: 15000 }));
    const doc = { generatedAt: new Date('2026-12-03T05:45:01Z'), likely: { method: LIKELY_HUMAN_METHOD }, series: { likelyDaily: daily } };
    expect(S.readersFromSnapshot(doc, '2026-12-02')).toEqual({ day: '2026-12-02', people: 1000, pages: 15000, avg7: { people: 1000, pages: 15000 } });
    expect(() => S.readersFromSnapshot({ ...doc, generatedAt: new Date('2026-12-02T05:45:00Z') }, '2026-12-02')).toThrow(/last written 2026-12-02/);
    expect(() => S.readersFromSnapshot({ ...doc, likely: { method: 'other' } }, '2026-12-02')).toThrow(/method other/);
    expect(S.readersFromSnapshot({ ...doc, series: { likelyDaily: daily.slice(3) } }, '2026-12-02').avg7).toBeNull();
  });

  it('qualityFrom sums the strata and says when today has no row', () => {
    const strata = { 'latin-print': { n: 30, failures: { k: 1 }, median_cer_text: 0.012 }, 'english-print': { n: 30, failures: { k: 5 }, median_cer_text: 0.003 } };
    const rows = S.daysBefore('2026-12-03', 7).concat('2026-12-03').map((d: string) => ({ day: d, served_text_stored: { strata } }));
    expect(S.qualityFrom(rows, '2026-12-03')).toEqual({ day: '2026-12-03', failed: 6, n: 60, avg7: 6, medians: { Latin: 0.012, English: 0.003 } });
    expect(S.qualityFrom(rows.slice(0, -1), '2026-12-03')).toEqual({ missing: '2026-12-03' });
  });

  it('runwayFrom leaves the held part out and divides by the days the corpus report covers', () => {
    const steps = [{ step: 'blocked', live: { ocr_pages: 7_866_586 } }, { step: 'ocr', live: { ocr_pages: 548_944 } }, { step: 'translate', live: { ocr_pages: 5_326 } }];
    const rows = S.daysBefore('2026-12-03', 7).concat('2026-12-03').map((d: string) => ({ day: d, steps }));
    const corpus = { since: '2026-11-27T00:00:00.000Z', generated_at: '2026-12-03T02:50:02Z', ocr_per_day: S.daysBefore('2026-12-03', 7).map((d: string) => ({ day: d, pages: 10_000 })) };
    const r = S.runwayFrom(rows, corpus, '2026-12-03');
    expect(r).toMatchObject({ readyOcr: 554_270, paceDays: 6, ocrPace: 10_000 });
    expect(r.ocrDays).toBeCloseTo(55.4, 1);
    expect(S.runwayFrom(rows.slice(0, -1), corpus, '2026-12-03')).toEqual({ missing: '2026-12-03' });
    expect(S.runwayFrom(rows, { ...corpus, since: '2026-12-01' }, '2026-12-03').ocrDays).toBeNull(); // two days of pace is not a pace
  });

  it('claudeFrom and agyFrom: means, week gone, and a stale reading refused', () => {
    const limits = { checked_at: '2026-12-03T07:55:00Z', accounts: [
      { ok: true, limits: [{ key: 'weekly_all:all', percent: 20, resets_at: '2026-12-06T20:00:00Z' }] },
      { ok: true, limits: [{ key: 'weekly_all:all', percent: 60, resets_at: '2026-12-03T20:00:00Z' }] },
      { ok: false, limits: [] },
    ] };
    const c = S.claudeFrom(limits, now);
    expect(c.used).toBeCloseTo(0.4, 5);
    expect(c.gone).toBeCloseTo(((1 - 3.5 / 7) + (1 - 0.5 / 7)) / 2, 5);
    expect(c).toMatchObject({ accounts: 2, of: 3 });
    expect(() => S.claudeFrom({ ...limits, checked_at: '2026-12-02T20:00:00Z' }, now)).toThrow(/last read/);
    const boxes = [
      { generated_at: '2026-12-03T07:50:00Z', agy_pools: [{ pool: 'default', weekly: 0.2, weekly_reset: '2026-12-06T20:00:00Z' }] },
      { generated_at: '2026-12-03T07:58:00Z', agy_pools: [{ pool: 'default', weekly: 0.1, weekly_reset: '2026-12-06T20:00:00Z' }, { pool: '.agy-x', weekly: 0.5, weekly_reset: '2026-12-09T08:00:00Z' }] },
      { generated_at: '2026-12-01T07:58:00Z', agy_pools: [{ pool: '.agy-old', weekly: 0, weekly_reset: '2026-12-06T20:00:00Z' }] },
    ];
    const a = S.agyFrom(boxes, now);
    expect(a.pools).toBe(2); // the stale box's pool is not read
    expect(a.used).toBeCloseTo((0.9 + 0.5) / 2, 5); // the freshest reading of `default`
    expect(() => S.agyFrom([boxes[2]], now)).toThrow(/no agy pool/);
  });
});

describe('node loads the script', () => {
  it('passes node --check', () => {
    expect(() => execFileSync(process.execPath, ['--check', SCRIPT], { stdio: 'pipe' })).not.toThrow();
  });
});
