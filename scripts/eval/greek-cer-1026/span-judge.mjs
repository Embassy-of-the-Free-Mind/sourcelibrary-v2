#!/usr/bin/env node
// PRIOR ART: scripts/eval/reference-check-1126/run.mjs (Opus reads the page image and says which of two readings the
// page prints, controls planted on the reference's side, crops by band) — its crops, image cache and the opusCall seal
// are reused; it asks many places in one call and does not classify the edition's own errors, which #1026 needs
// (Derek 2026-11-26: one span per call, blind, variant vs edition error, corrected CER). judge-misses-by-kind-623 is
// the same per-page shape.
/**
 * span-judge.mjs — how good is the typed edition itself (#1026, Derek's inbox note 2026-11-26).
 *
 *   node span-judge.mjs plan  --arms=A[,B] --spans=S[,T] --scores=scores.json --dir=D [--per-source=40] [--plants=5] [--repeat-n=8]
 *   node --env-file=.env.production.local span-judge.mjs images --dir=D
 *   node span-judge.mjs run   --dir=D [--par=4] [--limit=N]
 *   node span-judge.mjs score --dir=D --scores=scores.json
 *
 * plan: on every scored page, the BEST route (lowest cer_fold) is aligned word by word with the edition span (folded
 * words: marks gone, lower case, final sigma); each run of non-matching words is one disagreement span. Spans are
 * counted per source (Perseus, First1KGreek, the #4925 reference windows) and a seeded draw of --per-source spans a
 * source is judged, plus --plants controls a source (a glyph swap planted in an edition word every arm agrees with; the
 * page prints the arms' reading) and --repeat-n spans judged three more times. Each span is one Opus call, the two
 * readings shown as X and Y in a seeded order (blind to which is the edition). The judge says which the page prints and,
 * when one does, what kind of difference the other has.
 * score: per source: spans per 1,000 edition letters; class shares (a) edition = print, (b-variant) the route = print
 * and the edition has another real reading of the text, (b-error) the route = print and the edition is wrong; the
 * edition's error rate (edits in (b) spans per edition letter, inverse-weighted from the draw) with a by-book bootstrap
 * CI; and per route the corrected CER, which subtracts the (b) edits where that route reads as the print does.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { stripTags, lev } from './lib.mjs';
import { mulberry32 } from '../../lib/paired-fifths.mjs';

const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const DIR = arg('dir');
const load = (f) => f.split(',').flatMap((x) => fs.readFileSync(x, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse));
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []);
const h = (s) => createHash('sha256').update(String(s)).digest('hex');
const SEED = 'span-judge-1026';
const fold = (w) => w.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ').replace(/[^\p{Script=Greek}]/gu, '');
/** Raw words with their fold; a word broken over a line end with a hyphen is joined first. */
const toks = (t) => (String(t).normalize('NFC').replace(/(\p{L})[-‐]\s*\n\s*/gu, '$1').match(/[\p{L}\p{M}]+/gu) || []).map((w) => ({ f: fold(w), w })).filter((x) => x.f);

/** Word alignment of edition E and read R (folded words; a substitution costs its letter distance, capped at 1). Returns ops. */
function align(E, R) {
  const n = E.length, m = R.length, W = m + 1;
  const D = new Float32Array((n + 1) * W);
  const sub = (a, b) => (a === b ? 0 : 1);
  for (let j = 0; j <= m; j++) D[j] = j;
  for (let i = 1; i <= n; i++) { D[i * W] = i; for (let j = 1; j <= m; j++) D[i * W + j] = Math.min(D[(i - 1) * W + j - 1] + sub(E[i - 1].f, R[j - 1].f), D[(i - 1) * W + j] + 1, D[i * W + j - 1] + 1); }
  const ops = []; let i = n, j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && D[i * W + j] === D[(i - 1) * W + j - 1] + sub(E[i - 1].f, R[j - 1].f)) { ops.push({ e: i - 1, r: j - 1 }); i--; j--; }
    else if (i > 0 && D[i * W + j] === D[(i - 1) * W + j] + 1) { ops.push({ e: i - 1, r: null }); i--; }
    else { ops.push({ e: null, r: j - 1 }); j--; }
  }
  return ops.reverse();
}
/** Disagreement spans: runs of ops that are not an equal pair. Each: edition word range [e0,e1), read word range [r0,r1). */
function spansOf(E, R, ops) {
  const out = []; let cur = null, e = 0, r = 0;
  for (const o of ops) {
    const eq = o.e !== null && o.r !== null && E[o.e].f === R[o.r].f;
    if (eq) { if (cur) { cur.e1 = e; cur.r1 = r; out.push(cur); cur = null; } }
    else if (!cur) cur = { e0: e, r0: r };
    if (o.e !== null) e++; if (o.r !== null) r++;
  }
  if (cur) { cur.e1 = e; cur.r1 = r; out.push(cur); }
  return out;
}
/** What read R has over edition words [e0,e1): the read words aligned to them and the ones inserted between. */
function readOver(ops, R, e0, e1) {
  let e = 0; const got = [];
  for (const o of ops) {
    if (o.e !== null) { if (e >= e0 && e < e1 && o.r !== null) got.push(o.r); e++; }
    else if (e >= e0 && e <= e1) got.push(o.r);   // read words inserted before, inside or right after the range
  }
  return got.map((k) => R[k]);
}
const joinF = (ws) => ws.map((x) => x.f).join('');
const joinW = (ws) => ws.map((x) => x.w).join(' ');
const sourceOf = (s) => (s.frame === '4925' ? '4925-refs' : s.source || 'unknown');

function plan() {
  fs.mkdirSync(DIR, { recursive: true });
  const arms = new Map(load(arg('arms')).map((r) => [r.page_id, r])), spans = new Map(load(arg('spans')).map((r) => [r.page_id, r]));
  const rows = JSON.parse(fs.readFileSync(arg('scores'), 'utf8'));
  const by = new Map(); for (const r of rows) { if (!by.has(r.page_id)) by.set(r.page_id, []); by.get(r.page_id).push(r); }
  const pages = [], all = [];
  for (const [pid, rs] of by) {
    const s = spans.get(pid), a = arms.get(pid);
    const best = [...rs].sort((x, y) => x.cer_fold - y.cer_fold || x.route.localeCompare(y.route))[0];
    const E = toks(s.span), ed = E.reduce((k, x) => k + x.f.length, 0);
    const readsOf = Object.fromEntries(rs.map((r) => [r.route, toks(stripTags(a.arms[r.route]))]));
    const opsOf = Object.fromEntries(Object.entries(readsOf).map(([k, R]) => [k, align(E, R)]));
    const B = readsOf[best.route], bops = opsOf[best.route];
    const sp = spansOf(E, B, bops);
    // words every arm reads exactly as the edition: where a planted swap has a known answer
    const agreed = E.map((x, i) => i).filter((i) => E[i].f.length >= 5 && Object.entries(readsOf).every(([k, R]) => { const g = readOver(opsOf[k], R, i, i + 1); return g.length === 1 && g[0].f === E[i].f; }));
    pages.push({ page_id: pid, book_id: s.book_id, source: sourceOf(s), cell: best.cell, best: best.route, ed_letters: ed, n_spans: sp.length, agreed: agreed.length, url: s.url, work: s.work });
    sp.forEach((x, k) => {
      const edW = E.slice(x.e0, x.e1), rdW = B.slice(x.r0, x.r1);
      const edits = lev([...joinF(edW)], [...joinF(rdW)]);
      if (!edits) return;   // only the word division differs: no letter is charged to the route
      pages[pages.length - 1].n_spans_letters = (pages[pages.length - 1].n_spans_letters || 0) + 1;
      // which routes read as the best route does over this edition range
      const rf = Object.fromEntries(Object.entries(readsOf).map(([rt, R]) => [rt, joinF(readOver(opsOf[rt], R, x.e0, x.e1))]));
      const agree = Object.fromEntries(Object.entries(rf).map(([rt, f]) => [rt, f === joinF(rdW)]));
      all.push({ id: `${pid}:${k}`, page_id: pid, book_id: s.book_id, source: sourceOf(s), cell: best.cell, best: best.route, at: E.length ? (x.e0 + x.e1) / 2 / E.length : 0.5,
        edition: joinW(edW), read: joinW(rdW), ef: joinF(edW), bf: joinF(rdW), rf, edits, before: joinW(E.slice(Math.max(0, x.e0 - 4), x.e0)), after: joinW(E.slice(x.e1, x.e1 + 4)), agree });
    });
    for (const i of agreed) {
      // a real-word swap: another word of this edition window, of about the same length, that is not this word
      const cand = E.filter((x) => x.f !== E[i].f && x.f.length >= 4 && Math.abs(x.f.length - E[i].f.length) <= 2);
      const swap = cand.length ? cand[parseInt(h(`${SEED}:swap:${pid}:${i}`).slice(0, 8), 16) % cand.length].w : null;
      all.push({ plantable: true, page_id: pid, book_id: s.book_id, source: sourceOf(s), cell: best.cell, best: best.route, i, at: (i + 0.5) / E.length, swap,
      word: E[i].w, before: joinW(E.slice(Math.max(0, i - 4), i)), after: joinW(E.slice(i + 1, i + 5)) });
    }
  }
  const PER = Number(arg('per-source', 40)), PLANTS = Number(arg('plants', 5)), WPLANTS = Number(arg('word-plants', 5)), REP = Number(arg('repeat-n', 8));
  const order = (xs, salt) => [...xs].sort((a, b) => h(`${SEED}:${salt}:${a.id ?? `${a.page_id}:${a.i}`}`).localeCompare(h(`${SEED}:${salt}:${b.id ?? `${b.page_id}:${b.i}`}`)));
  const items = [];
  const sources = [...new Set(pages.map((p) => p.source))].sort();
  const GLYPH = [['ν', 'υ'], ['κ', 'χ'], ['ο', 'σ'], ['τ', 'γ'], ['η', 'ν'], ['ε', 'θ']];
  for (const src of sources) {
    const S = all.filter((x) => !x.plantable && x.source === src);
    // at most 3 spans from one page per source draw, so a page with a very loose edition does not take the whole draw
    const perPage = new Map(), drawn = [];
    for (const x of order(S, 'draw')) { if (drawn.length >= PER) break; const c = perPage.get(x.page_id) || 0; if (c >= 3) continue; perPage.set(x.page_id, c + 1); drawn.push(x); }
    for (const x of drawn) items.push({ ...x, kind: 'span', p_draw: drawn.length / S.length });
    const P = order(all.filter((x) => x.plantable && x.source === src), 'plant'); let made = 0; const used = new Set();
    for (const x of P) {
      if (made >= PLANTS) break; if (used.has(x.page_id)) continue;
      const w = x.word.normalize('NFC'), letters = [...w];
      const k = letters.findIndex((ch, ix) => ix > 0 && GLYPH.some(([p, q]) => ch === p || ch === q));
      if (k < 0) continue;
      const pair = GLYPH.find(([p, q]) => letters[k] === p || letters[k] === q), sw = letters[k] === pair[0] ? pair[1] : pair[0];
      const planted = [...letters.slice(0, k), sw, ...letters.slice(k + 1)].join('');
      items.push({ id: `plant:${x.page_id}:${x.i}`, kind: 'plant', page_id: x.page_id, book_id: x.book_id, source: src, cell: x.cell, best: x.best, at: x.at, edition: planted, read: w, edits: 1, before: x.before, after: x.after, agree: {} });
      used.add(x.page_id); made++;
    }
    // the other direction: the same kind of swap planted in the READ (the edition is right: the answer is class a).
    // Without these a judge that leans to whichever reading is not the edition would pass every plant above.
    made = 0; const rused = new Set();
    for (const x of order(P, 'rplant')) {
      if (made >= PLANTS) break; if (rused.has(x.page_id)) continue;
      const w = x.word.normalize('NFC'), letters = [...w];
      const k = letters.findIndex((ch, ix) => ix > 0 && GLYPH.some(([p, q]) => ch === p || ch === q));
      if (k < 0) continue;
      const pair = GLYPH.find(([p, q]) => letters[k] === p || letters[k] === q), sw = letters[k] === pair[0] ? pair[1] : pair[0];
      items.push({ id: `rplant:${x.page_id}:${x.i}`, kind: 'plant', plant: 'read', page_id: x.page_id, book_id: x.book_id, source: src, cell: x.cell, best: x.best, at: x.at, edition: w, read: [...letters.slice(0, k), sw, ...letters.slice(k + 1)].join(''), edits: 1, before: x.before, after: x.after, agree: {} });
      rused.add(x.page_id); made++;
    }
    // word plants: the edition gets another real word of the page in place of the printed one (only the image tells)
    made = 0; const wused = new Set();
    for (const x of order(P.filter((y) => y.swap), 'wplant')) {
      if (made >= WPLANTS) break; if (wused.has(x.page_id)) continue;
      items.push({ id: `wplant:${x.page_id}:${x.i}`, kind: 'plant', plant: 'word', page_id: x.page_id, book_id: x.book_id, source: src, cell: x.cell, best: x.best, at: x.at, edition: x.swap.normalize('NFC'), read: x.word.normalize('NFC'), edits: lev([...fold(x.swap)], [...fold(x.word)]), before: x.before, after: x.after, agree: {} });
      wused.add(x.page_id); made++;
    }
  }
  const spansDrawn = items.filter((x) => x.kind === 'span');
  for (const x of order(spansDrawn, 'repeat').slice(0, REP)) for (let r = 1; r <= 3; r++) items.push({ ...x, id: `${x.id}#r${r}`, kind: 'repeat', of: x.id });
  // blind order: X is the edition on a seeded coin
  for (const it of items) it.edition_is = parseInt(h(`${SEED}:side:${it.id}`).slice(0, 2), 16) % 2 ? 'X' : 'Y';
  fs.writeFileSync(path.join(DIR, 'pages.json'), JSON.stringify(pages));
  fs.writeFileSync(path.join(DIR, 'all-spans.jsonl'), all.filter((x) => !x.plantable).map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.writeFileSync(path.join(DIR, 'plan.json'), JSON.stringify(items));
  for (const src of sources) {
    const P = pages.filter((p) => p.source === src), n = all.filter((x) => !x.plantable && x.source === src).length;
    console.log(`${src}: ${P.length} pages, ${new Set(P.map((p) => p.book_id)).size} books, ${n} spans (${(1000 * n / P.reduce((k, p) => k + p.ed_letters, 0)).toFixed(1)}/1k letters); judged ${items.filter((x) => x.source === src && x.kind === 'span').length} + ${items.filter((x) => x.source === src && x.kind === 'plant').length} plants`);
  }
  console.log(`calls: ${items.length} (repeats ${items.filter((x) => x.kind === 'repeat').length})`);
}

async function images() {
  const { MongoClient } = await import('mongodb');
  const { getPageSource } = await import('../../lib/page-image-url.mjs');
  const items = JSON.parse(fs.readFileSync(path.join(DIR, 'plan.json'), 'utf8'));
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  const P = c.db('bookstore').collection('pages'), out = {};
  for (const pid of new Set(items.map((x) => x.page_id))) {
    const p = await P.findOne({ id: pid }, { projection: { cropped_photo: 1, split_from_spread: 1, enhanced_photo: 1, archived_photo: 1, photo: 1, photo_original: 1 } });
    out[pid] = p ? getPageSource(p) : null;
  }
  await c.close();
  fs.writeFileSync(path.join(DIR, 'images.json'), JSON.stringify(out));
  console.log(`${Object.keys(out).length} pages, ${Object.values(out).filter(Boolean).length} with an image`);
}

export function spanPrompt(it, bandFile) {
  const X = it.edition_is === 'X' ? it.edition : it.read, Y = it.edition_is === 'X' ? it.read : it.edition;
  return `You are checking two transcriptions of one printed Greek page against the page itself. The page image is ./page.jpg in your working directory; a close crop of the part of the page where this place should be is ${bandFile} (crops of the other parts are ./band1.jpg to ./band5.jpg, top to bottom, overlapping). Open the images with Read before you answer.

The two transcriptions differ at one place, about ${Math.round(it.at * 100)}% of the way through the page's text. The words around it (accents may differ from the print): "${it.before} … ${it.after}"
  X: "${X || '(nothing)'}"
  Y: "${Y || '(nothing)'}"
"(nothing)" means that transcription has no words there. Compare letters, not accents or breathings: the difference is in the letters. Neither reading is known to be right. Find the place on the page and say what it prints.

prints: "X" if the page prints X's letters there, "Y" if it prints Y's, "neither" if it prints something else, "unclear" if you cannot find the place or read it.
other_kind: when prints is X or Y, what is the OTHER reading's difference from the print? One of:
  "orthography" — the same word spelled another way (a different spelling convention, an elided or full form, a contraction written out)
  "reading" — a different real word or wording, as another edition or manuscript of the text would have it
  "order" — the same words in another order, or a line placed elsewhere
  "typo" — a slip that makes a non-word or a wrong letter (a misprint, a confused letter, as an OCR or typing slip)
  "dropped" — words the print has are missing
  "added" — words the print does not have are there
Otherwise null.

Reply with JSON only: {"prints": "X", "printed": "the letters the page prints there", "other_kind": "typo", "note": "short"}`;
}
const KINDS = ['orthography', 'reading', 'order', 'typo', 'dropped', 'added'];
function parse(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/); if (!m) return null;
  let j; try { j = JSON.parse(m[0]); } catch { return null; }
  if (!['X', 'Y', 'neither', 'unclear'].includes(j.prints)) return null;
  return { prints: j.prints, printed: String(j.printed ?? '').slice(0, 300), other_kind: KINDS.includes(j.other_kind) ? j.other_kind : null, note: String(j.note ?? '').slice(0, 300) };
}

async function run() {
  const { opusCall } = await import('../route-judge-6740/judge.mjs');
  const limits = await import('../../lib/model-limits.mjs');
  const { writeCrops, bandOf } = await import('../reference-check-1126/lib.mjs');
  const sharp = (await import('sharp')).default;
  const items = JSON.parse(fs.readFileSync(path.join(DIR, 'plan.json'), 'utf8'));
  const imgs = JSON.parse(fs.readFileSync(path.join(DIR, 'images.json'), 'utf8'));
  const ansF = path.join(DIR, 'answers.jsonl'), callsF = path.join(DIR, 'calls.jsonl');
  const done = new Set(readJsonl(ansF).map((a) => a.id));
  const tries = new Map(); for (const c of readJsonl(callsF)) tries.set(c.id, (tries.get(c.id) || 0) + 1);
  const queue = items.filter((x) => !done.has(x.id) && (tries.get(x.id) || 0) < 3 && imgs[x.page_id]);
  const limit = Number(arg('limit', Infinity)), par = Number(arg('par', 4)), WEEKLY = Number(process.env.ROUTE_JUDGE_WEEKLY_MAX || 85);
  console.log(`queue ${queue.length} of ${items.length}`);
  let taken = 0, stop = null;
  const cache = path.join(DIR, 'images'); fs.mkdirSync(cache, { recursive: true });
  async function image(url) {
    const f = path.join(cache, h(url).slice(0, 24));
    if (fs.existsSync(f) && fs.statSync(f).size > 1000) return fs.readFileSync(f);
    for (let k = 0; k < 3; k++) {
      try { const r = await fetch(url, { headers: { 'user-agent': 'SourceLibrary-eval/1.0 (#1026 span judge)' } }); if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); fs.writeFileSync(f, b); return b; } } catch { /* retry */ }
      await new Promise((s) => setTimeout(s, 3000 * (k + 1)));
    }
    throw new Error(`image ${url}`);
  }
  async function worker() {
    while (queue.length && !stop && taken < limit) {
      const it = queue.shift(); taken++;
      // one workspace per call: the judge sees nothing but the page, its crops and this one place
      const ws = path.join(DIR, 'ws', it.id.replace(/[^a-z0-9#]+/gi, '_')); fs.mkdirSync(ws, { recursive: true });
      try { if (!fs.existsSync(path.join(ws, 'band5.jpg'))) await writeCrops(sharp, await image(imgs[it.page_id]), ws, 'greek', null); }
      catch (e) { console.log(`${it.id}: ${e.message}`); continue; }
      const prompt = spanPrompt(it, `./band${bandOf(it.at)}.jpg`);
      fs.writeFileSync(path.join(ws, 'prompt.txt'), prompt);
      for (let a = tries.get(it.id) || 0; a < 3; a++) {
        const b = limits.claudeBlocked({ weeklyMax: WEEKLY }); if (b) { stop = `meter: ${b.reason}`; break; }
        const t0 = Date.now(), r = await opusCall(prompt, ws);
        const p = r.cls ? null : parse(r.text);
        fs.appendFileSync(callsF, JSON.stringify({ id: it.id, attempt: a, at: new Date().toISOString(), ms: Date.now() - t0, cls: r.cls, model: r.model, usage: r.usage, parsed: !!p }) + '\n');
        if (r.cls === 'quota') { stop = 'quota reply'; break; }
        if (p) { fs.appendFileSync(ansF, JSON.stringify({ id: it.id, model: r.model, ...p }) + '\n'); console.log(`${it.id} ${it.kind}: ${p.prints}/${p.other_kind} ${Math.round((Date.now() - t0) / 1000)}s`); break; }
        console.log(`${it.id}: attempt ${a} ${r.cls || 'no parse'}`);
      }
    }
  }
  await Promise.all(Array.from({ length: par }, worker));
  console.log(`done; ${stop ? `STOPPED: ${stop}; ` : ''}queue left ${queue.length}`);
}

/** The class of one answered span: 'a' edition = print; 'b-variant' / 'b-error' the read = print; 'n' neither; 'u' unclear. */
export function classOf(it, ans) {
  if (!ans) return null;
  if (ans.prints === 'unclear') return 'u';
  if (ans.prints === 'neither') return 'n';
  if (ans.prints === it.edition_is) return 'a';
  return ['typo', 'dropped', 'added'].includes(ans.other_kind) ? 'b-error' : 'b-variant';
}

function score() {
  const items = JSON.parse(fs.readFileSync(path.join(DIR, 'plan.json'), 'utf8'));
  const pages = JSON.parse(fs.readFileSync(path.join(DIR, 'pages.json'), 'utf8'));
  const ans = new Map(readJsonl(path.join(DIR, 'answers.jsonl')).map((a) => [a.id, a]));
  const rows = JSON.parse(fs.readFileSync(arg('scores'), 'utf8'));
  const allSpans = readJsonl(path.join(DIR, 'all-spans.jsonl'));
  const out = { sources: {}, controls: {}, repeats: {}, routes: [] };
  // controls: a planted swap is caught when the judge says the page prints the arms' reading (not the edition's)
  const rp = items.filter((x) => x.plant === 'read' && ans.has(x.id));
  out.controls_read_side = { n: rp.length, right: rp.filter((x) => classOf(x, ans.get(x.id)) === 'a').length };
  const plants = items.filter((x) => x.kind === 'plant' && x.plant !== 'read' && ans.has(x.id));
  const wp = plants.filter((x) => x.plant === 'word'), gp = plants.filter((x) => x.plant !== 'word');
  out.controls_by_kind = Object.fromEntries([['glyph', gp], ['word', wp]].map(([k, P]) => [k, { n: P.length, caught: P.filter((x) => classOf(x, ans.get(x.id))?.startsWith('b')).length }]));
  out.controls = { n: plants.length, caught: plants.filter((x) => classOf(x, ans.get(x.id))?.startsWith('b')).length, error_kind: plants.filter((x) => classOf(x, ans.get(x.id)) === 'b-error').length };
  // repeats: the same span asked again; agreement of class with the first answer
  const reps = items.filter((x) => x.kind === 'repeat' && ans.has(x.id) && ans.has(x.of));
  // each repeat has its own seeded X/Y order: a class is read with the item's own order, a side as edition/read
  const orig = new Map(items.map((x) => [x.id, x]));
  const side = (it, a) => (a.prints === it.edition_is ? 'edition' : ['X', 'Y'].includes(a.prints) ? 'read' : a.prints);
  out.repeats = { n: reps.length, same_class: reps.filter((x) => classOf(x, ans.get(x.id)) === classOf(orig.get(x.of), ans.get(x.of))).length,
    same_side: reps.filter((x) => side(x, ans.get(x.id)) === side(orig.get(x.of), ans.get(x.of))).length,
    spans: [...new Set(reps.map((x) => x.of))].map((id) => [classOf(orig.get(id), ans.get(id)), ...reps.filter((x) => x.of === id).map((x) => classOf(x, ans.get(x.id)))]) };
  const B = 2000;
  const rng = mulberry32(1026);
  for (const src of [...new Set(pages.map((p) => p.source))].sort()) {
    const P = pages.filter((p) => p.source === src), letters = P.reduce((k, p) => k + p.ed_letters, 0);
    const S = allSpans.filter((x) => x.source === src), judged = items.filter((x) => x.kind === 'span' && x.source === src && ans.has(x.id));
    const cls = judged.map((x) => ({ ...x, c: classOf(x, ans.get(x.id)) }));
    const count = (c) => cls.filter((x) => x.c === c).length, mass = (f) => cls.filter(f).reduce((k, x) => k + x.edits, 0);
    const totalEdits = S.reduce((k, x) => k + x.edits, 0), judgedEdits = mass(() => true);
    // the edition's own error rate: (b) edit mass share of the judged spans x all disagreement edits / edition letters
    const rate = (sub) => { const je = sub.reduce((k, x) => k + x.edits, 0); return je ? sub.filter((x) => x.c?.startsWith('b')).reduce((k, x) => k + x.edits, 0) / je : 0; };
    const fb = rate(cls), fbe = judgedEdits ? mass((x) => x.c === 'b-error') / judgedEdits : 0;
    const books = [...new Set(cls.map((x) => x.book_id))];
    const boot = [];
    for (let b = 0; b < B; b++) {
      const pick = Array.from({ length: books.length }, () => books[Math.floor(rng() * books.length)]);
      const sub = pick.flatMap((bk) => cls.filter((x) => x.book_id === bk));
      const pb = pick.flatMap((bk) => P.filter((p) => p.book_id === bk)), sb = pick.flatMap((bk) => S.filter((x) => x.book_id === bk));
      const L = pb.reduce((k, p) => k + p.ed_letters, 0), TE = sb.reduce((k, x) => k + x.edits, 0);
      if (L) boot.push(rate(sub) * TE / L);
    }
    boot.sort((x, y) => x - y);
    out.sources[src] = {
      pages: P.length, books: new Set(P.map((p) => p.book_id)).size, edition_letters: letters, spans: S.length,
      spans_per_1k: +(1000 * S.length / letters).toFixed(2), best_route_cer: +(totalEdits / letters).toFixed(4),
      judged: cls.length, a: count('a'), b_variant: count('b-variant'), b_error: count('b-error'), neither: count('n'), unclear: count('u'),
      b_edit_share: +fb.toFixed(3), b_error_edit_share: +fbe.toFixed(3),
      edition_diff_rate: +(fb * totalEdits / letters).toFixed(4), edition_error_rate: +(fbe * totalEdits / letters).toFixed(4),
      edition_diff_rate_ci90: boot.length ? [+boot[Math.floor(0.05 * boot.length)].toFixed(4), +boot[Math.floor(0.95 * boot.length)].toFixed(4)] : null,
      kinds: Object.fromEntries(KINDS.map((k) => [k, cls.filter((x) => x.c?.startsWith('b') && ans.get(x.id).other_kind === k).length])),
    };
  }
  // corrected CER per page and route: the (b) spans' edits are not the route's error where the route reads as the print
  // does. Judged spans count by themselves; the page's unjudged spans by the source's (b) edit share for the spans the
  // route agrees with the best route on (all spans on the best route).
  const ansOf = (x) => classOf(x, ans.get(x.id));
  const bySpan = new Map(items.filter((x) => x.kind === 'span').map((x) => [x.id, x]));
  // On a span where the page prints the best route's reading (class b), a route's error there is its distance to that
  // reading, not to the edition's: the saving is lev(route, edition) - lev(route, best), which is the whole span for a
  // route that reads as the best does, part of it for one that differs by a letter (a footnote block both reads carry),
  // and negative for one that keeps the edition's wrong reading. Judged spans count by their class; unjudged spans by the
  // source's (b) edit share.
  const L = (a, b) => lev([...a], [...b]);
  for (const r of rows) {
    const pg = pages.find((p) => p.page_id === r.page_id); if (!pg) continue;
    const src = out.sources[pg.source]; const S = allSpans.filter((x) => x.page_id === r.page_id && x.rf && r.route in x.rf);
    let saved = 0;
    for (const x of S) {
      const c = bySpan.has(x.id) && ans.has(x.id) ? ansOf(bySpan.get(x.id)) : null;
      const w = c ? (c.startsWith('b') ? 1 : 0) : src.b_edit_share * Number(arg('b-scale', 1));   // --b-scale: sensitivity only
      if (w) saved += w * (L(x.rf[r.route], x.ef) - L(x.rf[r.route], x.bf));
    }
    const raw = r.cer_fold, corr = Math.max(0, raw - saved / Math.max(1, pg.ed_letters));
    out.routes.push({ page_id: r.page_id, book_id: r.book_id, cell: r.cell, route: r.route, source: pg.source, cer_fold: raw, cer_corrected: +corr.toFixed(4) });
  }
  fs.writeFileSync(path.join(DIR, arg('b-scale') ? `span-score-b${arg('b-scale')}.json` : 'span-score.json'), JSON.stringify(out, null, 1));
  console.log(JSON.stringify({ controls: out.controls, by_kind: out.controls_by_kind, read_side: out.controls_read_side, repeats: out.repeats }, null, 0));
  for (const [s, v] of Object.entries(out.sources)) console.log(s, JSON.stringify(v));
  const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
  const key = [...new Set(out.routes.map((r) => `${r.cell}|${r.route}`))].sort();
  for (const k of key) { const R = out.routes.filter((r) => `${r.cell}|${r.route}` === k); console.log(k.padEnd(48), R.length, 'raw', med(R.map((r) => r.cer_fold)), 'corrected', med(R.map((r) => r.cer_corrected))); }
}

const stage = process.argv[2];
if (stage === 'plan') plan();
else if (stage === 'images') await images();
else if (stage === 'run') await run();
else if (stage === 'score') score();
else if (stage) { console.error('stages: plan | images | run | score'); process.exit(2); }
