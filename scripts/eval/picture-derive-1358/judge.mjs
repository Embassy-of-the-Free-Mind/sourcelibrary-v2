#!/usr/bin/env node
/**
 * PRIOR ART: scripts/eval/route-judge-6740/judge.mjs (opusCall: Opus through `claude -p`, Read as its only tool, the
 * image in a temp workspace, subscription env) judges a page's TEXT against the page image, one output per call; the
 * paired-arm-judge skill is for two or more arms on the same pages. This is one arm (the categorizer) whose output is a
 * set of LABELS on a picture, judged against the picture's crop, several pictures a call, with planted wrong labels as
 * the sensitivity control and repeated pictures as the noise floor. It reuses opusCall's call shape.
 *
 * Step 3 of #1358: is the derived layer right? A blind Opus judge opens each picture's crop and marks every derived
 * topic and thing right, wrong, or cannot tell from the picture, and lists what is plainly visible but missing.
 * The judge sees the crop and the book's title, never the stored description and never which model wrote the labels.
 *
 *   packet  --dir=scripts/output/picture-derive-1358   reads sample.json + derived-cache.jsonl -> DIR/judge/packet.json
 *           planted: one wrong topic and one wrong thing taken from a picture of another type, on --planted=30 items;
 *           repeats: --repeats=10 items judged a second time in another batch.
 *   judge   [--per-call=10] [--concurrency=3]            -> DIR/judge/verdicts.jsonl (resumable)
 *   score                                                -> DIR/judge/score.json and the tables on stdout
 */
import { MongoClient } from 'mongodb';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { claudeSubscriptionEnv } from '../../lib/claude-cli-env.mjs';
import { DERIVE_VERSION, validateDerived, termIdSet, foldName } from '../../lib/picture-derive.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const STEP = process.argv[2];
const DIR = path.resolve(ROOT, arg('dir', 'scripts/output/picture-derive-1358'));
const JDIR = path.join(DIR, 'judge');
fs.mkdirSync(JDIR, { recursive: true });
const vocab = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/image-subjects.json'), 'utf8'));
const VOCAB_IDS = termIdSet(vocab);
const LABEL = new Map(vocab.categories.flatMap((c) => c.terms.map((t) => [t.id, `${t.label} (${c.label})`])));
const J = (f) => JSON.parse(fs.readFileSync(path.join(JDIR, f), 'utf8'));
const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

async function packet() {
  const s = JSON.parse(fs.readFileSync(path.join(DIR, 'sample.json'), 'utf8'));
  const cache = new Map();
  for (const r of jsonl(path.join(DIR, 'derived-cache.jsonl'))) {
    const v = r.version === DERIVE_VERSION && validateDerived(r.derived, VOCAB_IDS);
    if (v) cache.set(r.id, { ...r, derived: v });
  }
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  const rows = await c.db('bookstore').collection('gallery_images').find({ id: { $in: s.sample } },
    { projection: { _id: 0, id: 1, book_id: 1, type: 1, book_title: 1, extracted_url: 1, page_number: 1 } }).toArray();
  await c.close();
  const rand = rng(13580);
  const items = rows.filter((r) => cache.has(r.id) && r.extracted_url).map((r) => {
    const d = cache.get(r.id).derived;
    return { id: r.id, book_id: r.book_id, type: r.type, book_title: r.book_title, image_url: r.extracted_url, model: cache.get(r.id).model,
      labels: [
        ...d.topics.map((t) => ({ axis: 'topic', value: t, shown: LABEL.get(t) ?? t, planted: false })),
        ...d.things.map((t) => ({ axis: 'thing', value: t.name, thing_type: t.type, shown: `${t.name} [${t.type}]`, planted: false })),
        { axis: 'kind', value: d.kind, shown: d.kind, planted: false },
        ...(d.technique ? [{ axis: 'technique', value: d.technique, shown: d.technique, planted: false }] : []),
      ] };
  });
  // Planted controls: a topic and a thing from a picture of a DIFFERENT type, not already on this picture.
  const N_PLANT = Number(arg('planted', '30'));
  const order = items.map((it) => [rand(), it]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  let planted = 0;
  for (const it of order) {
    if (planted >= N_PLANT) break;
    const donors = order.filter((o) => o.type !== it.type && o.labels.some((l) => l.axis === 'topic') && o.labels.some((l) => l.axis === 'thing'));
    const donor = donors[Math.floor(rand() * donors.length)];
    const top = donor.labels.find((l) => l.axis === 'topic' && !it.labels.some((x) => x.axis === 'topic' && x.value.split('.')[0] === l.value.split('.')[0]));
    const th = donor.labels.find((l) => l.axis === 'thing' && !it.labels.some((x) => x.axis === 'thing' && foldName(x.value) === foldName(l.value)));
    if (!top || !th) continue;
    it.labels.push({ ...top, planted: true }, { ...th, planted: true });
    planted++;
  }
  // Shuffle each picture's labels within an axis group so planted ones do not sit last.
  for (const it of items) {
    const groups = ['topic', 'thing', 'kind', 'technique'].map((a) => it.labels.filter((l) => l.axis === a).map((l) => [rand(), l]).sort((x, y) => x[0] - y[0]).map((x) => x[1]));
    it.labels = groups.flat().map((l, i) => ({ ...l, n: i + 1 }));
  }
  // Repeats: the same picture, same labels, judged again in another batch.
  const N_REP = Number(arg('repeats', '10'));
  const reps = order.slice(-N_REP).map((it) => ({ ...it, id: `${it.id}#repeat`, repeat_of: it.id }));
  const all = [...items, ...reps].map((it) => [rand(), it]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  fs.writeFileSync(path.join(JDIR, 'packet.json'), JSON.stringify({ built_at: new Date().toISOString(), version: DERIVE_VERSION, planted, repeats: reps.length, items: all }, null, 1));
  console.log(`packet: ${items.length} pictures, ${planted} with planted labels, ${reps.length} repeats -> ${all.length} items`);
}

function judgePrompt(batch) {
  const blocks = batch.map((it, i) => `PICTURE ${i + 1}: file ./p${i + 1}.jpg — from the book "${String(it.book_title || '').slice(0, 140)}"
${it.labels.map((l) => `  L${l.n} ${l.axis}: ${l.shown}`).join('\n')}`).join('\n\n');
  return `You are checking labels that a cataloguer attached to pictures cropped from early-modern books. Open every picture file with Read before you answer. Judge each label against what the picture shows.

For each label answer:
- "right": the picture shows it, or it is a fair browse topic / kind / technique for this picture.
- "wrong": the picture does not show it, or it is a poor topic / kind / technique for this picture.
- "cannot_tell": the label is a name or fact that the picture alone cannot confirm (the name of a sitter, an engraver, a place), and nothing in the picture contradicts it.
Topics are browse shelves: judge whether a reader browsing that shelf would be glad to find this picture there. A thing has a type in brackets (motif, person, place, scene, object, work); judge the thing, and call it wrong if the type is plainly wrong. "kind" says what the picture is; the kinds initial, ornament, binding, stamp, bookplate, library-mark and text-only mean "not a picture a reader looks for". "technique" is how it was made (woodcut, engraving, …).

Then list what is PLAINLY visible and important but missing from the labels: a figure, symbol, object, animal, scene or browse subject that a reader would search for and that the labels leave out. Only clear, important omissions; not every detail. Give each as a short name.

${blocks}

Answer with ONE JSON object only:
{"pictures": [{"picture": 1, "labels": {"L1": "right", "L2": "wrong", ...}, "missing": ["...", ...]}, ...]}`;
}

function opusCall(prompt, cwd) {
  return new Promise((resolve) => {
    const child = spawn('claude', ['-p', '--model', 'opus', '--setting-sources', 'local', '--disable-slash-commands', '--tools', 'Read', '--allowedTools', 'Read',
      '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json'], { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: claudeSubscriptionEnv() });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 900e3);
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.stdin.end(prompt);
    child.on('close', (code) => {
      clearTimeout(timer);
      let j = {}; try { j = JSON.parse(out); } catch { /* not JSON */ }
      const text = String(j.result ?? '');
      resolve({ text, code, quota: /usage limit|limit reached|hit your (?:usage )?limit|out of extra usage/i.test(text + err), model: Object.keys(j.modelUsage || {}).join(',') || null, err: err.slice(0, 300), usage: j.usage ?? null, cost: j.total_cost_usd ?? null });
    });
  });
}

async function fetchImage(url, file) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await sharp(buf).rotate().resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toFile(file);
}

async function judge() {
  const pk = J('packet.json');
  const file = path.join(JDIR, 'verdicts.jsonl');
  const done = new Set(jsonl(file).filter((r) => r.verdict).map((r) => r.id));
  const todo = pk.items.filter((it) => !done.has(it.id));
  const per = Number(arg('per-call', '10'));
  const conc = Number(arg('concurrency', '3'));
  const limits = await import('../../lib/model-limits.mjs');
  const WEEKLY = Number(process.env.DERIVE_WEEKLY_MAX || 85);
  // Repeats never share a batch with their original: the packet's shuffle spreads them; batches are cut in order.
  const batches = [];
  for (let i = 0; i < todo.length; i += per) batches.push(todo.slice(i, i + per));
  console.log(`judge: ${todo.length} of ${pk.items.length} items in ${batches.length} calls of ${per}`);
  let stop = null, calls = 0;
  async function worker() {
    while (batches.length && !stop) {
      const b = limits.claudeBlocked({ weeklyMax: WEEKLY });
      if (b) { stop = b.reason; break; }
      const batch = batches.shift();
      const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'pd-judge-'));
      try {
        const ok = [];
        for (const it of batch) {
          try { await fetchImage(it.image_url, path.join(ws, `p${ok.length + 1}.jpg`)); ok.push(it); }
          catch (e) { fs.appendFileSync(file, JSON.stringify({ id: it.id, verdict: null, error: `image: ${e.message}` }) + '\n'); }
        }
        if (!ok.length) continue;
        const t0 = Date.now();
        const r = await opusCall(judgePrompt(ok), ws);
        calls++;
        // v3#1380: one row per judge call with the CLI's own usage and list-price cost (the capacity run counts them).
        fs.appendFileSync(path.join(JDIR, 'calls.jsonl'), JSON.stringify({ at: new Date().toISOString(), items: ok.length, model: r.model, usage: r.usage, list_cost_usd: r.cost, secs: Math.round((Date.now() - t0) / 1000) }) + '\n');
        if (r.quota) { stop = `quota reply: ${r.text.slice(0, 120)}`; break; }
        let obj = null;
        try { const s = r.text.indexOf('{'), e = r.text.lastIndexOf('}'); obj = JSON.parse(r.text.slice(s, e + 1)); } catch { /* unparsed */ }
        const pics = Array.isArray(obj?.pictures) ? obj.pictures : [];
        let n = 0;
        ok.forEach((it, i) => {
          const p = pics.find((x) => Number(x.picture) === i + 1);
          const verdict = p && p.labels && typeof p.labels === 'object' ? { labels: p.labels, missing: Array.isArray(p.missing) ? p.missing.map(String) : [] } : null;
          if (verdict) n++;
          fs.appendFileSync(file, JSON.stringify({ id: it.id, verdict, model: r.model, at: new Date().toISOString(), ...(verdict ? {} : { raw: r.text.slice(0, 300), err: r.err }) }) + '\n');
        });
        console.log(`  call ${calls}: ${n}/${ok.length} judged in ${Math.round((Date.now() - t0) / 1000)}s`);
      } finally { fs.rmSync(ws, { recursive: true, force: true }); }
    }
  }
  await Promise.all(Array.from({ length: conc }, worker));
  console.log(`judge calls ${calls}${stop ? `; STOPPED: ${stop}` : ''}`);
  if (stop) process.exitCode = 3;
}

function wilson(k, n, z = 1.96) {
  if (!n) return [null, null];
  const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [Math.round(1000 * (c - h) / d) / 10, Math.round(1000 * (c + h) / d) / 10];
}

function score() {
  const pk = J('packet.json');
  const byId = new Map(pk.items.map((it) => [it.id, it]));
  const verdicts = new Map();
  for (const r of jsonl(path.join(JDIR, 'verdicts.jsonl'))) if (r.verdict) verdicts.set(r.id, r.verdict);
  const tally = {}; const byType = {}; const planted = { n: 0, wrong: 0, right: 0, cannot_tell: 0 };
  const get = (o, k) => (o[k] ??= { right: 0, wrong: 0, cannot_tell: 0, none: 0 });
  let judged = 0;
  for (const it of pk.items) {
    if (it.repeat_of) continue;
    const v = verdicts.get(it.id);
    if (!v) continue;
    judged++;
    const t = it.type || 'none';
    byType[t] ??= { pictures: 0, with_missing: 0, missing_items: 0, topics: { right: 0, wrong: 0, cannot_tell: 0, none: 0 }, things: { right: 0, wrong: 0, cannot_tell: 0, none: 0 } };
    byType[t].pictures++;
    if (v.missing.length) byType[t].with_missing++;
    byType[t].missing_items += v.missing.length;
    for (const l of it.labels) {
      const ans = String(v.labels[`L${l.n}`] ?? 'none').toLowerCase().replace(/[^a-z_]/g, '');
      const a = ['right', 'wrong', 'cannot_tell'].includes(ans) ? ans : 'none';
      if (l.planted) { planted.n++; planted[a] = (planted[a] ?? 0) + 1; continue; }
      get(tally, l.axis)[a]++;
      if (l.axis === 'topic') byType[t].topics[a]++;
      if (l.axis === 'thing') { byType[t].things[a]++; get(tally, `thing:${l.thing_type}`)[a]++; }
    }
  }
  // Noise floor: label-level agreement between an item and its repeat.
  let same = 0, pairs = 0;
  for (const it of pk.items) {
    if (!it.repeat_of) continue;
    const a = verdicts.get(it.repeat_of), b = verdicts.get(it.id);
    if (!a || !b) continue;
    for (const l of it.labels) { pairs++; if (String(a.labels[`L${l.n}`]) === String(b.labels[`L${l.n}`])) same++; }
  }
  const rate = (x) => { const n = x.right + x.wrong; return { ...x, right_share: n ? Math.round(1000 * x.right / n) / 10 : null, ci95: wilson(x.right, n) }; };
  const out = {
    scored_at: new Date().toISOString(), version: pk.version, pictures_judged: judged,
    axes: Object.fromEntries(Object.entries(tally).map(([k, x]) => [k, rate(x)])),
    planted: { ...planted, caught_share: planted.n ? Math.round(1000 * planted.wrong / planted.n) / 10 : null },
    repeat_agreement: { same, pairs, share: pairs ? Math.round(1000 * same / pairs) / 10 : null },
    by_type: Object.fromEntries(Object.entries(byType).map(([t, x]) => [t, { ...x, missing_share: Math.round(1000 * x.with_missing / x.pictures) / 10, topics: rate(x.topics), things: rate(x.things) }])),
  };
  fs.writeFileSync(path.join(JDIR, 'score.json'), JSON.stringify(out, null, 1));
  console.log(JSON.stringify({ pictures_judged: judged, axes: out.axes, planted: out.planted, repeat_agreement: out.repeat_agreement }, null, 1));
  console.table(Object.fromEntries(Object.entries(out.by_type).map(([t, x]) => [t, { pictures: x.pictures, missing_share: x.missing_share, missing_items: x.missing_items, topics_right: x.topics.right_share, things_right: x.things.right_share }])));
}

const STEPS = { packet, judge, score };
if (!STEPS[STEP]) { console.error(`step one of: ${Object.keys(STEPS).join(', ')}`); process.exit(1); }
await STEPS[STEP]();
