// QA streams (v3#604): the registry is held to the cron registry, and the week's count says what was counted and
// what was estimated.
import { describe, it, expect } from 'vitest';
// @ts-expect-error — untyped .mjs
import { QA_STREAMS, registryProblems, streamOfCheck, tallyCheck, qaStreamsWeek, formatStreams, retiredPatternOf } from '../../scripts/lib/qa-streams.mjs';
// @ts-expect-error — untyped .mjs
import { CRON_ROWS } from '../../scripts/lib/lanes.mjs';

const NOW = new Date('2026-11-20T12:00:00Z');
const day = (n: number) => new Date(NOW.getTime() - n * 864e5);

/**
 * The least of a Mongo db that qaStreamsWeek uses, with a real matcher (equality, $gte, $lt, $in, $ne, $exists, $regex
 * on dotted paths, arrays matched by any element), so a query's window and filters are tested, not ignored.
 */
const get = (o: unknown, p: string): unknown[] => p.split('.').reduce<unknown[]>((vs, k) => vs.flatMap((v) => (Array.isArray(v) ? v : [v])).map((v) => (v as Record<string, unknown> | null)?.[k]), [o]).flatMap((v) => (Array.isArray(v) ? v : [v]));
const cmp = (a: unknown) => (a instanceof Date ? a.getTime() : a) as number | string;
function matches(row: unknown, q: Record<string, unknown>): boolean {
  return Object.entries(q).every(([path, cond]) => {
    const vals = get(row, path);
    if (cond === null || typeof cond !== 'object' || cond instanceof Date) return vals.some((v) => cmp(v) === cmp(cond));
    return Object.entries(cond as Record<string, unknown>).every(([op, x]) => {
      if (op === '$exists') return (vals.some((v) => v !== undefined)) === x;
      if (op === '$ne') return !vals.some((v) => v === x);
      if (op === '$in') return vals.some((v) => (x as unknown[]).includes(v));
      if (op === '$regex') return vals.some((v) => new RegExp(x as string).test(String(v)));
      if (op === '$gte') return vals.some((v) => v != null && cmp(v) >= cmp(x));
      if (op === '$lt') return vals.some((v) => v != null && cmp(v) < cmp(x));
      throw new Error(`fakeDb: operator ${op} not supported`);
    });
  });
}
function fakeDb(data: Record<string, unknown[]>) {
  const cursor = (rows: unknown[]) => ({ batchSize() { return this; }, toArray: async () => rows, async *[Symbol.asyncIterator]() { yield* rows; } });
  return {
    collection: (name: string) => ({
      find: (q: Record<string, unknown> = {}) => cursor((data[name] ?? []).filter((r) => matches(r, q))),
      // The one aggregate in use: $match, then group by { kind, draw.stratum } with n, rejected and the books.
      aggregate: (stages: Record<string, Record<string, unknown>>[]) => ({
        toArray: async () => {
          const rows = (data[name] ?? []).filter((r) => matches(r, stages[0].$match)) as { kind: string; book_id: string; draw?: { stratum?: string }; verdict?: { accept?: boolean } }[];
          const g = new Map<string, { _id: { kind: string; stratum?: string }; n: number; rejected: number; books: string[] }>();
          for (const r of rows) {
            const k = `${r.kind}|${r.draw?.stratum}`;
            const t = g.get(k) ?? { _id: { kind: r.kind, stratum: r.draw?.stratum }, n: 0, rejected: 0, books: [] };
            t.n++; if (r.verdict?.accept === false) t.rejected++; if (!t.books.includes(r.book_id)) t.books.push(r.book_id);
            g.set(k, t);
          }
          return [...g.values()];
        },
      }),
    }),
  };
}

const check = (o: Record<string, unknown>) => ({
  method_id: 'paired-fifths-check', checked_at: day(1), verdict: 'caveat', frame: { pairs: 5 }, pages_read: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], reader: { kind: 'model', model: 'claude-opus-5-5' },
  page_findings: [], text_provenance: [{ page_number: 1, page_id: 'p1' }, { page_number: 2, page_id: 'p2' }], ...o,
});

describe('QA streams registry (v3#604)', () => {
  it('names real cron rows and real retired patterns, and every stream says what it feeds', () => {
    expect(registryProblems()).toEqual([]);
    for (const s of QA_STREAMS) { expect(s.feeds.length).toBeGreaterThan(0); expect(s.draw.length).toBeGreaterThan(20); }
  });

  it('refuses an Opus-judge cron line that no stream names, and a stream naming a row that is gone', () => {
    const rows = [...CRON_ROWS, { id: 'x-new-judge', box: 'l7a', match: { script: 'new-judge.mjs' }, route: 'Opus (judge)', status: 'current' }];
    expect(registryProblems(QA_STREAMS, rows)).toEqual(['CRON_ROWS x-new-judge runs an Opus judge and no QA stream names it']);
    // A retired judge line needs no stream.
    expect(registryProblems(QA_STREAMS, [...CRON_ROWS, { ...rows.at(-1), status: 'retired' }])).toEqual([]);
    const gone = [{ ...QA_STREAMS[0], cron: ['no-such-row'] }];
    expect(registryProblems(gone, CRON_ROWS)[0]).toMatch(/cron row no-such-row is not in CRON_ROWS/);
  });

  it('the single-page lane judge carries its retired pattern; the paired streams carry none', () => {
    const lj = QA_STREAMS.find((s: { id: string }) => s.id === 'lane-judge');
    expect(retiredPatternOf(lj)).toMatchObject({ id: 'single-page-qa' });
    expect(QA_STREAMS.filter((s: { shape: string }) => s.shape === 'pair').every((s: unknown) => retiredPatternOf(s) === null)).toBe(true);
  });

  it('sorts a row into its stream by method and run id', () => {
    expect(streamOfCheck({ method_id: 'paired-fifths-check', run_id: 'spare-pf-20261120-10-risk' })?.id).toBe('spare-pf');
    expect(streamOfCheck({ method_id: 'paired-fifths-check', run_id: 'pf-daily-20261119-uniform' })?.id).toBe('pf-daily');
    expect(streamOfCheck({ method_id: 'paired-fifths-check', run_id: 'qs-weekly-20261119-uniform' })?.id).toBe('qs-weekly');
    expect(streamOfCheck({ method_id: 'paired-fifths-check', run_id: 'agy-cal-553-uniform' })).toBeNull();
    expect(streamOfCheck({ method_id: 'lane-spot-check', run_id: 'spare-pf-x' })).toBeNull();
  });
});

describe('QA streams: the count', () => {
  it('counts reader.calls when the row has it, and says so when it has to estimate from pairs', () => {
    const t = { calls: 0, calls_recorded: 0, calls_estimated: 0, books: 0, pages: 0, verdicts: { show: 0, caveat: 0, fix: 0 }, flagged_pages: 0, flagged_ocr: 0, flagged_english: 0 };
    tallyCheck(t, check({ reader: { kind: 'model', calls: 7 } }));
    tallyCheck(t, check({ verdict: 'fix', page_findings: [{ page_number: 1, errors: [{ stage: 'ocr' }, { stage: 'translation' }] }, { page_number: 2, errors: [{ stage: 'translation' }] }, { page_number: 3, wrong_page: true, errors: [] }] }));
    expect(t).toMatchObject({ calls: 12, calls_recorded: 7, calls_estimated: 5, books: 2, pages: 20, verdicts: { show: 0, caveat: 1, fix: 1 }, flagged_pages: 3, flagged_ocr: 2, flagged_english: 2 });
  });

  it('a week: streams, planted controls, the lane judge by kind, what was written again, and rows no stream claims', async () => {
    const lj = (o: Record<string, unknown>) => ({ kind: 'item', book_id: 'a', page_id: 'x', called: true, judged_at: day(2).toISOString(), draw: { stratum: 'random' }, verdict: { accept: true }, ...o });
    const db = fakeDb({
      book_checks: [
        check({ run_id: 'qs-weekly-20261119-uniform', reader: { kind: 'model', calls: 5 }, page_findings: [{ page_number: 1, errors: [{ stage: 'ocr' }] }, { page_number: 2, errors: [{ stage: 'translation' }] }] }),
        check({ run_id: 'spare-pf-20261120-10-risk', verdict: 'fix' }),
        check({ run_id: 'agy-cal-553-uniform' }),
        check({ method_id: 'lane-spot-check', run_id: 'bath-1', pages_read: [1, 2, 3] }),
        // Left out by the query: outside the window, and a human read.
        check({ run_id: 'spare-pf-20261101-1-risk', checked_at: day(12) }),
        check({ run_id: 'spare-pf-20261120-9-risk', reader: { kind: 'human', role: 'Derek' } }),
      ],
      quality_sample_rounds: [
        // Eight controls judged, two that failed before their call (no model, no caught value).
        { _id: 'qs-weekly-20261119', controls: { updated_at: day(1), items: [...Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, model: 'claude-opus-5-5', caught: i % 2 === 0 })), { id: 'c8', error: 'page gone' }, { id: 'c9', error: 'donor page gone' }] } },
        { _id: 'qs-weekly-20261105', controls: { updated_at: day(15), items: [{ id: 'old', model: 'claude-opus-5-5', caught: true }] } },
        { _id: 'spare-pf-20261120-10', controls: null },
      ],
      // p1 was re-read after the check; p2 was not; lj1 (rejected by the lane judge) was written before its verdict.
      pages: [{ id: 'p1', ocr: { updated_at: NOW }, translation: { updated_at: day(30) } }, { id: 'p2', ocr: { updated_at: day(30) }, translation: { updated_at: day(30) } }, { id: 'lj1', ocr: { updated_at: day(9) } }],
      // p1 was rewritten by a repair wave (v3#930): its transcription and its English. Left out: another lane's run, and
      // a wave before the window.
      page_revisions: [
        { page_id: 'p1', field: 'ocr', run_id: 'spare-fix-202611200300-ocr', created_at: NOW },
        { page_id: 'p1', field: 'translation', run_id: 'spare-fix-202611200300', created_at: NOW },
        { page_id: 'p2', field: 'translation', run_id: 'cli-translate-20261120', created_at: NOW },
        { page_id: 'p2', field: 'translation', run_id: 'spare-fix-202611010300', created_at: day(19) },
      ],
      lane_judge_verdicts: [
        lj({ page_id: 'lj1', book_id: 'a', draw: { stratum: 'flagged' }, verdict: { accept: false } }),
        lj({ page_id: 'lj2', book_id: 'b', draw: { stratum: 'flagged' } }),
        lj({ page_id: 'lj3', book_id: 'b' }),
        lj({ page_id: 'lj4', book_id: 'c', verdict: { accept: false } }),
        lj({ kind: 'wrong_page', page_id: 'lj5', draw: {} }),
        lj({ kind: 'planted', page_id: 'lj6', draw: { stratum: 'planted' } }),
        // Left out: a test row, a row that made no call, a verdict before the window.
        lj({ page_id: 'lj7', origin: 'test' }),
        lj({ page_id: 'lj8', called: false }),
        lj({ page_id: 'lj9', judged_at: day(10).toISOString(), verdict: { accept: false } }),
      ],
    });
    const r = await qaStreamsWeek(db, { now: NOW });
    const by = Object.fromEntries(r.streams.map((s: { id: string }) => [s.id, s]));
    expect(by['qs-weekly']).toMatchObject({ calls: 13, calls_recorded: 13, calls_estimated: 0, control_calls: 8, books: 1, flagged_pages: 2, changed_after: 1, repaired_by_lane: 1 });
    expect(r.repair_lane).toMatchObject({ waves: 1, pages_written: 1, ocr_written: 1, english_written: 1 });
    expect(formatStreams(r).join('\n')).toContain('1 written again since (1 by the repair waves)');
    expect(by['spare-pf']).toMatchObject({ calls: 5, calls_estimated: 5, books: 1, verdicts: { fix: 1 } });
    expect(by['pf-daily']).toMatchObject({ calls: 0, books: 0 });
    expect(by['lane-judge']).toMatchObject({ calls: 6, calls_recorded: 6, by_kind: { flagged: 2, evidence: 2, control: 2 }, books: 3, pages: 4, flagged_pages: 2, changed_after: 0 });
    expect(by['lane-judge'].retired_pattern.id).toBe('single-page-qa');
    expect(r.unregistered.map((u: { key: string; rows: number }) => [u.key, u.rows]).sort()).toEqual([['lane-spot-check', 1], ['paired-fifths-check (run ids no stream claims)', 1]]);

    const text = formatStreams(r, { ageText: '5h ago' }).join('\n');
    expect(text).toMatch(/== Opus QA by stream, last 7 days \(report 5h ago\): 24 calls/);
    expect(text).toMatch(/spare-pf\s+5 calls \(estimated\) · 1 books · fix 1/);
    expect(text).toMatch(/qs-weekly\s+13 calls · 1 books · fix 0 · 2 pages flagged, 1 written again since/);
    expect(text).toMatch(/lane-judge\s+6 calls · 2 router evidence, 2 check-flagged \(not evidence\), 2 controls and drafts .* RETIRED SHAPE \(single-page-qa\)/);
    expect(text).toMatch(/other model reads, no standing stream: /);
  });

  it('a malformed report does not throw: situation prints what it can', () => {
    expect(formatStreams({ streams: 'x' })[0]).toMatch(/no report yet/);
    expect(() => formatStreams({ days: 7, streams: [null, { calls: 3 }, { id: 'spare-pf', calls: 5, books: 1, verdicts: { fix: 0 } }] })).not.toThrow();
  });

  it('says when there is no report', () => {
    expect(formatStreams(null)[0]).toMatch(/no report yet/);
  });
});
