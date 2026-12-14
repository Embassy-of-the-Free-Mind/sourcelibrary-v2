#!/usr/bin/env node
// PRIOR ART: scripts/batch/cli-translate-lane.mjs `stale` (re-translates stale pages from scratch, one routing row and one
// OCR lane at a time; this lane REVIEWS the stored English instead, the arm the #342 test measured) and
// scripts/batch/cli-translate.mjs apply (the CLI writer: engine block, page-text-writer row, sweep_log; copied here).
// scripts/batch/twopass-review.mjs reviews a fresh draft with Opus, not served English. None takes pages with a serious
// English finding, and none checks a review against its own source (the step-1 guard).
/**
 * english-repair-lane — correct a page's SERVED English in place against the page image and the current
 * transcription (#342). The 2026-11-14 test's arm D ("blind review"): agy Gemini 3.8 Flash low gets the image, the
 * transcription and the stored English, and is told to correct what is wrong and leave the rest exactly as it is.
 *
 * Route: english-repair-blind-342 — agy gemini-3.8-flash-low (the live English route's model, translation-routing-table.json
 *        `*-cli-agy*` rows), prompt scripts/lib/english-repair.mjs blindReviewPrompt; measured in
 *        scripts/eval/experiments/2026-11-14-english-repair-342.md and 2026-11-29-english-repair-checks-342.md.
 *
 *   node --env-file=.env.production.local scripts/batch/english-repair-lane.mjs count [--exclude-pipeline=a,b]
 *   node --env-file=.env.production.local scripts/batch/english-repair-lane.mjs run --out=DIR [--slice=all|stale|finding]
 *        [--max-pages=50] [--concurrency=2] [--agy-home=auto|default|DIR] [--floor-5h=0.25] [--book=ID[,ID]] [--apply]
 *   node --env-file=.env.production.local scripts/batch/english-repair-lane.mjs reaudit --run-id=ID --out=DIR [--n=50]
 *
 * DRY RUN BY DEFAULT. `count` reads Mongo only. `run` without --apply makes the review calls (subscription quota, $0)
 * and keeps every output and guard verdict in DIR/reads/, and writes nothing. `--apply` writes; it waits on Derek's
 * DECISION on #342, because it changes served English at scale.
 *
 * WHICH PAGES, in this order (each page: visible book not held, not an English original; the page served (not
 * withheld), English present and not human-edited, not health-blocked, OCR present and not unreadable, a translatable
 * page type, not a repeat capture):
 *   1. stale  `translation_stale.reason` ocr_rewritten (a lane re-read or corrected the transcription), then ocr_newer
 *             (the transcription is newer than the English). Pages whose `ocr.pipeline` is in --exclude-pipeline are
 *             left to the lane that owns them; the default excludes agy-reread-lite-7853 and agy-reread-flash3-1827, which cli-translate-lane.mjs
 *             `stale` re-translates (#7263).
 *   2. finding  a model check (book_checks page_findings) recorded a serious defect in the page's ENGLISH, and the
 *             English is unchanged since the check (content hash at the check, else updated_at before it).
 *
 * THE GUARDS before a write (scripts/lib/english-repair.mjs repairGuard, measured in #342 step 1): source overlap (an
 * output that hands back the transcription), new tag kinds, chatter; an output under 1% changed is not written.
 * Then the page is read again and must still hold the transcription and English that were sent. Then the door
 * (translate-core writePageTranslation): page_revisions snapshot, human-edit guard, the health / hidden-meta /
 * reasoning-leak / stray-script / neighbour refusals, provenance, `translation_stale` cleared. Then a
 * page-text-writer row with the run id, so `scripts/maintenance/revert-run.mjs --run-id <id>` undoes the run.
 *
 * RE-AUDIT (`reaudit`): after a write run, N written pages (one per book, seeded) are judged by Opus through
 * `claude -p`, the judge of the 2026-11-14 test (route-judge-6740/judge.mjs judgePrompt, one text a call, against
 * the image): the English before the run and the English now. It reports serious defects (misleads + wrong_text)
 * before and after, better / same / worse per page, and the revert command for the pages judged worse. Opus is the
 * other family: Gemini wrote the repair.
 *
 * HOW IT STOPS: a quota reply, the pool's quota floor (a quality lane: it keeps the finish-first reserve), --max-pages.
 * Each page it does not write goes to DIR/../english-repair-ledger.jsonl with the reason and is not tried again.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { MongoClient } from 'mongodb';
import { VISIBLE_PAGE_MATCH } from '../lib/page-counts.mjs';
import { SKIP_TRANSLATION_PAGE_TYPES, writePageTranslation, syncBookTranslationCounters } from '../lib/translate-core.mjs';
import { blindReviewPrompt, repairGuard, body, indexBlocks, MODEL, PROMPT_ID, PROMPT_VERSION, TASK } from '../lib/english-repair.mjs';
import { gatedImageRead, agyUsage } from '../lib/agy-cli.mjs';
import { agyBlocked } from '../lib/model-limits.mjs';
import { agyEnv, readPools, choosePool, poolName, quotaBuckets, readQuotaStdout, pullFinishQueue } from '../lib/agy-pools.mjs';
import { quotaFloor, parseAgyHome, byRereadPriority } from './cli-ocr-lane.mjs';
import { claimBook, releaseAll as releaseClaims, holderId } from '../lib/book-claims.mjs';
import { isHeld } from '../lib/pipeline-hold.mjs';
import { getPageSource } from '../lib/page-image-url.mjs';
import { fetchPageImage } from '../lib/master-read.mjs';  // e-rara through its one door (v3#466); a master that left R2 from the Storage Box or e2 (#1637)
import { geminiEngine, engineNameForCli, translationInput, notRecorded, codeVersion, host, contentHash } from '../lib/write-provenance.mjs';
import { buildTextRevision, newRunId, priorFieldFromRevision, textHash } from '../lib/page-text-writer.mjs';
import { recordSweepAction } from '../lib/sweep-log.mjs';
import { skipIfEngineUnavailable } from '../lib/engines.mjs';

const CALL_SITE = 'scripts/batch/english-repair-lane.mjs';
const SWEEP = 'english-repair-342';
const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const MODE = process.argv[2];
const APPLY = process.argv.includes('--apply');
export const DEFAULT_EXCLUDE = ['agy-reread-lite-7853', 'agy-reread-flash3-1827'];   // #1827: cli-translate-lane.mjs stale owns both
const SERIOUS = new Set(['misleads', 'wrong_text']);

/** The page filter both slices share: served, machine English, readable OCR. */
export const SERVED_MACHINE_ENGLISH = Object.freeze({
  ...VISIBLE_PAGE_MATCH,
  'translation.data': { $exists: true, $nin: [null, ''] },
  'translation.source': { $ne: 'manual' },
  'translation.edited_by': { $exists: false },
  'translation.health_blocked': { $exists: false },
  translation_withheld: { $exists: false },
  'ocr.data': { $exists: true, $nin: [null, ''] },
  'ocr.unreadable': { $ne: true },
  page_type: { $nin: SKIP_TRANSLATION_PAGE_TYPES },
});
export const staleFilter = (reason, exclude = DEFAULT_EXCLUDE) => ({ ...SERVED_MACHINE_ENGLISH, 'translation_stale.reason': reason, ...(exclude.length ? { 'ocr.pipeline': { $nin: exclude } } : {}) });
const PAGE_PROJECTION = { id: 1, book_id: 1, page_number: 1, page_type: 1, photo: 1, archived_photo: 1, display_photo: 1, crop: 1, split: 1, ocr: 1, translation: 1, translation_stale: 1, translation_withheld: 1, repeat_of: 1 };
const BOOK_PROJECTION = { id: 1, title: 1, publisher: 1, language: 1, year: 1, published: 1, image_source: 1, facing_translation: 1, human_read_count: 1, pages_translated: 1, visible: 1, pipeline_auto: 1 };
// The hold marker is `pipeline_auto.hold` (isHeld). This line tested `pipeline_auto.held`, a field no book has
// (0 of 500,568 held books on 2026-12-03), so every held book passed (#342, found by the #1718 read).
export const eligibleBook = (b) => !!b && b.visible === true && !isHeld(b) && !/^english$/i.test(String(b.language || '').trim());

/** book_id → page count for one stale reason, eligible books only. */
async function staleBooks(db, reason, exclude) {
  const rows = await db.collection('pages').aggregate([{ $match: staleFilter(reason, exclude) }, { $group: { _id: '$book_id', n: { $sum: 1 } } }], { allowDiskUse: true, maxTimeMS: 600_000 }).toArray();
  const books = await db.collection('books').find({ id: { $in: rows.map((r) => r._id) } }, { projection: BOOK_PROJECTION }).toArray();
  const ok = new Map(books.filter(eligibleBook).map((b) => [b.id, b]));
  return rows.filter((r) => ok.has(r._id)).map((r) => ({ book: ok.get(r._id), n: r.n }));
}

/** Pages a model check found a serious ENGLISH defect on, English unchanged since: [{ page_id, book_id, page_number, check }]. */
async function findingPages(db) {
  const cur = db.collection('book_checks').find({ 'page_findings.errors.stage': 'translation' }, { projection: { book_id: 1, method_id: 1, run_id: 1, checked_at: 1, page_findings: 1, text_provenance: 1 } }).batchSize(500);
  const want = new Map();
  for await (const c of cur) {
    const prov = new Map((c.text_provenance || []).map((t) => [t.page_number, t]));
    for (const f of c.page_findings || []) {
      if (!(f.errors || []).some((e) => e.stage === 'translation')) continue;
      const t = prov.get(f.page_number) || {};
      const k = `${c.book_id}|${f.page_number}`;
      const prev = want.get(k);
      if (!prev || prev.checked_at < c.checked_at) want.set(k, { book_id: c.book_id, page_number: f.page_number, page_id: t.page_id ?? null, checked_at: c.checked_at, hash: t.translation_content_hash ?? null, method: c.method_id, run: c.run_id, classes: (f.errors || []).filter((e) => e.stage === 'translation').map((e) => e.class).filter(Boolean) });
    }
  }
  const all = [...want.values()], out = [];
  for (let i = 0; i < all.length; i += 500) {
    const chunk = all.slice(i, i + 500);
    const docs = await db.collection('pages').find({ ...SERVED_MACHINE_ENGLISH, $or: chunk.map((w) => ({ book_id: w.book_id, page_number: w.page_number })) }, { projection: { id: 1, book_id: 1, page_number: 1, 'translation.content_hash': 1, 'translation.updated_at': 1 } }).toArray();
    const live = new Map(docs.map((d) => [`${d.book_id}|${d.page_number}`, d]));
    for (const w of chunk) {
      const d = live.get(`${w.book_id}|${w.page_number}`);
      if (!d) continue;
      const same = w.hash ? d.translation?.content_hash === w.hash : d.translation?.updated_at && w.checked_at && new Date(d.translation.updated_at) <= new Date(w.checked_at);
      if (same) out.push({ ...w, page_id: d.id });
    }
  }
  const books = await db.collection('books').find({ id: { $in: [...new Set(out.map((p) => p.book_id))] } }, { projection: BOOK_PROJECTION }).toArray();
  const ok = new Map(books.filter(eligibleBook).map((b) => [b.id, b]));
  return out.filter((p) => ok.has(p.book_id)).map((p) => ({ ...p, book: ok.get(p.book_id) }));
}

async function connect() {
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60_000 });
  await client.connect();
  return { client, db: client.db('bookstore') };
}
const excludeArg = () => (arg('exclude-pipeline') === undefined ? DEFAULT_EXCLUDE : arg('exclude-pipeline').split(',').filter(Boolean));

async function count() {
  const { client, db } = await connect();
  const ex = excludeArg();
  const out = { at: new Date().toISOString(), exclude_pipeline: ex, slices: {} };
  for (const reason of ['ocr_rewritten', 'ocr_newer']) {
    const b = await staleBooks(db, reason, ex);
    out.slices[`stale/${reason}`] = { pages: b.reduce((s, x) => s + x.n, 0), books: b.length };
  }
  const f = await findingPages(db);
  out.slices.finding = { pages: f.length, books: new Set(f.map((p) => p.book_id)).size, by_method: f.reduce((a, p) => ({ ...a, [p.method]: (a[p.method] ?? 0) + 1 }), {}) };
  console.log(JSON.stringify(out, null, 1));
  if (arg('out')) { fs.mkdirSync(arg('out'), { recursive: true }); fs.writeFileSync(path.join(arg('out'), 'count.json'), JSON.stringify(out, null, 1)); }
  await client.close();
}

const readLedger = (f) => new Set(fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l).page_id; } catch { return null; } }).filter(Boolean) : []);

async function run() {
  const OUT = arg('out') && path.resolve(arg('out'));
  if (!OUT) { console.error('run needs --out=DIR'); process.exit(2); }
  skipIfEngineUnavailable('agy', 'english-repair run');
  const SLICE = arg('slice', 'all'), MAX = Number(arg('max-pages', 50)), CONC = Number(arg('concurrency', 2)), floor5h = Number(arg('floor-5h', 0.25));
  if (!['all', 'stale', 'finding'].includes(SLICE) || !(CONC >= 1 && CONC <= 6)) { console.error('--slice all|stale|finding, --concurrency 1..6'); process.exit(2); }
  const onlyBooks = arg('book') ? new Set(arg('book').split(',')) : null;
  fs.mkdirSync(path.join(OUT, 'reads'), { recursive: true });
  const LEDGER = path.join(path.dirname(OUT), 'english-repair-ledger.jsonl');
  const ledger = readLedger(LEDGER);
  const { client, db } = await connect();
  await pullFinishQueue(db);
  // The pool, as cli-translate-lane.mjs stale picks it: a quality lane keeps the finish-first reserve.
  const toBuckets = (r) => [{ id: 'gemini-weekly', remaining_fraction: r.weekly, reset_time: r.weeklyReset }, { id: 'gemini-5h', remaining_fraction: r.fiveHour }];
  const want = parseAgyHome(arg('agy-home'));
  let home = want.home ?? null;
  if (want.auto) {
    const pick = choosePool(readPools(), (r) => { const f = quotaFloor(toBuckets(r), { floor5h, yieldToFinish: true }); return { open: f.ok, why: f.why }; });
    if (!pick) { console.log('english-repair: no agy pool has its floor open; nothing read'); await client.close(); return; }
    home = pick.home;
  }
  Object.assign(process.env, agyEnv(home));
  const POOL = poolName({ home });
  const agyVersion = (spawnSync('agy', ['--version'], { encoding: 'utf8', timeout: 30_000 }).stdout || '').trim() || 'unknown';
  const runId = newRunId('english-repair-lane');
  const holder = holderId(process.env.JOB_NAME || 'english-repair-lane');

  // The queue: stale ocr_rewritten, stale ocr_newer, then finding pages; books by byRereadPriority inside a slice.
  const queue = [];
  const ex = excludeArg();
  if (SLICE !== 'finding') for (const reason of ['ocr_rewritten', 'ocr_newer']) {
    for (const { book } of (await staleBooks(db, reason, ex)).sort((a, b) => byRereadPriority(a.book, b.book))) if (!onlyBooks || onlyBooks.has(book.id)) queue.push({ slice: `stale/${reason}`, book, filter: { book_id: book.id, ...staleFilter(reason, ex) } });
  }
  if (SLICE !== 'stale') {
    const byBook = new Map();
    for (const p of await findingPages(db)) if (!onlyBooks || onlyBooks.has(p.book_id)) (byBook.get(p.book_id) ?? byBook.set(p.book_id, { book: p.book, ids: [] }).get(p.book_id)).ids.push(p.page_id);
    for (const { book, ids } of byBook.values()) queue.push({ slice: 'finding', book, filter: { id: { $in: ids }, ...SERVED_MACHINE_ENGLISH } });
  }
  console.log(`english-repair ${runId}: pool ${POOL}, agy ${agyVersion}, ${queue.length} book-slices queued (${SLICE}); up to ${MAX} pages, ${CONC} at a time${APPLY ? '' : ', DRY RUN (reads, writes nothing)'}`);

  const tally = { read: 0, written: 0, would_write: 0, unchanged: 0, refused: {}, skipped: {} };
  const bump = (o, k) => { o[k] = (o[k] ?? 0) + 1; };
  const written = new Map();
  let budget = MAX, stop = null;
  const ledgerPage = (p, slice, outcome, extra = {}) => { fs.appendFileSync(LEDGER, JSON.stringify({ page_id: p.id, book_id: p.book_id, page_number: p.page_number, slice, outcome, run: runId, apply: APPLY, at: new Date().toISOString(), ...extra }) + '\n'); ledger.add(p.id); };

  const one = async (p, book, slice) => {
    const src = getPageSource(p);
    if (!src) { bump(tally.skipped, 'no image'); return; }
    const res = await fetchPageImage(src).catch((e) => ({ ok: false, status: e.message }));
    if (!res.ok) { bump(tally.skipped, 'image fetch'); return; }
    const img = Buffer.from(await res.arrayBuffer());
    const b = agyBlocked(MODEL); if (b) { stop = `model blocked: ${b.reason ?? JSON.stringify(b)}`; return; }
    const prompt = blindReviewPrompt({ language: book.language, ocr: p.ocr.data, translation: p.translation.data });
    const t0 = new Date();
    const r = await gatedImageRead(prompt, img, { model: MODEL, task: 'ocr', attempts: 2, tmp: process.env.TMPDIR || os.tmpdir() });
    if (r.cls === 'quota') { stop = 'quota reply'; return; }
    tally.read++;
    const out = String(r.answer || '').trim();
    const g = out ? repairGuard({ out, stored: p.translation.data, ocr: p.ocr.data }) : { ok: false, reason: `no answer${r.problem ? `: ${r.problem}` : ''}` };
    const rec = { page_id: p.id, book_id: p.book_id, page_number: p.page_number, slice, pool: POOL, model: MODEL, guard: g, calls: r.calls, usage: agyUsage(r.usage), image_url: src, image_sha256: createHash('sha256').update(img).digest('hex'), ocr_hash: contentHash(p.ocr.data), translation_hash: contentHash(p.translation.data), prompt_sent_hash: contentHash(prompt), text: out };
    fs.writeFileSync(path.join(OUT, 'reads', `${p.id}.json`), JSON.stringify(rec));
    if (!g.ok) {
      if (g.reason === 'unchanged') tally.unchanged++; else bump(tally.refused, g.reason.split(':')[0]);
      if (APPLY) ledgerPage(p, slice, g.reason, { measures: g.measures });
      console.log(`  ${book.id.slice(-6)} p.${p.page_number} ${slice}: ${g.reason} ${JSON.stringify(g.measures ?? {})}`);
      return;
    }
    const text = [body(out), ...indexBlocks(p.translation.data)].join('\n\n');
    console.log(`  ${book.id.slice(-6)} p.${p.page_number} ${slice}: ${APPLY ? 'WRITE' : 'would write'} changed ${g.measures.changed} overlap rise ${g.measures.overlap_rise}`);
    if (!APPLY) { tally.would_write++; return; }
    // Compare-and-set by hand: the page must still hold what was sent.
    const fresh = await db.collection('pages').findOne({ id: p.id }, { projection: PAGE_PROJECTION });
    if (!fresh || contentHash(fresh.ocr?.data || '') !== rec.ocr_hash || contentHash(fresh.translation?.data || '') !== rec.translation_hash) { bump(tally.skipped, 'page changed since the read'); ledgerPage(p, slice, 'changed since read'); return; }
    const engine = geminiEngine({
      name: engineNameForCli('agy'), call_site: CALL_SITE, api: 'cli', cli: { name: 'agy', version: agyVersion }, model: MODEL,
      prompt: { id: PROMPT_ID, name: 'English repair, blind review (#342 arm D)', version: PROMPT_VERSION, hash: contentHash(TASK), sent_hash: rec.prompt_sent_hash, sent_chars: prompt.length },
      generationConfig: notRecorded('agy -p exposes no temperature, output cap or thinking setting; the model id names the tier'),
      run: { job_id: runId, code_version: await codeVersion(), host: host(), at: new Date(), read_started_at: t0, pool: POOL, slice, guard: g.measures, image_sha256: rec.image_sha256, reason: `#342 English repair (${slice})` },
      input: translationInput({ ocrText: fresh.ocr?.data ?? '', ocrUpdatedAt: fresh.ocr?.updated_at, context: { repaired_from: rec.translation_hash, prior_model: fresh.translation?.model ?? null } }),
    });
    const w = await writePageTranslation(db, { page: fresh, book, text, promptRef: { id: PROMPT_ID, name: 'english-repair', version: PROMPT_VERSION, content_hash: contentHash(TASK) }, model: MODEL, jobId: runId, note: 'english_repair', refuseUnhealthy: true, engine });
    if (!w.written) { const why = w.protected ? 'human-edited' : `door: ${w.reason}`; bump(tally.refused, why); ledgerPage(p, slice, why); return; }
    const landed = await db.collection('pages').findOne({ id: p.id }, { projection: { translation: 1 } });
    await db.collection('page_revisions').insertOne(buildTextRevision({ page: fresh, field: 'translation', next: landed?.translation ?? null, opts: { by: CALL_SITE, reason: `#342 English repair (${slice})`, run_id: runId }, now: new Date(), id: randomBytes(6).toString('hex') }));
    await recordSweepAction(db, { sweep: SWEEP, book_id: p.book_id, action: 'english-repaired', detail: { page_id: p.id, page_number: p.page_number, slice, from_model: fresh.translation?.model ?? null, to_model: MODEL, run: runId, pool: POOL, guard: g.measures } });
    (written.get(book.id) ?? written.set(book.id, []).get(book.id)).push(p.page_number);
    tally.written++;
  };

  let qi = 0;
  const seen = new Set();
  const worker = async () => {
    while (!stop) {
      await pullFinishQueue(db);
      if (budget <= 0) { stop = 'page budget spent'; break; }
      if (qi >= queue.length) { stop = 'queue empty'; break; }
      const q = quotaFloor(quotaBuckets(readQuotaStdout(home)) ?? quotaBuckets(readQuotaStdout(home)), { floor5h, yieldToFinish: true });
      if (!q.ok) { stop = `quota floor: ${q.why}`; break; }
      const item = queue[qi++];
      const claim = await claimBook(db, { bookId: item.book.id, holder, job: runId });
      if (!claim.ok) { bump(tally.skipped, 'claimed elsewhere'); continue; }
      // seen: a page in two slices (stale and a finding) is taken once a run.
      const pages = (await db.collection('pages').find(item.filter, { projection: PAGE_PROJECTION }).sort({ page_number: 1 }).toArray()).filter((p) => !ledger.has(p.id) && !seen.has(p.id) && !p.repeat_of);
      const take = pages.slice(0, budget);
      for (const p of take) seen.add(p.id);
      budget -= take.length;
      if (take.length) console.log(`\n${item.book.id} ${String(item.book.title || '').slice(0, 40)} [${item.slice}]: ${take.length} of ${pages.length} pages (weekly ${(100 * q.weekly).toFixed(1)}%)`);
      for (const p of take) { if (stop) break; await one(p, item.book, item.slice); }
    }
  };
  await Promise.all(Array.from({ length: CONC }, worker));
  for (const [bookId, nums] of written) {
    await syncBookTranslationCounters(db, bookId);
    await db.collection('book_events').insertOne({ book_id: bookId, type: 'english_repair', at: new Date(), source: CALL_SITE, details: { run: runId, api: 'cli', model: MODEL, pages: nums.length, page_numbers: nums.sort((a, b) => a - b), issue: 342 } });
  }
  await releaseClaims(db, holder);
  const summary = { at: new Date().toISOString(), run: runId, apply: APPLY, pool: POOL, slice: SLICE, stop, ...tally };
  fs.writeFileSync(path.join(OUT, `summary-${APPLY ? runId : 'dry'}.json`), JSON.stringify(summary, null, 1));
  console.log(`\nenglish-repair ended: ${stop}; ${JSON.stringify(tally)}${APPLY ? `\nrun ${runId}: re-audit with  reaudit --run-id=${runId} --out=DIR;  undo with  scripts/maintenance/revert-run.mjs --run-id ${runId}` : ''}`);
  await client.close();
}

async function reaudit() {
  const RUN = arg('run-id'), OUT = arg('out') && path.resolve(arg('out')), N = Number(arg('n', 50));
  if (!RUN || !OUT) { console.error('reaudit needs --run-id=ID --out=DIR'); process.exit(2); }
  fs.mkdirSync(OUT, { recursive: true });
  const { judgePrompt, opusCall, parseVerdict } = await import('../eval/route-judge-6740/judge.mjs');
  const { claudeBlocked } = await import('../lib/model-limits.mjs');
  const { client, db } = await connect();
  const revs = await db.collection('page_revisions').find({ run_id: RUN, field: 'translation', by: CALL_SITE }).toArray();
  const h = (s) => createHash('sha256').update(`english-repair-reaudit:${s}`).digest('hex');
  const perBook = new Map();
  for (const r of revs.sort((a, b) => h(a.page_id).localeCompare(h(b.page_id)))) if (!perBook.has(r.book_id)) perBook.set(r.book_id, r);
  const pick = [...perBook.values()].slice(0, N);
  const file = path.join(OUT, 'reaudit-verdicts.jsonl');
  const done = new Set(fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.verdict).map((x) => `${x.page_id}:${x.which}`) : []);
  console.log(`reaudit ${RUN}: ${revs.length} pages written, ${perBook.size} books; judging ${pick.length} (one per book), before and after`);
  for (const rev of pick) {
    const page = await db.collection('pages').findOne({ id: rev.page_id }, { projection: PAGE_PROJECTION });
    const book = await db.collection('books').findOne({ id: rev.book_id }, { projection: { language: 1 } });
    if (!page) continue;
    const before = priorFieldFromRevision(rev)?.data ?? '';
    const now = page.translation?.data ?? '';
    const src = getPageSource(page); if (!src) continue;
    const res = await fetchPageImage(src).catch(() => null); if (!res?.ok) continue;
    const img = Buffer.from(await res.arrayBuffer());
    for (const [which, text] of [['before', before], ['after', now]]) {
      if (done.has(`${rev.page_id}:${which}`)) continue;
      const blocked = claudeBlocked({ weeklyMax: Number(process.env.REAUDIT_WEEKLY_MAX || 85) });
      if (blocked) { console.log(`Opus blocked: ${JSON.stringify(blocked)}; stopped`); await client.close(); process.exit(3); }
      const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'er-reaudit-'));
      fs.writeFileSync(path.join(ws, 'page.jpg'), img);
      const it = { task: 'translation', lang: book?.language || 'non-English', source: body(page.ocr?.data), text: body(text) };
      const r = await opusCall(judgePrompt(it, 'the file ./page.jpg in your working directory (open it with Read before you answer)'), ws);
      fs.rmSync(ws, { recursive: true, force: true });
      if (r.cls === 'quota') { console.log('Opus quota reply: stopped'); await client.close(); process.exit(3); }
      const v = parseVerdict(r.text);
      fs.appendFileSync(file, JSON.stringify({ page_id: rev.page_id, book_id: rev.book_id, which, verdict: v, raw: v ? undefined : String(r.text).slice(0, 1500), model: r.model, still_served: which === 'after' ? textHash(page.translation) === rev.next_hash : undefined, at: new Date().toISOString() }) + '\n');
      console.log(`  ${rev.page_id} ${which}: ${v ? `serious ${(v.defects || []).filter((d) => SERIOUS.has(d.severity)).length}` : 'unparsed'}`);
    }
  }
  // Score: serious defects before vs after, per page and in total.
  const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.verdict);
  const per = new Map();
  for (const x of rows) (per.get(x.page_id) ?? per.set(x.page_id, { page_id: x.page_id, book_id: x.book_id }).get(x.page_id))[x.which] = (x.verdict.defects || []).filter((d) => SERIOUS.has(d.severity)).length;
  const both = [...per.values()].filter((e) => e.before !== undefined && e.after !== undefined);
  const cmp = (e) => (e.after < e.before ? 'better' : e.after > e.before ? 'worse' : 'same');
  const worse = both.filter((e) => cmp(e) === 'worse');
  const score = { run: RUN, judge: 'claude-opus (route-judge-6740 judgePrompt, one text a call, against the image)', pages: both.length, serious_before: both.reduce((s, e) => s + e.before, 0), serious_after: both.reduce((s, e) => s + e.after, 0), better: both.filter((e) => cmp(e) === 'better').length, same: both.filter((e) => cmp(e) === 'same').length, worse: worse.length, worse_pages: worse };
  fs.writeFileSync(path.join(OUT, 'reaudit-score.json'), JSON.stringify(score, null, 1));
  if (worse.length) fs.writeFileSync(path.join(OUT, 'worse-page-ids.json'), JSON.stringify(worse.map((e) => e.page_id)));
  console.log(JSON.stringify({ ...score, worse_pages: undefined }));
  if (worse.length) console.log(`judged worse: ${worse.length}. Read them by eye; to undo them: scripts/maintenance/revert-run.mjs --run-id ${RUN} --page-ids-file=${path.join(OUT, 'worse-page-ids.json')} --apply`);
  await client.close();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (MODE === 'count') await count();
  else if (MODE === 'run') await run();
  else if (MODE === 'reaudit') await reaudit();
  else { console.error('usage: english-repair-lane.mjs count | run --out=DIR [--apply] | reaudit --run-id=ID --out=DIR (see the header)'); process.exit(2); }
}
