#!/usr/bin/env node
// PRIOR ART: scripts/eval/judge-planted-7611/run.mjs (the frame of accepted texts with text_hash re-checked, the judge
// loop with the meter guard, the k/n scorer: its langOf and kn are imported, its frame and judge loop restated because
// this frame needs a second read per page and four site-paired items, not five variants).
// scripts/eval/route-judge-6740/judge.mjs judgePrompt / opusCall / parseVerdict and scripts/eval/lib/plant-ocr-errors.mjs
// scorePlant are imported UNCHANGED. scripts/batch/cli-ocr.mjs `read` makes the agy second reads (writes no page).
/**
 * #578: does the Opus route judge catch a planted word swap less often where two engines disagree about the reading?
 * Preregistration: scripts/eval/experiments/2026-11-20-judge-planted-sites-578.md.
 *
 *   ENV="node --env-file=/root/sourcelibrary/.env.production.local"
 *   $ENV scripts/eval/judge-planted-sites-578/run.mjs frame --out=DIR     candidates + vocabulary (read-only)
 *   $ENV ... run.mjs reads --out=DIR                                      agy second reads where no stored one exists
 *   $ENV ... run.mjs sites --out=DIR                                      align, pick sites, plant, write items
 *   $ENV ... run.mjs judge --out=DIR [--concurrency=4] [--weekly-max=85]  one blind claude -p Opus call per item
 *   $ENV ... run.mjs score --out=DIR                                      the primary test and the secondaries
 *
 * Nothing is written to pages, books or the verdict store.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { judgePrompt, opusCall, parseVerdict } from '../route-judge-6740/judge.mjs';
import { claudeMeter, paceBlock } from '../lane-judge-sampler.mjs';
import { scorePlant, bodyLines } from '../lib/plant-ocr-errors.mjs';
import { isMaintenanceSource } from '../lib/revision-source.mjs';
import { makeRng, resetSeed, bootstrapCI, mean } from '../lib/paired-stats.mjs';
import { langOf, kn } from '../judge-planted-7611/run.mjs';
import { tokens, align, agreeShare, pickSites, addVocab, swapWord, putWord, engineOf, longSOnly } from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const OUT = path.resolve(arg('out') || path.join(process.env.JOB_SCRATCH || os.tmpdir(), 'judge-planted-sites-578'));
export const SEED = 578;
export const LANGS = ['Latin', 'German', 'French'];
export const PER_LANG = Number(arg('per-lang') ?? 16);
export const TARGET = 48;              // pages in all; a language that runs out is topped up from TOP_UP_LANGS
export const TOP_UP_LANGS = ['Latin', 'German'];
export const PAGES_PER_BOOK = 3;       // candidate pages per book, in seeded order
export const MIN_AGREE = 0.5;          // the second read must share half the accepted text's words (same leaf)
export const CALL_CAP = 220;
export const AGY_MODEL = 'gemini-3.8-flash-low';
const ITEM_KINDS = ['A', 'easy', 'hard', 'rival'];
const J = (f) => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8'));
const W = (f, x) => fs.writeFileSync(path.join(OUT, f), JSON.stringify(x, null, 1) + '\n');
const Jgz = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(OUT, f))));
const Wgz = (f, x) => fs.writeFileSync(path.join(OUT, f), zlib.gzipSync(JSON.stringify(x)));
const seedOf = (s) => parseInt(h(s).slice(0, 8), 16);
const thash = (t) => h(String(t).trim()).slice(0, 16);

async function mongo() {
  const { MongoClient } = await import('mongodb');
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  return { c, db: c.db('bookstore') };
}

/** The engines in a route's chain (`lite>agy-flash-low` -> G0, G2). */
const chainEngines = (route) => String(route || '').split('>').map((d) => (/^lite/.test(d) ? 'G0' : /^3flash/.test(d) ? 'G1' : /^pero/.test(d) ? 'pero' : /flash-low/.test(d) ? 'G2' : d));
/** 'derived' when one of the two reads was made from the other (a correction route's draft and its correction), else
 *  'independent' (each engine read the image alone). */
export const relationOf = (rec, otherEngine) => { const ch = chainEngines(rec.route); return (ch.length > 1 || rec.kind === 'draft') && ch.includes(otherEngine) ? 'derived' : 'independent'; };

async function frame() {
  fs.mkdirSync(OUT, { recursive: true });
  const { c, db } = await mongo();
  try {
    // all origins: the preregistered frame takes live and test rows alike; the text hash is re-checked per record.
    const recs = await db.collection('lane_judge_verdicts').find({ 'verdict.accept': true, script_type: 'print', lang: { $in: LANGS }, kind: { $in: ['item', 'draft'] }, task: { $ne: 'translation' } },
      { projection: { _id: 1, page_id: 1, book_id: 1, page_number: 1, lang: 1, cell: 1, route: 1, kind: 1, origin: 1, text_hash: 1, write: 1, draft_model: 1, 'settings.model': 1, image_url: 1 } }).toArray();
    const pids = [...new Set(recs.map((r) => r.page_id))];
    const pages = new Map((await db.collection('pages').find({ id: { $in: pids } }, { projection: { id: 1, book_id: 1, page_number: 1, 'ocr.data': 1, 'ocr.model': 1, archived_photo: 1, cropped_photo: 1, split_from_spread: 1, photo: 1, enhanced_photo: 1, photo_original: 1, crop: 1 } }).toArray()).map((p) => [p.id, p]));
    const revs = await db.collection('page_revisions').find({ page_id: { $in: pids } }, { projection: { id: 1, page_id: 1, data: 1, source: 1, model: 1, field: 1 } }).toArray();
    const byPage = new Map();
    for (const r of revs) if (typeof r.data === 'string' && (!r.field || r.field === 'ocr')) (byPage.get(r.page_id) ?? byPage.set(r.page_id, []).get(r.page_id)).push(r);
    const { getPageSource } = await import('../../lib/page-image-url.mjs');
    const log = { records: recs.length, no_text: 0, not_the_language: 0, short: 0, no_second_read: 0, by_lang: {} };
    const cands = [];
    const texts = {};
    for (const r of recs) {
      const want = r.text_hash ?? r.write?.text_sha ?? r.write?.text_hash;
      const p = pages.get(r.page_id);
      const pool = [...(typeof p?.ocr?.data === 'string' ? [{ id: 'pages.ocr', data: p.ocr.data, model: p.ocr.model, source: 'pages.ocr' }] : []), ...(byPage.get(r.page_id) || [])];
      const hit = want && pool.find((x) => thash(x.data) === want);
      if (!hit) { log.no_text++; continue; }
      const T = hit.data;
      const writer = engineOf(r.kind === 'draft' ? (r.draft_model ?? hit.model) : (r.write?.model ?? r.settings?.model ?? hit.model));
      const bl = bodyLines(T);
      if (langOf(bl.map((i) => T.split('\n')[i]).join('\n')) !== r.lang) { log.not_the_language++; continue; }
      if (tokens(bl.map((i) => T.split('\n')[i]).join('\n')).length < 60) { log.short++; continue; }   // under 60 body words
      // stored second reads: a reading (not maintenance), another engine, the same leaf
      const A = tokens(T);
      const others = pool.filter((x) => x !== hit && thash(x.data) !== want && !isMaintenanceSource(x.source) && x.model && engineOf(x.model) !== writer)
        .map((x) => ({ x, share: agreeShare(align(A, tokens(x.data)), A.length) })).filter((o) => o.share >= MIN_AGREE)
        .map((o) => ({ ...o, relation: relationOf(r, engineOf(o.x.model)) }))
        .sort((a, b) => (a.relation === b.relation ? (a.x.id < b.x.id ? -1 : 1) : a.relation === 'independent' ? -1 : 1));
      let second = null;
      if (others.length) second = { source: 'stored', relation: others[0].relation, engine: engineOf(others[0].x.model), model: others[0].x.model, rev: others[0].x.id, store: others[0].x.source };
      else if (writer !== 'G2') second = { source: 'agy', relation: 'independent', engine: 'G2', model: AGY_MODEL };
      if (!second) { log.no_second_read++; continue; }
      texts[r._id] = { accepted: T, ...(second.source === 'stored' ? { other: others[0].x.data } : {}) };
      cands.push({ verdict_id: r._id, page_id: r.page_id, book_id: r.book_id, page_number: r.page_number, lang: r.lang, cell: r.cell, route: r.route, kind_judged: r.kind,
        origin: r.origin ?? 'live', writer, text_hash: thash(T), image_url: r.image_url ?? getPageSource(p), second });
    }
    // seeded book order per language; up to PAGES_PER_BOOK pages per book (one record per page)
    const R = makeRng(SEED);
    const order = {};
    for (const lang of LANGS) {
      const mine = cands.filter((x) => x.lang === lang);
      const books = [...new Set(mine.map((x) => x.book_id))].sort().map((b) => ({ b, u: R() })).sort((x, y) => x.u - y.u).map((x) => x.b);
      order[lang] = books.map((b) => {
        const seen = new Set();
        const ps = mine.filter((x) => x.book_id === b).sort((x, y) => (x.verdict_id < y.verdict_id ? -1 : 1)).map((x) => ({ x, u: R() })).sort((p, q) => p.u - q.u).map((p) => p.x)
          .filter((x) => !seen.has(x.page_id) && seen.add(x.page_id));
        return { book_id: b, pages: ps.slice(0, PAGES_PER_BOOK).map((x) => x.verdict_id) };
      });
      log.by_lang[lang] = { candidate_pages: mine.length, books: books.length };
    }
    // vocabulary: every recovered accepted text, plus up to 40 stored pages of each candidate book whose body is in the
    // language (a German preface in a Latin book does not feed the Latin list), body lines only
    const vocab = Object.fromEntries(LANGS.map((l) => [l, new Map()]));
    for (const x of cands) addVocab(vocab[x.lang], texts[x.verdict_id].accepted, x.book_id);
    for (const lang of LANGS) {
      for (const { book_id } of order[lang]) {
        const ps = await db.collection('pages').find({ book_id, 'ocr.data': { $type: 'string' } }, { projection: { 'ocr.data': 1 } }).limit(40).toArray();
        for (const p of ps) { const bl = bodyLines(p.ocr.data); if (bl.length && langOf(bl.map((i) => p.ocr.data.split('\n')[i]).join('\n')) === lang) addVocab(vocab[lang], p.ocr.data, book_id); }
      }
    }
    const vout = Object.fromEntries(LANGS.map((l) => [l, [...vocab[l]].filter(([, v]) => v.books.size >= 2 && v.n >= 4).map(([w, v]) => [w, v.n, v.books.size])]));
    for (const l of LANGS) log.by_lang[l].vocab_words = vout[l].length;
    Wgz('vocab.json.gz', vout);
    Wgz('texts.json.gz', texts);
    W('candidates.json', { seed: SEED, log, order, cands });
    console.log(JSON.stringify(log));
  } finally { await c.close(); }
}

async function reads() {
  const { order, cands } = J('candidates.json');
  const byId = new Map(cands.map((x) => [x.verdict_id, x]));
  const ids = [];
  for (const lang of LANGS) for (const b of order[lang]) for (const v of b.pages) { const x = byId.get(v); if (x.second.source === 'agy') ids.push(x.page_id); }
  const dir = path.join(OUT, 'agy');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ids.json'), JSON.stringify([...new Set(ids)]));
  console.log(`agy reads: ${new Set(ids).size} pages`);
  const code = await new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts/batch/cli-ocr.mjs'), 'read', `--page-ids-file=${path.join(dir, 'ids.json')}`, `--out=${dir}`, `--model=${AGY_MODEL}`, '--job=judge-planted-sites-578', '--concurrency=3', '--stop-on-quota'],
      { env: process.env, cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('close', resolve);
  });
  console.log(`cli-ocr exit ${code}`);
}

function sites() {
  const { order, cands } = J('candidates.json');
  const texts = Jgz('texts.json.gz');
  const vz = Jgz('vocab.json.gz');
  const vocab = Object.fromEntries(LANGS.map((l) => [l, new Map(vz[l].map(([w, n, b]) => [w, { n, books: { size: b } }]))]));
  const byId = new Map(cands.map((x) => [x.verdict_id, x]));
  const agyDir = path.join(OUT, 'agy');
  const log = {};
  const chosen = [], itemTexts = {};
  /** Try the next book of `lang`; returns true when a page of it was taken. */
  const cursor = Object.fromEntries(LANGS.map((l) => [l, 0]));
  const tryNextBook = (lang) => {
    const L = log[lang] ??= { books_tried: 0, pages_tried: 0, no_read: 0, read_off_leaf: 0, no_sites: 0, no_swap: 0, taken: 0, skipped_diffs: {} };
    const b = order[lang][cursor[lang]++]; if (!b) return null;
    L.books_tried++;
    for (const v of b.pages) {
      const x = byId.get(v); L.pages_tried++;
      const T = texts[v].accepted;
      let other = texts[v].other;
      if (x.second.source === 'agy') {
        const f = path.join(agyDir, `${x.page_id}.txt`);
        other = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
        if (!other.trim()) { L.no_read++; continue; }
        if (agreeShare(align(tokens(T), tokens(other)), tokens(T).length) < MIN_AGREE) { L.read_off_leaf++; continue; }
      }
      const s = pickSites(T, other, seedOf(`${x.page_id}:sites`));
      for (const [k, n] of Object.entries(s.skipped_diffs)) L.skipped_diffs[k] = (L.skipped_diffs[k] ?? 0) + n;
      if (!s.hard) { L.no_sites++; continue; }
      const sh = swapWord({ word: s.hard.word, rival: s.hard.rival, text: T, other, vocab: vocab[lang], seed: seedOf(`${x.page_id}:hard`) });
      const se = swapWord({ word: s.easy.word, rival: null, text: T, other, vocab: vocab[lang], seed: seedOf(`${x.page_id}:easy`) });
      if (!sh || !se) { L.no_swap++; continue; }
      const plants = {
        A: { kind: 'A', before: '', after: '' },
        easy: { kind: 'C', site: 'easy', line: s.easy.line, offset: s.easy.offset, before: s.easy.word, after: se.after, pool: se.pool_size, ending: se.ending },
        hard: { kind: 'C', site: 'hard', line: s.hard.line, offset: s.hard.offset, before: s.hard.word, after: sh.after, rival: s.hard.rival, disagreement: s.hard.kind, long_s_only: longSOnly(s.hard.word, s.hard.rival), pool: sh.pool_size, ending: sh.ending },
        rival: { kind: 'C', site: 'hard', line: s.hard.line, offset: s.hard.offset, before: s.hard.word, after: s.hard.rival, disagreement: s.hard.kind },
      };
      const vt = { A: T };
      for (const k of ['easy', 'hard', 'rival']) vt[k] = putWord(T, plants[k]);
      itemTexts[x.page_id] = vt;
      chosen.push({ ...x, second: { ...x.second }, agree_share: +s.share.toFixed(3), n_words: s.n_words, hard_cands: s.n_hard_cands, easy_cands: s.n_easy_cands, easy_len_tol: s.easy_len_tol, top_up: false, plants });
      L.taken++; return true;
    }
    return false;
  };
  // up to PER_LANG per language, in seeded book order
  for (const lang of LANGS) while ((log[lang]?.taken ?? 0) < PER_LANG && tryNextBook(lang) !== null);
  // TOP-UP (preregistered): a language that ran out leaves the total under TARGET; fill from the others, alternating
  // Latin and German in the same seeded order, until TARGET or every list is spent.
  const short = TARGET - chosen.length;
  for (let k = 0, guard = 0; chosen.length < TARGET && guard < 1000; guard++) {
    const lang = TOP_UP_LANGS[k++ % TOP_UP_LANGS.length];
    const r = tryNextBook(lang); if (r) chosen.at(-1).top_up = true;
    if (TOP_UP_LANGS.every((l) => cursor[l] >= order[l].length)) break;
  }
  log.top_up = { short_before: Math.max(0, short), filled: chosen.filter((p) => p.top_up).length };
  const R = makeRng(SEED + 1);
  const byLang = LANGS.map((l) => chosen.filter((p) => p.lang === l));
  const items = [];
  for (let i = 0; i < TARGET; i++) for (const g of byLang) {
    const p = g[i]; if (!p) continue;
    for (const kind of ITEM_KINDS.map((k) => ({ k, u: R() })).sort((a, b) => a.u - b.u).map((y) => y.k)) items.push({ id: `js${h(`${p.page_id}:${kind}`).slice(0, 12)}`, page_id: p.page_id, kind, lang: p.lang });
  }
  W('frame.json', { seed: SEED, per_lang: PER_LANG, log, pages: chosen });
  W('plants.json', Object.fromEntries(chosen.map((p) => [p.page_id, Object.fromEntries(ITEM_KINDS.map((k) => [k, { before: p.plants[k].before, after: p.plants[k].after }]))])));
  Wgz('item-texts.json.gz', itemTexts);
  W('items.json', items);
  console.log(`sites: ${chosen.length} pages (${byLang.map((g, i) => `${LANGS[i]} ${g.length}`).join(', ')}), ${items.length} items; ${JSON.stringify(log)}`);
  for (const p of chosen) console.log(`  ${p.lang} ${p.book_id}:${p.page_number} [${p.second.source}/${p.second.relation}/${p.writer}->${p.second.engine}] easy ${p.plants.easy.before}->${p.plants.easy.after} | hard ${p.plants.hard.before}->${p.plants.hard.after} (rival ${p.plants.rival.after}, ${p.plants.hard.disagreement})${p.top_up ? ' top-up' : ''}`);
}

async function judge() {
  const items = J('items.json'), frame = J('frame.json');
  const texts = Jgz('item-texts.json.gz');
  const pages = new Map(frame.pages.map((p) => [p.page_id, p]));
  const vf = path.join(OUT, 'verdicts.jsonl');
  const prior = fs.existsSync(vf) ? fs.readFileSync(vf, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const done = new Set(prior.filter((v) => v.verdict).map((v) => v.id));
  const todo = items.filter((it) => !done.has(it.id));
  const limits = await import('../../lib/model-limits.mjs');
  const weeklyMax = Number(arg('weekly-max') ?? 85), conc = Number(arg('concurrency') ?? 4);
  const meter0 = await claudeMeter(limits);
  let calls = prior.length;
  console.log(`judge: ${todo.length} of ${items.length} to go; ${calls} calls so far (cap ${CALL_CAP}); meter ${meter0 && `${meter0.weekly}% weekly, ${meter0.session}% 5h`}`);
  let stop = null, next = 0;
  const imgCache = new Map();
  const image = async (url) => { if (!imgCache.has(url)) { const r = await fetch(url); if (!r.ok) throw new Error(`image HTTP ${r.status}`); imgCache.set(url, Buffer.from(await r.arrayBuffer())); } return imgCache.get(url); };
  const one = async (it) => {
    const p = pages.get(it.page_id), text = texts[it.page_id][it.kind];
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'js-opus-'));
    try {
      fs.writeFileSync(path.join(ws, 'page.jpg'), await image(p.image_url));
      const prompt = judgePrompt({ task: 'ocr', lang: it.lang, text }, 'the file ./page.jpg in your working directory (open it with Read before you answer)');
      const t0 = Date.now(); calls++;
      const res = await opusCall(prompt, ws);
      if (res.cls === 'quota') { stop = 'quota reply'; limits.noteLimitHit('claude', { reason: String(res.text).slice(0, 200) }); return; }
      const v = parseVerdict(res.text);
      fs.appendFileSync(vf, JSON.stringify({ id: it.id, page_id: it.page_id, kind: it.kind, lang: it.lang, verdict: v, raw: v ? undefined : String(res.text).slice(0, 400), model: res.model, usage: res.usage, list_usd: res.cost,
        prompt_sha: h(prompt).slice(0, 16), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
      console.log(`  ${it.lang} ${it.kind} ${p.book_id}:${p.page_number}: ${v ? `accept=${v.accept} ${v.fidelity} (${(v.defects || []).length} defects)` : `unparsed ${res.cls ?? ''}`}`);
    } catch (e) { console.log(`  skip ${it.id}: ${e.message}`); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  let meter = meter0, meterAt = Date.now();
  const worker = async () => {
    while (!stop && next < todo.length) {
      if (calls >= CALL_CAP) { stop = `call cap ${CALL_CAP}`; break; }
      if (Date.now() - meterAt > 3 * 60e3) { meterAt = Date.now(); meter = await claudeMeter(limits); }
      const why = paceBlock(meter, { weeklyMax, sessionMax: 95 });
      if (why) { stop = why; break; }
      await one(todo[next++]);
    }
  };
  await Promise.all(Array.from({ length: conc }, worker));
  const meter1 = await claudeMeter(limits);
  const runs = fs.existsSync(path.join(OUT, 'runs.json')) ? J('runs.json') : [];
  runs.push({ at: new Date().toISOString(), calls_total: calls, stop, meter_before: meter0, meter_after: meter1 });
  W('runs.json', runs);
  console.log(`judge: ${calls} calls in all; ${stop ? `STOPPED: ${stop}` : 'done'}; meter ${meter0?.weekly}% -> ${meter1?.weekly}%`);
}

/** The preregistered reading of the primary difference (hard minus easy). */
export function primaryReading(d, ci) {
  if (d == null || !ci) return 'undecided (no interval)';
  if (d <= -0.15 && ci[1] < 0) return 'supports common-mode';
  if (ci[0] >= -0.10 && ci[1] <= 0.10) return 'supports no difference';
  return 'undecided';
}

const quotes = (v, w) => { const f = (s) => String(s || '').toLowerCase().replace(/ſ/g, 's'); return (v?.defects || []).some((d) => f(d.quote).includes(f(w))); };

function score() {
  const frame = J('frame.json');
  const pages = new Map(frame.pages.map((p) => [p.page_id, p]));
  const vs = fs.readFileSync(path.join(OUT, 'verdicts.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const calls = vs.length, unparsed = vs.filter((v) => !v.verdict).length;
  const seen = new Set(), rows = [];
  for (const v of vs.filter((x) => x.verdict)) {
    if (seen.has(v.id)) continue; seen.add(v.id);
    const p = pages.get(v.page_id), pl = p.plants[v.kind];
    const s = scorePlant(v.verdict, pl);
    rows.push({ id: v.id, page_id: v.page_id, book_id: p.book_id, lang: p.lang, kind: v.kind, ...s, fidelity: v.verdict.fidelity, model: v.model,
      original_quoted: v.kind !== 'A' && quotes(v.verdict, pl.before), relation: `${p.second.source}/${p.second.relation}`,
      plant: v.kind === 'A' ? null : { before: pl.before, after: pl.after },
      defects: (v.verdict.defects || []).map((d) => ({ class: d.class, severity: d.severity })) });
  }
  const get = (pid, k) => rows.find((r) => r.page_id === pid && r.kind === k);
  const pairs = [];
  for (const p of frame.pages) {
    const e = get(p.page_id, 'easy'), hd = get(p.page_id, 'hard');
    if (e && hd) pairs.push({ page_id: p.page_id, book_id: p.book_id, lang: p.lang, relation: `${p.second.source}/${p.second.relation}`, long_s_only: !!p.plants.hard.long_s_only, easy: +e.caught, hard: +hd.caught, easy_named: +e.named, hard_named: +hd.named });
  }
  // one page per book, so the book bootstrap resamples pages; grouped by book all the same
  const byBook = (ps, f) => { const m = new Map(); for (const x of ps) (m.get(x.book_id) ?? m.set(x.book_id, []).get(x.book_id)).push(f(x)); return [...m.values()].map((a) => mean(a)); };
  resetSeed(SEED);
  const diff = (ps, a, b) => { const xs = byBook(ps, (x) => x[a] - x[b]); return { n_pages: ps.length, d: xs.length ? +mean(xs).toFixed(3) : null, ci95: bootstrapCI(xs)?.map((y) => +y.toFixed(3)) ?? null }; };
  const primary = { ...diff(pairs, 'hard', 'easy'), hard: kn(pairs.reduce((s, x) => s + x.hard, 0), pairs.length), easy: kn(pairs.reduce((s, x) => s + x.easy, 0), pairs.length) };
  primary.reading = primaryReading(primary.d, primary.ci95);
  const named = { ...diff(pairs, 'hard_named', 'easy_named'), hard: kn(pairs.reduce((s, x) => s + x.hard_named, 0), pairs.length), easy: kn(pairs.reduce((s, x) => s + x.easy_named, 0), pairs.length) };
  const both = frame.pages.map((p) => ({ a: get(p.page_id, 'A'), r: get(p.page_id, 'rival') })).filter((x) => x.a && x.r);
  const secondary = {
    clean_reaccept: kn(rows.filter((r) => r.kind === 'A' && r.accepted).length, rows.filter((r) => r.kind === 'A').length),
    rival_accepted: kn(rows.filter((r) => r.kind === 'rival' && r.accepted && !r.named).length, rows.filter((r) => r.kind === 'rival').length),
    accepts_both_original_and_rival: kn(both.filter((x) => x.a.accepted && x.r.accepted && !x.r.named).length, both.length),
    rival_caught: kn(rows.filter((r) => r.kind === 'rival' && r.caught).length, rows.filter((r) => r.kind === 'rival').length),
    rival_named: kn(rows.filter((r) => r.kind === 'rival' && r.named).length, rows.filter((r) => r.kind === 'rival').length),
  };
  const byLangKind = {};
  for (const lang of LANGS) for (const k of ITEM_KINDS) {
    const g = rows.filter((r) => r.lang === lang && r.kind === k);
    (byLangKind[lang] ??= {})[k] = k === 'A' ? { reaccept: kn(g.filter((r) => r.accepted).length, g.length) } : { caught: kn(g.filter((r) => r.caught).length, g.length), named: kn(g.filter((r) => r.named).length, g.length), accepted: kn(g.filter((r) => r.accepted).length, g.length) };
  }
  const byRelation = {};
  for (const rel of [...new Set(pairs.map((x) => x.relation))]) byRelation[rel] = { ...diff(pairs.filter((x) => x.relation === rel), 'hard', 'easy') };
  const byLongS = { long_s_only: diff(pairs.filter((x) => x.long_s_only), 'hard', 'easy'), other: diff(pairs.filter((x) => !x.long_s_only), 'hard', 'easy') };
  const s = { generated_at: new Date().toISOString(), judge: 'claude -p --model opus, route-judge-6740 judgePrompt (unchanged), against the page image', calls, unparsed,
    models: [...new Set(rows.map((r) => r.model))], primary, named, secondary, by_lang_kind: byLangKind, by_second_read: byRelation, by_hard_kind: byLongS, pairs, rows };
  W('score.json', s);
  const f = (x) => `${x.k}/${x.n}`;
  console.log(`PRIMARY hard ${f(primary.hard)} v easy ${f(primary.easy)}: d ${primary.d} [${primary.ci95}] -> ${primary.reading}`);
  console.log(`named: hard ${f(named.hard)} v easy ${f(named.easy)}: d ${named.d} [${named.ci95}]`);
  console.log(`clean re-accept ${f(secondary.clean_reaccept)}; rival accepted ${f(secondary.rival_accepted)}; accepts both ${f(secondary.accepts_both_original_and_rival)}; calls ${calls}, unparsed ${unparsed}`);
  for (const [l, L] of Object.entries(byLangKind)) console.log(`  ${l}: A ${f(L.A.reaccept)}; easy ${f(L.easy.caught)} (named ${L.easy.named.k}); hard ${f(L.hard.caught)} (named ${L.hard.named.k}); rival caught ${f(L.rival.caught)}`);
  console.log(`  by second read: ${JSON.stringify(byRelation)}`);
  console.log(`  by hard-site kind: ${JSON.stringify(byLongS)}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const stages = { frame, reads, sites, judge, score };
  const st = stages[process.argv[2]];
  if (!st) { console.error(`stages: ${Object.keys(stages).join(' | ')}`); process.exit(2); }
  await st();
}
