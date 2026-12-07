// PRIOR ART: scripts/lib/lanes.mjs CRON_ROWS says which cron LINE runs and on what route, per line; it does not say
// what a QA line's verdicts feed, counts no calls, and the spare rounds (started by spare-lane.py, not by a line of
// their own) have no row. scripts/audit/holdings-count.mjs counts book_checks and lane_judge_verdicts rows all-time by
// method x month, not by stream or week, and not what came of them. scripts/audit/quality-sample-snapshot.mjs reads
// the uniform stratum only, for the rate. scripts/audit/model-usage-snapshot.mjs counts page WRITES by engine. The
// 2026-11-20 count (ops repo costs/audits/2026-11-20-gex45-opus-spend.md, addendum) was made by hand; this is that
// count as code (v3#604).
/**
 * QA streams (v3#604): every standing use of an Opus judge on served text, in ONE list, with what its verdicts feed
 * and what reads nothing; and the week's count per stream (qaStreamsWeek), written daily to ops_reports `qa-streams`
 * by scripts/audit/quality-sample-snapshot.mjs and read by `situation` and /admin/quality/sample.
 *
 * A stream is a row here, not a discovery: `feeds` and `reads_nothing` are statements about the code, checked by
 * hand when the row is written (each names the file that reads). tests/unit/qa-streams.test.ts holds the list to the
 * registry: every current CRON_ROWS line whose route is an Opus judge belongs to a stream, and every stream's cron
 * rows and retired pattern exist. A model-read book_checks row no stream claims is counted under `unregistered` by
 * method (one-off tests and repairs land there), so a new standing stream shows before anyone writes its row.
 *
 * store:   'book_checks' (one row a book; `run` matches run_id; `method` the method_id) or 'lane_judge_verdicts'
 *          (one document a call).
 * shape:   'pair' (two facing pages a call, the page break seen) or 'single page'.
 * pattern: the RETIRED_PATTERNS id the stream's shape falls under, if any (lanes.mjs).
 * draw:    how its books or pages are chosen, in a phrase.
 * cron:    CRON_ROWS ids of the lines that run it; [] when a job starts it (the spare rounds).
 */
import { CRON_ROWS, RETIRED_PATTERNS } from './lanes.mjs';
// Live verdicts only: a test row (origin 'test') never counts as a stream's call (scripts/eval/lib/judge-rows.mjs).
import { verdictQuery } from '../eval/lib/judge-rows.mjs';

export const REPORT_ID = 'qa-streams';
export const PAIRED_METHOD = 'paired-fifths-check';

const BOOK_CHECK_FEEDS = [
  'reader warnings on the book and its pages (src/lib/book-warnings.ts)',
  'OCR findings: the flagged re-read lane on gex45 (cli-ocr-lane.mjs --quality=flagged)',
  'the Monday loop (error-zoo/labels.mjs, repair-queue.mjs, digest on v2#8632, next week\'s risk pool)',
  'book-check-priority.mjs (a checked book is not drawn again for 30 days)',
];
const BOOK_CHECK_GAP = 'an English finding has no repair lane; the repair queue\'s queued rows have no executor (a repair is a decision)';

export const QA_STREAMS = [
  { id: 'qs-weekly', name: 'Weekly quality sample', store: 'book_checks', method: PAIRED_METHOD, run: /^qs-weekly-/, shape: 'pair', issue: 550,
    draw: 'stratified: 80 served books a week, floor + Neyman by language x form cell, plus 10 planted controls',
    cron: ['l7a-quality-sample-weekly'],
    feeds: ['the quality sample: the library-wide rate (/admin/quality/sample)', ...BOOK_CHECK_FEEDS], reads_nothing: BOOK_CHECK_GAP },
  { id: 'pf-daily', name: 'Daily book check', store: 'book_checks', method: PAIRED_METHOD, run: /^pf-daily-/, shape: 'pair', issue: 381,
    draw: '40 served books a day: 24 stratified, 16 from book-check-priority (risk)',
    cron: ['cloudlayer-paired-fifths-daily'],
    feeds: ['the quality sample (its stratified books only)', ...BOOK_CHECK_FEEDS], reads_nothing: `${BOOK_CHECK_GAP}; its risk books enter no rate` },
  { id: 'spare-pf', name: 'Spare-quota rounds', store: 'book_checks', method: PAIRED_METHOD, run: /^spare-pf-/, shape: 'pair', issue: 6395,
    draw: 'the daily lane\'s draw, run when an account has quota left before its reset (spare-lane.py); no cap of its own per week',
    cron: [],
    feeds: ['the quality sample (its stratified books only)', ...BOOK_CHECK_FEEDS], reads_nothing: `${BOOK_CHECK_GAP}; its risk books enter no rate` },
  { id: 'lane-judge', name: 'Nightly lane judge', store: 'lane_judge_verdicts', shape: 'single page', pattern: 'single-page-qa', issue: 7611,
    draw: 'pages the agy / GPU lanes wrote: a random draw by book (router evidence), and every page a lane check-flagged, first in the queue',
    cron: ['l7a-lane-judge-nightly'],
    feeds: ['the router table (random stratum only: scripts/eval/estimator/router-table, the nightly rebuild)', 'the pooled quality estimator (pooled-quality/build-table.mjs)'],
    reads_nothing: 'check-flagged pages are never evidence (lane-judge-sampler.mjs inEvidence); a rejected page goes to a retry file no code reads' },
  // After lane-judge: qaStreamsWeek counts the FIRST lane_judge_verdicts stream, and live rows only. This round writes
  // test rows (test.evidence production-pairs), so its week here reads 0; its cost is the meter lines in its log.
  { id: 'pp-round', name: 'Production pairs judge', store: 'lane_judge_verdicts', shape: 'pair', issue: 1570,
    draw: 'the waiting paired pages of new books (production-pairs.json), at most 50 calls a day and judge.weekly_cap challenger rows a week',
    cron: ['cloudlayer-production-pairs-judge'],
    feeds: ['route-evidence.mjs export: router-table/production-pairs.json, decide: false (no route changes from it yet)'],
    reads_nothing: 'no served text, reader warning or containment: a live page judged a wrong leaf is printed in the round log only; calls are not counted here (test rows), see /data/scratch/sl/logs/pp-round.log on cloudlayer' },
];

/** Which stream a book_checks row belongs to (by method and run id), or null. */
export function streamOfCheck(row, streams = QA_STREAMS) {
  return streams.find((s) => s.store === 'book_checks' && s.method === row.method_id && s.run.test(String(row.run_id ?? ''))) ?? null;
}

/** The retired pattern a stream's shape falls under ({ id, why }), or null. */
export const retiredPatternOf = (s) => (s.pattern ? { id: s.pattern, why: RETIRED_PATTERNS.find((p) => p.id === s.pattern)?.why ?? 'unknown pattern id' } : null);

/** Problems with the registry itself, for the test: unknown cron rows or patterns, and Opus-judge lines no stream names. */
export function registryProblems(streams = QA_STREAMS, rows = CRON_ROWS) {
  const out = [];
  const named = new Set(streams.flatMap((s) => s.cron));
  for (const s of streams) {
    for (const id of s.cron) if (!rows.some((r) => r.id === id)) out.push(`${s.id}: cron row ${id} is not in CRON_ROWS`);
    if (s.pattern && !RETIRED_PATTERNS.some((p) => p.id === s.pattern)) out.push(`${s.id}: pattern ${s.pattern} is not in RETIRED_PATTERNS`);
    if (!s.feeds?.length && !s.reads_nothing) out.push(`${s.id}: says neither what it feeds nor that nothing reads it`);
  }
  for (const r of rows) if (r.status === 'current' && /^Opus \(judge\)/.test(r.route ?? '') && !named.has(r.id)) out.push(`CRON_ROWS ${r.id} runs an Opus judge and no QA stream names it`);
  return out;
}

const later = (a, b) => !!a && !!b && new Date(a).getTime() > new Date(b).getTime() + 1000;
const blank = (s) => ({
  id: s.id, name: s.name, shape: s.shape, draw: s.draw, issue: s.issue ?? null, cron: s.cron, feeds: s.feeds, reads_nothing: s.reads_nothing ?? null,
  retired_pattern: retiredPatternOf(s),
  calls: 0, calls_recorded: 0, calls_estimated: 0, books: 0, pages: 0, verdicts: { show: 0, caveat: 0, fix: 0 },
  flagged_pages: 0, flagged_ocr: 0, flagged_english: 0, changed_after: 0, repaired_by_lane: 0,
});

/** The spare lane's repair waves (v3#930, scripts/batch/wrong-leaf-repair.mjs --source=flags): their page_revisions run ids. */
export const REPAIR_LANE_RUN = '^spare-fix-';

/**
 * One book_checks row into its stream's tally. Calls are reader.calls when the row has it (v3#604), else the pairs
 * judged (frame.pairs, else half the pages read): an estimate that misses failed and repeated calls.
 * Returns the row's flagged pages ([{ page_id, checked_at }]) for the changed-after lookup.
 */
export function tallyCheck(t, r) {
  const recorded = Number.isInteger(r.reader?.calls) && r.reader.calls > 0;
  const n = recorded ? r.reader.calls : Number(r.frame?.pairs) || Math.ceil((r.pages_read?.length ?? 0) / 2);
  t.calls += n; t[recorded ? 'calls_recorded' : 'calls_estimated'] += n;
  t.books++; t.pages += r.pages_read?.length ?? 0;
  if (t.verdicts[r.verdict] != null) t.verdicts[r.verdict]++;
  const ids = new Map((r.text_provenance ?? []).map((p) => [p.page_number, p.page_id]));
  const flagged = [];
  for (const f of r.page_findings ?? []) {
    t.flagged_pages++;
    if (f.wrong_page || (f.errors ?? []).some((e) => e.stage === 'ocr')) t.flagged_ocr++;
    if ((f.errors ?? []).some((e) => e.stage === 'translation')) t.flagged_english++;
    if (ids.get(f.page_number)) flagged.push({ page_id: ids.get(f.page_number), checked_at: r.checked_at });
  }
  return flagged;
}

/**
 * The week's QA by stream. Read-only: book_checks and lane_judge_verdicts of the window, the planted controls of the
 * window's quality-sample rounds, and one projected read of the flagged pages (id and the two updated_at stamps) to
 * count how many were written again AFTER the check. That last number is any later write by any lane, so it is an
 * upper bound on repairs, and says so where it is shown.
 */
export async function qaStreamsWeek(db, { now = new Date(), days = 7, streams = QA_STREAMS, roundsCollection = 'quality_sample_rounds' } = {}) {
  const until = new Date(now), since = new Date(until.getTime() - days * 864e5);
  const tallies = new Map(streams.map((s) => [s.id, blank(s)]));
  const unregistered = new Map();
  const flaggedBy = new Map(streams.map((s) => [s.id, []]));

  const cur = db.collection('book_checks').find({ 'reader.kind': 'model', checked_at: { $gte: since, $lt: until } },
    { projection: { _id: 0, method_id: 1, run_id: 1, checked_at: 1, verdict: 1, 'frame.pairs': 1, pages_read: 1, 'reader.calls': 1, 'reader.model': 1,
      'page_findings.page_number': 1, 'page_findings.wrong_page': 1, 'page_findings.errors.stage': 1, 'text_provenance.page_number': 1, 'text_provenance.page_id': 1 } }).batchSize(500);
  for await (const r of cur) {
    const s = streamOfCheck(r, streams);
    if (!s) {
      // Not a standing stream: a one-off run, a calibration, another method. Named so a new stream cannot hide.
      const key = r.method_id === PAIRED_METHOD ? `${PAIRED_METHOD} (run ids no stream claims)` : r.method_id;
      const u = unregistered.get(key) ?? { key, store: 'book_checks', rows: 0, pages: 0 };
      u.rows++; u.pages += r.pages_read?.length ?? 0; unregistered.set(key, u);
      continue;
    }
    flaggedBy.get(s.id).push(...tallyCheck(tallies.get(s.id), r));
  }

  // Planted controls of the weekly round: judge calls recorded on the round, never as book_checks rows.
  for (const s of streams.filter((x) => x.store === 'book_checks')) {
    const rounds = await db.collection(roundsCollection).find({ _id: { $regex: s.run.source }, 'controls.updated_at': { $gte: since, $lt: until } }, { projection: { 'controls.items.model': 1, 'controls.items.caught': 1 } }).toArray().catch(() => []);
    // One judge call a planted control that was judged (it has a model or a caught value); one that failed before its call is not a call.
    const c = rounds.reduce((a, r) => a + (r.controls?.items ?? []).filter((i) => i.model || i.caught != null).length, 0);
    if (c) { const t = tallies.get(s.id); t.calls += c; t.calls_recorded += c; t.control_calls = c; }
  }

  // The lane judge: one document a call; judged_at is an ISO string there.
  const lj = streams.find((s) => s.store === 'lane_judge_verdicts');
  if (lj) {
    const t = tallies.get(lj.id);
    const rows = await db.collection('lane_judge_verdicts').aggregate([
      { $match: verdictQuery({ called: { $ne: false }, judged_at: { $gte: since.toISOString(), $lt: until.toISOString() } }) },
      { $group: { _id: { kind: '$kind', stratum: '$draw.stratum' }, n: { $sum: 1 }, rejected: { $sum: { $cond: [{ $eq: ['$verdict.accept', false] }, 1, 0] } }, books: { $addToSet: '$book_id' } } },
    ]).toArray();
    t.by_kind = {}; const books = new Set();
    for (const r of rows) {
      t.calls += r.n; t.calls_recorded += r.n;
      const k = r._id.kind === 'item' ? (r._id.stratum === 'flagged' ? 'flagged' : 'evidence') : r._id.kind === 'draft' ? 'draft' : 'control';
      t.by_kind[k] = (t.by_kind[k] ?? 0) + r.n;
      if (r._id.kind === 'item') { t.pages += r.n; t.flagged_pages += r.rejected; t.flagged_ocr += r.rejected; for (const b of r.books) books.add(b); }
    }
    t.books = books.size;
    delete t.verdicts;
    const rej = await db.collection('lane_judge_verdicts').find(verdictQuery({ kind: 'item', 'verdict.accept': false, called: { $ne: false }, judged_at: { $gte: since.toISOString(), $lt: until.toISOString() } }), { projection: { _id: 0, page_id: 1, judged_at: 1 } }).toArray();
    flaggedBy.get(lj.id).push(...rej.map((r) => ({ page_id: r.page_id, checked_at: r.judged_at })));
  }

  // What came of it: flagged pages written again after the check.
  const all = [...new Set([...flaggedBy.values()].flat().map((f) => f.page_id))];
  const live = new Map();
  for (let i = 0; i < all.length; i += 2000) {
    for await (const p of db.collection('pages').find({ id: { $in: all.slice(i, i + 2000) } }, { projection: { _id: 0, id: 1, 'ocr.updated_at': 1, 'translation.updated_at': 1 } }).batchSize(1000)) live.set(p.id, p);
  }
  // Of those, the pages the spare lane's repair waves wrote (v3#930): their writes since the window opened.
  const lane = { runs: new Set(), pages: new Set(), ocr: new Set(), english: new Set() };
  for await (const r of db.collection('page_revisions').find({ run_id: { $regex: REPAIR_LANE_RUN }, created_at: { $gte: since } }, { projection: { _id: 0, page_id: 1, field: 1, run_id: 1 } }).batchSize(1000)) {
    lane.runs.add(String(r.run_id).replace(/-ocr$/, '')); lane.pages.add(r.page_id);
    (r.field === 'ocr' ? lane.ocr : lane.english).add(r.page_id);
  }
  for (const [id, list] of flaggedBy) {
    const t = tallies.get(id);
    for (const f of list) {
      const p = live.get(f.page_id);
      if (p && (later(p.ocr?.updated_at, f.checked_at) || later(p.translation?.updated_at, f.checked_at))) t.changed_after++;
      if (lane.pages.has(f.page_id)) t.repaired_by_lane++;
    }
  }

  return {
    _id: REPORT_ID, generated_at: until, generated_by: 'scripts/lib/qa-streams.mjs qaStreamsWeek', days, since, until,
    streams: [...tallies.values()],
    repair_lane: { issue: 930, waves: lane.runs.size, pages_written: lane.pages.size, ocr_written: lane.ocr.size, english_written: lane.english.size },
    unregistered: [...unregistered.values()].sort((a, b) => b.rows - a.rows),
    notes: {
      calls: 'calls_recorded are counted (reader.calls on the row, one document a lane-judge call, controls on the round); calls_estimated are pairs judged on rows written before reader.calls (v3#604) and miss failed calls',
      changed_after: 'flagged pages whose transcription or English was written again after the check, by any lane: an upper bound on repairs',
      repaired_by_lane: 'of those, pages the spare lane\'s repair waves (v3#930, run ids spare-fix-*) wrote in the window',
    },
  };
}

const num = (n) => Number(n ?? 0).toLocaleString('en-US');

/** The block for `situation`: one line a stream, plain text. `ageText` is how old the report is ("5h ago"). */
export function formatStreams(report, { ageText = null } = {}) {
  if (!Array.isArray(report?.streams)) return ['== Opus QA by stream: no report yet (ops_reports qa-streams; written daily by quality-sample-snapshot.mjs on l7a, v3#604)'];
  const L = [`== Opus QA by stream, last ${report.days} days${ageText ? ` (report ${ageText})` : ''}: ${num(report.streams.reduce((a, s) => a + (Number(s?.calls) || 0), 0))} calls · detail and what each feeds: /admin/quality/sample · scripts/lib/qa-streams.mjs`];
  for (const s of report.streams) {
    if (!s || typeof s.id !== 'string') continue;   // a malformed row must not take the situation report down
    const est = s.calls_estimated ? (s.calls_recorded ? ' (part estimated)' : ' (estimated)') : '';
    const what = s.by_kind
      ? `${num(s.by_kind.evidence)} router evidence, ${num(s.by_kind.flagged)} check-flagged (not evidence), ${num((s.by_kind.control ?? 0) + (s.by_kind.draft ?? 0))} controls and drafts`
      : `${num(s.books)} books · fix ${num(s.verdicts?.fix)}`;
    const came = s.flagged_pages ? ` · ${num(s.flagged_pages)} pages flagged, ${num(s.changed_after)} written again since${s.repaired_by_lane ? ` (${num(s.repaired_by_lane)} by the repair waves)` : ''}` : '';
    L.push(`   ${s.id.padEnd(10)} ${num(s.calls).padStart(6)} calls${est} · ${what}${came}${s.retired_pattern ? ` · RETIRED SHAPE (${s.retired_pattern.id})` : ''}`);
  }
  const rl = report.repair_lane;
  if (rl) L.push(`   repairs    the spare lane's repair waves (v3#${rl.issue}): ${num(rl.waves)} wave(s), ${num(rl.pages_written)} pages written (transcription ${num(rl.ocr_written)}, English ${num(rl.english_written)})`);
  const other = report.unregistered ?? [];
  if (other.length) L.push(`   other model reads, no standing stream: ${other.slice(0, 4).map((u) => `${u.key} ${num(u.rows)} rows`).join(' · ')}${other.length > 4 ? ` · ${other.length - 4} more` : ''}`);
  return L;
}
