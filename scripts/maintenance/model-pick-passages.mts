/**
 * model-pick-passages.ts — store a model's three picks among each live book's candidate passages in `book_highlights`
 * as `model_pick` entries, so the book front page quotes them after any evidenced passage and before position (#1228).
 *
 * PRIOR ART: scripts/lib/model-pick-passages.ts holds the candidates, the prompt and the agy call; this file only walks
 * the books and writes, so the rollout runs exactly what the blind test measured (scripts/eval/goodquotes-1196/run.mts,
 * prompt v2, scripts/eval/experiments/2026-11-27-model-picked-passages-v2-1228.md). scripts/maintenance/
 * build-book-highlights.mjs writes the EVIDENCE kinds to the same collection; it pulls only its measured kinds, so
 * model_pick entries survive its runs, and this file never touches an evidence entry.
 *
 * WHO: the population the test drew from: live books (visible, pages_count > 0), not held, whose card today opens on a
 * positional passage (no evidenced one), with at least 3 candidates in the free sample.
 * WHAT IT WRITES: per picked page, one document { book_id, page_id } (upserted), with one model_pick entry per rank on
 * it; a re-pick of a book first pulls that book's old model_pick entries. No page text is written, no page opened:
 * a model_pick is not evidence (usableEvidence refuses it) and scripts/seo/flag-indexable-pages.mjs Arm 5 skips it.
 * WHAT READS IT: the book front page (src/app/book/[id]/page.tsx, on its next render); nothing else acts on it.
 *
 *   tsx scripts/maintenance/model-pick-passages.mts --out=DIR [--limit=500] [--concurrency=3] [--seed=1228]
 *       [--books=FILE (book ids, one a line: walk only these, in file order; #1949 passes the sitemap-900 books)]
 *       [--backend=claude|agy (default claude, Sonnet on the subscription, #1949)] [--repick (re-pick books that
 *       already carry a model_pick; by default they are skipped)]
 *       [--reuse=DIR (a test run's draw.jsonl + picks.jsonl, used when the shown candidates still hash the same)]
 *       [--apply]   (dry run by default: picks are made and logged, nothing written to Mongo)
 *
 * Resumable: DIR/progress.jsonl holds every book walked (picked, written or skipped); a re-run skips them. Claude or
 * agy, both subscriptions; it stops at the first quota answer. Each row logs the call's tokens (Claude), so the first
 * 50 books give the projection. Run with node --env-file=<main>/.env.production.local.
 */
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient, type Db } from 'mongodb';
import {
  loadBookPickState, BOOK_PROJECTION, shownCandidates, pickForBook, PICK_MODELS, PICK_BACKEND, PICK_PROMPT_VERSION, MAX_SHOWN, PICKS,
  type PickBook, type PickBackend,
} from '../lib/model-pick-passages';
import { passageTextHash, type BookPassage } from '@/lib/book-opening-passage';
import { BOOK_HIGHLIGHTS_COLLECTION, MODEL_PICK_TYPE, type ModelPickEntry } from '@/lib/book-highlights';

const arg = (k: string, d?: string) => process.argv.find(a => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const APPLY = process.argv.includes('--apply');
const OUT = arg('out');
if (!OUT) { console.error('--out=DIR is required (progress and logs)'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const F = (n: string) => path.join(OUT, n);
const readJsonl = <T,>(f: string): T[] => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const log = (row: unknown) => fs.appendFileSync(F('progress.jsonl'), JSON.stringify(row) + '\n');
const BACKEND = arg('backend', PICK_BACKEND) as PickBackend;
if (!PICK_MODELS[BACKEND]) { console.error(`--backend must be one of ${Object.keys(PICK_MODELS).join(', ')}`); process.exit(2); }
const REPICK = process.argv.includes('--repick');
const RUN = `model-pick-${PICK_PROMPT_VERSION}-${BACKEND}-${new Date().toISOString().slice(0, 10)}`;
const source = (model: string) => `${BACKEND} ${model}, prompt ${PICK_PROMPT_VERSION}, scripts/maintenance/model-pick-passages.mts (#1228, #1949)`;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** A test run's picks, usable only when the candidates shown then hash the same as now. */
function loadReuse(dir: string | undefined): Map<string, { hashes: string[]; picks: number[] }> {
  const m = new Map<string, { hashes: string[]; picks: number[] }>();
  if (!dir) return m;
  const picks = new Map(readJsonl<{ id: string; picks: number[] | null; prompt?: string }>(path.join(dir, 'picks.jsonl'))
    .filter(r => r.picks && r.prompt === PICK_PROMPT_VERSION).map(r => [r.id, r.picks!]));
  for (const r of readJsonl<{ id: string; shown: { hash: string }[] }>(path.join(dir, 'draw.jsonl'))) {
    const p = picks.get(r.id);
    if (p) m.set(r.id, { hashes: r.shown.map(s => s.hash), picks: p });
  }
  return m;
}

async function writePicks(db: Db, book: PickBook, shown: BookPassage[], picks: number[], nCandidates: number, model: string) {
  const col = db.collection(BOOK_HIGHLIGHTS_COLLECTION);
  const date = new Date().toISOString().slice(0, 10);
  await col.updateMany({ book_id: book.id }, { $pull: { evidence: { type: MODEL_PICK_TYPE } } } as never);
  for (const [i, n] of picks.entries()) {
    const c = shown[n - 1];
    if (!c || !Number.isInteger(c.block)) throw new Error(`${book.id}: pick ${n} has no block`);
    const entry: ModelPickEntry = {
      type: MODEL_PICK_TYPE, source: source(model), date, model, rank: i + 1, block: c.block!, hash: passageTextHash(c),
      candidates: nCandidates, shown: shown.length, run: RUN, prompt: PICK_PROMPT_VERSION,
    };
    await col.updateOne(
      { book_id: book.id, page_id: c.pageId },
      {
        $setOnInsert: { created_at: new Date() },
        $set: { page_number: c.pageNumber, updated_at: new Date(), updated_by: 'scripts/maintenance/model-pick-passages.mts' },
        $push: { evidence: entry },
      } as never,
      { upsert: true },
    );
  }
  await col.deleteMany({ book_id: book.id, evidence: { $size: 0 } });
}

async function main() {
  const limit = Number(arg('limit', '500'));
  const concurrency = Number(arg('concurrency', '3'));
  const reuse = loadReuse(arg('reuse'));
  const done = new Set(readJsonl<{ id: string }>(F('progress.jsonl')).map(r => r.id));
  const client = new MongoClient(process.env.MONGODB_URI!, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const db = client.db('bookstore');
  try {
    let ids: string[];
    const booksFile = arg('books');
    if (booksFile) {
      // A given list (e.g. the sitemap-900 books, #1949), walked in file order; liveness is checked per book below.
      ids = [...new Set(fs.readFileSync(booksFile, 'utf8').split('\n').map(x => x.trim()).filter(Boolean))];
    } else {
      ids = (await db.collection('books').find({ visible: true, pages_count: { $gt: 0 } }, { projection: { _id: 0, id: 1 } }).toArray())
        .map(b => String(b.id)).sort();
      const r = rng(Number(arg('seed', '1228')));
      for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
    }
    // Books that already carry a model_pick are left alone unless --repick.
    const alreadyPicked = REPICK ? new Set<string>() : new Set((await db.collection(BOOK_HIGHLIGHTS_COLLECTION).distinct('book_id', { 'evidence.type': MODEL_PICK_TYPE })).map(String));
    // Reused books first: their picks cost nothing.
    const order = [...ids.filter(id => reuse.has(id)), ...ids.filter(id => !reuse.has(id))].filter(id => !done.has(id));
    console.error(`${ids.length} books, ${done.size} walked before, ${alreadyPicked.size} already picked, ${reuse.size} reusable picks; backend ${BACKEND}, prompt ${PICK_PROMPT_VERSION}; this run picks up to ${limit} (${APPLY ? 'APPLY' : 'dry run'})`);
    let next = 0, picked = 0, stop = false;
    const counts: Record<string, number> = {};
    const bump = (k: string) => { counts[k] = (counts[k] || 0) + 1; };
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (!stop && next < order.length && picked < limit) {
        const id = order[next++];
        if (alreadyPicked.has(id)) { log({ id, status: 'skip:picked' }); bump('skip:picked'); continue; }
        const book = await db.collection('books').findOne({ id, visible: true, pages_count: { $gt: 0 } }, { projection: BOOK_PROJECTION }) as unknown as PickBook | null;
        if (!book) { log({ id, status: 'skip:gone' }); bump('skip:gone'); continue; }
        const s = await loadBookPickState(db, book);
        const why = s.held ? 'skip:held' : s.card[0]?.evidence ? 'skip:evidenced' : !s.card[0] ? 'skip:no-card' : s.candidates.length < PICKS ? 'skip:few-candidates' : null;
        if (why) { log({ id, status: why, n: s.candidates.length }); bump(why); continue; }
        if (picked >= limit) break; // another worker filled the batch meanwhile; this book stays unwalked
        picked++;
        const shown = shownCandidates(s.candidates, MAX_SHOWN);
        let picks: number[] | null = null; let via: string = BACKEND; let model = PICK_MODELS[BACKEND];
        let usage: unknown;
        const re = reuse.get(id);
        if (re && re.hashes.length === shown.length && re.hashes.every((h, i) => h === passageTextHash(shown[i]))) { picks = re.picks; via = 'reuse'; }
        else {
          const res = await pickForBook(book, shown, { tmp: process.env.TMPDIR, backend: BACKEND });
          if (res.quota) { stop = true; console.error(`${BACKEND} quota: stopping (re-run resumes)`); picked--; return; }
          usage = res.usage;
          if (!res.picks) { log({ id, status: 'fail', problem: res.problem, usage }); bump('fail'); continue; }
          picks = res.picks; model = res.model;
        }
        if (APPLY) await writePicks(db, book, shown, picks, s.candidates.length, model);
        log({ id, status: APPLY ? 'written' : 'picked', via, model, usage, picks, candidates: s.candidates.length, shown: shown.length, a: s.card[0] ? passageTextHash(s.card[0]) : null, b: passageTextHash(shown[picks[0] - 1]) });
        bump(APPLY ? 'written' : 'picked');
        if (picked % 25 === 0) console.error(`${picked} picked; ${JSON.stringify(counts)}`);
      }
    }));
    console.log(JSON.stringify({ run: RUN, apply: APPLY, picked, counts, remaining_unwalked: order.length - next }));
  } finally {
    await client.close();
  }
}

await main();
