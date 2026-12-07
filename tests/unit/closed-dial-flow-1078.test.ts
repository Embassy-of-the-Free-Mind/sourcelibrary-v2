/**
 * At a $0 dial the pipeline still does its free work (#1078).
 *
 * INCIDENT. Phase 2 asked the spend dial once, around the whole phase, so at a $0 dial it never ran
 * routeBookToCliOcrLane either — a hold, no spend. No ocr-flash-cli-7075 hold was placed after 2026-11-21 and
 * 19,494 split-checked books (2.77M pages) waited at archive_complete while the CLI lane's runs ended "queue
 * empty". Phase 1.25 left every book it could not resolve unmarked "to retry next cycle", so ~92 such books
 * refilled its 100-book window every cycle: "Split checked: 0" in every cycle of 15 rotated logs.
 *
 * What is pinned here:
 *   1. the closed-dial pass holds a CLI-routed book for the lane (the real holdBook marker), and a paid-routed
 *      book gets no hold and is counted and stamped waiting on the dial;
 *   2. a book Phase 1.25 cannot resolve leaves the window (stamp + next try, parked after K failures), and a wide
 *      book at a closed dial is not marked split_checked;
 *   3. the orchestrator wires both (source text: which call sits behind which gate);
 *   4. the audit's flow checks fail on the two stalls.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
// @ts-expect-error — scripts-side module, no types
import { runClosedDialOcrPass, planClosedDialOcr, splitCheckWaitUpdate, splitCheckedUpdate, splitWindowFilter, SPLIT_FETCH_MAX_FAILURES, NON_FAILING_WAIT_HOURS, WAITING_ON_DIAL, CLI_QUEUE_CAP_PAGES } from '../../scripts/workers/lib/closed-dial-flow.mjs';
// @ts-expect-error — scripts-side module, no types
import { askLeafCount, leafVerdict, parseLeafCount, LEAF_COUNT_PROMPT } from '../../scripts/lib/spread-leaf-count.mjs';
import sharp from 'sharp';
// @ts-expect-error — scripts-side module, no types
import { holdBook } from '../../scripts/lib/pipeline-hold.mjs';
// @ts-expect-error — scripts-side module, no types
import { CLI_FLASH_OCR_HOLD } from '../../scripts/lib/ocr-routing.mjs';
// @ts-expect-error — scripts-side module, no types
import { flowCheck, FLOW_STALL_DAYS, verdict } from '../../scripts/audit/pipeline-next-step-audit.mjs';
import { AGY_BULK_DEFAULT } from '../../scripts/lib/agy-bulk-model.mjs';

type Doc = Record<string, any>;
const get = (d: Doc, p: string) => p.split('.').reduce((o: any, k) => (o == null ? undefined : o[k]), d);
const set = (d: Doc, p: string, v: unknown) => { const ks = p.split('.'); let o = d; for (const k of ks.slice(0, -1)) o = (o[k] ??= {}); o[ks[ks.length - 1]] = v; };
const unset = (d: Doc, p: string) => { const ks = p.split('.'); const o = ks.slice(0, -1).reduce((x: any, k) => x?.[k], d); if (o) delete o[ks[ks.length - 1]]; };
const matches = (d: Doc, f: Doc) => Object.entries(f).every(([k, v]) =>
  v && typeof v === 'object' && '$exists' in v ? (get(d, k) !== undefined) === v.$exists : get(d, k) === v);

/** The smallest Mongo the code under test touches: findOne / updateOne / insertOne on plain documents. */
function fakeDb(books: Doc[]) {
  const cols: Record<string, Doc[]> = { books, book_events: [], audit_log: [] };
  return {
    cols,
    collection(name: string) {
      cols[name] ??= [];
      const rows = cols[name];
      return {
        async findOne(f: Doc) { return rows.find((d) => matches(d, f)) ?? null; },
        async updateOne(f: Doc, u: Doc) {
          const d = rows.find((x) => matches(x, f));
          if (!d) return { matchedCount: 0, modifiedCount: 0 };
          for (const [k, v] of Object.entries(u.$set ?? {})) set(d, k, v);
          for (const k of Object.keys(u.$unset ?? {})) unset(d, k);
          return { matchedCount: 1, modifiedCount: 1 };
        },
        async insertOne(doc: Doc) { rows.push(doc); return { insertedId: rows.length }; },
      };
    },
  };
}

const NOW = new Date('2026-11-26T12:00:00Z');
const book = (id: string, extra: Doc = {}): Doc => ({ id, title: id, language: 'Latin', pages_count: 300, pages_ocr: 0, pipeline_auto: { status: 'archive_complete', split_checked: true }, ...extra });
// The router names the lane; the test names it per book so both channels are exercised.
const laneFor = (b: Doc) => (b.id.startsWith('paid') ? { channel: 'api', model: 'gemini-3.1-flash-lite' } : { channel: 'cli', model: 'gemini-3.8-flash-low' });
// The orchestrator's routeFree places exactly this hold (routeBookToCliOcrLane); here the real holdBook does it.
const routeFreeWith = (db: ReturnType<typeof fakeDb>) => async (b: Doc, model: string) => {
  const r = await holdBook(db, b.id, { ...CLI_FLASH_OCR_HOLD, source: 'pipeline-orchestrator', detail: { routed_model: model } });
  return { outcome: r.outcome };
};

describe('Phase 2 at a $0 dial (#1078)', () => {
  it('holds a CLI-routed book for the ocr-flash-cli-7075 lane, and gives a paid-routed book nothing but a count', async () => {
    const db = fakeDb([book('cli-1'), book('paid-1')]);
    const out = await runClosedDialOcrPass(db, db.cols.books.map((b) => ({ ...b })), { laneFor, routeFree: routeFreeWith(db), now: NOW });

    const cli = db.cols.books.find((b) => b.id === 'cli-1')!;
    expect(cli.pipeline_auto.status).toBe('held');
    expect(cli.pipeline_auto.hold.reason).toBe('ocr-flash-cli-7075');
    expect(cli.pipeline_auto.hold.held_from_status).toBe('archive_complete');

    const paid = db.cols.books.find((b) => b.id === 'paid-1')!;
    expect(paid.pipeline_auto.status).toBe('archive_complete');
    expect(paid.pipeline_auto.hold).toBeUndefined();
    expect(paid.pipeline_auto.ocr_route_wait.reason).toBe(WAITING_ON_DIAL);
    expect(paid.pipeline_auto.ocr_route_wait.next_at.getTime()).toBeGreaterThan(NOW.getTime());

    expect(out.held).toEqual(['cli-1']);
    expect(out.waitingOnDial.map((w: Doc) => w.id)).toEqual(['paid-1']);
    expect(db.cols.book_events.filter((e) => e.type === 'pipeline_hold').map((e) => e.book_id)).toEqual(['cli-1']);
  });

  it('a RECITATION retry (a flash-lite override) waits on the dial even when the router says CLI', () => {
    const { cli, paid } = planClosedDialOcr([
      book('cli-rec', { pipeline_auto: { status: 'archive_complete', split_checked: true, recitation_retry: true } }),
      book('cli-ok'),
    ], { laneFor });
    expect(cli.map((c: Doc) => c.book.id)).toEqual(['cli-ok']);
    expect(paid.map((p: Doc) => p.book.id)).toEqual(['cli-rec']);
  });

  it('places no hold once the lane queue is at its cap, and says how many it deferred', async () => {
    const db = fakeDb([book('cli-1'), book('cli-2')]);
    const out = await runClosedDialOcrPass(db, db.cols.books.map((b) => ({ ...b })), { laneFor, routeFree: routeFreeWith(db), now: NOW, queuedPages: CLI_QUEUE_CAP_PAGES });
    expect(out.held).toEqual([]);
    expect(out.deferred).toBe(2);
    expect(db.cols.books.every((b) => b.pipeline_auto.status === 'archive_complete')).toBe(true);
  });

  it('stops placing holds mid-cycle when the books it held fill the queue', async () => {
    const db = fakeDb([book('cli-1'), book('cli-2')]);
    const out = await runClosedDialOcrPass(db, db.cols.books.map((b) => ({ ...b })), { laneFor, routeFree: routeFreeWith(db), now: NOW, queuedPages: 0, capPages: 300 });
    expect(out.held).toEqual(['cli-1']);
    expect(out.deferred).toBe(1);
  });

  it('a book the route skips (an active batch, an unsplit spread) is stamped out of the window, not retried at its head', async () => {
    const db = fakeDb([book('cli-1')]);
    const out = await runClosedDialOcrPass(db, [book('cli-1')], { laneFor, routeFree: async () => ({ outcome: 'skipped', why: 'active batch job' }), now: NOW });
    expect(out.skipped).toEqual([{ id: 'cli-1', why: 'active batch job' }]);
    expect(db.cols.books[0].pipeline_auto.ocr_route_wait.reason).toBe('skipped');
  });

  it('a book whose submit lease another worker holds is counted but NOT stamped (the race is transient)', async () => {
    const db = fakeDb([book('cli-1')]);
    const out = await runClosedDialOcrPass(db, [book('cli-1')], { laneFor, routeFree: async () => ({ outcome: 'busy', why: 'claimed by another submitter' }), now: NOW });
    expect(out.skipped).toEqual([{ id: 'cli-1', why: 'claimed by another submitter' }]);
    expect(db.cols.books[0].pipeline_auto?.ocr_route_wait).toBeUndefined();
  });

  it('a dry run writes nothing', async () => {
    const db = fakeDb([book('paid-1')]);
    await runClosedDialOcrPass(db, [book('paid-1')], { laneFor, routeFree: async () => ({ outcome: 'dry_run' }), now: NOW, dryRun: true });
    expect(db.cols.books[0].pipeline_auto.ocr_route_wait).toBeUndefined();
  });
});

describe('Phase 1.25: an unresolvable book leaves the window (#1078)', () => {
  it('an image that will not fetch waits longer each time and is parked after K failures', () => {
    let b: Doc = { id: 'x', pipeline_auto: { status: 'archive_complete' } };
    const gaps: number[] = [];
    let last: Doc = {};
    for (let i = 1; i <= SPLIT_FETCH_MAX_FAILURES; i++) {
      last = splitCheckWaitUpdate(b, 'image_fetch_failed', { now: NOW, detail: 'fetch failed' });
      gaps.push((last.nextAt.getTime() - NOW.getTime()) / 3600e3);
      expect(last.failures).toBe(i);
      expect(last.park).toBe(i >= SPLIT_FETCH_MAX_FAILURES);
      b = { ...b, pipeline_auto: { ...b.pipeline_auto, split_check_wait: last.$set['pipeline_auto.split_check_wait'] } };
    }
    expect(gaps).toEqual([...gaps].sort((x, y) => x - y));
    expect(last.$set['pipeline_auto.split_checked']).toBeUndefined();
  });

  it('agy not answering (or the per-cycle budget) is not the book\'s failure: never parked, never marked split_checked', () => {
    for (const reason of Object.keys(NON_FAILING_WAIT_HOURS)) {
      const w = splitCheckWaitUpdate({ id: 'w', pipeline_auto: { split_check_wait: { reason: 'image_fetch_failed', failures: 3 } } }, reason, { now: NOW });
      expect(w.park).toBe(false);
      expect(w.failures).toBe(0);
      expect(Object.keys(w.$set)).toEqual(['pipeline_auto.split_check_wait']);
      expect((w.nextAt.getTime() - NOW.getTime()) / 3600e3).toBe(NON_FAILING_WAIT_HOURS[reason]);
    }
  });

  it('marking a book checked records when, and clears the wait', () => {
    const u = splitCheckedUpdate(NOW, { needs_splitting: false });
    expect(u.$set).toMatchObject({ 'pipeline_auto.split_checked': true, 'pipeline_auto.split_checked_at': NOW, needs_splitting: false });
    expect(u.$unset).toEqual({ 'pipeline_auto.split_check_wait': '' });
  });

  it('the window skips a book until its next try', () => {
    const f = splitWindowFilter(NOW);
    expect(f.$or).toHaveLength(2);
    expect(f.$or[1]['pipeline_auto.split_check_wait.next_at'].$lte).toBe(NOW);
  });
});

describe('Phase 1.25 confirms a wide book on agy, never the paid API (#1078, Derek 2026-11-26)', () => {
  it('maps the leaf count to the split decision', () => {
    expect(leafVerdict(parseLeafCount('{"pages": 1, "layout": "single"}'))).toBe('single');
    expect(leafVerdict(parseLeafCount('{"pages": 2, "layout": "side-by-side"}'))).toBe('spread');
    expect(leafVerdict(parseLeafCount('{"pages": 2, "layout": "stacked"}'))).toBe('multi');
    expect(leafVerdict(parseLeafCount('{"pages": 4, "layout": "side-by-side"}'))).toBe('multi');
    expect(parseLeafCount('two pages')).toBeNull();
    expect(parseLeafCount('{"pages": 0}')).toBeNull();
  });

  it('asks through the injected agy call with the shared prompt, and reports a call that did not answer', async () => {
    const jpg = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#fff' } }).jpeg().toBuffer();
    const seen: Doc[] = [];
    const ok = await askLeafCount(jpg, { call: async (prompt: any, buf: Buffer, o: Doc) => { seen.push({ prompt, o, n: buf.length }); return { text: '{"pages": 2, "layout": "side-by-side"}', cls: null }; } });
    expect(ok).toMatchObject({ pages: 2, verdict: 'spread', cls: null });
    expect(seen[0].prompt).toBe(LEAF_COUNT_PROMPT);
    expect(seen[0].o.model).toBe(AGY_BULK_DEFAULT);
    const down = await askLeafCount(jpg, { call: async () => ({ text: '', cls: 'quota', err: 'RESOURCE_EXHAUSTED' }) });
    expect(down).toMatchObject({ verdict: null, cls: 'quota' });
    const odd = await askLeafCount(jpg, { call: async () => ({ text: 'I think two', cls: null }) });
    expect(odd.verdict).toBeNull();
    expect(odd.cls).toBeNull();
    expect(odd.err).toMatch(/^unparsed/);
  });
});

describe('the orchestrator wires it (source text)', () => {
  const src = readFileSync(path.join(__dirname, '..', '..', 'scripts/workers/pipeline-orchestrator.mjs'), 'utf8');

  it('Phase 2 asks the dial once, and the closed-dial branch only routes', () => {
    expect(src).toMatch(/const phase2DialOpen = shouldRun\(2\) && !\(await enrolBrake\(db, 'ocr'\)\)\.paused\s*\?\s*await budgetAllowsDispatchForPhase\('Phase 2 \(OCR submit\)'\)/);
    expect(src).toContain('if (shouldRun(2) && phase2DialOpen === false) {');
    expect(src).toContain('if (shouldRun(2) && phase2DialOpen === true) {');
    const start = src.indexOf('if (shouldRun(2) && phase2DialOpen === false) {');
    const closed = src.slice(start, src.indexOf('if (shouldRun(2) && phase2DialOpen === true) {'));
    expect(closed).toContain('runClosedDialOcrPass(');
    expect(closed).toContain('submitOcrDirectly(db, book, { cliOnly: true })');
    // No paid submitter in the closed-dial branch.
    expect(closed).not.toMatch(/submitCrossBookOcrBatches\(|createBatchJob|submitOcrDirectly\(db, book(?!, \{ cliOnly: true \}\))/);
  });

  it('cliOnly returns before every paid path in submitOcrDirectlyUnderLease', () => {
    const fn = src.slice(src.indexOf('async function submitOcrDirectlyUnderLease('), src.indexOf('async function submitCrossBookOcrBatches('));
    const ret = fn.indexOf('if (cliOnly) {');
    expect(ret).toBeGreaterThan(-1);
    for (const paid of ['assertApiOcrModel(', 'createBatchJob', 'uploadBatchFile(', 'downloadImagesParallel(', 'reuseKeptReads(']) {
      const at = fn.indexOf(paid);
      if (at >= 0) expect(at, `${paid} sits above the cliOnly return`).toBeGreaterThan(ret);
    }
  });

  it('Phase 1.25 no longer leaves an unresolvable book at the head of its window, and asks no paid model', () => {
    const p = src.slice(src.indexOf('--- Phase 1.25: Split detection'), src.indexOf('--- Phase 1.3: Pre-OCR spread split'));
    expect(p).toContain('...splitWindowFilter(splitNow)');
    expect(p).not.toContain("retry next cycle");
    expect(p).toContain("splitWait(book, 'image_fetch_failed'");
    expect(p).toContain("splitWait(book, 'agy_unavailable'");
    expect(p).toContain("splitWait(w.book, 'agy_budget'");
    expect(p).toContain('askLeafCount(buf)');
    // No paid Gemini call and no dial in the split check any more.
    expect(p).not.toMatch(/GEMINI_API_BASE|generateContent|budgetAllowsDispatch/);
    // Every split_checked:true write goes through splitCheckedUpdate (so split_checked_at is always stamped).
    expect(p).not.toMatch(/'pipeline_auto\.split_checked': true/);
  });
});

describe('audit flow checks (#1078)', () => {
  const DAY = 86400e3;
  const at = (d: number) => new Date(NOW.getTime() - d * DAY);
  const cliLane = () => ({ channel: 'cli', model: 'gemini-3.8-flash-low' });

  it('fails when nothing has been split-checked for N days while unchecked books wait', () => {
    const rows = [
      { id: 'a', pipeline_auto: { status: 'archive_complete' } },
      { id: 'b', pipeline_auto: { status: 'ocr_complete', split_checked: true, split_checked_at: at(FLOW_STALL_DAYS + 1) } },
    ];
    const f = flowCheck(rows, { now: NOW, laneFor: cliLane });
    expect(f.split.stalled).toBe(true);
    expect(f.fails[0]).toMatch(/^split_check_stalled/);
    expect(verdict({ denominator: 2, staleDisagree: 0, noLaneLive: null, blockedNoRecheck: 0, needsHumanLive: 0, positiveOk: true, flowFails: f.fails }).status).toBe('FAIL');
  });

  it('does not fail when the only unchecked books wait on the dial, or a mark is recent', () => {
    const dialOnly = [{ id: 'w', pipeline_auto: { status: 'archive_complete', split_check_wait: { reason: WAITING_ON_DIAL } } }];
    expect(flowCheck(dialOnly, { now: NOW, laneFor: cliLane }).split.stalled).toBe(false);
    const recent = [{ id: 'a', pipeline_auto: { status: 'archive_complete' } }, { id: 'b', pipeline_auto: { status: 'held', split_checked: true, split_checked_at: at(0.5) } }];
    expect(flowCheck(recent, { now: NOW, laneFor: cliLane }).split.stalled).toBe(false);
  });

  it('fails when no CLI hold is placed for N days while CLI-routed books wait, and not when a hold is recent', () => {
    const waiting = { id: 'c', pages_count: 100, pages_ocr: 0, pipeline_auto: { status: 'archive_complete', split_checked: true, split_checked_at: at(0.1) } };
    const oldHold = { id: 'h', pipeline_auto: { status: 'held', hold: { reason: 'ocr-flash-cli-7075', held_at: at(5) } } };
    const f = flowCheck([waiting, oldHold], { now: NOW, laneFor: cliLane });
    expect(f.cli).toMatchObject({ stalled: true, waiting: 1, waiting_pages: 100 });
    expect(f.fails.some((x: string) => x.startsWith('cli_hold_stalled'))).toBe(true);
    const newHold = { ...oldHold, pipeline_auto: { ...oldHold.pipeline_auto, hold: { reason: 'ocr-flash-cli-7075', held_at: at(0.2) } } };
    expect(flowCheck([waiting, newHold], { now: NOW, laneFor: cliLane }).cli.stalled).toBe(false);
    // An unsplit spread is Phase 1.3's, not the CLI lane's: it does not count as waiting.
    const spread = { ...waiting, needs_splitting: true };
    expect(flowCheck([spread, oldHold], { now: NOW, laneFor: cliLane }).cli.waiting).toBe(0);
  });
});
