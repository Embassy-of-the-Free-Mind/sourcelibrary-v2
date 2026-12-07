#!/usr/bin/env node
/**
 * PRIOR ART: scripts/maintenance/map-image-subjects.mjs maps raw subject STRINGS onto the 127 browse terms and writes a
 * JSON file; it cannot reach the OCR-read pictures, which carry no subject strings at all. This script reads each
 * picture's stored text instead and writes the derived layer (#1358). The categorizer itself is
 * scripts/lib/picture-derive.mjs; the claude -p call shape is scripts/eval/route-judge-6740/judge.mjs opusCall, without
 * tools (text only), on the subscription env (scripts/lib/claude-cli-env.mjs).
 *
 * Derive browse topics, typed named things, kind and technique for pictures from their stored text (#1358).
 *
 * Steps (each resumable; the model's answers are cached in --cache, keyed by picture id and DERIVE_VERSION):
 *   draw        the 300-picture check sample (even across types, one per book where possible, seeded) and the
 *               regression set (every OCR-read row whose text names one of the 16 #1353 things) -> DIR/sample.json
 *   categorize  run the categorizer over --ids=sample|regression|all (all = every OCR-read row) -> --cache
 *   entities    match the cached things to `entities` by exact name or alias -> DIR/entities.json
 *   regression  the 16-thing table: OCR-read rows the derived things name vs rows the plain text names
 *   write       ONE additive $set of `derived` on OCR-read rows whose derived.version differs; dry-run unless --apply.
 *               Never changes another field, never unsets, never deletes; one sweep_log row; reads back a sample.
 *   undo        --version=pd-1 --apply: $unset `derived` where derived.version is that version (the undo path).
 *
 * Usage (from this box; Mongo through the production env file):
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/derive-picture-topics.mjs draw
 *   … categorize --ids=sample [--model=haiku] [--per-call=25] [--concurrency=4]
 *   … entities | regression | write [--apply] | undo --version=pd-1 [--apply]
 *   … categorize --ids-file=<json array of picture ids> (any rows, in file order; v3#1397) ; DERIVE_STOP_FILE=<path> ends
 *               the run between calls once the file exists
 *   --dir=scripts/output/picture-derive-1358 (default)   --cache=<dir>/derived-cache.jsonl
 */
import { MongoClient } from 'mongodb';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeSubscriptionEnv } from '../lib/claude-cli-env.mjs';
import { recordSweepAction } from '../lib/sweep-log.mjs';
import {
  DERIVE_VERSION, buildPrompt, parseBatch, termIdSet, toStored, matchEntities, applyEntityMatches,
  textNames, derivedNames, foldName, validateDerived,
} from '../lib/picture-derive.mjs';
import { AGY_BULK_MODEL } from '../lib/agy-bulk-model.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const STEP = process.argv[2];
const DIR = path.resolve(ROOT, arg('dir', 'scripts/output/picture-derive-1358'));
const CACHE = path.resolve(arg('cache', path.join(DIR, 'derived-cache.jsonl')));
const APPLY = process.argv.includes('--apply');
const vocab = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/image-subjects.json'), 'utf8'));
const VOCAB_IDS = termIdSet(vocab);
fs.mkdirSync(DIR, { recursive: true });

/** The OCR read's picture rows (#601, adopted 2026-11-20). */
const OCR_READ = { detection_source: 'ocr_tag', detected_at: { $gte: new Date('2026-11-20T00:00:00Z') } };
/** The 16 searched things of #1353's free-text table. */
const SIXTEEN = ['Paracelsus', 'Hermes Trismegistus', 'zodiac', 'skull', 'hexagram', 'pentagram', 'armillary sphere',
  'phoenix', 'pelican', 'rose cross', 'ouroboros', 'Mary Magdalene', 'tree of life', 'caduceus', 'athanor', 'Kharkiv'];
const PROJ = { _id: 0, id: 1, book_id: 1, type: 1, book_title: 1, description: 1, museum_description: 1, book_visible: 1, gallery_quality: 1 };
const textOf = (r) => [r.description, r.museum_description].filter((s) => typeof s === 'string').join(' ');

function readCache() {
  const m = new Map();
  if (!fs.existsSync(CACHE)) return m;
  for (const line of fs.readFileSync(CACHE, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      // Re-validated on every read, so a list or rule change in picture-derive.mjs applies to cached answers too.
      const v = r.version === DERIVE_VERSION && validateDerived(r.derived, VOCAB_IDS);
      if (v) m.set(r.id, { ...r, derived: v });
    } catch { /* torn line */ }
  }
  return m;
}

/** Seeded PRNG (mulberry32) so the draw is reproducible. */
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

async function draw(db) {
  const g = db.collection('gallery_images');
  const rows = await g.find({ ...OCR_READ, book_visible: true, gallery_quality: { $gte: 0.5 } }, { projection: PROJ }).toArray();
  const rand = rng(1358);
  const byType = new Map();
  for (const r of rows) { const t = r.type || 'none'; byType.set(t, [...(byType.get(t) ?? []), r]); }
  const N = Number(arg('n', '300'));
  // Even across types: an equal share each, a type with fewer rows gives its remainder to the rest.
  const types = [...byType.keys()].sort((a, b) => byType.get(a).length - byType.get(b).length);
  let left = N, picked = [];
  const usedBooks = new Set();
  types.forEach((t, i) => {
    const want = Math.floor(left / (types.length - i));
    const pool = [...byType.get(t)].map((r) => [rand(), r]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    const take = [];
    for (const r of pool) { if (take.length >= want) break; if (!usedBooks.has(r.book_id)) { take.push(r); usedBooks.add(r.book_id); } }
    // One per book where possible: fill from repeat books only when the type has run out of new books.
    for (const r of pool) { if (take.length >= want) break; if (!take.includes(r)) take.push(r); }
    left -= take.length;
    picked = picked.concat(take);
    console.log(`  ${t}: ${take.length} of ${byType.get(t).length} (${new Set(take.map((r) => r.book_id)).size} books)`);
  });
  const all = await g.find(OCR_READ, { projection: PROJ }).toArray();
  const regression = all.filter((r) => SIXTEEN.some((s) => textNames(textOf(r), s)));
  fs.writeFileSync(path.join(DIR, 'sample.json'), JSON.stringify({
    drawn_at: new Date().toISOString(), seed: 1358, population: rows.length,
    sample: picked.map((r) => r.id), regression: regression.map((r) => r.id),
  }, null, 1));
  console.log(`sample ${picked.length} pictures from ${new Set(picked.map((r) => r.book_id)).size} books; regression set ${regression.length} rows`);
}

function claudeCall(prompt, model) {
  return new Promise((resolve) => {
    const child = spawn('claude', ['-p', '--model', model, '--tools', '', '--strict-mcp-config', '--no-session-persistence',
      '--setting-sources', 'local', '--disable-slash-commands', '--output-format', 'json'],
    { cwd: process.env.TMPDIR || '/tmp', stdio: ['pipe', 'pipe', 'pipe'], env: claudeSubscriptionEnv() });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 600e3);
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.stdin.end(prompt);
    child.on('close', (code) => {
      clearTimeout(timer);
      let j = {}; try { j = JSON.parse(out); } catch { /* not JSON */ }
      const text = String(j.result ?? '');
      const quota = /usage limit|limit reached|hit your (?:usage )?limit|out of extra usage/i.test(text + err);
      resolve({ text, quota, code, err: err.slice(0, 300), model: Object.keys(j.modelUsage || {})[0] ?? model, usage: j.usage ?? null, list_cost_usd: j.total_cost_usd ?? null });
    });
  });
}

// agy engine (#1358 inbox, 2026-11-29): gemini-3.8-flash-low on the AGY_HOME pool, through agy-guard (the `agy` on
// PATH), via gatedTextCall: an empty gated workspace and the no-tools agent. Every call is one line of CALL_LOG, and
// the run stops at DERIVE_AGY_CAP calls (all steps of this job together) or when the pool's weekly share falls under
// DERIVE_AGY_FLOOR. The reply is between <<<BEGIN>>> / <<<END>>>; the JSON inside is parsed as the claude reply is.
const CALL_LOG = path.resolve(ROOT, process.env.DERIVE_AGY_LOG || 'scripts/output/picture-derive-1358/agy-calls.jsonl');
const agyCallsSoFar = () => { try { return fs.readFileSync(CALL_LOG, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
async function agyCategorizeCall(prompt, model) {
  const { gatedTextCall } = await import('../lib/agy-cli.mjs');
  const sent = `${prompt}\n\nDo not open, read or write any file and do not use any tool: everything you need is above. Write the JSON between two marker lines, <<<BEGIN>>> and <<<END>>>, and nothing outside them.`;
  const r = await gatedTextCall(sent, { model, task: 'translate', attempts: 1, tmp: process.env.TMPDIR || '/tmp' });
  fs.appendFileSync(CALL_LOG, JSON.stringify({ at: new Date().toISOString(), step: 'categorize', model, calls: r.calls, cls: r.cls ?? null, secs: r.secs, usage: r.usage ?? null }) + '\n');
  return { text: r.answer || r.text || '', quota: r.cls === 'quota', code: r.cls ? 1 : 0, err: String(r.err || r.problem || '').slice(0, 300), model, usage: r.usage ?? null };
}
function agyStop() {
  const cap = Number(process.env.DERIVE_AGY_CAP || 1200);
  if (agyCallsSoFar() >= cap) return `agy call cap ${cap} reached`;
  return null;
}
async function agyPoolLow() {
  const { agyQuota } = await import('../lib/agy-cli.mjs');
  const q = agyQuota(process.env.AGY_HOME || '');
  const floor = Number(process.env.DERIVE_AGY_FLOOR || 0.05);
  if (!q) return 'agy /quota unreadable';
  return q.gemini.weekly < floor ? `${path.basename(process.env.AGY_HOME || 'main')} weekly ${(q.gemini.weekly * 100).toFixed(1)}% < ${floor * 100}%` : null;
}

async function categorize(db) {
  const which = arg('ids', 'sample');
  const engine = arg('engine', 'claude');
  if (engine === 'agy' && !process.env.AGY_HOME) throw new Error('--engine=agy needs AGY_HOME (the pool to draw; never the default login)');
  const model = arg('model', engine === 'agy' ? AGY_BULK_MODEL : 'haiku');
  const per = Number(arg('per-call', '25'));
  const conc = Number(arg('concurrency', '4'));
  const limit = Number(arg('limit', 'Infinity'));
  const g = db.collection('gallery_images');
  let rows;
  const idsFile = arg('ids-file', null);
  if (idsFile) {
    // v3#1397: an explicit id list (e.g. pictures NOT from the OCR read), in the file's order; categorize only, the
    // write step still targets OCR-read rows alone.
    const ids = JSON.parse(fs.readFileSync(path.resolve(idsFile), 'utf8'));
    const got = new Map();
    for (let i = 0; i < ids.length; i += 5000) {
      for (const r of await g.find({ id: { $in: ids.slice(i, i + 5000) } }, { projection: PROJ }).toArray()) got.set(r.id, r);
    }
    rows = ids.map((id) => got.get(id)).filter(Boolean);
  } else if (which === 'all') rows = await g.find(OCR_READ, { projection: PROJ }).toArray();
  else {
    const s = JSON.parse(fs.readFileSync(path.join(DIR, 'sample.json'), 'utf8'));
    const ids = which === 'both' ? [...new Set([...s.sample, ...s.regression])] : s[which];
    rows = await g.find({ id: { $in: ids } }, { projection: PROJ }).toArray();
  }
  const cache = readCache();
  const todo = rows.filter((r) => !cache.has(r.id)).slice(0, limit);
  console.log(`${which}: ${rows.length} rows, ${rows.filter((r) => cache.has(r.id)).length} cached, ${todo.length} to categorize with ${model}, ${per} a call`);
  const limits = await import('../lib/model-limits.mjs');
  const WEEKLY = Number(process.env.DERIVE_WEEKLY_MAX || 85);
  const batches = [];
  for (let i = 0; i < todo.length; i += per) batches.push(todo.slice(i, i + per));
  let stop = null, done = 0, calls = 0, failed = 0;
  const tries = new Map();
  async function worker() {
    while (batches.length && !stop) {
      // v3#1397: an outside watcher (the meter) can end the run between calls.
      if (process.env.DERIVE_STOP_FILE && fs.existsSync(process.env.DERIVE_STOP_FILE)) { stop = `stop file ${process.env.DERIVE_STOP_FILE}`; break; }
      if (engine === 'agy') {
        const why = agyStop() || (calls % 20 === 0 ? await agyPoolLow() : null);
        if (why) { stop = why; break; }
      } else {
        const b = limits.claudeBlocked({ weeklyMax: WEEKLY });
        if (b) { stop = b.reason; break; }
      }
      const batch = batches.shift();
      const items = batch.map((r, i) => ({ key: `p${i + 1}`, type: r.type, book_title: r.book_title, description: r.description, museum_description: r.museum_description }));
      const t0 = Date.now();
      const res = engine === 'agy' ? await agyCategorizeCall(buildPrompt(items, vocab), model) : await claudeCall(buildPrompt(items, vocab), model);
      calls++;
      // v3#1380: one row per Claude call (tokens and the CLI's list-price cost), as the agy calls already log theirs.
      if (engine !== 'agy' && process.env.DERIVE_CALL_LOG) fs.appendFileSync(process.env.DERIVE_CALL_LOG, JSON.stringify({ at: new Date().toISOString(), step: 'categorize', model: res.model, items: batch.length, secs: Math.round((Date.now() - t0) / 1000), code: res.code, usage: res.usage, list_cost_usd: res.list_cost_usd ?? null }) + '\n');
      if (res.quota) { stop = `quota reply: ${res.text.slice(0, 120)}`; batches.unshift(batch); break; }
      const parsed = parseBatch(res.text, items.map((it) => it.key), VOCAB_IDS);
      const lines = [];
      batch.forEach((r, i) => {
        const v = parsed.get(`p${i + 1}`);
        if (v) lines.push(JSON.stringify({ id: r.id, version: DERIVE_VERSION, model: res.model, at: new Date().toISOString(), derived: v }));
      });
      if (lines.length) fs.appendFileSync(CACHE, lines.join('\n') + '\n');
      done += lines.length;
      const missing = batch.filter((r, i) => !parsed.has(`p${i + 1}`));
      if (missing.length) {
        failed += missing.length;
        const again = missing.filter((r) => { const n = (tries.get(r.id) ?? 0) + 1; tries.set(r.id, n); return n < 3; });
        if (again.length) batches.push(again);
        if (res.code !== 0 || !lines.length) console.log(`  batch failed (exit ${res.code}): ${(res.err || res.text).slice(0, 200)}`);
      }
      console.log(`  call ${calls}: ${lines.length}/${batch.length} parsed in ${Math.round((Date.now() - t0) / 1000)}s; ${done}/${todo.length} done`);
    }
  }
  await Promise.all(Array.from({ length: conc }, worker));
  console.log(`categorized ${done} of ${todo.length} in ${calls} calls (${failed} unparsed attempts)${stop ? `; STOPPED: ${stop}` : ''}`);
  if (stop) process.exitCode = 3;
}

async function entities(db) {
  const cache = readCache();
  const things = [...cache.values()].flatMap((r) => r.derived.things);
  const m = await matchEntities(db, things, { log: console.log });
  fs.writeFileSync(path.join(DIR, 'entities.json'), JSON.stringify(Object.fromEntries(m), null, 0));
  const byType = {};
  for (const t of things) { const k = t.type; byType[k] ??= { things: 0, matched: 0 }; byType[k].things++; if (m.has(`${t.type}:${foldName(t.name)}`)) byType[k].matched++; }
  console.log('thing uses matched to an entity, by type:', JSON.stringify(byType));
}

async function regression(db) {
  const cache = readCache();
  const rows = await db.collection('gallery_images').find(OCR_READ, { projection: PROJ }).toArray();
  const out = [];
  let uncached = 0;
  for (const s of SIXTEEN) {
    const textHit = rows.filter((r) => textNames(textOf(r), s));
    const missing = textHit.filter((r) => !cache.has(r.id)).length;
    uncached += missing;
    const derivedHit = rows.filter((r) => cache.has(r.id) && derivedNames(cache.get(r.id).derived, s));
    const both = derivedHit.filter((r) => textNames(textOf(r), s)).length;
    out.push({ thing: s, text: textHit.length, derived: derivedHit.length, both, derived_only: derivedHit.length - both, text_only: textHit.length - both, text_hits_uncached: missing, pass: derivedHit.length >= textHit.length });
  }
  console.table(out);
  console.log(`${out.filter((r) => r.pass).length}/16 pass (derived >= text)${uncached ? `; ${uncached} text hits not yet categorized` : ''}`);
  fs.writeFileSync(path.join(DIR, 'regression.json'), JSON.stringify({ at: new Date().toISOString(), rows: out }, null, 1));
}

async function write(db) {
  const g = db.collection('gallery_images');
  const cache = readCache();
  const ent = fs.existsSync(path.join(DIR, 'entities.json')) ? new Map(Object.entries(JSON.parse(fs.readFileSync(path.join(DIR, 'entities.json'), 'utf8')))) : new Map();
  const targets = await g.find({ ...OCR_READ, 'derived.version': { $ne: DERIVE_VERSION } }, { projection: { _id: 1, id: 1, book_id: 1 } }).toArray();
  const ready = targets.filter((r) => cache.has(r.id));
  console.log(`OCR-read rows without ${DERIVE_VERSION}: ${targets.length}; with a cached derived layer: ${ready.length}; uncached (left alone): ${targets.length - ready.length}`);
  if (!APPLY) { console.log('(dry run: nothing written; add --apply)'); return; }
  const at = new Date();
  let modified = 0;
  for (let i = 0; i < ready.length; i += 500) {
    const ops = ready.slice(i, i + 500).map((r) => {
      const c = cache.get(r.id);
      const stored = toStored(applyEntityMatches(c.derived, ent), { model: c.model, at });
      // Additive: only `derived`, and only where it is absent or an older version (the filter repeats the guard).
      return { updateOne: { filter: { _id: r._id, ...OCR_READ, 'derived.version': { $ne: DERIVE_VERSION } }, update: { $set: { derived: stored } } } };
    });
    const res = await g.bulkWrite(ops, { ordered: false });
    modified += res.modifiedCount;
    console.log(`  ${Math.min(i + 500, ready.length)}/${ready.length}: modified ${modified}`);
  }
  await recordSweepAction(db, {
    sweep: `derive-picture-topics-${DERIVE_VERSION}`,
    book_id: 'gallery_images:ocr_tag',
    action: 'derived-layer-written',
    detail: { issue: 1358, version: DERIVE_VERSION, rows_modified: modified, rows_targeted: ready.length, field: 'gallery_images.derived', undo: `derive-picture-topics.mjs undo --version=${DERIVE_VERSION} --apply`, at: at.toISOString() },
  });
  console.log(`wrote derived on ${modified} rows; sweep_log row recorded`);
  // Read back: the SHAPE on a sample, not only the count.
  const back = await g.aggregate([{ $match: { 'derived.version': DERIVE_VERSION } }, { $sample: { size: 50 } }]).toArray();
  const bad = back.filter((d) => {
    const x = d.derived;
    return !(x && Array.isArray(x.topics) && x.topics.every((t) => VOCAB_IDS.has(t)) && Array.isArray(x.things)
      && x.things.every((t) => t.name && t.type) && typeof x.kind === 'string' && typeof x.thin === 'boolean'
      && x.derived_at instanceof Date && d.detection_source === 'ocr_tag' && typeof d.description === 'string');
  });
  const total = await g.countDocuments({ 'derived.version': DERIVE_VERSION });
  console.log(`read back: ${total} rows carry ${DERIVE_VERSION}; ${back.length - bad.length}/${back.length} sampled rows have the full shape`);
  if (bad.length) { console.log('BAD SHAPE:', JSON.stringify(bad.slice(0, 3).map((d) => ({ id: d.id, derived: d.derived })))); process.exitCode = 2; }
}

async function undo(db) {
  const v = arg('version');
  if (!v) throw new Error('--version=<derived.version to remove> is required');
  const g = db.collection('gallery_images');
  const n = await g.countDocuments({ 'derived.version': v });
  console.log(`rows with derived.version=${v}: ${n}`);
  if (!APPLY) { console.log('(dry run: nothing removed; add --apply)'); return; }
  const res = await g.updateMany({ 'derived.version': v }, { $unset: { derived: '' } });
  await recordSweepAction(db, { sweep: `derive-picture-topics-${v}`, book_id: 'gallery_images:ocr_tag', action: 'derived-layer-undone', detail: { issue: 1358, version: v, rows_modified: res.modifiedCount } });
  console.log(`removed derived from ${res.modifiedCount} rows`);
}

const STEPS = { draw, categorize, entities, regression, write, undo };
if (!STEPS[STEP]) { console.error(`step one of: ${Object.keys(STEPS).join(', ')}`); process.exit(1); }
const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
try { await STEPS[STEP](client.db('bookstore')); } finally { await client.close(); }
