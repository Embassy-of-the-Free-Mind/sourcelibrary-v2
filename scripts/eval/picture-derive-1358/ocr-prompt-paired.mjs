#!/usr/bin/env node
/**
 * PRIOR ART: scripts/batch/cli-ocr.mjs is the live agy read (prompt from Mongo, the read-file-7558 image line, the gate and
 * the narrow read_file agent); this runs that call shape twice per page with two prompts and stores both replies, which
 * cli-ocr cannot do (it writes the page). scripts/eval/ocr-plain-7966/run.mjs tests prompt LOAD against accuracy, not
 * whether one rule changes the image descriptions.
 *
 * Step 5 of #1358: the paired test of the candidate OCR prompt (prompts/ocr/standard-ocr-v19-4-picture-text-candidate.md)
 * against the live one, on agy gemini-3.8-flash-low. The candidate differs from the live prompt in two lines only (the
 * <image-desc> rule and rule 6); it is built here from the live text by replacing exactly those two lines, so nothing else
 * can differ. Pages: one per book, from pages that already carry an OCR-read picture (detection_source 'ocr_tag'),
 * seeded. A third arm re-reads the first 10 pages with the live prompt: the run-to-run noise floor for "unchanged".
 * Writes nothing to production; replies -> DIR/ocr-paired/replies.jsonl (resumable). Analysis: ocr-prompt-paired.py.
 *
 *   AGY_HOME=/root/.agy-milo node --env-file=… scripts/eval/picture-derive-1358/ocr-prompt-paired.mjs --live=<file> [--n=40]
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import path from 'node:path';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { agyCall, CLI_SAFE_ARGS, installToolGate, installNarrowAgent, unwrapRead, OCR_READ_FILE_INSTRUCTION } from '../../lib/agy-cli.mjs';
import { OCR_SENTINEL_INSTRUCTION } from '../../lib/cli-chatter.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const DIR = path.resolve(ROOT, arg('dir', 'scripts/output/picture-derive-1358'), 'ocr-paired');
fs.mkdirSync(DIR, { recursive: true });
const OUT = path.join(DIR, 'replies.jsonl');
const CALL_LOG = path.resolve(ROOT, process.env.DERIVE_AGY_LOG || 'scripts/output/picture-derive-1358/agy-calls.jsonl');
const CAP = Number(process.env.DERIVE_AGY_CAP || 1200);
const MODEL = 'gemini-3.8-flash-low';
if (!process.env.AGY_HOME) throw new Error('needs AGY_HOME (the pool to draw)');

const live = fs.readFileSync(arg('live'), 'utf8');
const cand = fs.readFileSync(path.join(ROOT, 'prompts/ocr/standard-ocr-v19-4-picture-text-candidate.md'), 'utf8');
const ruleLine = (t, re) => t.split('\n').find((l) => re.test(l));
const DESC = /^- <image-desc size=/;
const SIX = /^6\. Describe any images/;
let candidate = live;
for (const re of [DESC, SIX]) {
  const a = ruleLine(live, re), b = ruleLine(cand, re);
  if (!a || !b) throw new Error(`rule line ${re} missing`);
  candidate = candidate.replace(a, b);
}
if (candidate === live) throw new Error('candidate equals live');

const prompts = { live, candidate };
const done = new Set(fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => { const j = JSON.parse(l); return `${j.page_id}:${j.arm}`; }) : []);
const calls = () => { try { return fs.readFileSync(CALL_LOG, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };

function rand(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }

const c = await MongoClient.connect(process.env.MONGODB_URI);
const db = c.db('bookstore');
const rows = await db.collection('gallery_images').find({ detection_source: 'ocr_tag', book_visible: true, gallery_quality: { $gte: 0.5 } },
  { projection: { page_id: 1, book_id: 1, type: 1 } }).toArray();
const r = rand(13585);
rows.sort((a, b) => (a.page_id < b.page_id ? -1 : 1));
for (let i = rows.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [rows[i], rows[j]] = [rows[j], rows[i]]; }
const seen = new Set(), picked = [];
for (const x of rows) { if (picked.length >= Number(arg('n', '40'))) break; if (seen.has(x.book_id)) continue; seen.add(x.book_id); picked.push(x); }
const pages = await db.collection('pages').find({ id: { $in: picked.map((x) => x.page_id) } }, { projection: { id: 1, book_id: 1, page_number: 1, archived_photo: 1, photo: 1, cropped_photo: 1, split_from_spread: 1, enhanced_photo: 1, photo_original: 1 } }).toArray();
await c.close();
const byId = new Map(pages.map((p) => [p.id, p]));
const jobs = [];
picked.forEach((x, i) => {
  const p = byId.get(x.page_id); if (!p) return;
  for (const arm of ['live', 'candidate', ...(i < 10 ? ['live_repeat'] : [])]) if (!done.has(`${p.id}:${arm}`)) jobs.push({ p, arm, type: x.type });
});
console.log(`${picked.length} pages, ${jobs.length} reads to do; agy calls so far ${calls()} of ${CAP}`);

async function read({ p, arm, type }) {
  const url = getPageSource(p);
  if (!url) return console.log(`  ${p.id}: no usable image`);
  const res = await fetch(url);
  if (!res.ok) return console.log(`  ${p.id}: image ${res.status}`);
  const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'agy-ocrpair-'));
  fs.writeFileSync(path.join(ws, 'page.jpg'), Buffer.from(await res.arrayBuffer()));
  installToolGate(ws, { task: 'ocr' });
  const agent = installNarrowAgent(ws, 'ocr');
  const prompt = prompts[arm === 'live_repeat' ? 'live' : arm] + `\n\nThe page image to transcribe is the file ./page.jpg in this directory. ${OCR_READ_FILE_INSTRUCTION} Then transcribe it in the format above. ${OCR_SENTINEL_INSTRUCTION}\n`;
  const out = await agyCall(['-p', prompt, '--model', MODEL, ...agent, ...CLI_SAFE_ARGS], ws);
  fs.rmSync(ws, { recursive: true, force: true });
  fs.appendFileSync(CALL_LOG, JSON.stringify({ at: new Date().toISOString(), step: 'ocr-paired', model: MODEL, calls: 1, cls: out.cls ?? null, secs: out.secs, usage: out.usage ?? null }) + '\n');
  if (out.cls === 'quota') throw new Error(`quota: ${out.err}`);
  const { text, problem } = unwrapRead(out.text);
  fs.appendFileSync(OUT, JSON.stringify({ page_id: p.id, book_id: p.book_id, page_number: p.page_number, picture_type: type, arm, cls: out.cls ?? null, problem, text }) + '\n');
  console.log(`  ${p.id} ${arm}: ${text.length} chars${problem ? ` (${problem})` : ''}`);
}
let stop = null;
async function worker() {
  while (jobs.length && !stop) {
    if (calls() >= CAP) { stop = `cap ${CAP}`; break; }
    try { await read(jobs.shift()); } catch (e) { stop = e.message; }
  }
}
await Promise.all(Array.from({ length: Number(arg('concurrency', '4')) }, worker));
console.log(stop ? `STOPPED: ${stop}` : 'done');
