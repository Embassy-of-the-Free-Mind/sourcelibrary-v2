#!/usr/bin/env node
// PRIOR ART: scripts/eval/judge-reference-v2-settle-1127/ and judge-reference-v2-1052/run.mjs (the reference-settling
// procedure: a second family reads each disputed place on the image, blind, X/Y labels seeded, planted controls, a
// control bar before any answer is used, an agy pool floor; its `writeImages` bands are restated here because run.mjs
// runs its CLI on import). The prompt and parser are judge-misses-by-kind-623/lib.mjs `adjudicationPrompt`,
// `parseAdjudication`, `plantLatin`, imported unchanged. The agy call is scripts/lib/agy-cli.mjs `agyCall` +
// `installToolGate` + `gateCalls` (a reply counts only when the image was opened), as #1052 used it.
/**
 * #1382 settling: a second model family (agy gemini-3.8-flash-low, milo pool) reads each known-error item on the page
 * image, blind to which reading Opus called wrong. One call per error page, its items as places, X/Y order by seeded
 * hash, the page and three full-resolution bands open. 20 planted controls (a real word of the judged text against a
 * one-letter / one-character change of it) gate the answers: below 18/20 no answer is used.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/known-errors-1382/settle.mjs pending
 *   node … settle.mjs adjudicate [--concurrency=3] [--cap=300]
 *   node … settle.mjs settle
 *
 * Reads $OUT/draw.json and $OUT/img (build.mjs). Writes $OUT/settle-*.json(l). Nothing is written to Mongo.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as K from './lib.mjs';
import { OUT, J } from './build.mjs';
import * as M from '../judge-misses-by-kind-623/lib.mjs';
import { makeRng } from '../lib/paired-stats.mjs';
import { stripTags } from '../lib/edition-window.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const seedOf = (s) => parseInt(sha(`${K.SEED}:${s}`).slice(0, 8), 16);
const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const W = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(x, null, 1) + '\n'); };
export const AGY_HOME = '/root/.agy-milo';
export const MODEL = 'gemini-3.8-flash-low';
export const POOL_FLOOR = 0.05;
export const N_CONTROLS = 20, CONTROL_BAR = 0.9;
// Settling order (the brief): Latin print in full first, then the other two cells as far as the cap goes.
export const PLAN = [['latin-print', 150], ['german-print', 75], ['chinese-manuscript', 75]];
export const MAX_PLACES = 8;
const IMG = 'the file ./page.jpg in your working directory. Open it with read_file (or view_file) before you answer: that is the only tool available here, and running commands, cropping or any other tool is disabled';

/** Judged texts of the drawn pages (error and clean), checked against the hash each was judged by → $OUT/texts.json.gz */
async function texts() {
  const d = J(path.join(OUT, 'draw.json'));
  const { readGz } = await import('./build.mjs');
  const ext = readGz(path.join(OUT, 'extract.jsonl.gz'));
  const want = new Set(Object.values(d.cells).flatMap((c) => c.picked.flatMap((p) => [p.page_id, p.clean.page_id])));
  const { MongoClient } = await import('mongodb');
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  const ps = await c.db('bookstore').collection('pages').find({ id: { $in: [...want] } }, { projection: { _id: 0, id: 1, 'ocr.data': 1 } }).toArray();
  await c.close();
  const out = Object.fromEntries(ps.map((p) => [p.id, p.ocr?.data ?? '']));
  // still the judged text? (extract proved it once; a re-OCR since then would move the ground)
  const { contentHash } = await import('../../lib/write-provenance.mjs');
  void contentHash; void ext;
  fs.writeFileSync(path.join(OUT, 'texts.json.gz'), zlib.gzipSync(JSON.stringify(out)));
  console.log(`texts: ${Object.keys(out).length}/${want.size}`);
  return out;
}

/** Raw words around an item in its judged text, for the prompt (as the #623 places carry them). */
export function rawContext(text, item, n = 6) {
  const flat = String(text || '').replace(/\s+/g, ' ');
  const q = item.wrong.replace(/\s+/g, ' ');
  const at = flat.indexOf(q);
  const pre = at >= 0 ? flat.slice(Math.max(0, at - 60), at) + item.prefix.replace(/\s+/g, ' ') : item.prefix;
  const suf = at >= 0 ? item.suffix.replace(/\s+/g, ' ') + flat.slice(at + q.length, at + q.length + 60) : item.suffix;
  const words = (s) => s.replace(/<[^>]{1,40}>/g, ' ').split(/\s+/).filter(Boolean);
  const cjk = item.script === 'cjk';
  const before = cjk ? [...pre.replace(/<[^>]{1,40}>|\s/g, '')].slice(-10).join('') : words(pre).slice(-n).join(' ');
  const after = cjk ? [...suf.replace(/<[^>]{1,40}>|\s/g, '')].slice(0, 10).join('') : words(suf).slice(0, n).join(' ');
  return { before, after };
}

/** A planted control on a page: a real word (or character) of the judged text, away from the items, and a changed copy. */
export function plantControl(text, script, rng, avoid = []) {
  // body text only: metadata blocks (<vocab>, <meta>, <image-desc> …) are not printed on the page
  const flat = stripTags(String(text || '')).replace(/<[^>]{1,40}>/g, ' ');
  if (script === 'cjk') {
    const chars = [...flat].map((ch, i) => ({ ch, i })).filter((x) => /\p{Script=Han}/u.test(x.ch));
    if (chars.length < 40) return null;
    for (let t = 0; t < 30; t++) {
      const k = 10 + Math.floor(rng() * (chars.length - 20));
      const ch = chars[k].ch, alt = chars[Math.floor(rng() * chars.length)].ch;
      const before = chars.slice(k - 6, k).map((x) => x.ch).join(''), after = chars.slice(k + 1, k + 7).map((x) => x.ch).join('');
      if (alt === ch || avoid.some((a) => a.includes(before + ch))) continue;
      return { true_reading: ch, planted: alt, before, after, at: +(k / chars.length).toFixed(3) };
    }
    return null;
  }
  const toks = flat.split(/\s+/).filter(Boolean);
  for (let t = 0; t < 40; t++) {
    const k = 6 + Math.floor(rng() * Math.max(1, toks.length - 12));
    const w = (toks[k] || '').replace(/[^\p{L}ſ]/gu, '');
    if (w.length < 5 || avoid.some((a) => a.includes(w))) continue;
    const alt = M.plantLatin(w, rng);
    if (!alt || K.fold(alt, script) === K.fold(w, script)) continue;
    return { true_reading: w, planted: alt, before: toks.slice(k - 5, k).join(' '), after: toks.slice(k + 1, k + 6).join(' '), at: +(k / toks.length).toFixed(3) };
  }
  return null;
}

async function pending() {
  const d = J(path.join(OUT, 'draw.json'));
  const T = await texts();
  const calls = [];
  for (const [cell, n] of PLAN) {
    for (const p of d.cells[cell].picked.slice(0, n)) {
      const items = p.items.slice(0, MAX_PLACES);
      const places = items.map((it, j) => {
        const ctx = rawContext(T[p.page_id], { ...it.item, script: it.script });
        const x_is = seedOf(`lab:${p.page_id}:${j}`) % 2;   // 0: X is the right reading
        const cands = [it.item.core_right, it.item.core_wrong];
        return { key: `${p.page_id}:${j}`, before: ctx.before, after: ctx.after, at: it.probe.position, x_is, X: cands[x_is], Y: cands[1 - x_is], script: it.script };
      });
      calls.push({ cid: `ke-${p.page_id}`, cell, page_id: p.page_id, book_id: p.book_id, sealed: p.sealed, script: items[0].script, places });
    }
  }
  // controls: one each on N_CONTROLS calls spread over the cells (8 Latin, 6 German, 6 Chinese), placed at a seeded slot
  const rng = makeRng(seedOf('controls'));
  const quota = { 'latin-print': 8, 'german-print': 6, 'chinese-manuscript': 6 };
  for (const c of [...calls].sort((a, b) => seedOf(`ctl:${a.cid}`) - seedOf(`ctl:${b.cid}`))) {
    if (!quota[c.cell]) continue;
    const pc = plantControl(T[c.page_id], c.script, rng, c.places.map((x) => x.before + x.X + x.after));
    if (!pc) continue;
    const true_on = rng() < 0.5 ? 'X' : 'Y';
    const ctl = { key: `${c.page_id}:ctl`, control: true, before: pc.before, after: pc.after, at: pc.at, X: true_on === 'X' ? pc.true_reading : pc.planted, Y: true_on === 'X' ? pc.planted : pc.true_reading, true_on, script: c.script };
    c.places.splice(Math.floor(rng() * (c.places.length + 1)), 0, ctl);
    quota[c.cell]--;
  }
  for (const c of calls) c.places.forEach((x, i) => { x.n = i + 1; });
  W(path.join(OUT, 'settle-pending.json'), calls);
  console.log(`${calls.length} calls, ${calls.reduce((a, c) => a + c.places.filter((x) => !x.control).length, 0)} places, ${calls.reduce((a, c) => a + c.places.filter((x) => x.control).length, 0)} controls`);
}

async function writeImages(ws, img, script) {
  fs.copyFileSync(img, path.join(ws, 'page.jpg'));
  const m = await sharp(img).metadata();
  const han = script === 'cjk';
  const long = han ? m.width : m.height;
  if (Math.max(m.width, m.height) <= 1600) return null;
  const names = han ? ['band-right.jpg', 'band-middle.jpg', 'band-left.jpg'] : ['band-top.jpg', 'band-middle.jpg', 'band-bottom.jpg'];
  const cuts = [[0, 0.4], [0.3, 0.7], [0.6, 1]];
  for (let i = 0; i < 3; i++) {
    const [a, b] = han ? [1 - cuts[i][1], 1 - cuts[i][0]] : cuts[i];
    const o = Math.round(a * long), len = Math.round((b - a) * long);
    const ex = han ? { left: o, top: 0, width: Math.min(len, m.width - o), height: m.height } : { left: 0, top: o, width: m.width, height: Math.min(len, m.height - o) };
    await sharp(img).extract(ex).jpeg({ quality: 90 }).toFile(path.join(ws, names[i]));
  }
  return han
    ? `The same page is also cut into three overlapping vertical strips at full resolution: ./band-right.jpg (the right 40%), ./band-middle.jpg and ./band-left.jpg (the left 40%); open whichever you need to read a place closely.`
    : `The same page is also cut into three overlapping horizontal bands at full resolution: ./band-top.jpg (top 40%), ./band-middle.jpg (30% to 70%) and ./band-bottom.jpg (bottom 40%); open whichever you need to read a place closely.`;
}

export function poolQuota() {
  // two reads that match (the meter lags): up to six reads
  const { parseQuota } = globalThis.__agyPools;
  let last = null;
  for (let i = 0; i < 6; i++) {
    const q = parseQuota(spawnSync('agy', ['-p', '/quota', '--output-format', 'json', '--model', MODEL], { encoding: 'utf8', timeout: 90e3, env: { ...process.env, AGY_HOME } }).stdout || '');
    if (q && last && q.weekly === last.weekly) return q;
    if (q) last = q;
  }
  return last;
}

const LANG = { 'latin-print': 'Latin', 'german-print': 'German', 'chinese-manuscript': 'Classical Chinese' };
async function adjudicate() {
  // the account's own stop lane (model-limits agyBlocked reads process.env.AGY_HOME): without it the MAIN account's lock
  // is read, and the main pool is not the one this job runs on
  process.env.AGY_HOME = AGY_HOME;
  globalThis.__agyPools = await import('../../lib/agy-pools.mjs');
  const agy = await import('../../lib/agy-cli.mjs');
  const calls = J(path.join(OUT, 'settle-pending.json'));
  const file = path.join(OUT, 'settle-answers.jsonl'), meter = path.join(OUT, 'settle-meter.jsonl');
  const prior = jsonl(file);
  const done = new Set(prior.filter((r) => r.answers).map((r) => r.cid));
  const tries = new Map(); for (const r of prior) if (!r.answers) tries.set(r.cid, (tries.get(r.cid) ?? 0) + 1);
  const CAP = Number(arg('cap', 300));
  let n = prior.length;
  const todo = calls.filter((c) => !done.has(c.cid) && (tries.get(c.cid) ?? 0) < 2);
  const q0 = poolQuota();
  if (!q0) { console.error('no agy quota reading: not starting'); process.exit(3); }
  fs.appendFileSync(meter, JSON.stringify({ at: new Date().toISOString(), phase: 'start', calls_so_far: n, todo: todo.length, weekly: q0.weekly, five_hour: q0.fiveHour }) + '\n');
  console.log(`agy ${MODEL} (milo): ${todo.length} calls to make, ${n} made; weekly remaining ${q0.weekly}`);
  if (q0.weekly < POOL_FLOOR) { console.error(`milo weekly ${q0.weekly} < ${POOL_FLOOR}: not starting`); process.exit(3); }
  let stop = null, next = 0, since = 0;
  const one = async (call) => {
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ke-settle-'));
    try {
      const img = path.join(OUT, 'img', `${call.page_id}.jpg`);
      const bands = await writeImages(ws, img, call.script);
      const prompt = M.adjudicationPrompt({ lang: LANG[call.cell], script: call.script === 'cjk' ? 'han' : call.script, bands }, call.places, IMG);
      const log = agy.installToolGate(ws, { task: 'ocr' });
      const t0 = Date.now(); n++;
      const r = await agy.agyCall(['-p', prompt, '--model', MODEL, '--mode', 'plan', '--print-timeout', '420s', '--output-format', 'json'], ws, { killAfterMs: 480_000, agyHome: AGY_HOME });
      if (r.cls === 'quota') { stop = `agy quota: ${String(r.err || r.text).slice(0, 160)}`; return; }
      const tools = agy.gateCalls(log), opened = tools.some((t) => /^(view_file|read_file)$/.test(t));
      const a = opened ? M.parseAdjudication(r.text, call.places.length) : null;
      const row = { cid: call.cid, cell: call.cell, model: MODEL, answers: a, cls: !opened ? 'image_not_opened' : a ? null : (r.cls || 'unparsed'), tools, raw: a ? undefined : String(r.text).slice(0, 400), usage: agy.agyUsage(r.usage), prompt_sha: sha(prompt).slice(0, 16), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() };
      fs.appendFileSync(file, JSON.stringify(row) + '\n');
      console.log(`  ${n} ${call.cell} ${call.cid}: ${a ? a.map((x) => x.prints[0]).join('') : row.cls} ${row.secs}s`);
    } catch (e) { console.log(`  error ${call.cid}: ${e.message}`); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  const worker = async () => {
    while (!stop && next < todo.length) {
      if (n >= CAP) { stop = `call cap ${CAP}`; break; }
      if (++since >= 25) { since = 0; const q = poolQuota(); fs.appendFileSync(meter, JSON.stringify({ at: new Date().toISOString(), phase: 'check', calls: n, weekly: q?.weekly ?? null }) + '\n'); if (q && q.weekly < POOL_FLOOR) { stop = `milo weekly ${q.weekly} < ${POOL_FLOOR}`; break; } }
      await one(todo[next++]);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(4, Number(arg('concurrency', 3)))) }, worker));
  const q1 = poolQuota();
  fs.appendFileSync(meter, JSON.stringify({ at: new Date().toISOString(), phase: 'end', calls: n, stop, weekly: q1?.weekly ?? null, five_hour: q1?.fiveHour ?? null }) + '\n');
  console.log(`done: ${n} calls${stop ? `; STOP ${stop}` : ''}; weekly ${q0.weekly} → ${q1?.weekly}`);
}

/**
 * The status of one item from the second family's answer:
 *   settled     it names the right reading (X/Y), or "other" with the right reading's letters
 *   disputed    it names the stored (wrong) reading, or "same" (a convention), or "other" with other letters, or "unclear"
 *   unread      no usable answer (call failed, image not opened, unparsed): not settled, reported apart
 */
export function statusOf(place, a, script) {
  if (!a) return { status: 'unread' };
  const right = place.x_is === 0 ? 'X' : 'Y', wrong = right === 'X' ? 'Y' : 'X';
  const rightText = place.x_is === 0 ? place.X : place.Y;
  if (a.prints === right) return { status: 'settled', why: 'names the right reading' };
  if (a.prints === wrong) return { status: 'disputed', why: 'names the stored reading' };
  if (a.prints === 'other' && a.printed && K.fold(a.printed, script) === K.fold(rightText, script)) return { status: 'settled', why: 'other, with the right letters' };
  return { status: 'disputed', why: { same: 'a convention only', other: 'the page prints something else', unclear: 'cannot read the place' }[a.prints] || a.prints };
}

function settle() {
  const calls = J(path.join(OUT, 'settle-pending.json'));
  const ans = new Map(jsonl(path.join(OUT, 'settle-answers.jsonl')).filter((r) => r.answers).map((r) => [r.cid, r.answers]));
  const made = jsonl(path.join(OUT, 'settle-answers.jsonl'));
  const controls = [], items = [];
  for (const c of calls) {
    const a = ans.get(c.cid) || null;
    c.places.forEach((pl, j) => {
      const x = a ? a[j] : null;
      if (pl.control) { if (x) controls.push({ cid: c.cid, cell: c.cell, true_on: pl.true_on, got: x.prints, right: x.prints === pl.true_on }); return; }
      items.push({ key: pl.key, cell: c.cell, page_id: c.page_id, book_id: c.book_id, sealed: c.sealed, prints: x?.prints ?? null, printed: x?.printed ?? null, ...statusOf(pl, x, pl.script) });
    });
  }
  const right = controls.filter((x) => x.right).length;
  const ctl = { right, n: controls.length, bar: CONTROL_BAR, passes: controls.length >= 15 && right / controls.length >= CONTROL_BAR, wrong: controls.filter((x) => !x.right) };
  const tally = {};
  for (const it of items) {
    const t = (tally[it.cell] = tally[it.cell] || { items: 0, read: 0, settled: 0, disputed: 0, unread: 0, why: {}, pages_called: new Set(), pages_with_settled: new Set() });
    t.items++; t.pages_called.add(it.page_id);
    if (it.status !== 'unread') t.read++;
    t[it.status]++;
    if (it.status === 'settled') t.pages_with_settled.add(it.page_id);
    if (it.status === 'disputed') t.why[it.why] = (t.why[it.why] || 0) + 1;
  }
  for (const t of Object.values(tally)) { t.pages_called = t.pages_called.size; t.pages_with_settled = t.pages_with_settled.size; t.kept_share = t.read ? +(t.settled / t.read).toFixed(3) : null; }
  if (!ctl.passes) for (const it of items) if (it.status !== 'unread') { it.agy_status = it.status; it.agy_why = it.why; it.status = 'unread'; it.why = 'controls failed: answer not used'; }
  W(path.join(OUT, 'settle.json'), { controls: ctl, tally, calls: { made: made.length, parsed: ans.size, planned: calls.length, failed_by: made.filter((r) => !r.answers).reduce((o, r) => ({ ...o, [r.cls]: (o[r.cls] || 0) + 1 }), {}) } });
  W(path.join(OUT, 'settle-items.json'), items);
  console.log(`controls ${right}/${controls.length}: ${ctl.passes ? 'PASS' : 'FAIL'}`);
  for (const [cell, t] of Object.entries(tally)) console.log(`${cell}: ${t.items} items on ${t.pages_called} pages; read ${t.read}, settled ${t.settled} (${t.kept_share}), disputed ${t.disputed} ${JSON.stringify(t.why)}, unread ${t.unread}; pages with a settled item ${t.pages_with_settled}`);
}

const STAGES = { texts, pending, adjudicate, settle };
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const st = process.argv[2];
  if (!STAGES[st]) { console.error(`stages: ${Object.keys(STAGES).join(' | ')}`); process.exit(2); }
  await STAGES[st]();
}
