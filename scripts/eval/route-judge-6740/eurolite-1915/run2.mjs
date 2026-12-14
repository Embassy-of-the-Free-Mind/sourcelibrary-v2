#!/usr/bin/env node
// PRIOR ART: ./run.mjs (round 1 of v3 #1915: read / written / packet / score for the same corrector; guardWrite is
// imported from it unchanged). It does not fit as is: its draw takes only pages agy got right (judge-accepted writes),
// which flatters both arms, and its gate is "not worse than agy". Round 2 draws from EVERY stored GPU draft whatever agy
// did with it, makes the absolute bar decide, and adds "better than the raw draft". judge.mjs judges unchanged;
// paired-arm.mjs checks the recipe before judging.
/**
 * v3 #1915 round 2: on pages drawn at random, does gemini-3.1-flash-lite correct GPU drafts well enough to write?
 * Preregistration: ../results/eurolite-1915-r2/PREREG.md (committed before any model call).
 *
 *   node --env-file=… run2.mjs draw    [--out=DIR]  # 15 pages a cell, one per book, from all stored drafts
 *   node --env-file=… run2.mjs read    [--out=DIR]  # flash-lite corrections (the only model call; spend-capped)
 *   node              run2.mjs written [--out=DIR]  # round 1's guardWrite over flash-lite's replies
 *   node              run2.mjs packet  [--out=DIR]  # blind packet: draft / flash-lite / stored agy, controls, repeats, plants
 *   node judge.mjs judge --out=DIR                  # blind Opus (claude -p), one output a call, image attached
 *   node              run2.mjs score   [--out=DIR]  # the preregistered gate, per cell
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { makeRng } from '../../lib/paired-stats.mjs';
import { contentHash } from '../../../lib/write-provenance.mjs';
import { guardWrite, apiPrompt, invented, MODEL } from './run.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const STAGE = process.argv[2];
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(arg('out') || path.join(HERE, '../results/eurolite-1915-r2'));
const ROOT = path.resolve(HERE, '../../../..');
const SCRATCH = process.env.JOB_SCRATCH || '/root/jobs/eurolite-gate-2';
// The JCB cell test's drafts (PERO for Latin, LightOnOCR for the rest), unpacked from its cold-store archive by round 1.
const JCB = process.env.JCB_DIR || '/root/jobs/eurolite-gate/jcb/jcb-cell-8049';
const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const J = (f) => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8'));
const W = (f, x) => fs.writeFileSync(path.join(OUT, f), JSON.stringify(x, null, 1));
const jsonl = (t) => t.split('\n').filter(Boolean).map((l) => JSON.parse(l));

export const SALT = 'eurolite-1915-r2';
export const N_PER_CELL = 15;
export const CELLS = {
  es19: { lang: 'Spanish', draft_engine: 'LightOnOCR-3-1B', frame: 'every page of /root/jobs/euro-es19-6871/runs/pilot-2026-11-07 with a stored draft' },
  fr19: { lang: 'French', draft_engine: 'LightOnOCR-3-1B', frame: 'every page of /root/jobs/euro-fr19-6871/runs/pilot-2026-11-07 with a stored draft' },
  'jcb-la': { lang: 'Latin', draft_engine: 'PERO-OCR', frame: 'every PERO draft of the #8049 JCB cell test (gpu/pero.json + la2/gpu/pero.json) on a Latin book' },
  'jcb-fr': { lang: 'French', draft_engine: 'LightOnOCR-3-1B', frame: 'every LightOnOCR draft of the #8049 JCB cell test (gpu/out/LO.jsonl) on a French book' },
};
export const ROUTES = { draft: 'gpu-draft', agy: 'gpu>agy-flash-low', lite: 'gpu>flash-lite-api' };
const TEMPLATE = path.join(ROOT, 'scripts/eval/euro-gpu-correct-7567/prompts/agy-0601ef30e816f7a7.txt');
const PRICE = { input: 0.25, output: 1.5 };   // $/M, list (scripts/lib/model-pricing.mjs); Batch is half
const SPEND_STOP = 0.8;                        // brief cap $1
const ENDPOINT = 'scripts/eval/route-judge-6740/eurolite-1915/run2.mjs';
const wordChars = (t) => String(t || '').replace(/\W/g, '').length;

function shuffled(a, salt) { const R = makeRng(parseInt(h(salt).slice(0, 8), 16)); const x = [...a]; for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; } return x; }

// ---------------------------------------------------------------------------------------------------------- draw
/** Every pilot page with a stored draft and the prompt agy was sent; agy's reply where it gave one. */
function pilotFrame(cell) {
  const dir = path.join('/root/jobs', `euro-${cell}-6871`, 'runs', 'pilot-2026-11-07');
  const out = [];
  for (const b of fs.readdirSync(dir)) {
    const d = path.join(dir, b); if (!fs.statSync(d).isDirectory()) continue;
    for (const f of fs.readdirSync(d)) {
      if (!f.endsWith('.meta.json')) continue;
      const id = f.slice(0, -10);
      const m = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
      if (!m.draft?.file || !fs.existsSync(path.join(d, m.draft.file))) continue;
      const rawF = path.join(d, `${id}.raw.txt`);
      out.push({ cell, page_id: id, book_id: m.book_id, page_number: m.page_number, lang: CELLS[cell].lang,
        image_url: m.image_url, image_sha256: m.image_sha256, prompt_sent_hash: m.prompt_sent_hash,
        prompt: fs.readFileSync(path.join(d, `${id}.prompt.txt`), 'utf8'), draft: fs.readFileSync(path.join(d, m.draft.file), 'utf8'),
        agy_exit: m.exit, agy_error: m.error_class ?? null, agy_raw_file: m.exit === 0 && fs.existsSync(rawF) ? rawF : null });
    }
  }
  return out;
}

/** jcb-1600-8049/run.mjs armcDraftText (as round 1): the GPU read as the lane sends it. */
function armcDraftText(t) {
  t = String(t || '').replace(/^\s*```[a-zA-Z]*\s*$/gm, '');
  if (/<HistoricalDocument|<Metadata>/.test(t)) {
    t = t.replace(/<Metadata>[\s\S]*?<\/Metadata>/g, '').replace(/<\/(Line|Paragraph|Heading|PageNumber|Header|Footer)>/g, '\n')
      .replace(/<[^>\n]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\n\s*\n\s*\n+/g, '\n\n')
      .split('\n').map((l) => l.trim()).join('\n');
  }
  return t.trim();
}

async function jcbFrame() {
  const { MongoClient } = await import('mongodb');
  const drafts = new Map();
  for (const f of [path.join(JCB, 'gpu/pero.json'), path.join(JCB, 'la2/gpu/pero.json')]) for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(f, 'utf8')))) if (k !== '_engine') drafts.set(k, { text: armcDraftText(v.text), engine: 'pero', image_sha256: v.image_sha256 });
  const shaOf = new Map(fs.readFileSync(path.join(JCB, 'IMAGE-COPIES-DROPPED.tsv'), 'utf8').split('\n').slice(1).filter(Boolean).map((l) => l.split('\t')).map(([p, , sha]) => [path.basename(p, '.jpg'), sha]));
  for (const r of jsonl(fs.readFileSync(path.join(JCB, 'gpu/out/LO.jsonl'), 'utf8'))) if (!drafts.has(r.page_id)) drafts.set(r.page_id, { text: armcDraftText(r.text), engine: 'lightonocr', image_sha256: shaOf.get(r.page_id) ?? null });
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  const db = c.db('bookstore');
  const ps = await db.collection('pages').find({ id: { $in: [...drafts.keys()] } }, { projection: { id: 1, book_id: 1, page_number: 1, photo: 1, 'ocr.data': 1, 'ocr.updated_at': 1, 'ocr.edited_by': 1, 'ocr.engine': 1 } }).toArray();
  const books = new Map((await db.collection('books').find({ id: { $in: [...new Set(ps.map((p) => p.book_id))] } }, { projection: { id: 1, language: 1 } }).toArray()).map((b) => [b.id, b.language]));
  await c.close();
  const base = fs.readFileSync(TEMPLATE, 'utf8');
  const out = [];
  for (const p of ps) {
    const dr = drafts.get(p.id), lang = books.get(p.book_id);
    const cell = dr.engine === 'pero' && lang === 'Latin' ? 'jcb-la' : dr.engine === 'lightonocr' && lang === 'French' ? 'jcb-fr' : null;
    if (!cell) continue;
    const e = p.ocr?.engine;
    // agy's correction survives only where the cell test wrote it (judge-accepted); elsewhere it was not kept.
    const w = /#8049 JCB pre-1600 cell test/.test(e?.run?.reason || '') && !p.ocr.edited_by && (!e?.input?.draft?.text_hash || contentHash(dr.text) === e.input.draft.text_hash);
    out.push({ cell, page_id: p.id, book_id: p.book_id, page_number: p.page_number, lang: CELLS[cell].lang,
      // Unwritten pages: the cell test read `photo` (the provider's image); its archived copy has other bytes (7/7 checked).
      image_url: w ? e.input.image_url : p.photo, image_sha256: (w ? e.input.image_sha256 : null) || dr.image_sha256,
      prompt_sent_hash: w ? e.prompt?.sent_hash ?? null : null, prompt: `${base.replace('{draft}', dr.text)} @./${p.id}.jpg`, draft: dr.text,
      agy: w ? p.ocr.data : null, agy_source: w ? `pages.ocr (#8049 judge-accepted write, ${new Date(p.ocr.updated_at).toISOString()})` : 'not kept (the cell test kept only judge-accepted writes)' });
  }
  return out;
}

async function draw() {
  fs.mkdirSync(OUT, { recursive: true });
  if (fs.existsSync(path.join(OUT, 'sample.json')) && !process.argv.includes('--force')) throw new Error('sample.json exists (the draw is fixed; --force to redo)');
  const frame = [...pilotFrame('es19'), ...pilotFrame('fr19'), ...(await jcbFrame())];
  const frameReport = {}, pages = [];
  for (const cell of Object.keys(CELLS)) {
    const all = frame.filter((p) => p.cell === cell);
    // Preregistered exclusions: a draft under 30 word characters never reaches the corrector's write (guardWrite
    // refuses it whatever the corrector says), and a page without the image bytes' hash cannot be checked.
    const ok = all.filter((p) => wordChars(p.draft) >= 30 && p.image_url && p.image_sha256);
    const byBook = new Map(); for (const p of shuffled(ok, `${SALT}-${cell}-pages`)) if (!byBook.has(p.book_id)) byBook.set(p.book_id, p);
    const books = shuffled([...byBook.keys()].sort(), `${SALT}-${cell}-books`).slice(0, N_PER_CELL);
    for (const b of books) pages.push(byBook.get(b));
    frameReport[cell] = { drafts: all.length, books: new Set(all.map((p) => p.book_id)).size, excluded_short_draft: all.filter((p) => wordChars(p.draft) < 30).length,
      excluded_no_image_hash: all.filter((p) => wordChars(p.draft) >= 30 && !(p.image_url && p.image_sha256)).length, eligible: ok.length, eligible_books: byBook.size, drawn: books.length,
      agy_reply_in_frame: all.filter((p) => p.agy_raw_file || p.agy).length };
    console.log(cell, frameReport[cell]);
  }
  for (const p of pages) p.prompt_matches_sent = p.prompt_sent_hash ? contentHash(p.prompt) === p.prompt_sent_hash : null;
  W('sample.json', { drawn_at: new Date().toISOString(), salt: SALT, cells: CELLS, routes: ROUTES, frame: frameReport, pages });
  console.log(`sample: ${pages.length} pages; prompt hash matches agy's sent prompt: ${pages.filter((p) => p.prompt_matches_sent === true).length}, mismatch ${pages.filter((p) => p.prompt_matches_sent === false).length}, not recorded ${pages.filter((p) => p.prompt_matches_sent == null).length}`);
}

// ---------------------------------------------------------------------------------------------------------- read
async function image(p) {
  const f = path.join(SCRATCH, 'img', `${p.page_id}.jpg`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (!fs.existsSync(f)) {
    const r = await fetch(p.image_url); if (!r.ok) throw new Error(`image ${p.page_id}: HTTP ${r.status}`);
    fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
  }
  const buf = fs.readFileSync(f);
  return { buf, sha: crypto.createHash('sha256').update(buf).digest('hex') };
}

async function read() {
  const { callGemini } = await import('../../../lib/gemini-script-client.mjs');
  const { unwrapRead } = await import('../../../lib/agy-cli.mjs');
  const s = J('sample.json');
  const dir = path.join(OUT, 'reads'); fs.mkdirSync(dir, { recursive: true });
  const spent = () => fs.readdirSync(dir).reduce((t, f) => t + (JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).calls || []).reduce((a, c) => a + c.usd, 0), 0);
  for (const p of s.pages) {
    const f = path.join(dir, `${p.page_id}.json`);
    if (fs.existsSync(f)) continue;
    if (spent() > SPEND_STOP) { console.log(`STOP: spend $${spent().toFixed(3)} passed $${SPEND_STOP}`); process.exit(3); }
    const img = await image(p);
    if (img.sha !== p.image_sha256) { fs.writeFileSync(f, JSON.stringify({ page_id: p.page_id, error: `image bytes differ from the draft's (${img.sha.slice(0, 12)} vs ${p.image_sha256.slice(0, 12)})`, calls: [] })); console.log(`  ${p.page_id}: image differs`); continue; }
    const rec = { page_id: p.page_id, model: MODEL, prompt_chars: apiPrompt(p).length, image_bytes: img.buf.length, calls: [] };
    for (let attempt = 0, transient = 0; attempt < 2; attempt++) {
      const t0 = Date.now();
      let r;
      try {
        r = await callGemini({ model: MODEL, prompt: apiPrompt(p), imageParts: [{ mimeType: 'image/jpeg', data: img.buf }], endpoint: ENDPOINT, type: 'ocr', maxOutputTokens: 16000, bookId: p.book_id, pageIds: [p.page_id], promptVersion: 'agy-0601ef30e816f7a7', triggeredBy: 'eval:v3#1915-r2' });
      } catch (e) {
        rec.calls.push({ error: String(e.message).slice(0, 300), usd: 0, secs: (Date.now() - t0) / 1000 });
        if (/Gemini (429|5\d\d)/.test(e.message) && transient++ < 6) { attempt--; await new Promise((ok) => setTimeout(ok, 5000 * transient)); }
        continue;
      }
      const usd = (r.inputTokens * PRICE.input + r.outputTokens * PRICE.output) / 1e6;
      const u = unwrapRead(r.text);
      rec.calls.push({ raw: r.text, input_tokens: r.inputTokens, output_tokens: r.outputTokens, thinking_tokens: r.thinkingTokens, finish: r.finishReason, generation_config: r.generationConfig, usd, secs: (Date.now() - t0) / 1000, unwrap_problem: u.problem });
      if (!u.problem) break;
    }
    fs.writeFileSync(f, JSON.stringify(rec, null, 1));
    const last = rec.calls.at(-1);
    console.log(`  ${p.cell} ${p.page_id}: ${rec.calls.length} call(s), in ${last.input_tokens} out ${last.output_tokens} think ${last.thinking_tokens} ${last.finish} ${last.unwrap_problem ?? 'ok'} $${rec.calls.reduce((a, c) => a + c.usd, 0).toFixed(4)}`);
  }
  console.log(`spend so far $${spent().toFixed(4)}`);
}

// ------------------------------------------------------------------------------------------------------- written
/** Flash-Lite's replies, and agy's kept raw replies (es19/fr19), through round 1's guardWrite (mirror checked 16/16). */
async function written() {
  const s = J('sample.json'), lite = {}, agy = {};
  for (const p of s.pages) {
    const f = path.join(OUT, 'reads', `${p.page_id}.json`);
    if (!fs.existsSync(f)) lite[p.page_id] = { why: 'not read' };
    else { const r = JSON.parse(fs.readFileSync(f, 'utf8')); const last = r.calls.filter((c) => c.raw != null).at(-1); lite[p.page_id] = !last ? { why: r.error || 'no reply' } : await guardWrite(last.raw, { draft: p.draft, bookLanguage: p.lang }); }
    if (p.agy) agy[p.page_id] = { text: p.agy, from: p.agy_source };
    else if (p.agy_raw_file) agy[p.page_id] = { ...(await guardWrite(fs.readFileSync(p.agy_raw_file, 'utf8'), { draft: p.draft, bookLanguage: p.lang })), from: 'pilot raw reply through guardWrite' };
    else agy[p.page_id] = { why: p.cell.startsWith('jcb') ? 'not kept' : `agy gave no reply (exit ${p.agy_exit}, ${p.agy_error})`, kept: !p.cell.startsWith('jcb') };
  }
  W('written-lite.json', lite); W('written-agy.json', agy);
  console.log(`flash-lite written ${Object.values(lite).filter((x) => x.text).length}/${s.pages.length}; agy text ${Object.values(agy).filter((x) => x.text).length}/${s.pages.length}`);
  for (const [id, x] of Object.entries(lite)) if (!x.text) console.log(`  lite ${id}: ${x.why}`);
  for (const [id, x] of Object.entries(agy)) if (!x.text) console.log(`  agy  ${id}: ${x.why}`);
}

// -------------------------------------------------------------------------------------------------------- packet
async function packet() {
  const { plantError } = await import('../../lib/plant-ocr-errors.mjs');
  const s = J('sample.json'), lite = J('written-lite.json'), agyW = J('written-agy.json');
  const items = [], key = [];
  const add = (p, route, kind, text, extra = {}) => {
    const id = `j${h(`${SALT}:${kind}:${route}:${p.page_id}:${extra.other ?? ''}:${extra.plant?.after ?? ''}`).slice(0, 10)}`;
    items.push({ id, task: 'ocr', lang: p.lang, image_url: p.image_url, text });
    key.push({ id: `k${h(`key:${id}`).slice(0, 10)}`, judged_as: id, cell: p.cell, route, kind, page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, ...extra });
  };
  const textOf = (p, arm) => (arm === 'draft' ? p.draft : arm === 'agy' ? agyW[p.page_id]?.text : lite[p.page_id]?.text);
  for (const arm of Object.keys(ROUTES)) {
    const ok = s.pages.filter((p) => textOf(p, arm)?.trim());
    for (const p of ok) add(p, ROUTES[arm], 'item', textOf(p, arm));
    // One wrong-page control an arm a cell: this page's image, the same arm's text for a page of ANOTHER cell.
    for (const cell of Object.keys(CELLS)) {
      const mine = shuffled(ok.filter((p) => p.cell === cell), `${SALT}-wp-${arm}-${cell}`);
      const others = shuffled(ok.filter((p) => p.cell !== cell), `${SALT}-wpo-${arm}-${cell}`);
      if (mine[0] && others[0]) add(mine[0], ROUTES[arm], 'wrong_page', textOf(others[0], arm), { other: others[0].page_id });
    }
  }
  // Noise floor: 6 flash-lite outputs judged a second time (same text, new opaque id), spread over the cells.
  const litePages = s.pages.filter((p) => lite[p.page_id]?.text);
  for (const p of shuffled(litePages, `${SALT}-repeat`).slice(0, 6)) add(p, ROUTES.lite, 'repeat', lite[p.page_id].text, { other: 'repeat' });
  // Plants: one error planted in a flash-lite output of a French page and of a Latin page.
  for (const [cells, lang] of [[['fr19', 'jcb-fr'], 'French'], [['jcb-la'], 'Latin']]) {
    for (const p of shuffled(litePages.filter((x) => cells.includes(x.cell)), `${SALT}-plant-${lang}`)) {
      const kind = ['B', 'C', 'D'].find((k) => plantError(lite[p.page_id].text, { kind: k, lang, seed: parseInt(h(`${p.page_id}${k}`).slice(0, 8), 16) }));
      if (!kind) continue;
      const pl = plantError(lite[p.page_id].text, { kind, lang, seed: parseInt(h(`${p.page_id}${kind}`).slice(0, 8), 16) });
      add(p, ROUTES.lite, 'planted', pl.text, { plant: pl.plant });
      break;
    }
  }
  const order = items.map((it) => [h(`order:${it.id}`), it]).sort((a, b) => a[0].localeCompare(b[0])).map(([, it]) => it);
  W('packet.json', { items: order });
  W('key.json', key);
  const tally = {}; for (const k of key) tally[`${k.route}/${k.kind}`] = (tally[`${k.route}/${k.kind}`] ?? 0) + 1;
  console.log(`packet: ${items.length} judge calls`, tally);
}

// --------------------------------------------------------------------------------------------------------- score
const wrongText = (v) => (v?.defects || []).some((d) => d.severity === 'wrong_text');
function bootstrapMean(d, seed, B = 10000) {
  const R = makeRng(seed), n = d.length, m = [];
  for (let b = 0; b < B; b++) { let t = 0; for (let i = 0; i < n; i++) t += d[Math.floor(R() * n)]; m.push(t / n); }
  m.sort((a, b) => a - b);
  return [m[Math.floor(0.025 * B)], m[Math.floor(0.975 * B)]].map((x) => +x.toFixed(3));
}
function wilson(k, n, z = 1.96) {
  if (!n) return [null, null];
  const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), w = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [+((c - w) / d).toFixed(3), +((c + w) / d).toFixed(3)];
}

async function score() {
  const s = J('sample.json'), key = J('key.json'), lite = J('written-lite.json'), agyW = J('written-agy.json');
  const V = new Map(jsonl(fs.readFileSync(path.join(OUT, 'verdicts-opus.jsonl'), 'utf8')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
  const v = (page, route, kind = 'item') => { const k = key.find((x) => x.page_id === page && x.route === route && x.kind === kind); return k ? V.get(k.judged_as) ?? null : undefined; };
  const armStats = (pages, route) => {
    const rows = pages.map((p) => ({ p, v: v(p.page_id, route) })), judged = rows.filter((r) => r.v);
    const clean = judged.filter((r) => r.v.accept).length;
    return { drawn: pages.length, written: rows.filter((r) => r.v !== undefined).length, judged: judged.length, clean, clean_ci95_wilson: wilson(clean, pages.length),
      clean_of_written: `${clean}/${rows.filter((r) => r.v !== undefined).length}`,
      wrong_text_pages: judged.filter((r) => wrongText(r.v)).length, invented_pages: judged.filter((r) => invented(r.v).length).length,
      fidelity_mean: judged.length ? +(judged.reduce((t, r) => t + Number(r.v.fidelity), 0) / judged.length).toFixed(2) : null };
  };
  const paired = (pages, a, b, seed) => {   // b − a; an unwritten / unjudged output = not accepted, fidelity 1
    const x = pages.map((p) => { const va = v(p.page_id, a), vb = v(p.page_id, b); return { aA: !!va?.accept, bA: !!vb?.accept, aF: va ? Number(va.fidelity) : 1, bF: vb ? Number(vb.fidelity) : 1 }; });
    const n = x.length; if (!n) return null;
    const gained = x.filter((r) => !r.aA && r.bA).length, lost = x.filter((r) => r.aA && !r.bA).length;
    const dA = x.map((r) => (r.bA ? 1 : 0) - (r.aA ? 1 : 0)), dF = x.map((r) => r.bF - r.aF);
    return { pages: n, gained, lost, accept_diff_points: +(100 * (gained - lost) / n).toFixed(1), accept_diff_ci95_bootstrap_points: bootstrapMean(dA, seed).map((y) => +(100 * y).toFixed(1)),
      fidelity_diff_mean: +(dF.reduce((t, y) => t + y, 0) / n).toFixed(2), fidelity_diff_ci95_bootstrap: bootstrapMean(dF, seed + 1) };
  };
  const out = { scored_at: new Date().toISOString(), cells: {}, pooled: {} };
  const scopes = { pooled: s.pages, ...Object.fromEntries(Object.keys(CELLS).map((c) => [c, s.pages.filter((p) => p.cell === c)])) };
  for (const [scope, pages] of Object.entries(scopes)) {
    // es19/fr19: agy's pilot reply was kept for every page, so every page counts (no reply or a guard refusal = not
    // accepted, as for Flash-Lite). JCB: only pages whose agy write survives.
    const withAgy = pages.filter((p) => !p.cell.startsWith('jcb') || agyW[p.page_id]?.text);
    const r = { arms: Object.fromEntries(Object.entries(ROUTES).map(([a, route]) => [a, armStats(a === 'agy' ? withAgy : pages, route)])),
      lite_vs_draft: paired(pages, ROUTES.draft, ROUTES.lite, 1915),
      lite_vs_agy: { pages_with_agy_kept: withAgy.length, note: scope.startsWith('jcb') ? 'JCB: agy text survives only where the cell test wrote it (judge-accepted), so this comparison is selected toward agy' : 'agy pilot reply kept for every page; a page agy gave no reply on, or whose reply the guards refused, counts as agy not accepted', ...paired(withAgy, ROUTES.agy, ROUTES.lite, 19150) } };
    if (scope === 'pooled') out.pooled = r; else out.cells[scope] = r;
  }
  // Controls, plants, noise floor.
  const ctlRows = key.filter((k) => k.kind === 'wrong_page').map((k) => ({ route: k.route, cell: k.cell, v: V.get(k.judged_as) }));
  const controls = { rejected: ctlRows.filter((r) => r.v && !r.v.accept && Number(r.v.fidelity) <= 2).length, total: ctlRows.length, failed: ctlRows.filter((r) => !(r.v && !r.v.accept && Number(r.v.fidelity) <= 2)).map((r) => `${r.cell}/${r.route}`) };
  const plants = key.filter((k) => k.kind === 'planted').map((k) => { const x = V.get(k.judged_as); const q = (x?.defects || []).some((d) => k.plant.after && String(d.quote || '').includes(k.plant.after.trim().split(/\s+/)[0])); return { page_id: k.page_id, kind: k.plant.kind, before: k.plant.before, after: k.plant.after, accept: x?.accept ?? null, quoted: q, caught: x ? (!x.accept || q) : null }; });
  const reps = key.filter((k) => k.kind === 'repeat').map((k) => [V.get(key.find((x) => x.kind === 'item' && x.route === k.route && x.page_id === k.page_id)?.judged_as), V.get(k.judged_as)]).filter(([a, b]) => a && b);
  out.controls = controls; out.plants = plants;
  out.noise_floor = { pairs: reps.length, accept_flips: reps.filter(([a, b]) => a.accept !== b.accept).length, fidelity_abs_diff_mean: reps.length ? +(reps.reduce((t, [a, b]) => t + Math.abs(a.fidelity - b.fidelity), 0) / reps.length).toFixed(2) : null };
  // The preregistered gate (PREREG.md).
  const P = out.pooled, ctlOk = controls.rejected === controls.total;
  const N = s.pages.length;
  out.gate = { clean_ge_80pct: P.arms.lite.clean >= Math.ceil(0.8 * N), zero_invented: P.arms.lite.invented_pages === 0, better_than_draft: P.lite_vs_draft.accept_diff_ci95_bootstrap_points[0] > 0, controls_ok: ctlOk };
  out.gate.pass = Object.values(out.gate).every(Boolean);
  for (const [c, r] of Object.entries(out.cells)) {
    const L = r.arms.lite, n = L.drawn;
    r.verdict = { clean_ge_80pct: L.clean >= Math.ceil(0.8 * n), zero_invented: L.invented_pages === 0, not_below_draft: r.lite_vs_draft.gained >= r.lite_vs_draft.lost, pooled_invented_zero: out.gate.zero_invented, controls_ok: ctlOk };
    r.verdict.on = Object.values(r.verdict).every(Boolean);
  }
  out.unwritten_lite = Object.fromEntries(Object.entries(lite).filter(([, x]) => !x.text).map(([id, x]) => [id, x.why]));
  const reads = s.pages.map((p) => JSON.parse(fs.readFileSync(path.join(OUT, 'reads', `${p.page_id}.json`), 'utf8')));
  const calls = reads.flatMap((r) => r.calls.filter((c) => c.input_tokens != null));
  const inT = calls.reduce((t, c) => t + c.input_tokens, 0), outT = calls.reduce((t, c) => t + c.output_tokens, 0), thT = calls.reduce((t, c) => t + (c.thinking_tokens || 0), 0);
  const usd = calls.reduce((t, c) => t + c.usd, 0);
  out.cost = { pages: reads.length, calls: calls.length, input_tokens_per_page: Math.round(inT / reads.length), output_tokens_per_page: Math.round(outT / reads.length), thinking_tokens_total: thT,
    thinking_config: calls[0]?.generation_config?.thinkingConfig ?? null, usd_total: +usd.toFixed(4),
    usd_per_1000_pages_standard: +(1000 * usd / reads.length).toFixed(2), usd_per_1000_pages_batch: +(500 * usd / reads.length).toFixed(2),
    usd_per_1000_written_pages_standard: P.arms.lite.written ? +(1000 * usd / P.arms.lite.written).toFixed(2) : null, price: PRICE };
  W('gate-score.json', out);
  const line = (x) => `${x.clean}/${x.drawn} clean [${x.clean_ci95_wilson.join('–')}] (of written ${x.clean_of_written}), wrong text ${x.wrong_text_pages}, invented ${x.invented_pages}, fid ${x.fidelity_mean}`;
  for (const [scope, r] of [['pooled', P], ...Object.entries(out.cells)]) {
    console.log(`\n${scope}${r.verdict ? ` → ${r.verdict.on ? 'ON' : 'off'} ${JSON.stringify(r.verdict)}` : ''}`);
    for (const [a, x] of Object.entries(r.arms)) console.log(`  ${a.padEnd(5)} ${line(x)}`);
    console.log(`  lite−draft ${JSON.stringify(r.lite_vs_draft)}`);
    console.log(`  lite−agy   ${JSON.stringify(r.lite_vs_agy)}`);
  }
  console.log(JSON.stringify({ controls, plants, noise: out.noise_floor, gate: out.gate, cost: out.cost }, null, 1));
}

const STAGES = { draw, read, written, packet, score };
if (STAGES[STAGE]) await STAGES[STAGE]();
else { console.error(`stages: ${Object.keys(STAGES).join(' | ')}`); process.exit(2); }
