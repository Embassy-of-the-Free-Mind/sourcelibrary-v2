/**
 * run.mts — the blind test of #1196: does a model's pick (agy, by number, from the book's candidate passages) make a
 * reader want to open the book more than the positional opening the card shows today?
 *
 * PRIOR ART: scripts/eval/route-judge-6740/judge.mjs + paired-arm.mjs (the paired-arm-judge recipe) judge an OCR or
 * translation output against its page image and score accept / wrong-text; this is a pairwise PREFERENCE between two
 * stored passages of one book with no image, so it keeps the recipe's rules (one item per book, blind arm names,
 * order randomised, a positive control, a same-arm noise floor, text hashes pinned) and its own small scorer.
 * scripts/lib/model-pick-passages.ts holds the candidates and the pick call, shared with the rollout.
 *
 *   tsx run.mts draw   --out=DIR [--per=50] [--seed=1196]   books, arm A (the card today), the shown candidates
 *   tsx run.mts pick   --out=DIR [--concurrency=3]          one agy call per book → picks.jsonl (resumes)
 *   tsx run.mts packet --out=DIR                            pairs.jsonl (blind) + key.json; controls from controls.json
 *   tsx run.mts judge  --out=DIR [--concurrency=4]          one Opus call per pair → verdicts-opus.jsonl (resumes)
 *   tsx run.mts score  --out=DIR [--rule=v2]                score.json and the tables
 *
 * The #1228 re-test: draw --seed=1228 --exclude=<run-1 census.json> (no book the first test touched), pick
 * --prompt=v2 (the reworded criterion), controls copied from run 1, score --rule=v2 (the rule fixed in advance:
 * counted only on books where the pick differs from the opening).
 *
 * The #1949 test (prompt v2 against v3, both on Claude, two questions):
 *   draw   --seed=1949 --books=<sitemap-900 ids file> --exclude-picked --total=100   (no stratum quota; picked books out)
 *   pick   --prompt=v2 --backend=claude --file=picks-v2.jsonl ; pick --prompt=v3 --backend=claude --file=picks-v3.jsonl
 *   packet --a-picks=picks-v2.jsonl --b-picks=picks-v3.jsonl                     (A = v2's pick #1, B = v3's pick #1)
 *   judge  --question=open ; judge --question=search                             (separate calls, separate files)
 *   score  --rule=v3                                                             (the rule in scoreV3, fixed before the draw)
 *
 * Run with node --env-file=<main>/.env.production.local node_modules/.bin/tsx. Reads Mongo; writes nothing to it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error untyped .mjs
import { claudeCall } from '../../lib/claude-cli.mjs';
// @ts-expect-error untyped .mjs
import { claudeSubscriptionEnv } from '../../lib/claude-cli-env.mjs';
import { MongoClient } from 'mongodb';
import {
  loadBookPickState, BOOK_PROJECTION, shownCandidates, passageText, pickForBook, PICK_MODEL, MAX_SHOWN, type PickBook,
  type PickPromptVersion, type PickBackend, CLAUDE_LIMIT_RE,
} from '../../lib/model-pick-passages';
import { passageTextHash, pageCandidatePassages, pageEndsSentence, OPENING_PASSAGE_PAGE_PROJECTION, type BookPassage } from '@/lib/book-opening-passage';
import type { Page } from '@/lib/types';
import { isEnglishOriginalBook } from '@/lib/english-original-text';

const arg = (k: string, d?: string) => process.argv.find(a => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const cmd = process.argv[2];
const OUT = arg('out') || path.join(process.env.JOB_SCRATCH || os.tmpdir(), 'goodquotes-1196');
fs.mkdirSync(OUT, { recursive: true });
const F = (n: string) => path.join(OUT, n);
const readJsonl = <T,>(n: string): T[] => (fs.existsSync(F(n)) ? fs.readFileSync(F(n), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const appendJsonl = (n: string, row: unknown) => fs.appendFileSync(F(n), JSON.stringify(row) + '\n');

/** A seeded PRNG (mulberry32): the same seed draws the same order. One stream per use, never shared. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const seedOf = (s: string) => { let h = 2166136261; for (const ch of s) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return h; };

interface Cand { pageId: string; pageNumber: number; block: number; hash: string; text: string }
const cand = (p: BookPassage): Cand => ({ pageId: p.pageId, pageNumber: p.pageNumber, block: p.block ?? -1, hash: passageTextHash(p), text: passageText(p) });

interface DrawRow {
  id: string; title: string; author: string; stratum: 'en' | 'tr'; language: unknown; pages_count: number;
  n_candidates: number; A: Cand; shown: Cand[]; shown_paragraphs: BookPassage['paragraphs'][]; book: PickBook;
}

async function withDb<T>(fn: (db: import('mongodb').Db) => Promise<T>): Promise<T> {
  const c = new MongoClient(process.env.MONGODB_URI!, { serverSelectionTimeoutMS: 60000 });
  await c.connect();
  try { return await fn(c.db('bookstore')); } finally { await c.close(); }
}

async function draw() {
  const per = Number(arg('per', '50'));
  const seed = Number(arg('seed', '1196'));
  await withDb(async (db) => {
    // A random order of every live book, fixed by the seed: ids sorted, then shuffled.
    const ids = (await db.collection('books').find({ visible: true, pages_count: { $gt: 0 } }, { projection: { _id: 0, id: 1 } }).toArray()).map(b => String(b.id)).sort();
    const r = rng(seed);
    for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
    // --exclude=<census.json>[,...]: every book an earlier test drew (kept or not) stays out of this one.
    const excluded = new Set<string>();
    for (const f of (arg('exclude') || '').split(',').filter(Boolean)) {
      for (const row of (JSON.parse(fs.readFileSync(f, 'utf8')).rows as { id: string }[])) excluded.add(row.id);
    }
    // --exclude-picked: books that already carry a model_pick stay out (#1949).
    if (process.argv.includes('--exclude-picked')) {
      for (const id of await db.collection('book_highlights').distinct('book_id', { 'evidence.type': 'model_pick' })) excluded.add(String(id));
    }
    if (excluded.size) console.error(`excluding ${excluded.size} books drawn by an earlier test or already picked`);
    // --books=<file of ids>: draw only from these (#1949: the sitemap-900 books), in the seeded order above.
    const only = arg('books') ? new Set(fs.readFileSync(arg('books')!, 'utf8').split('\n').map(x => x.trim()).filter(Boolean)) : null;
    // --total=N: N books whatever their stratum (no per-stratum quota).
    const total = arg('total') ? Number(arg('total')) : null;
    const kept = { en: 0, tr: 0 };
    const census: unknown[] = [];
    for (const id of ids) {
      if (total !== null ? kept.en + kept.tr >= total : kept.en >= per && kept.tr >= per) break;
      if (excluded.has(id) || (only && !only.has(id))) continue;
      const b = await db.collection('books').findOne({ id }, { projection: BOOK_PROJECTION }) as unknown as PickBook | null;
      if (!b) continue;
      const stratum = isEnglishOriginalBook(b) ? 'en' : 'tr';
      const s = await loadBookPickState(db, b);
      const A = s.card[0];
      const row = { id, stratum, n_candidates: s.candidates.length, card: s.card.length, a_evidenced: !!A?.evidence, flagged: s.flaggedPages.length, held: s.held };
      census.push(row);
      if (total === null && kept[stratum] >= per) continue;
      // The test population: at least 3 candidates, and a card today whose opening is positional (not evidenced).
      if (s.candidates.length < 3 || !A || A.evidence) continue;
      const shown = shownCandidates(s.candidates, MAX_SHOWN);
      kept[stratum]++;
      const out: DrawRow = {
        id, title: String(b.title || '').replace(/\s+/g, ' ').trim(), author: typeof b.author === 'string' ? b.author : '', stratum,
        language: b.language, pages_count: b.pages_count || 0, n_candidates: s.candidates.length, A: cand(A),
        shown: shown.map(cand), shown_paragraphs: shown.map(p => p.paragraphs), book: b,
      };
      appendJsonl('draw.jsonl', out);
      if ((kept.en + kept.tr) % 10 === 0) console.error(`kept en ${kept.en} tr ${kept.tr} of ${census.length} drawn`);
    }
    fs.writeFileSync(F('census.json'), JSON.stringify({ seed, excluded: excluded.size, live_books: ids.length, drawn: census.length, rows: census }, null, 1));
    console.log(JSON.stringify({ kept, drawn: census.length }));
  });
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); }));
}

async function pick() {
  const rows = readJsonl<DrawRow>('draw.jsonl');
  const file = arg('file', 'picks.jsonl')!;
  const done = new Set(readJsonl<{ id: string }>(file).map(r => r.id));
  const version = arg('prompt', 'v1') as PickPromptVersion;
  const backend = arg('backend', 'agy') as PickBackend;
  let stop = false;
  await pool(rows.filter(r => !done.has(r.id)), Number(arg('concurrency', '3')), async (r) => {
    if (stop) return;
    const shown = r.shown_paragraphs.map(paragraphs => ({ paragraphs }) as BookPassage);
    const t0 = Date.now();
    const res = await pickForBook(r.book, shown, { tmp: process.env.TMPDIR, version, backend });
    if (res.quota) { stop = true; console.error('quota: stopping'); return; }
    appendJsonl(file, { id: r.id, model: res.model, backend, prompt: version, picks: res.picks, problem: res.problem, calls: res.calls, usage: res.usage, secs: (Date.now() - t0) / 1000, raw: res.raw });
    console.error(r.id, res.picks, res.problem, `${((Date.now() - t0) / 1000).toFixed(0)}s`);
  });
}

// ---- packet -------------------------------------------------------------------------------------------------
interface Pair { id: string; book_id: string; title: string; author: string; p1: string; p2: string; h1: string; h2: string }
interface KeyRow { id: string; book_id: string; stratum: string; kind: 'item' | 'repeat' | 'positive'; first: 'A' | 'B' | 'A2' | 'famous' | 'dull'; second: string; order: 0 | 1 }

function packet() {
  const rows = readJsonl<DrawRow>('draw.jsonl');
  // --a-picks / --b-picks (#1949): both arms are picks (A = pick #1 of the first file, B of the second), not the opening.
  const aFile = arg('a-picks'), bFile = arg('b-picks');
  const pickMap = (f: string) => new Map(readJsonl<{ id: string; picks: number[] | null }>(f).map(r => [r.id, r.picks]));
  const aPicks = aFile ? pickMap(aFile) : null;
  const picks = pickMap(bFile || 'picks.jsonl');
  const pairs: Pair[] = [];
  const key: KeyRow[] = [];
  const same: string[] = [];
  const add = (r: { id: string; title: string; author: string; stratum: string }, kind: KeyRow['kind'], X: Cand, Y: Cand, xn: KeyRow['first'], yn: KeyRow['first']) => {
    // Both orders, each its own pair with its own id (a fresh seed per pair; never a shared stream).
    for (const order of [0, 1] as const) {
      const [a, b, an, bn] = order === 0 ? [X, Y, xn, yn] : [Y, X, yn, xn];
      const id = `q${seedOf(`${r.id}|${kind}|${order}|${X.hash}|${Y.hash}`).toString(36)}`;
      pairs.push({ id, book_id: r.id, title: r.title, author: r.author, p1: a.text, p2: b.text, h1: a.hash, h2: b.hash });
      key.push({ id, book_id: r.id, stratum: r.stratum, kind, first: an, second: bn, order });
    }
  };
  const armA = (r: DrawRow): Cand | null => {
    if (!aPicks) return r.A;
    const a = aPicks.get(r.id);
    return a ? r.shown[a[0] - 1] : null;
  };
  for (const r of rows) {
    const p = picks.get(r.id);
    const A = armA(r);
    if (!p || !A) continue;
    const B = r.shown[p[0] - 1];
    if (B.hash === A.hash) { same.push(r.id); continue; } // B IS A: no change, counted as a tie
    add(r, 'item', A, B, 'A', 'B');
  }
  // Noise floor: the same arm against itself, byte-identical, on 25 books drawn by a fixed seed.
  const rr = rng(4242);
  const withPick = rows.filter(r => picks.get(r.id) && armA(r));
  const noise = [...withPick].sort(() => rr() - 0.5).slice(0, 25);
  for (const r of noise) { const A = armA(r)!; add(r, 'repeat', A, { ...A }, 'A', 'A2'); }
  // Positive controls: controls.json rows { book_id, title, author, famous: Cand, dull: Cand } (built by `controls`).
  const controls = fs.existsSync(F('controls.json')) ? JSON.parse(fs.readFileSync(F('controls.json'), 'utf8')) : [];
  for (const c of controls) add({ id: c.book_id, title: c.title, author: c.author, stratum: 'control' }, 'positive', c.famous, c.dull, 'famous', 'dull');
  // Blind: the judge's file holds no arm names; the run order is shuffled.
  const rs = rng(777);
  const order = pairs.map((p, i) => [rs(), i] as const).sort((a, b) => a[0] - b[0]).map(x => pairs[x[1]]);
  fs.writeFileSync(F('pairs.jsonl'), order.map(p => JSON.stringify(p)).join('\n') + '\n');
  fs.writeFileSync(F('key.json'), JSON.stringify({ same_as_opening: same, rows: key }, null, 1));
  console.log(JSON.stringify({ pairs: pairs.length, items: key.filter(k => k.kind === 'item').length / 2, repeat: noise.length, positive: controls.length, same_as_opening: same.length }));
}

/** Positive controls: a confirmed Wikiquote page whose candidate holds the quotation, against a candidate picked as dull (by hand, in dull.json). */
async function controls() {
  await withDb(async (db) => {
    const docs = await db.collection('book_highlights').find({ 'evidence.type': 'wikiquote', 'evidence.confirmed.method': 'by eye' }).toArray();
    const out: unknown[] = [];
    const why: Record<string, number> = {};
    const seen = new Set<string>();
    for (const d of docs) {
      if (seen.has(d.book_id)) continue;
      const b = await db.collection('books').findOne({ id: d.book_id, visible: true }, { projection: BOOK_PROJECTION }) as unknown as PickBook | null;
      if (!b) { why.hidden = (why.hidden || 0) + 1; continue; }
      const s = await loadBookPickState(db, b);
      const e = (d.evidence as { type: string; quote?: string }[]).find(x => x.type === 'wikiquote');
      const qWords = new Set(String(e?.quote || '').toLowerCase().match(/[a-z]{4,}/g) || []);
      if (qWords.size < 5) { why.short_quote = (why.short_quote || 0) + 1; continue; }
      // The control is the judge's, never shown to a reader: the Wikiquote page may lie past the free sample.
      const pg = await db.collection('pages').findOne({ id: d.page_id }, { projection: OPENING_PASSAGE_PAGE_PROJECTION }) as unknown as Page | null;
      const prev = pg ? await db.collection('pages').findOne({ book_id: d.book_id, page_number: pg.page_number - 1 }, { projection: OPENING_PASSAGE_PAGE_PROJECTION }) as unknown as Page | null : null;
      const onPage = pg ? pageCandidatePassages(pg, b, { previousEndsSentence: pageEndsSentence(prev ?? undefined, b) }) : [];
      const scored = onPage.map(c => ({ c, hit: [...qWords].filter(w => passageText(c).toLowerCase().includes(w)).length / qWords.size })).sort((a, b) => b.hit - a.hit);
      if (!scored[0] || scored[0].hit < 0.5) { why[onPage.length ? 'quote_not_in_a_candidate' : 'page_gives_no_candidate'] = (why[onPage.length ? 'quote_not_in_a_candidate' : 'page_gives_no_candidate'] || 0) + 1; continue; }
      const others = s.candidates.filter(c => Math.abs(c.pageNumber - d.page_number) > 2);
      if (others.length < 1) { why.no_other_candidate = (why.no_other_candidate || 0) + 1; continue; }
      seen.add(d.book_id);
      out.push({ book_id: d.book_id, title: String(b.title || '').replace(/\s+/g, ' ').slice(0, 200), author: b.author, quote: e?.quote, famous: cand(scored[0].c), others: shownCandidates(others, 8).map(cand) });
    }
    fs.writeFileSync(F('control-candidates.json'), JSON.stringify(out, null, 1));
    console.log(`${out.length} books with a confirmed Wikiquote passage among their candidates; left out: ${JSON.stringify(why)} of ${docs.length} pages`);
  });
}

// ---- judge --------------------------------------------------------------------------------------------------
/** The question each judge call asks (#1949 asks both, in separate calls, to separate files). */
const QUESTIONS = {
  open: 'Which passage would make a reader want to open this book?',
  search: 'Which passage better matches what someone might type into a search engine to find this book?',
} as const;
type Question = keyof typeof QUESTIONS;
/** open keeps the #1196/#1228 file name, so their stored results still score. */
const verdictFile = (q: Question) => (q === 'open' ? 'verdicts-opus.jsonl' : `verdicts-opus-${q}.jsonl`);

export function judgePrompt(p: Pair, q: Question = 'open'): string {
  return [
    'Below are two passages from the same book in a library of historical primary sources. One of them will be set on the book\'s front page, where a reader decides whether to open the book.',
    '',
    `Book: ${p.title.slice(0, 300)}${p.author ? `\nAuthor: ${p.author}` : ''}`,
    '',
    'Passage 1:',
    p.p1,
    '',
    'Passage 2:',
    p.p2,
    '',
    QUESTIONS[q],
    'Answer with one line of JSON and nothing else: {"choice": 1, "why": "<one short sentence>"} or {"choice": 2, "why": "..."}, or {"choice": "same", "why": "..."} only when the two passages are identical or neither is any better.',
  ].join('\n');
}

// The judge call: claudeCall (scripts/lib/claude-cli.mjs), the clean subscription call, no tools (#1949; the #1196 and
// #1228 runs spawned `claude -p` with the full session preamble and Read allowed, unused: the passages are inline).
async function opusCall(prompt: string, label: string): Promise<{ text: string; err: string }> {
  const r = await claudeCall(prompt, { model: 'claude-opus-5-5', env: claudeSubscriptionEnv(), label, timeoutMs: 300_000 });
  return { text: r.text || '', err: r.ok ? '' : String(r.error || '').slice(-300) };
}

const parseVerdict = (t: string): 1 | 2 | 'same' | null => {
  const m = t.match(/\{[^{}]*"choice"[^{}]*\}/);
  if (!m) return null;
  try { const j = JSON.parse(m[0]); return j.choice === 1 || j.choice === '1' ? 1 : j.choice === 2 || j.choice === '2' ? 2 : j.choice === 'same' ? 'same' : null; } catch { return null; }
};

async function judge() {
  const q = arg('question', 'open') as Question;
  if (!QUESTIONS[q]) throw new Error(`--question must be one of ${Object.keys(QUESTIONS).join(', ')}`);
  const vf = verdictFile(q);
  const pairs = readJsonl<Pair>('pairs.jsonl');
  const done = new Set(readJsonl<{ id: string; choice: unknown }>(vf).filter(v => v.choice !== null).map(v => v.id));
  const todo = pairs.filter(p => !done.has(p.id)).slice(0, Number(arg('limit', '100000')));
  let n = 0;
  await pool(todo, Number(arg('concurrency', '4')), async (p) => {
    let choice: 1 | 2 | 'same' | null = null; let text = ''; let err = '';
    for (let attempt = 0; attempt < 2 && choice === null; attempt++) {
      const r = await opusCall(judgePrompt(p, q), `goodquotes judge ${q} ${p.id}`);
      text = r.text; err = r.err; choice = parseVerdict(r.text);
      if (CLAUDE_LIMIT_RE.test(r.text + r.err)) { console.error('claude limit:', (r.text + r.err).slice(0, 200)); process.exit(3); }
    }
    appendJsonl(vf, { id: p.id, h1: p.h1, h2: p.h2, choice, why: (text.match(/"why"\s*:\s*"([^"]*)"/)?.[1] ?? text).slice(0, 400), err: choice === null ? err : undefined, at: new Date().toISOString() });
    if (++n % 10 === 0) console.error(`${n}/${todo.length}`);
  });
}

// ---- score --------------------------------------------------------------------------------------------------
function wilson(k: number, n: number, z = 1.96): [number, number] {
  if (!n) return [0, 0];
  const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), w = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [(c - w) / d, (c + w) / d];
}

function score() {
  const { rows: key, same_as_opening: same } = JSON.parse(fs.readFileSync(F('key.json'), 'utf8')) as { rows: KeyRow[]; same_as_opening: string[] };
  const pairs = new Map(readJsonl<Pair>('pairs.jsonl').map(p => [p.id, p]));
  const verdicts = new Map(readJsonl<{ id: string; choice: 1 | 2 | 'same' | null; h1: string; h2: string }>('verdicts-opus.jsonl').map(v => [v.id, v]));
  const draw = new Map(readJsonl<DrawRow>('draw.jsonl').map(r => [r.id, r]));
  // The judged texts must be the ones in the packet (pinned hashes).
  for (const [id, v] of verdicts) { const p = pairs.get(id); if (p && (p.h1 !== v.h1 || p.h2 !== v.h2)) throw new Error(`hash mismatch on ${id}`); }
  // Per book and kind: which arm each order preferred.
  type Book = { book_id: string; stratum: string; kind: string; prefs: string[]; missing: number };
  const books = new Map<string, Book>();
  for (const k of key) {
    const b = books.get(`${k.kind}|${k.book_id}`) ?? { book_id: k.book_id, stratum: k.stratum, kind: k.kind, prefs: [], missing: 0 };
    const v = verdicts.get(k.id);
    if (!v || v.choice === null) b.missing++;
    else b.prefs.push(v.choice === 'same' ? 'same' : v.choice === 1 ? k.first : k.second);
    books.set(`${k.kind}|${k.book_id}`, b);
  }
  // A book's verdict: an arm wins when both orders prefer it, or one does and the other says same; else a tie.
  const verdictOf = (b: Book, x: string, y: string) => {
    const nx = b.prefs.filter(p => p === x).length, ny = b.prefs.filter(p => p === y).length;
    return b.missing ? 'missing' : nx > ny && ny === 0 ? x : ny > nx && nx === 0 ? y : 'tie';
  };
  const tally = (kind: string, x: string, y: string, stratum?: string) => {
    const list = [...books.values()].filter(b => b.kind === kind && (!stratum || b.stratum === stratum));
    const out = { books: list.length, [x]: 0, [y]: 0, tie: 0, missing: 0, split_orders: 0 } as Record<string, number>;
    for (const b of list) { out[verdictOf(b, x, y)]++; if (new Set(b.prefs).size > 1) out.split_orders++; }
    return out;
  };
  const sameBy = (s: string) => same.filter(id => draw.get(id)?.stratum === s).length;
  const item = (stratum?: string) => {
    const t = tally('item', 'A', 'B', stratum);
    const sameN = stratum ? sameBy(stratum) : same.length;
    const n = t.books - t.missing + sameN; // a pick that IS the opening counts as a book the pick did not win
    return { ...t, same_as_opening: sameN, n, b_win_rate: t.B / n, b_win_ci: wilson(t.B, n), a_win_rate: t.A / n };
  };
  const repeat = tally('repeat', 'A', 'A2');
  const positive = tally('positive', 'famous', 'dull');
  // Position bias: share of judged item pairs where passage 1 was chosen.
  const itemV = key.filter(k => k.kind === 'item').map(k => verdicts.get(k.id)?.choice).filter(Boolean);
  const noiseWins = repeat.A + repeat.A2;
  const noiseN = repeat.books - repeat.missing;
  const res = {
    question: 'which passage would make a reader want to open this book?', judge: 'claude-opus-5-5 (claude -p), blind, both orders', pick_model: PICK_MODEL,
    all: item(), en: item('en'), tr: item('tr'),
    noise_floor: { ...repeat, spurious_win_rate: noiseN ? noiseWins / noiseN : null, spurious_win_ci: wilson(noiseWins, noiseN) },
    positive_control: { ...positive, famous_win_rate: positive.books ? positive.famous / (positive.books - positive.missing) : null },
    position_bias: { judged: itemV.length, first_chosen: itemV.filter(c => c === 1).length, second_chosen: itemV.filter(c => c === 2).length, same: itemV.filter(c => c === 'same').length },
  };
  const all = res.all;
  const noiseHi = res.noise_floor.spurious_win_ci[1] ?? 1;
  const control = (res.positive_control.famous_win_rate ?? 0) >= 0.7;
  // v2 (#1228, fixed before judging): counted only on books where the pick differs from the opening.
  const differs = (stratum?: string) => {
    const t = tally('item', 'A', 'B', stratum);
    const n = t.books - t.missing;
    return { ...t, n, b_win_rate: n ? t.B / n : 0, b_win_ci: wilson(t.B, n), a_win_rate: n ? t.A / n : 0 };
  };
  const v2 = { all: differs(), en: differs('en'), tr: differs('tr'), same_as_opening_share: same.length / (same.length + differs().n) };
  const rule = arg('rule', 'v1');
  const decision = rule === 'v2'
    ? v2.all.b_win_rate >= 0.65 && v2.all.b_win_ci[0] > noiseHi && v2.en.b_win_rate >= 0.55 && v2.tr.b_win_rate >= 0.55 && control
    : all.b_win_rate >= 0.65 && all.b_win_ci[0] > noiseHi && control;
  const ruleText = rule === 'v2'
    ? 'Among books where B differs from A: B wins >= 65%, its lower 95% bound above the upper bound of the same-arm spurious win rate, B wins >= 55% within each of English-printed and translated, and the positive control passes (famous wins >= 70%)'
    : 'B wins on >= 65% of books, its lower 95% bound above the upper bound of the same-arm spurious win rate, and the positive control passes (famous wins >= 70%)';
  fs.writeFileSync(F('score.json'), JSON.stringify({ ...res, differs_only: v2, rule: ruleText, rule_version: rule, ships: decision }, null, 1));
  console.log(JSON.stringify({ ...res, differs_only: v2, rule_version: rule, ships: decision }, null, 1));
}

/**
 * The #1949 rule, fixed before the draw (commit it, then draw). A = v2's pick #1, B = v3's pick #1, both on Claude.
 * Counted only on books where B differs from A; a book's verdict needs both orders (verdictOf), ties count against B.
 *   - search: B wins on at least 60% of differing books;
 *   - open: B does not lose beyond the noise floor: (A wins - B wins) / n is at most the upper 95% bound of the
 *     same-arm spurious win rate measured on the open question in this run;
 *   - the open question's positive control passes (the confirmed famous passage wins at least 70%), else the test
 *     measured nothing and v2 ships.
 * v3 is used if all three hold; otherwise v2 rolls out on Claude.
 */
function scoreV3() {
  const { rows: key, same_as_opening: same } = JSON.parse(fs.readFileSync(F('key.json'), 'utf8')) as { rows: KeyRow[]; same_as_opening: string[] };
  const pairs = new Map(readJsonl<Pair>('pairs.jsonl').map(p => [p.id, p]));
  const draw = new Map(readJsonl<DrawRow>('draw.jsonl').map(r => [r.id, r]));
  const perQ = (q: Question) => {
    const verdicts = new Map(readJsonl<{ id: string; choice: 1 | 2 | 'same' | null; h1: string; h2: string }>(verdictFile(q)).map(v => [v.id, v]));
    for (const [id, v] of verdicts) { const p = pairs.get(id); if (p && (p.h1 !== v.h1 || p.h2 !== v.h2)) throw new Error(`hash mismatch on ${id}`); }
    const books = new Map<string, { book_id: string; stratum: string; kind: string; prefs: string[]; missing: number }>();
    for (const k of key) {
      const b = books.get(`${k.kind}|${k.book_id}`) ?? { book_id: k.book_id, stratum: k.stratum, kind: k.kind, prefs: [], missing: 0 };
      const v = verdicts.get(k.id);
      if (!v || v.choice === null) b.missing++;
      else b.prefs.push(v.choice === 'same' ? 'same' : v.choice === 1 ? k.first : k.second);
      books.set(`${k.kind}|${k.book_id}`, b);
    }
    const verdictOf = (prefs: string[], missing: number, x: string, y: string) => {
      const nx = prefs.filter(p => p === x).length, ny = prefs.filter(p => p === y).length;
      return missing ? 'missing' : nx > ny && ny === 0 ? x : ny > nx && nx === 0 ? y : 'tie';
    };
    const tally = (kind: string, x: string, y: string, stratum?: string) => {
      const list = [...books.values()].filter(b => b.kind === kind && (!stratum || b.stratum === stratum));
      const t = { books: list.length, [x]: 0, [y]: 0, tie: 0, missing: 0, split_orders: 0 } as Record<string, number>;
      for (const b of list) { t[verdictOf(b.prefs, b.missing, x, y)]++; if (new Set(b.prefs).size > 1) t.split_orders++; }
      const n = t.books - t.missing;
      return { ...t, n, [`${x}_rate`]: n ? t[x] / n : 0, [`${y}_rate`]: n ? t[y] / n : 0, [`${y}_ci`]: wilson(t[y], n) };
    };
    const repeat = tally('repeat', 'A', 'A2');
    const noiseWins = (repeat.A as number) + (repeat.A2 as number);
    const itemV = key.filter(k => k.kind === 'item').map(k => verdicts.get(k.id)?.choice).filter(Boolean);
    const perBook = [...books.values()].filter(b => b.kind === 'item').map(b => ({ book_id: b.book_id, stratum: b.stratum, verdict: verdictOf(b.prefs, b.missing, 'A', 'B') }));
    return {
      all: tally('item', 'A', 'B'), en: tally('item', 'A', 'B', 'en'), tr: tally('item', 'A', 'B', 'tr'),
      noise_floor: { ...repeat, spurious_win_rate: repeat.n ? noiseWins / (repeat.n as number) : null, spurious_win_ci: wilson(noiseWins, repeat.n as number) },
      positive_control: tally('positive', 'famous', 'dull'),
      position_bias: { judged: itemV.length, first_chosen: itemV.filter(c => c === 1).length, second_chosen: itemV.filter(c => c === 2).length, same: itemV.filter(c => c === 'same').length },
      per_book: perBook,
    };
  };
  const open = perQ('open'), search = perQ('search');
  const n = search.all.n as number;
  const searchWin = n ? (search.all.B as number) / n : 0;
  const openN = open.all.n as number;
  const openLoss = openN ? ((open.all.A as number) - (open.all.B as number)) / openN : 0;
  const openNoiseHi = open.noise_floor.spurious_win_ci[1];
  const control = (open.positive_control.famous_rate as number) >= 0.7;
  const checks = { search_b_wins_60: searchWin >= 0.6, open_not_lost_beyond_noise: openLoss <= openNoiseHi, open_positive_control: control };
  const ships = Object.values(checks).every(Boolean);
  const sameByStratum = { en: same.filter(id => draw.get(id)?.stratum === 'en').length, tr: same.filter(id => draw.get(id)?.stratum === 'tr').length };
  const res = {
    arms: { A: 'prompt v2 pick #1', B: 'prompt v3 pick #1' }, pick_model: PICK_MODEL, judge: 'claude-opus-5-5 (claudeCall), blind, both orders, one question a call',
    books: draw.size, same_pick: same.length, same_by_stratum: sameByStratum,
    search_b_win_rate: searchWin, open_net_loss: openLoss, open_noise_hi: openNoiseHi, checks, ships_v3: ships,
    rule: 'Among books where the v3 pick differs from v2: v3 wins the search question on >= 60%; on the open question (v2 wins - v3 wins)/n <= the upper 95% bound of the same-arm spurious win rate; the open positive control passes (famous >= 70%).',
    open, search,
  };
  fs.writeFileSync(F('score.json'), JSON.stringify(res, null, 1));
  const { open: _o, search: _s, ...head } = res;
  console.log(JSON.stringify({ ...head, open_all: open.all, search_all: search.all, open_noise: open.noise_floor, search_noise: search.noise_floor, open_control: open.positive_control, search_control: search.positive_control }, null, 1));
}

const cmds: Record<string, () => unknown> = { draw, pick, packet, controls, judge, score: () => (arg('rule') === 'v3' ? scoreV3() : score()) };
if (!cmds[cmd]) { console.error(`usage: run.mts ${Object.keys(cmds).join('|')} --out=DIR`); process.exit(2); }
await cmds[cmd]();
