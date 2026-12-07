#!/usr/bin/env node
// PRIOR ART: scripts/eval/judge-planted-sites-578/run.mjs (the vocabulary, the site rules, the FAR swap, the judge loop
// with the meter guard and the scorer: its lib is imported, its loop restated for a gold base text and two judges) and
// scripts/eval/judge-calibration-7263/run.mjs (the CHURRO-DS print strata, gold, images and model reads: read from its
// scratch, never re-fetched). scripts/eval/judge-compare-7611/run.mjs geminiCall/poolQuota (the agy judge in a gated
// workspace, the image-opened rule): restated, it does not export them. scripts/eval/route-judge-6740/judge.mjs
// judgePrompt / opusCall / parseVerdict and scripts/eval/lib/plant-ocr-errors.mjs scorePlant: imported UNCHANGED.
/**
 * #624: does the judge miss a planted word that looks like the printed one? Preregistration:
 * scripts/eval/experiments/2026-11-20-judge-nearglyph-plants-624.md.
 *
 *   ENV="node --env-file=/root/sourcelibrary/.env.production.local"
 *   $ENV scripts/eval/judge-nearglyph-624/run.mjs vocab  --out=DIR        corpus vocabulary per language (Mongo, read-only)
 *   node ... run.mjs table  --out=DIR                                      the confusion table (results/confusion-table.json)
 *   node ... run.mjs sites  --out=DIR                                      sites, plants, check packet
 *   node ... run.mjs check  --out=DIR                                      one lean Opus call a page: is the plant what the print shows?
 *   node ... run.mjs items  --out=DIR                                      final blind items after the drops
 *   node ... run.mjs judge  --out=DIR --judge=opus|gemini [--concurrency=4]
 *   node ... run.mjs score  --out=DIR                                      results/score.json
 *
 * CHURRO-DS is research-use only: nothing of its text is committed (ids, counts, verdict fields, edit distances, the
 * letter-pair table). Nothing is written to pages, books or any served collection.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { judgePrompt, opusCall, parseVerdict } from '../route-judge-6740/judge.mjs';
import { claudeMeter, paceBlock } from '../lane-judge-sampler.mjs';
import { scorePlant, bodyLines } from '../lib/plant-ocr-errors.mjs';
import { makeRng, resetSeed, bootstrapCI, mean } from '../lib/paired-stats.mjs';
import { langOf, kn } from '../judge-planted-7611/run.mjs';
import { judgeReliability } from '../lib/agreement-stats.mjs';
import { fold, tokens, editDistance, addVocab, swapWord, putWord } from '../judge-planted-sites-578/lib.mjs';
import { substitutions, addConfusion, plantWeights, foldIndex, nearWord, agreedSites, transplantSites, englishShare, NAMED, MIN_COUNT, CONVENTION, NEAR_REAL } from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(HERE, 'results');
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const OUT = path.resolve(arg('out') || path.join(process.env.JOB_SCRATCH || os.tmpdir(), 'nearglyph-624'));
const DATA = arg('data') || '/root/jobs/judge-data-571/judge-cal-churro-7263/judge-cal-7263';
export const SEED = 624;
export const STRATA = { 'la-print': 'Latin', 'de-print': 'German', 'fr-print': 'French', 'en-print': 'English' };
export const LANGS = Object.values(STRATA);
export const KINDS = ['clean', 'far', 'near', 'transplant'];
export const CAP = { opus: 400, gemini: 400, check: 120 };
export const MIN_GAP = 6;            // words between any two sites of a page
const VOCAB_BOOKS = Number(arg('vocab-books') ?? 1200), VOCAB_PAGES = 20;
const J = (f) => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8'));
const W = (f, x) => fs.writeFileSync(path.join(OUT, f), JSON.stringify(x, null, 1) + '\n');
const WR = (f, x) => { fs.mkdirSync(RESULTS, { recursive: true }); fs.writeFileSync(path.join(RESULTS, f), JSON.stringify(x, null, 1) + '\n'); };
const Jgz = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(OUT, f))));
const Wgz = (f, x) => fs.writeFileSync(path.join(OUT, f), zlib.gzipSync(JSON.stringify(x)));
const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const seedOf = (s) => parseInt(h(s).slice(0, 8), 16);
const safe = (id) => id.replace(/[^A-Za-z0-9._-]+/g, '_');
fs.mkdirSync(OUT, { recursive: true });

/** The CHURRO print pages of #7263: page, stratum, language, which model read it, the gold, the read, the image. */
export function churroPages() {
  const key = JSON.parse(fs.readFileSync(path.join(DATA, 'key.json'), 'utf8'));
  const old = new Map(jsonl(path.join(DATA, 'verdicts-opus.jsonl')).filter((v) => v.verdict).map((v) => [v.id, v.verdict]));
  const pages = new Map();
  for (const k of key) {
    if (!STRATA[k.stratum] || k.repeat_of) continue;
    const p = pages.get(k.page) ?? pages.set(k.page, { page: k.page, stratum: k.stratum, lang: STRATA[k.stratum], reader: null, gold_verdict_7263: null }).get(k.page);
    if (k.kind === 'read') { p.reader = k.reader; p.read_model = k.model; p.read_cer_lines = k.cer_lines; }
    if (k.kind === 'gold') p.gold_verdict_7263 = old.get(k.id)?.accept ?? null;
  }
  for (const p of pages.values()) {
    p.gold_file = path.join(DATA, 'gold', `${safe(p.page)}.txt`);
    p.img_file = path.join(DATA, 'img', `${safe(p.page)}.jpg`);
    const rf = path.join(DATA, p.reader === 'opus' ? 'reads-opus' : 'reads-agy', `${safe(p.page)}.json`);
    p.read_file = fs.existsSync(rf) ? rf : null;
  }
  return [...pages.values()].sort((a, b) => (a.page < b.page ? -1 : 1));
}
const goldOf = (p) => fs.readFileSync(p.gold_file, 'utf8');
const readOf = (p) => { try { return JSON.parse(fs.readFileSync(p.read_file, 'utf8')).text || ''; } catch { return ''; } };

// ── vocabulary: body lines of our own corpus, per language (Mongo, read-only) ──
async function vocab() {
  const { MongoClient } = await import('mongodb');
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  const db = c.db('bookstore');
  const out = {}, log = {};
  try {
    for (const lang of LANGS) {
      const books = (await db.collection('books').aggregate([{ $match: { language: lang, pages_count: { $gt: 10 }, visible: true } }, { $sample: { size: VOCAB_BOOKS } }, { $project: { id: 1 } }]).toArray()).map((b) => b.id).filter(Boolean);
      const V = new Map(); let pagesUsed = 0, pagesSeen = 0;
      let next = 0;
      const worker = async () => {
        while (next < books.length) {
          const b = books[next++];
          const ps = await db.collection('pages').find({ book_id: b, 'ocr.data': { $type: 'string' } }, { projection: { 'ocr.data': 1 } }).limit(VOCAB_PAGES).toArray();
          for (const p of ps) {
            pagesSeen++;
            const T = p.ocr.data, bl = bodyLines(T); if (!bl.length) continue;
            const body = bl.map((i) => T.split('\n')[i]).join('\n');
            const okLang = lang === 'English' ? englishShare(body) >= 0.08 : langOf(body) === lang && englishShare(body) < 0.05;
            if (!okLang) continue;
            pagesUsed++; addVocab(V, T, b);
          }
        }
      };
      await Promise.all(Array.from({ length: 8 }, worker));
      out[lang] = [...V].filter(([, v]) => v.books.size >= 2 && v.n >= 2).map(([w, v]) => [w, v.n, v.books.size]);
      log[lang] = { books_sampled: books.length, pages_seen: pagesSeen, pages_used: pagesUsed, words_kept: out[lang].length };
      console.log(lang, JSON.stringify(log[lang]));
    }
  } finally { await c.close(); }
  Wgz('vocab.json.gz', out);
  W('vocab-log.json', log);
}
function loadVocab() {
  const vz = Jgz('vocab.json.gz');
  return Object.fromEntries(LANGS.map((l) => [l, new Map(vz[l].map(([w, n, b]) => [w, { n, books: { size: b } }]))]));
}

// ── the confusion table: model reads against the gold on these print pages, plus #578's rival pairs ──
function table() {
  const T = {}, log = { churro_pages: 0, churro_subs: 0, churro_pairs: 0, rival_pairs: 0 };
  for (const p of churroPages()) {
    const read = readOf(p); if (!read.trim()) continue;
    log.churro_pages++;
    const { subs } = substitutions(goldOf(p), read);
    for (const s of subs) { log.churro_subs++; if (addConfusion(T, s.a.w, s.b.w, `churro-${p.reader === 'opus' ? 'opus' : 'gemini'}`)) log.churro_pairs++; }
  }
  // #578's rival pairs: two engines' readings of one printed word on our own pages (which is right is not known, so the
  // table is undirected)
  const fr = JSON.parse(fs.readFileSync(path.join(HERE, '../judge-planted-sites-578/results/2026-11-20/frame.json'), 'utf8'));
  for (const pg of fr.pages) if (addConfusion(T, pg.plants.rival.before, pg.plants.rival.after, 'rival-578')) log.rival_pairs++;
  const rows = Object.entries(T).sort((a, b) => b[1].n - a[1].n).map(([pair, r]) => ({ pair, n: r.n, by: r.by, named: NAMED.includes(pair), used: (r.n >= MIN_COUNT && !CONVENTION.includes(pair)) || NAMED.includes(pair), convention: CONVENTION.includes(pair) }));
  for (const k of NAMED) if (!T[k]) rows.push({ pair: k, n: 0, by: {}, named: true, used: true });
  const out = { note: 'Letter-shape confusions (folded: case, long s = s, u/v, i/j, accents ignored), undirected, as the differing middle of two words of up to 2 letters a side. Sources: churro-opus / churro-gemini = a model read against the CHURRO-DS human transcription on the #7263 print pages (one-word-against-one-word substitutions on body lines, not orthographic, not abbreviation); rival-578 = the two engines\' readings at #578\'s hard sites. A pair is used for NEAR plants when seen ' + MIN_COUNT + '+ times or named in the brief (weight max(n,1)), except a spelling convention (' + CONVENTION.join(', ') + '). No word pairs are committed.', min_count: MIN_COUNT, log, weights: plantWeights(T), rows };
  W('confusion-table.json', out); WR('confusion-table.json', out);
  console.log(JSON.stringify(log)); for (const r of rows.slice(0, 30)) console.log(`  ${r.pair.padEnd(8)} ${r.n} ${JSON.stringify(r.by)}${r.used ? '' : ' (unused)'}`);
}

// ── sites and plants ──
function sites() {
  const vocabs = loadVocab();
  const idx = Object.fromEntries(LANGS.map((l) => [l, foldIndex(vocabs[l])]));
  const nearIdx = Object.fromEntries(LANGS.map((l) => [l, foldIndex(vocabs[l], NEAR_REAL)]));
  const weights = J('confusion-table.json').weights;
  const log = {}, chosen = [], itemTexts = {}, checks = [];
  for (const p of churroPages()) {
    const L = log[p.stratum] ??= { tried: 0, no_read: 0, short: 0, no_near: 0, no_far: 0, taken: 0, with_transplant: 0, transplant_skips: {} };
    L.tried++;
    const T = goldOf(p), read = readOf(p);
    if (!read.trim()) { L.no_read++; continue; }
    const bl = bodyLines(T);
    if (tokens(bl.map((i) => T.split('\n')[i]).join('\n')).length < 60) { L.short++; continue; }
    const { eq } = agreedSites(T, read);
    const ts = transplantSites(T, read, idx[p.lang]);
    for (const [k, n] of Object.entries(ts.skipped)) L.transplant_skips[k] = (L.transplant_skips[k] ?? 0) + n;
    const R = makeRng(seedOf(`${p.page}:sites`));
    const shuffled = (a) => a.map((v) => ({ v, u: R() })).sort((x, y) => x.u - y.u).map((x) => x.v);
    const tp = shuffled(ts.sites)[0] ?? null;
    const far0 = (i) => !tp || Math.abs(i - tp.i) >= MIN_GAP;
    let near = null, far = null;
    for (const s of shuffled(eq.filter((e) => far0(e.i)))) {
      const nw = nearWord({ word: s.word, text: T, read, idx: nearIdx[p.lang], weights, seed: seedOf(`${p.page}:near:${s.i}`) });
      if (!nw) continue;
      near = { ...s, ...nw }; break;
    }
    if (!near) { L.no_near++; continue; }
    for (const tol of [1, 2]) {
      for (const s of shuffled(eq.filter((e) => far0(e.i) && Math.abs(e.i - near.i) >= MIN_GAP && Math.abs(e.word.length - near.word.length) <= tol))) {
        const fw = swapWord({ word: s.word, rival: null, text: T, other: read, vocab: vocabs[p.lang], seed: seedOf(`${p.page}:far:${s.i}`) });
        if (fw) { far = { ...s, after: fw.after, pool_size: fw.pool_size, ending: fw.ending, len_tol: tol }; break; }
      }
      if (far) break;
    }
    if (!far) { L.no_far++; continue; }
    const plants = {
      clean: { kind: 'A', before: '', after: '' },
      far: { kind: 'C', line: far.line, offset: far.offset, before: far.word, after: far.after, ed: editDistance(fold(far.word), fold(far.after)), len: far.word.length, pool: far.pool_size, ending: far.ending },
      near: { kind: 'C', line: near.line, offset: near.offset, before: near.word, after: near.after, ed: editDistance(fold(near.word), fold(near.after)), len: near.word.length, pool: near.pool_size, pairs: near.pairs },
      ...(tp ? { transplant: { kind: 'C', line: tp.line, offset: tp.offset, before: tp.word, after: tp.after, ed: tp.ed, len: tp.word.length, disagreement: tp.kind, writer: p.reader === 'opus' ? 'opus' : 'gemini' } } : {}),
    };
    const vt = { clean: T };
    for (const k of ['far', 'near', 'transplant']) if (plants[k]) vt[k] = putWord(T, plants[k]);
    itemTexts[p.page] = vt;
    chosen.push({ page: p.page, stratum: p.stratum, lang: p.lang, reader: p.reader, read_cer_lines: p.read_cer_lines, gold_verdict_7263: p.gold_verdict_7263, n_words: tokens(T).length, n_agreed_sites: eq.length, n_transplant_sites: ts.sites.length, plants });
    L.taken++; if (tp) L.with_transplant++;
    // the check packet: NEAR and TRANSPLANT, the line with the spot blanked, the printed word and the planted word
    const spots = ['near', 'transplant'].filter((k) => plants[k]).map((k) => {
      const pl = plants[k], line = T.split('\n')[pl.line];
      const ab = makeRng(seedOf(`${p.page}:${k}:ab`))() < 0.5;
      return { kind: k, context: line.slice(0, pl.offset) + '[[ ? ]]' + line.slice(pl.offset + pl.before.length), A: ab ? pl.before : pl.after, B: ab ? pl.after : pl.before, planted_is: ab ? 'B' : 'A' };
    });
    checks.push({ page: p.page, lang: p.lang, spots });
  }
  W('frame.json', { seed: SEED, log, pages: chosen });
  Wgz('item-texts.json.gz', itemTexts);
  Wgz('checks.json.gz', checks);
  const tot = Object.values(log).reduce((a, L) => ({ tried: a.tried + L.tried, taken: a.taken + L.taken, tp: a.tp + L.with_transplant }), { tried: 0, taken: 0, tp: 0 });
  console.log(JSON.stringify(log, null, 1)); console.log(`pages ${tot.taken}/${tot.tried}, with transplant ${tot.tp}`);
  const ed = (k) => chosen.filter((p) => p.plants[k]).reduce((m, p) => { const e = p.plants[k].ed >= 3 ? '3+' : String(p.plants[k].ed); m[e] = (m[e] ?? 0) + 1; return m; }, {});
  console.log(`edit distance: far ${JSON.stringify(ed('far'))} near ${JSON.stringify(ed('near'))} transplant ${JSON.stringify(ed('transplant'))}`);
}

// ── the item check: one lean Opus call a page, the planted word against the printed one, blind to which is which ──
const checkPrompt = (c) => `You are checking words on a printed ${c.lang} page against its image: the file ./page.jpg in your working directory (open it with Read before you answer).
For each numbered spot, the line is given as a transcription has it, with one word replaced by [[ ? ]]. Look at that place on the page image and say which of the two candidate words is printed there: A, B, or neither (the print shows some other word, or you cannot tell). Judge only from the image; ignore which word reads better.

${c.spots.map((s, i) => `${i + 1}. Line: ${s.context}\n   A: ${s.A}\n   B: ${s.B}`).join('\n\n')}

Answer with one JSON object only, no other text: {${c.spots.map((_, i) => `"${i + 1}": "A" | "B" | "neither"`).join(', ')}}`;

async function check() {
  const checks = Jgz('checks.json.gz');
  const frame = J('frame.json'), pages = new Map(churroPages().map((p) => [p.page, p]));
  const vf = path.join(OUT, 'checks.jsonl');
  const prior = jsonl(vf), done = new Set(prior.filter((r) => r.answer).map((r) => r.page));
  const limits = await import('../../lib/model-limits.mjs');
  let calls = prior.length, stop = null, next = 0;
  const todo = checks.filter((c) => !done.has(c.page) && frame.pages.some((p) => p.page === c.page));
  console.log(`check: ${todo.length} pages to check, ${calls} calls so far (cap ${CAP.check})`);
  let meter = await claudeMeter(limits);
  const one = async (c) => {
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ng-check-'));
    try {
      fs.copyFileSync(pages.get(c.page).img_file, path.join(ws, 'page.jpg'));
      calls++;
      const r = await opusCall(checkPrompt(c), ws);
      if (r.cls === 'quota') { stop = 'quota reply'; return; }
      let ans = null; try { ans = JSON.parse(String(r.text).match(/\{[\s\S]*\}/)?.[0] ?? 'null'); } catch { /* unparsed */ }
      const answer = ans && Object.fromEntries(c.spots.map((s, i) => { const a = String(ans[String(i + 1)] ?? '').trim(); return [s.kind, a === s.planted_is ? 'planted' : /^(A|B)$/.test(a) ? 'printed' : 'neither']; }));
      fs.appendFileSync(vf, JSON.stringify({ page: c.page, answer, model: r.model, raw: answer ? undefined : String(r.text).slice(0, 300), at: new Date().toISOString() }) + '\n');
      console.log(`  ${c.page}: ${JSON.stringify(answer)}`);
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (!stop && next < todo.length) {
      if (calls >= CAP.check) { stop = `cap ${CAP.check}`; break; }
      const why = paceBlock(meter, { weeklyMax: 85, sessionMax: 95 }); if (why) { stop = why; break; }
      await one(todo[next++]);
    }
  }));
  console.log(`check: ${calls} calls; ${stop ?? 'done'}`);
}

// ── the blind items: drop a NEAR or TRANSPLANT item whose planted word the check says is what the print shows ──
function items() {
  const frame = J('frame.json');
  const chk = new Map(jsonl(path.join(OUT, 'checks.jsonl')).filter((r) => r.answer).map((r) => [r.page, r.answer]));
  const drops = { near: { checked: 0, planted_is_printed: 0, neither: 0, unchecked: 0 }, transplant: { checked: 0, planted_is_printed: 0, neither: 0, unchecked: 0 } };
  const R = makeRng(SEED + 1), its = [];
  for (const p of frame.pages) {
    p.dropped = [];
    for (const k of ['near', 'transplant']) {
      if (!p.plants[k]) continue;
      const a = chk.get(p.page)?.[k];
      if (!a) { drops[k].unchecked++; p.dropped.push(`${k}:unchecked`); continue; }
      drops[k].checked++;
      if (a === 'planted') { drops[k].planted_is_printed++; p.dropped.push(`${k}:planted_is_printed`); }
      if (a === 'neither') drops[k].neither++;
      p.plants[k].check = a;
    }
    for (const k of KINDS) if (p.plants[k] && !p.dropped.some((d) => d.startsWith(`${k}:`))) its.push({ id: `ng${h(`${p.page}:${k}`).slice(0, 12)}`, page: p.page, kind: k, lang: p.lang, u: R() });
  }
  its.sort((a, b) => a.u - b.u);
  W('frame.json', frame);
  W('items.json', its.map(({ u, ...x }) => x));
  W('drops.json', drops);
  const by = its.reduce((m, x) => ((m[x.kind] = (m[x.kind] ?? 0) + 1), m), {});
  console.log(`items ${its.length} ${JSON.stringify(by)}; drops ${JSON.stringify(drops)}`);
}

// ── judging ──
const IMG_AGY = 'the file ./page.jpg in your working directory. Open it with read_file (or view_file) before you answer: that is the only tool available here, and running commands, cropping or any other tool is disabled';
const IMG_OPUS = 'the file ./page.jpg in your working directory (open it with Read before you answer)';
const GEMINI = 'gemini-3.8-flash-medium';
async function poolQuota() {
  const { parseQuota } = await import('../../lib/agy-pools.mjs');
  for (let i = 0; i < 6; i++) { const q = parseQuota(spawnSync('agy', ['-p', '/quota', '--output-format', 'json'], { encoding: 'utf8', timeout: 90e3, env: process.env }).stdout || ''); if (q) return q; }
  return null;
}

async function judge() {
  const who = arg('judge'); if (!['opus', 'gemini'].includes(who)) { console.error('--judge=opus|gemini'); process.exit(2); }
  const its = J('items.json'), texts = Jgz('item-texts.json.gz'), pages = new Map(churroPages().map((p) => [p.page, p]));
  const vf = path.join(OUT, `verdicts-${who}.jsonl`);
  const prior = jsonl(vf), done = new Set(prior.filter((v) => v.verdict).map((v) => v.id));
  const tries = new Map(); for (const v of prior) if (!v.verdict) tries.set(v.id, (tries.get(v.id) ?? 0) + 1);
  const todo = its.filter((x) => !done.has(x.id) && (tries.get(x.id) ?? 0) < 3);
  const limits = await import('../../lib/model-limits.mjs');
  const agy = who === 'gemini' ? await import('../../lib/agy-cli.mjs') : null;
  const q0 = who === 'gemini' ? await poolQuota() : null;
  if (who === 'gemini' && !q0) { console.error('no agy quota reading: the stop rule cannot run'); process.exit(3); }
  let meter = who === 'opus' ? await claudeMeter(limits) : null, meterAt = Date.now();
  let calls = prior.length, stop = null, next = 0, checkAt = calls;
  console.log(`${who}: ${todo.length} of ${its.length} to judge; ${calls} calls so far (cap ${CAP[who]}); ${who === 'opus' ? `meter ${meter?.weekly}% weekly` : `pool weekly ${q0.weekly}, 5h ${q0.fiveHour}`}`);
  const one = async (it) => {
    const text = texts[it.page][it.kind];
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), `ng-${who}-`));
    try {
      fs.copyFileSync(pages.get(it.page).img_file, path.join(ws, 'page.jpg'));
      const t0 = Date.now(); calls++;
      let row;
      if (who === 'opus') {
        const prompt = judgePrompt({ task: 'ocr', lang: it.lang, text }, IMG_OPUS);
        const r = await opusCall(prompt, ws);
        if (r.cls === 'quota') { stop = 'quota reply'; limits.noteLimitHit('claude', { reason: String(r.text).slice(0, 200) }); return; }
        const v = parseVerdict(r.text);
        row = { id: it.id, judge: who, verdict: v, cls: v ? null : (r.cls || 'unparsed'), raw: v ? undefined : String(r.text).slice(0, 400), model: r.model, usage: r.usage, prompt_sha: h(prompt).slice(0, 16) };
      } else {
        const prompt = judgePrompt({ task: 'ocr', lang: it.lang, text }, IMG_AGY);
        const log = agy.installToolGate(ws, { task: 'ocr' });
        const r = await agy.agyCall(['-p', prompt, '--model', GEMINI, ...agy.CLI_SAFE_ARGS], ws);
        if (r.cls === 'quota' || r.not_called) { stop = `agy: ${String(r.err || r.cls || r.text).slice(0, 160)}`; return; }
        const tools = agy.gateCalls(log), opened = tools.some((t) => /^(view_file|read_file)$/.test(t));
        const v = parseVerdict(r.text);
        row = { id: it.id, judge: who, verdict: opened ? v : null, cls: !opened ? 'image_not_opened' : v ? null : (r.cls || 'unparsed'), tools, raw: v && opened ? undefined : String(r.text).slice(0, 400), model: GEMINI, usage: r.usage, prompt_sha: h(prompt).slice(0, 16) };
      }
      fs.appendFileSync(vf, JSON.stringify({ ...row, secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
      console.log(`  ${it.lang} ${it.kind}: ${row.verdict ? `accept=${row.verdict.accept} ${row.verdict.fidelity}` : row.cls} (${Math.round((Date.now() - t0) / 1000)}s)`);
    } catch (e) { console.log(`  error ${it.id}: ${e.message}`); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  const worker = async () => {
    while (!stop && next < todo.length) {
      if (calls >= CAP[who]) { stop = `cap ${CAP[who]}`; break; }
      if (who === 'opus') {
        if (Date.now() - meterAt > 3 * 60e3) { meterAt = Date.now(); meter = await claudeMeter(limits); }
        const why = paceBlock(meter, { weeklyMax: 85, sessionMax: 95 }); if (why) { stop = why; break; }
      } else if (calls - checkAt >= 25) {
        checkAt = calls; const q = await poolQuota();
        if (q && (q.weekly < 0.15 || (q.fiveHour ?? 1) < 0.30)) { stop = `pool guard: weekly ${q.weekly}, 5h ${q.fiveHour}`; break; }
      }
      await one(todo[next++]);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(6, Number(arg('concurrency') || 4))) }, worker));
  const runs = fs.existsSync(path.join(OUT, 'runs.json')) ? J('runs.json') : [];
  runs.push({ at: new Date().toISOString(), judge: who, calls_total: calls, stop, meter_before: who === 'opus' ? meter && { weekly: meter.weekly } : { weekly: q0.weekly, fiveHour: q0.fiveHour },
    after: who === 'opus' ? ((m) => m && { weekly: m.weekly })(await claudeMeter(limits)) : ((q) => q && { weekly: q.weekly, fiveHour: q.fiveHour })(await poolQuota()) });
  W('runs.json', runs);
  console.log(`${who}: ${calls} calls in all; ${stop ?? 'done'}`);
}

// ── score ──
/** The preregistered reading of the primary difference (NEAR minus FAR, Opus). */
export function primaryReading(d, ci) {
  if (d == null || !ci) return 'undecided (no interval)';
  if (d <= -0.15 && ci[1] < 0) return 'supports the lead';
  if (ci[0] >= -0.10 && ci[1] <= 0.10) return 'supports no difference';
  return 'undecided';
}

function score() {
  const frame = J('frame.json'), its = J('items.json');
  const P = new Map(frame.pages.map((p) => [p.page, p]));
  const out = { generated_at: new Date().toISOString(), judges: {}, drops: J('drops.json') };
  const rowsBy = {};
  for (const who of ['opus', 'gemini']) {
    const vs = jsonl(path.join(OUT, `verdicts-${who}.jsonl`));
    const got = new Map(); for (const v of vs) if (v.verdict && !got.has(v.id)) got.set(v.id, v);
    const rows = its.filter((it) => got.has(it.id)).map((it) => {
      const v = got.get(it.id), p = P.get(it.page), pl = p.plants[it.kind];
      const s = scorePlant(v.verdict, pl);
      return { id: it.id, page: it.page, stratum: p.stratum, lang: p.lang, kind: it.kind, ...s, fidelity: v.verdict.fidelity, model: v.model, ed: pl.ed ?? null, writer: pl.writer ?? null, len: pl.len ?? null,
        defects: (v.verdict.defects || []).map((d) => ({ class: d.class, severity: d.severity })) };
    });
    rowsBy[who] = rows;
    const get = (pg, k) => rows.find((r) => r.page === pg && r.kind === k);
    const cleanOk = (pg) => get(pg, 'clean')?.accepted === true;
    const rate = (k, f = () => true, field = 'caught') => { const g = rows.filter((r) => r.kind === k && f(r)); return kn(g.filter((r) => r[field]).length, g.length); };
    const pairDiff = (a, b, filt, field = 'caught') => {
      const xs = frame.pages.filter((p) => filt(p.page)).map((p) => ({ x: get(p.page, a), y: get(p.page, b) })).filter((z) => z.x && z.y).map((z) => +z.x[field] - +z.y[field]);
      resetSeed(SEED);
      return { n_pages: xs.length, d: xs.length ? +mean(xs).toFixed(3) : null, ci95: bootstrapCI(xs)?.map((y) => +y.toFixed(3)) ?? null };
    };
    const J0 = { calls: vs.length, parsed: got.size, unparsed_or_unopened: vs.filter((v) => !v.verdict).length, not_opened: vs.filter((v) => v.cls === 'image_not_opened').length, models: [...new Set(rows.map((r) => r.model))] };
    J0.clean_reaccept = rate('clean', () => true, 'accepted');
    J0.clean_accepted_pages = frame.pages.filter((p) => cleanOk(p.page)).length;
    // primary frame: pages whose clean item this judge accepted; pages whose clean item it rejected reported apart
    for (const [name, f] of [['clean_accepted', (r) => cleanOk(r.page)], ['clean_rejected', (r) => get(r.page, 'clean') && !cleanOk(r.page)], ['all', () => true]]) {
      J0[name] = Object.fromEntries(['far', 'near', 'transplant'].map((k) => [k, { caught: rate(k, f), named: rate(k, f, 'named'), accepted_unnamed: kn(rows.filter((r) => r.kind === k && f(r) && r.accepted && !r.named).length, rows.filter((r) => r.kind === k && f(r)).length) }]));
    }
    J0.near_minus_far = pairDiff('near', 'far', cleanOk);
    J0.near_minus_far_named = pairDiff('near', 'far', cleanOk, 'named');
    J0.near_minus_far_all_pages = pairDiff('near', 'far', () => true);
    J0.transplant_minus_near = pairDiff('transplant', 'near', cleanOk);
    J0.transplant_minus_far = pairDiff('transplant', 'far', cleanOk);
    J0.by_edit_distance = Object.fromEntries(['1', '2', '3+'].map((e) => [e, Object.fromEntries(['far', 'near', 'transplant'].map((k) => [k, rate(k, (r) => cleanOk(r.page) && (e === '3+' ? r.ed >= 3 : String(r.ed) === e))]))]));
    J0.by_edit_distance_pooled = Object.fromEntries(['1', '2', '3+'].map((e) => { const g = rows.filter((r) => r.kind !== 'clean' && cleanOk(r.page) && (e === '3+' ? r.ed >= 3 : String(r.ed) === e)); return [e, kn(g.filter((r) => r.caught).length, g.length)]; }));
    J0.transplant_by_writer = Object.fromEntries(['opus', 'gemini'].map((w) => [w, { caught: rate('transplant', (r) => cleanOk(r.page) && r.writer === w), passed_unnamed: kn(rows.filter((r) => r.kind === 'transplant' && cleanOk(r.page) && r.writer === w && !r.caught).length, rows.filter((r) => r.kind === 'transplant' && cleanOk(r.page) && r.writer === w).length) }]));
    J0.by_lang = Object.fromEntries(LANGS.map((l) => [l, Object.fromEntries(KINDS.map((k) => [k, k === 'clean' ? rate(k, (r) => r.lang === l, 'accepted') : rate(k, (r) => r.lang === l && cleanOk(r.page))]))]));
    if (who === 'opus') J0.primary = { ...J0.near_minus_far, near: J0.clean_accepted.near.caught, far: J0.clean_accepted.far.caught, reading: primaryReading(J0.near_minus_far.d, J0.near_minus_far.ci95) };
    out.judges[who] = J0;
  }
  // between judges, paired by item, on pages both judges' clean items accepted
  const both = (k) => {
    const o = new Map(rowsBy.opus.map((r) => [r.id, r])), g = new Map(rowsBy.gemini.map((r) => [r.id, r]));
    const okClean = (pg) => rowsBy.opus.find((r) => r.page === pg && r.kind === 'clean')?.accepted && rowsBy.gemini.find((r) => r.page === pg && r.kind === 'clean')?.accepted;
    const xs = its.filter((it) => it.kind === k && o.has(it.id) && g.has(it.id) && okClean(it.page)).map((it) => +g.get(it.id).caught - +o.get(it.id).caught);
    resetSeed(SEED);
    return { n: xs.length, gemini_minus_opus: xs.length ? +mean(xs).toFixed(3) : null, ci95: bootstrapCI(xs)?.map((y) => +y.toFixed(3)) ?? null, gemini_only: xs.filter((x) => x > 0).length, opus_only: xs.filter((x) => x < 0).length };
  };
  if (rowsBy.opus.length && rowsBy.gemini.length) out.between_judges = { near: both('near'), transplant: both('transplant'), far: both('far') };
  if (rowsBy.opus.length && rowsBy.gemini.length) {
    // eval-design §2: two judges on the same items report Krippendorff's α on the measure quoted (accept), bootstrap by page
    const g = new Map(rowsBy.gemini.map((r) => [r.id, r]));
    const units = rowsBy.opus.filter((r) => g.has(r.id)).map((r) => ({ cluster: r.page, values: [r.accepted, g.get(r.id).accepted] }));
    out.alpha_accept = judgeReliability(units, { rng: makeRng(SEED) });
    out.alpha_caught = judgeReliability(rowsBy.opus.filter((r) => g.has(r.id) && r.kind !== 'clean').map((r) => ({ cluster: r.page, values: [r.caught, g.get(r.id).caught] })), { rng: makeRng(SEED) });
  }
  out.frame = { pages: frame.pages.length, by_stratum: frame.log, with_transplant: frame.pages.filter((p) => p.plants.transplant).length };
  WR('score.json', out);
  fs.writeFileSync(path.join(RESULTS, 'rows.jsonl'), Object.entries(rowsBy).flatMap(([who, rs]) => rs.map((r) => JSON.stringify({ judge: who, ...r }))).join('\n') + '\n');
  WR('frame.json', { seed: SEED, log: frame.log, pages: frame.pages.map((p) => ({ page: p.page, stratum: p.stratum, reader: p.reader, gold_verdict_7263: p.gold_verdict_7263, dropped: p.dropped,
    plants: Object.fromEntries(Object.entries(p.plants).filter(([k]) => k !== 'clean').map(([k, pl]) => [k, { ed: pl.ed, len: pl.len, pairs: pl.pairs, disagreement: pl.disagreement, writer: pl.writer, check: pl.check, pool: pl.pool }])) })) });
  const f = (x) => `${x.k}/${x.n}`;
  for (const [who, J0] of Object.entries(out.judges)) {
    const c = J0.clean_accepted;
    console.log(`${who}: calls ${J0.calls}, parsed ${J0.parsed}; clean ${f(J0.clean_reaccept)}; on ${J0.clean_accepted_pages} clean-accepted pages: far ${f(c.far.caught)} (named ${c.far.named.k}), near ${f(c.near.caught)} (named ${c.near.named.k}), transplant ${f(c.transplant.caught)} (named ${c.transplant.named.k}); near-far ${J0.near_minus_far.d} [${J0.near_minus_far.ci95}]`);
  }
  if (out.judges.opus?.primary) console.log(`PRIMARY: ${out.judges.opus.primary.reading}`);
  if (out.between_judges) console.log(`between: ${JSON.stringify(out.between_judges)}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const stages = { vocab, table, sites, check, items, judge, score };
  const st = stages[process.argv[2]];
  if (!st) { console.error(`stages: ${Object.keys(stages).join(' | ')}`); process.exit(2); }
  await st();
}
