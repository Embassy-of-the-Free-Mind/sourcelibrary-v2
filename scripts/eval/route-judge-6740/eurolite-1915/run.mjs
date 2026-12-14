#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/jcb-1600-8049/run.mjs (draw / read / written / packet / plant / score for
// the GPU-draft > agy cells; its `written` stage is a dry `cli-ocr.mjs apply`, which cannot run here because the drawn
// pages were written as first reads since and apply refuses a page with text) and judge.mjs (`judge` stage, judgePrompt,
// verdict files: reused unchanged). paired-arm.mjs scores the paired arms. This file only adds a corrector arm that
// calls the paid Gemini API (gemini-3.1-flash-lite through scripts/lib/gemini-script-client.mjs) on the SAME prompt
// agy was sent, and mirrors cli-ocr.mjs apply's text guards for the GPU-draft path (listed in written()).
/**
 * v3 #1915: can gemini-3.1-flash-lite (paid API) correct our GPU drafts as well as agy Flash-low did?
 * Preregistration: ./PREREG.md (committed before any model call).
 *
 *   node --env-file=… run.mjs draw    --out=DIR    # 30 pages, one per book, from stored draft + agy + Opus verdict
 *   node --env-file=… run.mjs read    --out=DIR    # flash-lite corrections (the only model call; spend-capped)
 *   node --env-file=… run.mjs written --out=DIR    # cli-ocr apply's GPU-draft text guards over the flash-lite replies
 *   node              run.mjs mirror  --out=DIR    # those guards over agy's raw replies must give agy's written text
 *   node              run.mjs packet  --out=DIR    # blind packet: 3 arms, wrong-page controls, repeats, plants
 *   node judge.mjs judge --out=DIR                 # blind Opus (claude -p), one output a call, image attached
 *   node              run.mjs score   --out=DIR    # the preregistered gate + paired-arm.mjs score
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { makeRng } from '../../lib/paired-stats.mjs';
import { contentHash } from '../../../lib/write-provenance.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const STAGE = process.argv[2];
const OUT = path.resolve(arg('out') || path.join(path.dirname(fileURLToPath(import.meta.url)), '../results/eurolite-1915'));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const SCRATCH = process.env.JOB_SCRATCH || '/root/jobs/eurolite-gate';
const RES = path.join(ROOT, 'scripts/eval/route-judge-6740/results');
const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const J = (f) => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8'));
const W = (f, x) => fs.writeFileSync(path.join(OUT, f), JSON.stringify(x, null, 1));
const gzJson = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(f)).toString('utf8'));
const jsonl = (t) => t.split('\n').filter(Boolean).map((l) => JSON.parse(l));
const gzJsonl = (f) => jsonl(zlib.gunzipSync(fs.readFileSync(f)).toString('utf8'));

export const SALT = 'eurolite-1915';
export const MODEL = 'gemini-3.1-flash-lite';
// Preregistered allocation (PREREG.md): pages a stratum, one per book.
export const STRATA = {
  es19: { lang: 'Spanish', n: 8, from: 'euro-route-gate-6871/es19', draft_engine: 'LightOnOCR-3-1B' },
  fr19: { lang: 'French', n: 8, from: 'euro-route-gate-6871/fr19', draft_engine: 'LightOnOCR-3-1B' },
  'jcb-la': { lang: 'Latin', n: 7, from: 'jcb-1600-8049 (Mongo, judge-accepted writes)', draft_engine: 'PERO-OCR' },
  'jcb-fr': { lang: 'French', n: 7, from: 'jcb-1600-8049 (Mongo, judge-accepted writes)', draft_engine: 'LightOnOCR-3-1B' },
};
export const ROUTES = { draft: 'gpu-draft', agy: 'gpu>agy-flash-low', lite: 'gpu>flash-lite-api' };
const TEMPLATE = path.join(ROOT, 'scripts/eval/euro-gpu-correct-7567/prompts/agy-0601ef30e816f7a7.txt');
// Paid list price, $/M tokens (scripts/lib/model-pricing.mjs, Google's SKU catalogue): Batch is half.
const PRICE = { input: 0.25, output: 1.5 };
const SPEND_STOP = 2.0;   // brief: stop and report if the job would pass $2 (cap $3)

function shuffled(a, salt) { const R = makeRng(parseInt(h(salt).slice(0, 8), 16)); const x = [...a]; for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; } return x; }

// ---------------------------------------------------------------------------------------------------------- draw
function gatePages(stratum) {
  const dir = path.join(RES, STRATA[stratum].from);
  const key = JSON.parse(fs.readFileSync(path.join(dir, 'key.json'), 'utf8')).filter((k) => k.kind === 'item');
  const written = gzJson(path.join(dir, 'written.json.gz'))[stratum];
  const V = new Map(gzJsonl(path.join(dir, 'verdicts-opus.jsonl.gz')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
  // The agy run directories: every pilot page's exact prompt, draft, meta (cli-ocr read --gpu-draft --correct-prompt).
  const runs = path.join('/root/jobs', `euro-${stratum}-6871`, 'runs');
  const where = new Map();
  for (const day of fs.readdirSync(runs)) for (const b of fs.readdirSync(path.join(runs, day))) {
    const d = path.join(runs, day, b); if (!fs.statSync(d).isDirectory()) continue;
    for (const f of fs.readdirSync(d)) if (f.endsWith('.prompt.txt')) { const id = f.slice(0, -11); if (!where.has(id) || day.startsWith('pilot')) where.set(id, d); }
  }
  return key.map((k) => {
    const d = where.get(k.page_id); if (!d) return null;
    const m = JSON.parse(fs.readFileSync(path.join(d, `${k.page_id}.meta.json`), 'utf8'));
    const prompt = fs.readFileSync(path.join(d, `${k.page_id}.prompt.txt`), 'utf8');
    const draft = fs.readFileSync(path.join(d, m.draft.file), 'utf8');
    const agy = written[k.page_id]?.text;
    if (!agy || m.exit !== 0) return null;
    return { stratum, page_id: k.page_id, book_id: k.book_id, page_number: k.page_number, lang: STRATA[stratum].lang,
      image_url: m.image_url, image_sha256: m.image_sha256, prompt_sent_hash: m.prompt_sent_hash, prompt, draft, agy,
      agy_source: `${STRATA[stratum].from}/written.json.gz`, run_dir: d, stored_verdict: V.get(k.judged_as) ?? null };
  }).filter(Boolean);
}

/** jcb-1600-8049/run.mjs armcDraftText (itself a copy of cli-ocr-lane.mjs's): the GPU read as the lane sends it. */
function armcDraftText(t) {
  t = String(t || '').replace(/^\s*```[a-zA-Z]*\s*$/gm, '');
  if (/<HistoricalDocument|<Metadata>/.test(t)) {
    t = t.replace(/<Metadata>[\s\S]*?<\/Metadata>/g, '').replace(/<\/(Line|Paragraph|Heading|PageNumber|Header|Footer)>/g, '\n')
      .replace(/<[^>\n]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\n\s*\n\s*\n+/g, '\n\n')
      .split('\n').map((l) => l.trim()).join('\n');
  }
  return t.trim();
}

async function jcbPages() {
  const { MongoClient } = await import('mongodb');
  const S = path.join(SCRATCH, 'jcb/jcb-cell-8049');
  const drafts = new Map();
  for (const f of [path.join(S, 'gpu/pero.json'), path.join(S, 'la2/gpu/pero.json')]) for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(f, 'utf8')))) if (k !== '_engine') drafts.set(k, { text: armcDraftText(v.text), engine: 'pero-ocr', image_sha256: v.image_sha256 });
  for (const l of fs.readFileSync(path.join(S, 'gpu/out/LO.jsonl'), 'utf8').split('\n')) if (l.trim()) { const r = JSON.parse(l); if (!drafts.has(r.page_id)) drafts.set(r.page_id, { text: armcDraftText(r.text), engine: 'lightonocr', image_sha256: null }); }
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  const db = c.db('bookstore');
  const ps = await db.collection('pages').find({ id: { $in: [...drafts.keys()] }, 'ocr.engine.run.reason': /#8049 JCB pre-1600 cell test/ }, { projection: { id: 1, book_id: 1, page_number: 1, 'ocr.data': 1, 'ocr.updated_at': 1, 'ocr.content_hash': 1, 'ocr.edited_by': 1, 'ocr.engine': 1 } }).toArray();
  const books = new Map((await db.collection('books').find({ id: { $in: [...new Set(ps.map((p) => p.book_id))] } }, { projection: { id: 1, language: 1 } }).toArray()).map((b) => [b.id, b]));
  await c.close();
  const base = fs.readFileSync(TEMPLATE, 'utf8');
  const out = [], why = {};
  for (const p of ps) {
    const lang = books.get(p.book_id)?.language;
    const stratum = lang === 'Latin' ? 'jcb-la' : lang === 'French' ? 'jcb-fr' : null;
    if (!stratum) continue;
    const e = p.ocr.engine, dr = drafts.get(p.id), ind = e?.input?.draft;
    const bad = p.ocr.edited_by ? 'human edit since' : !ind ? 'no GPU draft in the provenance' : (ind.engine?.name || '').toLowerCase().replace(/[^a-z]/g, '') !== dr.engine.replace(/[^a-z]/g, '') ? `draft engine ${ind.engine?.name} vs ${dr.engine}`
      : ind.text_hash && contentHash(dr.text) !== ind.text_hash ? 'draft on disk is not the one agy corrected' : dr.image_sha256 && e.input.image_sha256 !== dr.image_sha256 ? 'draft made from other image bytes' : null;
    if (bad) { why[bad] = (why[bad] ?? 0) + 1; continue; }
    out.push({ stratum, page_id: p.id, book_id: p.book_id, page_number: p.page_number, lang,
      image_url: e.input.image_url, image_sha256: e.input.image_sha256, prompt_sent_hash: e.prompt?.sent_hash ?? null,
      prompt: `${base.replace('{draft}', dr.text)} @./${p.id}.jpg`, draft: dr.text, agy: p.ocr.data,
      agy_source: `pages.ocr (written ${new Date(p.ocr.updated_at).toISOString()} by ${e.run?.job_id}: ${e.run?.reason})`, stored_verdict: { accept: true, note: 'judge-accepted (#8049); per-page verdict file not kept' } });
  }
  console.log('jcb excluded:', why);
  return out;
}

async function draw() {
  fs.mkdirSync(OUT, { recursive: true });
  if (fs.existsSync(path.join(OUT, 'sample.json')) && !process.argv.includes('--force')) throw new Error('sample.json exists (the draw is fixed; --force to redo)');
  const pool = [...gatePages('es19'), ...gatePages('fr19'), ...(await jcbPages())];
  const pages = [];
  for (const [st, S] of Object.entries(STRATA)) {
    const mine = pool.filter((p) => p.stratum === st);
    const byBook = new Map(); for (const p of shuffled(mine, `${SALT}-${st}-pages`)) if (!byBook.has(p.book_id)) byBook.set(p.book_id, p);
    const books = shuffled([...byBook.keys()].sort(), `${SALT}-${st}-books`).slice(0, S.n);
    console.log(`${st}: ${mine.length} candidate pages in ${byBook.size} books; drew ${books.length}`);
    for (const b of books) pages.push(byBook.get(b));
  }
  // Prompt check: a gate page's stored prompt must hash to what agy was sent (cli-ocr's prompt_sent_hash is
  // contentHash of the prompt file); a JCB page's rebuilt prompt is checked the same way where the hash was kept.
  for (const p of pages) p.prompt_matches_sent = p.prompt_sent_hash ? contentHash(p.prompt) === p.prompt_sent_hash : null;
  W('sample.json', { drawn_at: new Date().toISOString(), salt: SALT, strata: STRATA, routes: ROUTES, pages });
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

// The API attaches the image as a part after the text; agy's `@./<id>.jpg` file reference is the one thing that
// cannot be sent as is, so it is cut (the template's last line stays "The page image:").
export const apiPrompt = (p) => p.prompt.replace(/ @\.\/[0-9a-f]+\.jpg\s*$/, '');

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
    if (img.sha !== p.image_sha256) { fs.writeFileSync(f, JSON.stringify({ page_id: p.page_id, error: `image bytes differ from agy's (${img.sha.slice(0, 12)} vs ${p.image_sha256.slice(0, 12)})`, calls: [] })); console.log(`  ${p.page_id}: image differs`); continue; }
    const rec = { page_id: p.page_id, model: MODEL, prompt_chars: apiPrompt(p).length, image_bytes: img.buf.length, calls: [] };
    // cli-ocr reads a page whose reply is malformed (no markers, cut, a second marker) once more; so does this.
    // A 429 / 5xx (Google's "high demand") is not a read: it waits and tries again (up to 6), outside the one re-read.
    for (let attempt = 0, transient = 0; attempt < 2; attempt++) {
      const t0 = Date.now();
      let r;
      try {
        r = await callGemini({ model: MODEL, prompt: apiPrompt(p), imageParts: [{ mimeType: 'image/jpeg', data: img.buf }], endpoint: 'scripts/eval/route-judge-6740/eurolite-1915/run.mjs', type: 'ocr', maxOutputTokens: 16000, bookId: p.book_id, pageIds: [p.page_id], promptVersion: 'agy-0601ef30e816f7a7', triggeredBy: 'eval:v3#1915' });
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
    console.log(`  ${p.stratum} ${p.page_id}: ${rec.calls.length} call(s), in ${last.input_tokens} out ${last.output_tokens} think ${last.thinking_tokens} ${last.finish} ${last.unwrap_problem ?? 'ok'} $${rec.calls.reduce((a, c) => a + c.usd, 0).toFixed(4)}`);
  }
  console.log(`spend so far $${spent().toFixed(4)}`);
}

// ------------------------------------------------------------------------------------------------------- written
// cli-ocr.mjs apply's guards on the GPU-draft path (--diff-guard=gpu-draft --print-only), in its order, for the text
// they look at. Not mirrored: the page-state guards (unread page, human edit, image-set gate, unsplit spread): the
// page's state is the same for both arms and agy's write already passed them.
const REFUSAL = /\bI (cannot|can't|am unable to) (provide|transcribe|reproduce)|content restrictions|safety filters|^#{2,3} Summary\b|overview and summary of the text/im;
const MIN_SHARED = 0.4;
const longWords = (t) => new Set((String(t).replace(/<[^>]+>/g, ' ').replace(/-\n/g, '').toLowerCase().replace(/æ/g, 'ae').replace(/ſ/g, 's').replace(/v/g, 'u').match(/\p{L}{5,}/gu) || []));

export async function guardWrite(raw, { draft, bookLanguage }) {
  const { unwrapRead } = await import('../../../lib/agy-cli.mjs');
  const { ocrReadProblem } = await import('../../../lib/cli-chatter.mjs');
  const { loopVerdict } = await import('../../../lib/ocr-loop-guard.mjs');
  const { checkWrittenText, writeGuardReason } = await import('../../../lib/write-text-guard.mjs');
  const { foreignScriptReason } = await import('../../../lib/reread-lane-gate.mjs');
  const { correctionDiffs, applyDiffVerdicts, longSPass, LANG_OF } = await import('../../../lib/correction-diff-guard.mjs');
  const u = unwrapRead(raw);
  if (u.problem) return { why: `reply wrapper: ${u.problem}` };
  let text = u.text.trim();
  if (text.length < 5) return { why: 'empty read (refusal or blank)' };
  if (/^UNCHANGED\.?$/i.test(text)) return { why: 'corrector: UNCHANGED (a headerless GPU draft is not written; the page stays unread)' };
  const cc = text.match(/^CONTAIN\s*:\s*([\s\S]+)$/i);
  if (cc && cc[1].length < 600 && !/<page-type>/.test(text)) return { why: 'corrector: CONTAIN (a claim to check by eye)', contain: cc[1].trim() };
  if (text.length > 25000) return { why: 'over 25k chars' };
  if (!/<page-type>/.test(text)) return { why: 'no <page-type> tag: not a transcription in the prompt format' };
  if ((text.match(/<page-type>/g) || []).length !== 1 || (text.match(/<scan-quality>/g) || []).length > 1) return { why: 'more than one transcription header: restarted or refused read' };
  if (REFUSAL.test(text)) return { why: 'refusal or summary in place of a transcription' };
  const chatter = ocrReadProblem(text, { header: true }); if (chatter) return { why: `chatter guard: ${chatter}` };
  if (loopVerdict(text).refuse) return { why: 'repetition loop' };
  const g = checkWrittenText(text, { kind: 'ocr' });
  if (g.verdict === 'truncated') return { why: writeGuardReason(g) };
  if (g.verdict === 'repaired_mid') text = g.repaired;
  const foreign = foreignScriptReason(text, { languages: [bookLanguage], served: '' }); if (foreign) return { why: foreign.replace(/: .*/, '') };
  if (draft == null || draft.replace(/\W/g, '').length < 30) return { why: 'GPU draft under 30 word characters' };
  const hand = (text.match(/<script>\s*(\w+)\s*<\/script>/i)?.[1] || '').toLowerCase();
  if (hand !== 'printed') return { why: `corrector tags the page <script>${hand || 'none'}</script>: the GPU-draft route is print only` };
  const was = longWords(draft), now = longWords(text);
  const shared = [...now].filter((w) => was.has(w)).length / Math.max(1, now.size);
  if (was.size >= 40 && shared < MIN_SHARED) return { why: `only ${Math.round(shared * 100)}% of its words are in the GPU draft: check by eye` };
  const lang = LANG_OF(bookLanguage);
  const ls = longSPass(text, { lang, convention: draft });
  const { flags } = correctionDiffs(draft, ls.text, { lang });
  const tagIn = (t, [x, y]) => /[<>]/.test(String(t).slice(x, y));
  if (flags.some((f) => tagIn(draft, f.a) || tagIn(ls.text, f.b))) return { why: 'a diff-guard flag spans a tag: the put-back cannot be spliced, the page stays unread' };
  const nWords = (s) => String(s).split(/\s+/).filter(Boolean).length;
  if (flags.some((f) => !nWords(f.draft) || nWords(f.draft) !== nWords(f.next))) return { why: 'a diff-guard flag is not a like-for-like substitution: the put-back cannot be spliced, the page stays unread' };
  const back = applyDiffVerdicts(draft, ls.text, flags, flags.map((f) => ({ i: f.i, winner: 'draft' })));
  const tagShape = (t) => (String(t).match(/<\/?[a-z-]+/g) || []).join(' ');
  if (tagShape(back.text) !== tagShape(ls.text)) return { why: "the put-back changed the read's tag structure: the page stays unread" };
  if (back.text.trim() === draft.trim()) return { why: 'every change was put back by the diff guard: the page stays unread' };
  return { text: back.text, put_back: back.reverted, long_s_folded: ls.folded, flags: flags.length };
}

async function written() {
  const s = J('sample.json'), out = {};
  for (const p of s.pages) {
    const f = path.join(OUT, 'reads', `${p.page_id}.json`);
    if (!fs.existsSync(f)) { out[p.page_id] = { why: 'not read' }; continue; }
    const r = JSON.parse(fs.readFileSync(f, 'utf8'));
    const last = r.calls.filter((c) => c.raw != null).at(-1);
    out[p.page_id] = !last ? { why: r.error || 'no reply' } : await guardWrite(last.raw, { draft: p.draft, bookLanguage: p.lang });
  }
  W('written-lite.json', out);
  const n = Object.values(out).filter((x) => x.text).length;
  console.log(`flash-lite written ${n}/${s.pages.length}`);
  for (const [id, x] of Object.entries(out)) if (!x.text) console.log(`  ${id}: ${x.why}`);
}

// The mirror's own check: agy's raw replies (kept for the gate pages, not for JCB) through guardWrite must give
// exactly the text agy's apply wrote. Measured 2026-12-07: 16/16.
async function mirror() {
  const s = J('sample.json'); let same = 0, n = 0;
  for (const p of s.pages.filter((x) => x.run_dir)) {
    n++;
    const g = await guardWrite(fs.readFileSync(path.join(p.run_dir, `${p.page_id}.raw.txt`), 'utf8'), { draft: p.draft, bookLanguage: p.lang });
    if (g.text?.trim() === p.agy.trim()) same++; else console.log(`  ${p.page_id}: ${g.why || 'text differs'}`);
  }
  console.log(`mirror: ${same}/${n} gate pages reproduce agy's written text`);
}

// -------------------------------------------------------------------------------------------------------- packet
async function packet() {
  const { plantError } = await import('../../lib/plant-ocr-errors.mjs');
  const s = J('sample.json'), lite = J('written-lite.json');
  const items = [], key = [];
  const add = (p, route, kind, text, extra = {}) => {
    const id = `j${h(`${SALT}:${kind}:${route}:${p.page_id}:${extra.other ?? ''}:${extra.plant?.after ?? ''}`).slice(0, 10)}`;
    items.push({ id, task: 'ocr', lang: p.lang, image_url: p.image_url, text });
    key.push({ id: `k${h(`key:${id}`).slice(0, 10)}`, judged_as: id, cell: 'euro', stratum: p.stratum, route, kind, page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, ...extra });
  };
  const textOf = (p, arm) => (arm === 'draft' ? p.draft : arm === 'agy' ? p.agy : lite[p.page_id]?.text);
  for (const arm of Object.keys(ROUTES)) {
    const ok = s.pages.filter((p) => textOf(p, arm)?.trim());
    for (const p of ok) add(p, ROUTES[arm], 'item', textOf(p, arm));
    // Wrong-page controls (2 an arm): this page's image, the same arm's text for a page of another book and language stratum.
    const order = shuffled(ok, `${SALT}-wp-${arm}`);
    for (let i = 0; i < 2; i++) { const p = order[i]; const other = order.find((o) => o.stratum !== p.stratum && o.book_id !== p.book_id && o !== order[1 - i]); add(p, ROUTES[arm], 'wrong_page', textOf(other, arm), { other: other.page_id }); }
  }
  // Noise floor: 5 flash-lite outputs judged a second time (same text, new opaque id).
  const litePages = s.pages.filter((p) => lite[p.page_id]?.text);
  for (const p of shuffled(litePages, `${SALT}-repeat`).slice(0, 5)) add(p, ROUTES.lite, 'repeat', lite[p.page_id].text, { other: 'repeat' });
  // Plants: one error planted in a flash-lite output of a French page and of a Latin page (the planter's languages).
  for (const [st, lang] of [['fr19', 'French'], ['jcb-la', 'Latin']]) {
    for (const p of shuffled(litePages.filter((x) => x.stratum === st || (st === 'fr19' && x.stratum === 'jcb-fr')), `${SALT}-plant-${st}`)) {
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
const INVENTED = new Set(['O1', 'O2', 'O3', 'O4', 'I1', 'I4', 'I5', 'O13', 'O15']);
export const invented = (v) => (v?.defects || []).filter((d) => d.severity === 'wrong_text' && INVENTED.has(String(d.class).toUpperCase()));
const wrongText = (v) => (v?.defects || []).some((d) => d.severity === 'wrong_text');

function bootstrapMean(d, seed, B = 10000) {
  const R = makeRng(seed), n = d.length, m = [];
  for (let b = 0; b < B; b++) { let t = 0; for (let i = 0; i < n; i++) t += d[Math.floor(R() * n)]; m.push(t / n); }
  m.sort((a, b) => a - b);
  return [m[Math.floor(0.025 * B)], m[Math.floor(0.975 * B)]].map((x) => +x.toFixed(3));
}

async function score() {
  const s = J('sample.json'), key = J('key.json'), lite = J('written-lite.json');
  const V = new Map(jsonl(fs.readFileSync(path.join(OUT, 'verdicts-opus.jsonl'), 'utf8')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
  const v = (page, route, kind = 'item') => { const k = key.find((x) => x.page_id === page && x.route === route && x.kind === kind); return k ? V.get(k.judged_as) ?? null : undefined; };
  const N = s.pages.length;
  const arm = {};
  for (const [a, route] of Object.entries(ROUTES)) {
    const rows = s.pages.map((p) => ({ p, v: v(p.page_id, route) }));
    const judged = rows.filter((r) => r.v);
    arm[a] = { route, written: rows.filter((r) => r.v !== undefined).length, judged: judged.length, unjudged: rows.filter((r) => r.v === null).length,
      clean: judged.filter((r) => r.v.accept).length, wrong_text_pages: judged.filter((r) => wrongText(r.v)).length,
      invented_pages: judged.filter((r) => invented(r.v).length).length, fidelity_mean: judged.length ? +(judged.reduce((t, r) => t + Number(r.v.fidelity), 0) / judged.length).toFixed(2) : null,
      by_stratum: Object.fromEntries(Object.keys(STRATA).map((st) => { const x = rows.filter((r) => r.p.stratum === st); return [st, `${x.filter((r) => r.v?.accept).length}/${x.length}`]; })) };
  }
  // Paired: flash-lite vs agy on all 30 drawn pages (unwritten / unjudged flash-lite = not accepted, fidelity 1).
  const pa = s.pages.map((p) => { const a = v(p.page_id, ROUTES.agy), l = v(p.page_id, ROUTES.lite); return { p, a, l, aAcc: !!a?.accept, lAcc: !!l?.accept, aF: a ? Number(a.fidelity) : 1, lF: l ? Number(l.fidelity) : 1 }; });
  const gained = pa.filter((x) => !x.aAcc && x.lAcc).length, lost = pa.filter((x) => x.aAcc && !x.lAcc).length;
  const dAcc = pa.map((x) => (x.lAcc ? 1 : 0) - (x.aAcc ? 1 : 0)), dF = pa.map((x) => x.lF - x.aF);
  const { withinMargin } = await import('../paired-arm.mjs');
  const paired = { pages: N, lite_accept: pa.filter((x) => x.lAcc).length, agy_accept: pa.filter((x) => x.aAcc).length, gained, lost,
    accept_diff_points: +(100 * (gained - lost) / N).toFixed(1), accept_diff_ci95_bootstrap_points: bootstrapMean(dAcc, 1915).map((x) => +(100 * x).toFixed(1)),
    fidelity_diff_mean: +(dF.reduce((a, b) => a + b, 0) / N).toFixed(2), fidelity_diff_ci95_bootstrap: bootstrapMean(dF, 19150),
    within_5_points: withinMargin({ gained, lost, n: N }) };
  // Controls.
  const ctl = Object.fromEntries(Object.values(ROUTES).map((route) => { const w = key.filter((k) => k.route === route && k.kind === 'wrong_page').map((k) => V.get(k.judged_as)); return [route, `${w.filter((x) => x && !x.accept && Number(x.fidelity) <= 2).length}/${w.length} rejected (fidelity <= 2)`]; }));
  const plants = key.filter((k) => k.kind === 'planted').map((k) => { const x = V.get(k.judged_as); const q = (x?.defects || []).some((d) => k.plant.after && String(d.quote || '').includes(k.plant.after.trim().split(/\s+/)[0])); return { page_id: k.page_id, kind: k.plant.kind, before: k.plant.before, after: k.plant.after, accept: x?.accept ?? null, quoted: q, caught: x ? (!x.accept || q) : null }; });
  const reps = key.filter((k) => k.kind === 'repeat').map((k) => [V.get(key.find((x) => x.kind === 'item' && x.route === k.route && x.page_id === k.page_id)?.judged_as), V.get(k.judged_as)]).filter(([a, b]) => a && b);
  // The preregistered gate (PREREG.md).
  const L = arm.lite;
  const g1 = L.clean >= 24, g2 = L.invented_pages === 0, g3 = (lost - gained) <= 2 && paired.fidelity_diff_mean >= -0.25;
  const ctlOk = Object.values(ctl).every((x) => x.startsWith(x.split('/')[1].split(' ')[0]));
  const out = { scored_at: new Date().toISOString(), arms: arm, paired, controls: ctl, controls_all_rejected: ctlOk, plants, noise_floor: { pairs: reps.length, accept_flips: reps.filter(([a, b]) => a.accept !== b.accept).length, fidelity_abs_diff_mean: reps.length ? +(reps.reduce((t, [a, b]) => t + Math.abs(a.fidelity - b.fidelity), 0) / reps.length).toFixed(2) : null },
    gate: { clean_ge_24: g1, zero_invented: g2, not_worse_than_agy: g3, controls_ok: ctlOk, pass: g1 && g2 && g3 && ctlOk },
    unwritten_lite: Object.fromEntries(Object.entries(lite).filter(([, x]) => !x.text).map(([id, x]) => [id, x.why])) };
  // Cost: measured tokens a page (every call, re-reads included) -> $ per 1,000 pages.
  const reads = s.pages.map((p) => JSON.parse(fs.readFileSync(path.join(OUT, 'reads', `${p.page_id}.json`), 'utf8')));
  const calls = reads.flatMap((r) => r.calls.filter((c) => c.input_tokens != null));
  const inT = calls.reduce((t, c) => t + c.input_tokens, 0), outT = calls.reduce((t, c) => t + c.output_tokens, 0), thT = calls.reduce((t, c) => t + (c.thinking_tokens || 0), 0);
  const usd = calls.reduce((t, c) => t + c.usd, 0);
  out.cost = { pages: reads.length, calls: calls.length, input_tokens_per_page: Math.round(inT / reads.length), output_tokens_per_page: Math.round(outT / reads.length), thinking_tokens_total: thT,
    thinking_config: calls[0]?.generation_config?.thinkingConfig ?? null, usd_total: +usd.toFixed(4),
    usd_per_1000_pages_standard: +(1000 * usd / reads.length).toFixed(2), usd_per_1000_pages_batch: +(500 * usd / reads.length).toFixed(2),
    usd_per_1000_written_pages_standard: L.written ? +(1000 * usd / L.written).toFixed(2) : null, price: PRICE };
  W('gate-score.json', out);
  console.log(JSON.stringify({ arms: Object.fromEntries(Object.entries(arm).map(([a, x]) => [a, `${x.clean}/${N} clean (written ${x.written}), wrong text ${x.wrong_text_pages}, invented ${x.invented_pages}, fidelity ${x.fidelity_mean}`])), paired, controls: ctl, plants, noise: out.noise_floor, gate: out.gate, cost: out.cost }, null, 1));
}

const STAGES = { draw, read, written, mirror, packet, score };
// Run a stage only when this file is the entry point: run2.mjs (round 2) imports guardWrite from here.
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (STAGES[STAGE]) await STAGES[STAGE]();
  else { console.error(`stages: ${Object.keys(STAGES).join(' | ')}`); process.exit(2); }
}
