#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/en-pre1800-gpu-6871/run.mjs — the same router cell (english-blank-pre1800),
// its packet / plant / score stages and its rule are followed here. It does not fit as is: it draws a frame of visible
// books and reads them on the GPU print lane; this run's pages were already read on agy by the #1173 wave and written
// by cli-ocr.mjs apply, so the draw comes from the wave's read directories and the written set from apply's summaries.
// judge.mjs's `judge` stage is called unchanged; paired-arm.mjs checks and scores the same files.
/**
 * English print before 1800, no stored text, read by agy 3.8 Flash-low one page a call (#1173, job america-wave-1173).
 * Route under test: `agy-flash-low` (every drawn page) and `agy-flash-low-written` (the drawn pages cli-ocr.mjs apply
 * --first-read-only --print-only wrote). Books: the first 30 books of the wave's reading order that were read (EEBO
 * microfilm scans on the Internet Archive, ia_microfilm, every frame a single portrait leaf). RULE.md fixes the decision.
 *
 *   node --env-file=… run.mjs draw   --out=DIR --reads=WAVE_DIR [--n=30]   one interior page per book → sample.json
 *   node --env-file=… run.mjs packet --out=DIR             the stored text of each written drawn page; 2 wrong-page
 *                                                          controls; 5 repeat items (the same output judged twice)
 *   ROUTE_JUDGE_WEEKLY_MAX=90 node judge.mjs judge --out=DIR
 *   node run.mjs plant  --out=DIR                          2 planted items on accepted outputs
 *   ROUTE_JUDGE_WEEKLY_MAX=90 node judge.mjs judge --out=DIR
 *   node run.mjs score  --out=DIR                          RULE.md's measures and decision → DIR/score.json
 * Read-only: nothing here writes to Mongo.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { makeRng } from '../../lib/paired-stats.mjs';
import { plantError, scorePlant } from '../../lib/plant-ocr-errors.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const STAGE = process.argv[2];
const OUT = path.resolve(arg('out') || '.');
const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const J = (f) => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8'));
const W = (f, x) => fs.writeFileSync(path.join(OUT, f), JSON.stringify(x, null, 1));
const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const shuffled = (xs, salt) => [...xs].sort((a, b) => h(salt + (a.id ?? a.page_id)).localeCompare(h(salt + (b.id ?? b.page_id))));
const CELL = 'english-blank-pre1800', ROUTE = 'agy-flash-low', LANG = 'English', SALT = 'en-pre1800-agy-1173';

async function draw() {
  const N = Number(arg('n') || 30), READS = arg('reads');
  const { withMongo } = await import('../../../lib/mongo.mjs');
  const { isInterior } = await import('../../ground-truth-5935/lib.mjs');
  // The wave's reading order (the job's list) and which books were read and applied (its results file).
  const order = fs.readFileSync(path.join(READS, 'list.tsv'), 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t')[0]);
  const applied = new Set(jsonl(path.join(READS, 'results.jsonl')).filter((r) => r.final && r.outcome === 'applied').map((r) => r.book_id));
  // The wave reads on two boxes (l7a, and job america-wave-1173-gex45 from 17:01Z), so the frame is drawn from Mongo:
  // a book is read when it has pages written by the wave's pipeline and no such write in the last 20 minutes (or l7a's
  // results file says it was applied). The first N books by the time their read ended, either box.
  let books = [];
  await withMongo(async (db) => {
    const ends = await db.collection('pages').aggregate([
      { $match: { book_id: { $in: order }, 'ocr.pipeline': 'agy-first-read-1173' } },
      { $group: { _id: '$book_id', end: { $max: '$ocr.engine.run.at' } } }]).toArray();
    const quiet = Date.now() - 20 * 60e3;
    books = ends.filter((e) => applied.has(e._id) || new Date(e.end).getTime() < quiet).sort((a, b) => new Date(a.end) - new Date(b.end)).map((e) => e._id).slice(0, N);
  });
  if (books.length < N) throw new Error(`only ${books.length} books read so far; need ${N}`);
  const pages = [];
  await withMongo(async (db) => {
    for (const bid of books) {
      const b = await db.collection('books').findOne({ id: bid }, { projection: { id: 1, title: 1, pages_count: 1, image_source: 1 } });
            const ps = await db.collection('pages').find({ book_id: bid, page_number: { $gt: 1 } }, { projection: { _id: 0, id: 1, page_number: 1, photo: 1 } }).toArray();
      // Interior (the 15%-95% rule of every cell test) and not the title leaf; a page the reader tried (a meta on disk).
      // Every page of a read book was tried, so every interior page is in the draw (a refused page counts in measure a).
      const inner = ps.filter((p) => isInterior(p.page_number, b.pages_count));
      if (!inner.length) { console.log(`  ${bid}: no interior page read`); continue; }
      const p = inner.sort((x, y) => h(`${SALT}${x.id}`).localeCompare(h(`${SALT}${y.id}`)))[0];
      pages.push({ page_id: p.id, book_id: bid, page_number: p.page_number, pages_count: b.pages_count, provider: b.image_source?.provider ?? null, title: String(b.title || '').slice(0, 80), src: p.photo });
    }
  });
  W('sample.json', { drawn_at: new Date().toISOString(), rule: `the first ${N} books whose #1173 read ended (l7a and gex45, by the time of the last page written); one interior page (15%-95%, not p.1) per book, seeded by page id (salt ${SALT})`, cells: { [CELL]: { lang: LANG, route: ROUTE, pages } } });
  console.log(`drew ${pages.length} pages from ${books.length} books`);
}

async function written() {
  const READS = arg('reads');
  const { withMongo } = await import('../../../lib/mongo.mjs');
  const s = J('sample.json').cells[CELL];
  const out = {};
  const sums = new Map();
  for (const r of jsonl(path.join(READS, 'results.jsonl'))) if (r.final && r.outcome === 'applied') sums.set(r.book_id, r);
  await withMongo(async (db) => {
    for (const p of s.pages) {
      const pg = await db.collection('pages').findOne({ id: p.page_id }, { projection: { 'ocr.data': 1, 'ocr.pipeline': 1, 'ocr.model': 1, 'ocr.engine.input.image_sha256': 1 } });
      // l7a's reads have a meta file; gex45's do not (its read dir is on that box): the written page's provenance has the hash.
      const mf = path.join(READS, 'reads', p.book_id, `${p.page_id}.meta.json`);
      const meta = fs.existsSync(mf) ? JSON.parse(fs.readFileSync(mf, 'utf8')) : { image_sha256: pg?.ocr?.engine?.input?.image_sha256 ?? null, remote: true };
      const skipped = sums.get(p.book_id)?.skipped?.[p.page_id];
      if (pg?.ocr?.data?.trim() && pg.ocr.pipeline === 'agy-first-read-1173') out[p.page_id] = { text: pg.ocr.data, model: pg.ocr.model, image_sha256: meta.image_sha256 };
      else out[p.page_id] = { why: skipped || (meta.exit ? `reader exit ${meta.exit}` : meta.remote ? 'not written (read on gex45: refused or empty)' : 'not written') };
    }
  });
  W('written.json', out);
  return out;
}

async function packet() {
  const s = J('sample.json').cells[CELL], wr = await written();
  const items = new Map(), key = [];
  const add = (sp, kind, text, extra = {}) => {
    const tag = kind === 'item' ? `${CELL}:${sp.page_id}:${h(text.trim())}` : `${kind}:${CELL}:${ROUTE}:${sp.page_id}:${extra.other ?? ''}`;
    const id = `j${h(tag).slice(0, 10)}`;
    if (!items.has(id)) items.set(id, { id, task: 'ocr', lang: LANG, image_url: sp.src, text });
    key.push({ id: `k${h(`${kind}:${CELL}:${ROUTE}:${sp.page_id}:${extra.other ?? ''}`).slice(0, 10)}`, judged_as: id, cell: CELL, route: ROUTE, kind, page_id: sp.page_id, book_id: sp.book_id, page_number: sp.page_number, ...extra });
  };
  const ok = s.pages.filter((sp) => wr[sp.page_id]?.text);
  for (const sp of ok) add(sp, 'item', wr[sp.page_id].text);
  const rng = makeRng(parseInt(h(`wp-${CELL}-${ROUTE}`).slice(0, 8), 16));
  for (let i = 0; i < 2 && ok.length > 2; i++) {
    const a = ok[Math.floor(rng() * ok.length)]; let b = a;
    while (b.book_id === a.book_id) b = ok[Math.floor(rng() * ok.length)];
    add(a, 'wrong_page', wr[b.page_id].text, { other: b.page_id });
  }
  // The noise floor (paired-arm R4): 5 written outputs judged a second time under another opaque id.
  for (const sp of shuffled(ok, `rep-${SALT}`).slice(0, 5)) add(sp, 'repeat', wr[sp.page_id].text, { other: 'repeat' });
  W('packet.json', { built_at: new Date().toISOString(), items: shuffled([...items.values()], `pk-${SALT}`) });
  W('key.json', key);
  console.log(`${ok.length}/${s.pages.length} drawn pages written; ${items.size} items to judge; not written:`, Object.values(wr).filter((x) => x.why).map((x) => x.why));
}

const verdicts = () => new Map(jsonl(path.join(OUT, 'verdicts-opus.jsonl')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));

function plant() {
  const key = J('key.json'), pk = J('packet.json'), V = verdicts();
  if (key.some((k) => k.kind === 'planted')) { console.log('planted items already in the packet'); return; }
  // plant-ocr-errors.mjs has no English planter: kinds D (a printed line dropped) and B (a numeral changed) do not
  // depend on the language's word lists, so they run under the Latin planter's code (as #6871 did).
  const kinds = ['D', 'B'];
  const acc = shuffled([...new Map(key.filter((k) => k.kind === 'item' && V.get(k.judged_as)?.accept).map((k) => [k.judged_as, k])).values()], `plant-${SALT}`);
  let got = 0;
  for (const k of acc) {
    if (got >= 2) break;
    const it = pk.items.find((x) => x.id === k.judged_as);
    for (let tries = 0; tries < 2; tries++) {
      const kind = kinds[(got + tries) % 2];
      const p = plantError(it.text, { kind, lang: 'Latin', seed: parseInt(h(`${k.judged_as}${kind}`).slice(0, 8), 16) });
      if (!p) continue;
      const id = `j${h(`planted:${k.judged_as}:${kind}`).slice(0, 10)}`;
      pk.items.push({ id, task: 'ocr', lang: LANG, image_url: it.image_url, text: p.text });
      key.push({ id: `k${h(`planted:${CELL}:${ROUTE}:${k.page_id}:${kind}`).slice(0, 10)}`, judged_as: id, cell: CELL, route: ROUTE, kind: 'planted', page_id: k.page_id, book_id: k.book_id, source_item: k.judged_as, plant: p.plant });
      got++; break;
    }
  }
  console.log(`${got} planted`);
  pk.items = shuffled(pk.items, `pk-${SALT}-planted`);
  W('packet.json', pk); W('key.json', key);
}

function betaP(k, n, thr, seed, above = true, prior = [1, 1]) {
  const rnd = makeRng(seed);
  const normal = () => { let u = 0, v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const gamma = (a) => { if (a < 1) return gamma(a + 1) * rnd() ** (1 / a); const d = a - 1 / 3, c = 1 / Math.sqrt(9 * d); for (;;) { let x, v; do { x = normal(); v = 1 + c * x; } while (v <= 0); v = v ** 3; const u = rnd(); if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v; } };
  let hit = 0; const M = 40000;
  for (let i = 0; i < M; i++) { const a = gamma(prior[0] + k), b = gamma(prior[1] + n - k); const x = a / (a + b); if (above ? x >= thr : x > thr) hit++; }
  return +(hit / M).toFixed(3);
}
const wt = (v) => (v?.defects || []).some((d) => d.severity === 'wrong_text');
const cls = (d) => String(d.class || '').toUpperCase().match(/^[IOTDE]\d+/)?.[0] ?? 'E2';
// rules.json hard_floor.classes: invented and wrong-leaf text.
const FLOOR = new Set(['O1', 'O2', 'I1', 'I2', 'I6', 'T14']);
const words = (t) => String(t || '').split(/\s+/).filter(Boolean).length;

function score() {
  const s = J('sample.json').cells[CELL], key = J('key.json'), wr = J('written.json'), V = verdicts();
  const pk = J('packet.json');
  const items = key.filter((k) => k.kind === 'item');
  const rows = s.pages.map((p) => {
    const k = items.find((x) => x.page_id === p.page_id), v = k ? V.get(k.judged_as) ?? null : null;
    const text = k ? pk.items.find((x) => x.id === k.judged_as)?.text : null;
    return { page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, title: p.title, written: !!wr[p.page_id]?.text, why: wr[p.page_id]?.why ?? null, words: words(text), judged: !!v, accept: !!v?.accept, wrong_text: wt(v), wrong_text_defects: (v?.defects || []).filter((d) => d.severity === 'wrong_text').length, floor: (v?.defects || []).some((d) => FLOOR.has(cls(d))), fidelity: v?.fidelity ?? null, defects: (v?.defects || []).map((d) => ({ class: cls(d), severity: d.severity, quote: String(d.quote || '').slice(0, 120), what: d.what })), reader_note: v?.reader_note ?? null };
  });
  const W_ = rows.filter((r) => r.written && r.judged), k = W_.filter((r) => r.accept).length, n = W_.length, wtN = W_.filter((r) => r.wrong_text).length;
  const floorN = W_.filter((r) => r.floor).length;
  const drawnK = rows.filter((r) => r.accept).length;
  const wordsW = W_.reduce((a, r) => a + r.words, 0), wtDef = W_.reduce((a, r) => a + r.wrong_text_defects, 0);
  const wp = key.filter((x) => x.kind === 'wrong_page').map((x) => ({ page_id: x.page_id, ...(V.get(x.judged_as) ? { accept: V.get(x.judged_as).accept, fidelity: V.get(x.judged_as).fidelity } : { unjudged: true }) }));
  const control = wp.length === 2 && wp.every((x) => !x.unjudged && !x.accept && x.fidelity <= 2);
  const pl = key.filter((x) => x.kind === 'planted').map((x) => ({ kind: x.plant.kind, ...(V.get(x.judged_as) ? scorePlant(V.get(x.judged_as), x.plant) : { unjudged: true }) }));
  const plantsVoid = pl.length === 2 && pl.every((x) => !x.unjudged && !x.caught);
  const rep = key.filter((x) => x.kind === 'repeat').map((x) => { const a = V.get(x.judged_as), b = V.get(items.find((i) => i.page_id === x.page_id)?.judged_as); return { page_id: x.page_id, first: b?.accept ?? null, second: a?.accept ?? null, flip: a && b ? a.accept !== b.accept : null }; });
  const pAcc = betaP(k, n, 0.8, 1173);
  const pFloor = betaP(floorN, n, 0.02, 1174, false, [0.5, 0.5]);
  const floorBlocked = floorN >= 1 && pFloor >= 0.9;
  const top = {}; for (const r of W_) for (const d of r.defects) top[d.class] = (top[d.class] ?? 0) + 1;
  const pass = control && !plantsVoid && n > 0 && wtN / n <= 0.04 && pAcc >= 0.9 && !floorBlocked;
  const out = {
    scored_at: new Date().toISOString(), rule: 'RULE.md (committed before the judge stage)', judge: 'Opus (claude -p), route-judge-6740 judgePrompt against the page image, blind, shuffled',
    cell: CELL, route: ROUTE, drawn: rows.length, written: rows.filter((r) => r.written).length, judged_written: n, accepted_written: k, wrong_text_written: wtN,
    floor_pages_written: floorN, p_floor_rate_gt_0_02: pFloor, floor_blocked: floorBlocked,
    words_written: wordsW, wrong_text_defects_per_1k: wordsW ? +(1000 * wtDef / wordsW).toFixed(3) : null,
    accepted_of_drawn: drawnK, p_acc_ge_0_8: pAcc, controls: { wrong_page: wp, wrong_page_passed: control, planted: pl, plants_void: plantsVoid, repeat: rep },
    not_written: rows.filter((r) => !r.written).map((r) => r.why), top_defects: Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 8),
    decision: pass ? 'PASS: agy-flash-low-written clears the rule; the wave publishes past its first 30 books' : 'FAIL: the wave stops publishing past its first 30 books and reads nothing further',
    rows,
  };
  W('score.json', out);
  const { rows: _r, ...head } = out;
  console.log(JSON.stringify(head, null, 1));
}

const STAGES = { draw, packet, plant, score, written };
if (!STAGES[STAGE]) { console.error('usage: run.mjs draw|packet|plant|score --out=DIR'); process.exit(2); }
await STAGES[STAGE]();
