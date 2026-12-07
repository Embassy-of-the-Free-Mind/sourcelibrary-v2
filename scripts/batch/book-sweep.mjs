#!/usr/bin/env node
/**
 * book-sweep — v3#930 level 2: when a repaired page's error is the kind that recurs in a book, find it on the book's other
 * pages and repair those too, on the same machinery as the page repair (wrong-leaf-repair.mjs --source=sweep: Opus
 * correction against the image where the transcription is wrong, re-translation on the book's live route, blind second
 * read, wave audit with the revert line, undo by run id).
 *
 * PRIOR ART: scripts/batch/wrong-leaf-repair.mjs — the page repair this hands its hits to (not duplicated here).
 * scripts/lib/book-sweep.mjs — the classifier and detectors (pure). scripts/audit/page-integrity.mjs — corpus-wide
 * measurement over the mirror, writes no repair list and has no notion of "the error a fix on this book found".
 *
 * Commands (all read-only except `run --apply`):
 *   classify --run-dir=DIR [--run-dir=DIR2 …]   each written page of those repair runs: local or systemic, and which type
 *   detect --book=ID --type=T [--out=DIR]       the type's detector over the book: hits, and sweep-items.jsonl in DIR
 *   run --book=ID --type=T --out=DIR [--max-pages=N] [--concurrency=N] [--apply] [--force]
 *                                               (--force: run a detector DETECTOR_STATUS does not list as measured)
 *                                               detect, then wrong-leaf-repair.mjs run --source=sweep on the hits
 *   census --out=DIR [--concurrency=6] [--limit=N] [--shard=i/n] [--sample=N] [--max-gb=50] [--partial] [--reclass] [--report]
 *                                               v2#5055: the en-truncated detector over every visible book with at least
 *                                               MIN_BOOK_PAGES translated pages, each hit classed truncated / hidden-text
 *                                               (scripts/lib/book-sweep.mjs truncClass). Read-only on the pages; resumable
 *                                               (DIR/census.jsonl, one row a book). Reads the secondary, zlib on the wire,
 *                                               and stops at --max-gb of text read (all passes; the wire carried as
 *                                               many bytes as the text, 2026-11-27: the whole corpus is ~73 GB, so
 *                                               --sample=N reads N more books in sha1 order; --partial reads nothing
 *                                               and summarises the books read so far). --report: summary to
 *                                               ops_reports `en-truncated-census` (with the repair queue: books by
 *                                               truncated hits, most first), census.jsonl.gz and hidden-text.jsonl.gz
 *                                               (the re-tag list: never re-translated) to R2.
 *   census-run --out=DIR [--max-pages=30] [--per-book=1] [--concurrency=3] [--apply]
 *                                               v2#5055: the next pages of the census queue, worst books first. Each
 *                                               book's detector is run LIVE (detect: human-edited, held, withheld,
 *                                               re-check-blocked and lane-written pages out) and only the hits still
 *                                               classed `truncated` are taken, worst ratio first, at most --per-book a
 *                                               book. Then wrong-leaf-repair.mjs run --source=sweep on them (its live
 *                                               route, blind second read, wave audit, stop row and run-id undo). A page
 *                                               a round reached is not taken again; a book with no untried truncated
 *                                               hit leaves the queue (ops_reports en-truncated-census tried/books_swept).
 *   census-pending                              {pages, books} still in the queue (an upper bound: hits are re-read
 *                                               live), for the spare lane's daily repair to ask after contained pages.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getTranslationText } from '../lib/translation-text.mjs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { classifyFix, sweepBook, detectorFor, DETECTOR_STATUS, SWEEP_VERSION, MIN_BOOK_PAGES, censusBook, censusSummary, censusQueue, truncClass, pickCensusPages } from '../lib/book-sweep.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(3);
const arg = (k, d = null) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const argAll = (k) => args.filter((a) => a.startsWith(`--${k}=`)).map((a) => a.slice(k.length + 3));
const has = (k) => args.includes(`--${k}`);
const jsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
/** The lane's own repairs (spare-fix-*, sweeps included): a sweep never re-takes a page the lane already wrote. */
const LANE_RUN = /^spare-fix-/;

async function findingsFor(db, evidence, bookId, pageNumber) {
  const runId = String(evidence || '').split(' ').pop();
  const row = runId ? await db.collection('book_checks').findOne({ run_id: runId, book_id: bookId, 'page_findings.page_number': pageNumber }, { projection: { _id: 0, page_findings: 1 } }) : null;
  return row?.page_findings?.find((f) => f.page_number === pageNumber)?.errors ?? [];
}

/** Each written page of the given repair runs → its fix's class. */
export async function classifyRuns(db, dirs) {
  const out = [];
  for (const dir of dirs) {
    const runId = fs.readFileSync(path.join(dir, 'run-id'), 'utf8').trim();
    for (const it of jsonl(path.join(dir, 'ledger.jsonl')).filter((i) => i.result === 'corrected+translated' || i.result === 'translated')) {
      const revs = await db.collection('page_revisions').find({ page_id: it.page_id, run_id: { $in: [runId, `${runId}-ocr`] } }, { projection: { _id: 0, field: 1, data: 1 } }).toArray();
      const page = await db.collection('pages').findOne({ id: it.page_id }, { projection: { _id: 0, 'ocr.data': 1, translation: 1 } });
      const before = Object.fromEntries(revs.map((r) => [r.field, r.data ?? '']));
      const findings = await findingsFor(db, it.evidence, it.book_id, it.page_number);
      const c = classifyFix({ ocrBefore: before.ocr ?? page?.ocr?.data ?? '', ocrAfter: page?.ocr?.data ?? '', enBefore: getTranslationText({ translation: { data: before.translation ?? '' } }), enAfter: getTranslationText(page), findings });
      out.push({ run_id: runId, book_id: it.book_id, page_id: it.page_id, page_number: it.page_number, lang: it.lang, ...c, finding_classes: findings.map((f) => f.class) });
    }
  }
  return out;
}

/** The type's detector over the book, minus pages the lane already wrote and pages a person edited or the lane withholds. */
export async function detect(db, bookId, type, { evidence = null } = {}) {
  const { isHumanEditedField } = await import('../lib/page-text-writer.mjs');
  const { uncheckedLite } = await import('../lib/ocr-first-gate.mjs');
  const { bookOpen, blockCheck } = await import('./wrong-leaf-repair.mjs');
  const book = await db.collection('books').findOne({ id: bookId }, { projection: { _id: 0, id: 1, title: 1, language: 1, visible: 1, 'pipeline_auto.hold': 1 } });
  if (!book) throw new Error(`book ${bookId} not found`);
  if (!bookOpen(book)) return { book, hits: [], left: { [`book held ${book.pipeline_auto?.hold?.reason ?? '?'}`]: 1 }, basis: null };
  const pages = await db.collection('pages').find({ book_id: bookId }, { projection: { _id: 0, id: 1, book_id: 1, page_number: 1, page_type: 1, 'ocr.data': 1, 'ocr.edited_by': 1, 'ocr.source': 1, 'ocr.model': 1, translation: 1, translation_withheld: 1 } }).sort({ page_number: 1 }).toArray();
  const done = new Set(await db.collection('page_revisions').distinct('page_id', { book_id: bookId, run_id: { $regex: LANE_RUN.source } }));
  const r = sweepBook(pages, type, { skip: done });
  const byId = new Map(pages.map((p) => [p.id, p]));
  const { blocked } = await blockCheck(db);
  const left = {}, hits = [];
  for (const h of r.hits) {
    const p = byId.get(h.page_id);
    if (isHumanEditedField(p.ocr) || isHumanEditedField(p.translation)) { left['human-edited'] = (left['human-edited'] || 0) + 1; continue; }
    // An English hit over an unchecked flash-lite transcription is corrected against the image first (Opus, the blind
    // second read), then translated: cli-translate's OCR-first gate refuses a re-translation on such a read, and
    // stage 3 of #930 lost all 46 hits of four books to it.
    const layer = h.layer === 'english' && uncheckedLite(p) ? 'ocr' : h.layer;
    const item = { page_id: p.id, book_id: bookId, page_number: p.page_number, lang: book.language ?? 'unknown', layer, why: 'fidelity',
      evidence: `book sweep ${r.detector}`, sweep: { type, detector: r.detector, version: SWEEP_VERSION, evidence: evidence ?? 'a repaired page', measure: h.measure } };
    const no = await blocked(item);
    if (no) { left[no] = (left[no] || 0) + 1; continue; }
    hits.push(item);
  }
  return { book, hits, left, basis: r.basis, detector: r.detector, already_by_lane: done.size };
}

/** v2#5055: the brief's egress stop (50 GB), counted as the text bytes read. */
export const CENSUS_MAX_BYTES = 50e9;
export const CENSUS_REPORT_ID = 'en-truncated-census';
/** A book's place in the census sample order, in [0, 1): sha1 of its id. */
export const censusSampleRank = (id) => parseInt(crypto.createHash('sha1').update(String(id)).digest('hex').slice(0, 8), 16) / 2 ** 32;
export const CENSUS_PROJ = { _id: 0, id: 1, page_number: 1, page_type: 1, 'ocr.data': 1, 'ocr.edited_by': 1, 'ocr.source': 1, 'translation.data': 1, 'translation.edited_by': 1, 'translation.source': 1, translation_withheld: 1 };

async function census(db) {
  const OUT = path.resolve(arg('out', path.join(process.env.JOB_SCRATCH || '/tmp', 'en-truncated-census')));
  fs.mkdirSync(OUT, { recursive: true });
  const booksFile = path.join(OUT, 'books.json'), rowsFile = path.join(OUT, 'census.jsonl');
  if (!fs.existsSync(booksFile)) {
    const bs = await db.collection('books').find({ visible: true, pages_count: { $gt: 0 }, pages_translated: { $gte: MIN_BOOK_PAGES } }, { projection: { _id: 0, id: 1, language: 1, 'pipeline_auto.hold.reason': 1 } }).sort({ id: 1 }).toArray();
    fs.writeFileSync(booksFile, JSON.stringify(bs));
  }
  const { bookOpen } = await import('./wrong-leaf-repair.mjs');
  let books = JSON.parse(fs.readFileSync(booksFile, 'utf8'));
  if (arg('limit')) books = books.slice(0, Number(arg('limit')));
  // --shard=i/n: n processes over one DIR, each appending its own file; a run without --shard reads them all.
  const [si, sn] = (arg('shard') ?? '').split('/').map(Number);
  const sharded = Number.isInteger(si) && sn > 0;
  const rowFiles = () => fs.readdirSync(OUT).filter((f) => /^census(\.\d+-of-\d+)?\.jsonl$/.test(f)).map((f) => path.join(OUT, f));
  const myFile = sharded ? path.join(OUT, `census.${si}-of-${sn}.jsonl`) : rowsFile;
  const sampleShare = Number(arg('sample', 0)) / books.length;
  if (sharded) books = books.filter((_, i) => i % sn === si);
  const prior = rowFiles().flatMap((f) => jsonl(f));
  const done = new Set(prior.map((r) => r.book_id));
  // --sample=N: the ~N books first in a fixed pseudo-random order (sha1 of the id), plus any already read; a larger N
  // grows the same sample.
  if (arg('sample')) books = books.filter((b) => done.has(b.id) || censusSampleRank(b.id) < sampleShare);
  // --reclass: when truncClass changes, re-class the stored hits from their pages alone (no book is re-read).
  if (has('reclass')) {
    for (const f of rowFiles()) {
      const rows = jsonl(f);
      for (const r of rows) {
        if (!r.hits.length) continue;
        const ps = await db.collection('pages').find({ id: { $in: r.hits.map((h) => h.page_id) } }, { projection: CENSUS_PROJ }).toArray();
        const byId = new Map(ps.map((p) => [p.id, p]));
        r.hits = r.hits.map(({ class: _c, ratio_all: _r, t3: _t, wrapper: _w, ...h }) => (byId.has(h.page_id) ? { ...h, ...truncClass(byId.get(h.page_id), h, r.basis.line) } : { ...h, class: 'gone' }));
      }
      fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    }
  }
  // --partial summarises what earlier passes read and reads nothing more.
  const todo = has('partial') ? [] : books.filter((b) => !done.has(b.id));
  // The egress stop covers what earlier passes read too, split evenly over the shards.
  const budget = (Number(arg('max-gb', CENSUS_MAX_BYTES / 1e9)) * 1e9 - prior.reduce((n, r) => n + (r.bytes ?? 0), 0)) / (sharded ? sn : 1);
  console.log(`census: ${books.length} books, ${done.size} done, ${todo.length} to read`);
  let bytes = 0, n = 0, hits = 0, stopped = null;
  const t0 = Date.now();
  const worker = async () => {
    while (todo.length && !stopped) {
      const b = todo.shift();
      let row;
      if (!bookOpen(b)) row = { book_id: b.id, lang: b.language ?? 'unknown', held: b.pipeline_auto?.hold?.reason ?? '?', basis: null, hits: [] };
      else {
        const pages = await db.collection('pages').find({ book_id: b.id, 'translation.data': { $exists: true } }, { projection: CENSUS_PROJ }).toArray();
        let read = 0;
        for (const p of pages) read += (p.ocr?.data?.length ?? 0) + (p.translation?.data?.length ?? 0);
        bytes += read;
        row = { book_id: b.id, lang: b.language ?? 'unknown', bytes: read, ...censusBook(pages) };
      }
      fs.appendFileSync(myFile, JSON.stringify(row) + '\n');
      n++; hits += row.hits.length;
      if (bytes > budget) stopped = `egress stop: ${(bytes / 1e9).toFixed(1)} GB of text read`;
      if (n % 500 === 0) console.log(`${new Date().toISOString()} ${n}/${todo.length + n} books, ${hits} hits, ${(bytes / 1e9).toFixed(2)} GB, ${((Date.now() - t0) / 60e3).toFixed(1)} min`);
    }
  };
  await Promise.all(Array.from({ length: Number(arg('concurrency', 6)) }, worker));
  if (stopped) { console.error(stopped); process.exitCode = 4; return; }
  if (sharded) return;
  const rows = rowFiles().flatMap((f) => jsonl(f));
  if (rows.length < books.length && !has('partial')) { console.error(`census: ${books.length - rows.length} books not read yet (a shard still running?): no summary (--partial to summarise a sample)`); process.exitCode = 5; return; }
  fs.writeFileSync(rowsFile, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  for (const f of rowFiles()) if (f !== rowsFile) fs.rmSync(f);
  const summary = { at: new Date().toISOString(), detector: `book-sweep/en-truncated@${SWEEP_VERSION}`, books_listed: JSON.parse(fs.readFileSync(booksFile, 'utf8')).length, books_read: rows.length, held: rows.filter((r) => r.held).length, gb_text_read: +(rows.reduce((n, r) => n + (r.bytes ?? 0), 0) / 1e9).toFixed(2), ...censusSummary(rows) };
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 1));
  fs.writeFileSync(`${rowsFile}.gz`, zlib.gzipSync(fs.readFileSync(rowsFile)));
  console.log(JSON.stringify({ ...summary, by_lang: undefined, worst: summary.worst.slice(0, 10) }));
  if (has('report')) {
    const { uploadBackup } = await import('../lib/maintenance-backup.mjs');
    const r2 = [];
    const retag = rows.flatMap((r) => r.hits.filter((h) => h.class === 'hidden-text').map((h) => ({ book_id: r.book_id, lang: r.lang, ...h })));
    fs.writeFileSync(path.join(OUT, 'hidden-text.jsonl.gz'), zlib.gzipSync(retag.map((h) => JSON.stringify(h)).join('\n') + '\n'));
    for (const f of [`${rowsFile}.gz`, path.join(OUT, 'hidden-text.jsonl.gz'), path.join(OUT, 'summary.json')]) r2.push((await uploadBackup(f, 'en-truncated-census-5055')).key);
    // The queue is rebuilt from this census; what the rounds already tried stays (tried / books_swept are not reset).
    await db.collection('ops_reports').updateOne({ _id: CENSUS_REPORT_ID }, { $set: { ...summary, r2, issue: 'v2#5055', queue: censusQueue(rows.map((r) => ({ book_id: r.book_id, truncated: r.hits.filter((h) => h.class === 'truncated' && !h.human_edited).length }))) } }, { upsert: true });
    console.log(`ops_reports ${CENSUS_REPORT_ID} written; R2 ${r2.join(', ')}`);
  }
}

async function censusRun(db) {
  const OUT = path.resolve(arg('out', path.join(process.env.JOB_SCRATCH || '/tmp', `census-run-${Date.now()}`)));
  const max = Number(arg('max-pages', 30)), perBook = Number(arg('per-book', 1)), apply = has('apply');
  fs.mkdirSync(OUT, { recursive: true });
  const itemsFile = path.join(OUT, 'sweep-items.jsonl');
  const rep = await db.collection('ops_reports').findOne({ _id: CENSUS_REPORT_ID }, { projection: { queue: 1, tried: 1, books_swept: 1 } });
  if (!rep?.queue) { console.error(`no census queue in ops_reports ${CENSUS_REPORT_ID}: run census --report first`); process.exitCode = 2; return; }
  let items, done = [], looked = 0, left = {};
  if (fs.existsSync(itemsFile)) items = jsonl(itemsFile);   // a resumed round keeps its pages
  else {
    const swept = new Set(rep.books_swept ?? []), tried = new Set(rep.tried ?? []);
    items = [];
    for (const q of censusQueue(rep.queue, swept)) {
      if (items.length >= max) break;
      const d = await detect(db, q.book_id, 'en-truncated', { evidence: 'the v2#5055 census' });
      looked++;
      for (const [k, v] of Object.entries(d.left ?? {})) left[k] = (left[k] || 0) + v;
      const ids = d.hits.filter((h) => !tried.has(h.page_id)).map((h) => h.page_id);
      const pages = ids.length ? await db.collection('pages').find({ id: { $in: ids } }, { projection: CENSUS_PROJ }).toArray() : [];
      const { take, rest } = pickCensusPages(d.hits.filter((h) => ids.includes(h.page_id)), new Map(pages.map((p) => [p.id, p])), d.basis?.line ?? 0, Math.min(perBook, max - items.length));
      if (!rest) done.push(q.book_id);
      for (const it of take) items.push({ ...it, evidence: `book sweep ${d.detector} (v2#5055 census)` });
    }
    fs.writeFileSync(itemsFile, items.map((i) => JSON.stringify(i)).join('\n') + (items.length ? '\n' : ''));
    fs.writeFileSync(path.join(OUT, 'census-run.json'), JSON.stringify({ at: new Date().toISOString(), books_looked: looked, pages: items.length, books_done: done, left_out: left }, null, 1));
  }
  console.log(JSON.stringify({ pages: items.length, books: new Set(items.map((i) => i.book_id)).size, books_looked: looked, books_done: done.length, left_out: left }));
  const mark = async (pageIds) => apply && db.collection('ops_reports').updateOne({ _id: CENSUS_REPORT_ID }, { $addToSet: { tried: { $each: pageIds }, books_swept: { $each: done } }, $set: { last_run_at: new Date() } });
  if (!items.length) { await mark([]); console.log('no truncated pages left in the books looked at'); return; }
  const runId = fs.existsSync(path.join(OUT, 'repair', 'run-id')) ? null : `spare-fix-sweep-census-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}`;
  const argv = ['scripts/batch/wrong-leaf-repair.mjs', 'run', '--source=sweep', `--items=${itemsFile}`, `--out=${path.join(OUT, 'repair')}`, ...(runId ? [`--run-id=${runId}`] : []),
    `--max-pages=${max}`, `--concurrency=${arg('concurrency', 3)}`, ...(apply ? ['--apply'] : [])];
  const rc = await spawnP(argv, path.join(OUT, 'repair.log'));
  console.log(`wrong-leaf-repair exited ${rc}; log ${path.join(OUT, 'repair.log')}`);
  // Only the pages the round reached (its ledger) count as tried: a round cut off by a quota leaves the rest untried.
  const ledger = path.join(OUT, 'repair', 'ledger.jsonl');
  if (fs.existsSync(ledger)) await mark(jsonl(ledger).map((i) => i.page_id));
  process.exitCode = rc ?? 1;
}

async function censusPending(db) {
  const rep = await db.collection('ops_reports').findOne({ _id: CENSUS_REPORT_ID }, { projection: { queue: 1, books_swept: 1, at: 1 } });
  const q = rep?.queue ? censusQueue(rep.queue, new Set(rep.books_swept ?? [])) : [];
  console.log(JSON.stringify({ pages: q.reduce((n, b) => n + b.truncated, 0), books: q.length, census_at: rep?.at ?? null }));
}

function spawnP(argv, logFile) {
  return new Promise((resolve) => {
    const out = fs.openSync(logFile, 'a');
    // A worktree has no env file of its own: the child then inherits this process's environment (loaded by its --env-file).
    const envFile = fs.existsSync(path.join(ROOT, '.env.production.local')) ? ['--env-file=.env.production.local'] : [];
    const c = spawn(process.execPath, [...envFile, ...argv], { cwd: ROOT, stdio: ['ignore', out, out] });
    c.on('close', (code) => resolve(code));
  });
}

async function main() {
  const cmd = process.argv[2];
  const { MongoClient } = await import('mongodb');
  // The census reads ~6M pages of text: off the primary, compressed on the wire.
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000, ...(cmd.startsWith('census') && { readPreference: 'secondaryPreferred', compressors: ['zlib'] }) });
  await client.connect();
  const db = client.db('bookstore');
  try {
    if (cmd === 'census') await census(db);
    else if (cmd === 'census-run') await censusRun(db);
    else if (cmd === 'census-pending') await censusPending(db);
    else if (cmd === 'classify') {
      const rows = await classifyRuns(db, argAll('run-dir').map((d) => path.resolve(d)));
      for (const r of rows) console.log(JSON.stringify(r));
      const books = {};
      for (const r of rows.filter((x) => x.systemic)) ((books[r.book_id] ??= {})[r.type] ??= []).push(r.page_number);
      console.log(JSON.stringify({ fixes: rows.length, systemic: rows.filter((x) => x.systemic).length, books }));
    } else if (cmd === 'detect' || cmd === 'run') {
      const bookId = arg('book'), type = arg('type');
      if (!bookId || !type) { console.error('--book and --type are required'); process.exitCode = 2; return; }
      const d = await detect(db, bookId, type, { evidence: arg('evidence') });
      const OUT = arg('out') ? path.resolve(arg('out')) : null;
      const report = { book_id: bookId, title: d.book.title, type, detector: d.detector, basis: d.basis, hits: d.hits.length, left_out: d.left, already_by_lane: d.already_by_lane,
        pages: d.hits.map((h) => ({ page_number: h.page_number, layer: h.layer, measure: h.sweep.measure })) };
      if (OUT) {
        fs.mkdirSync(OUT, { recursive: true });
        fs.writeFileSync(path.join(OUT, 'detect.json'), JSON.stringify(report, null, 1));
        fs.writeFileSync(path.join(OUT, 'sweep-items.jsonl'), d.hits.map((h) => JSON.stringify(h)).join('\n') + (d.hits.length ? '\n' : ''));
      }
      console.log(JSON.stringify(report));
      if (cmd === 'run') {
        if (!OUT) { console.error('run needs --out'); process.exitCode = 2; return; }
        if (!d.hits.length) { console.log('no hits: nothing to repair'); return; }
        const st = DETECTOR_STATUS[detectorFor(type)[0]];
        if (st?.status !== 'measured' && !has('force')) { console.error(`detector ${type} is ${st?.status ?? 'unknown'}${st?.why ? ` (${st.why})` : ''}: not run without --force`); process.exitCode = 3; return; }
        const argv = ['scripts/batch/wrong-leaf-repair.mjs', 'run', '--source=sweep', `--items=${path.join(OUT, 'sweep-items.jsonl')}`, `--out=${path.join(OUT, 'repair')}`,
          `--max-pages=${arg('max-pages', 60)}`, `--concurrency=${arg('concurrency', 3)}`, ...(has('apply') ? ['--apply'] : [])];
        const rc = await spawnP(argv, path.join(OUT, 'repair.log'));
        console.log(`wrong-leaf-repair exited ${rc}; log ${path.join(OUT, 'repair.log')}`);
        process.exitCode = rc ?? 1;
      }
    } else { console.error('usage: book-sweep.mjs classify|detect|run (see the header)'); process.exitCode = 2; }
  } finally { await client.close(); }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) await main();
