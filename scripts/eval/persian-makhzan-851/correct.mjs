#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/persian-cell2-851/two-read.mjs (#921: sealed Opus claude -p, page + 4 strips,
// live OCR prompt + PERSIAN_INSTRUCTION, sentinels, one retry) and scripts/eval/paddle-correct-6561/batch/prompt.mjs
// (draftBlock). Neither fits as is: two-read reads from nothing, and draftBlock says "column by column" (a Chinese draft).
// This is arm (b) of the #851 test 3 preregistration: the MAKHZAN reader's page text as a draft, corrected by Opus.
/**
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/persian-makhzan-851/correct.mjs \
 *        --cell-dir=<dir with selection.json and img/> --drafts=<arm (a) dir> --out=DIR [--concurrency=2] [--limit=N]
 *
 * Writes DIR/<page_id>.txt|.meta.json (meta carries the draft hash, the prompt hash and training_data). Re-running
 * skips pages done. A usage-limit reply stops the run (exit 3). Nothing is written to the database or to R2.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { claudeCall } from '../../batch/claude-ocr.mjs';
import { ocrReadProblem, unwrapSentinels, OCR_SENTINEL_INSTRUCTION } from '../../lib/cli-chatter.mjs';
import { liveOcrPrompt } from '../../lib/live-ocr-prompt.mjs';
import { PERSIAN_INSTRUCTION } from '../route-judge-6740/persian-cell2-851/two-read.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const CELL = path.resolve(arg('cell-dir') ?? '.');
const DRAFTS = path.resolve(arg('drafts') ?? '.');
const OUT = path.resolve(arg('out') ?? '.');
const CONCURRENCY = Math.max(1, Math.min(4, Number(arg('concurrency') || 2)));
const LIMIT = Number(arg('limit') || Infinity);
const MODEL = 'opus';
const STRIPS = 4, OVERLAP = 0.06;
export const TRAINING_DATA = 'OpenITI MAKHZAN (CC BY-NC-SA 4.0)';
const sha = (s) => createHash('sha256').update(s).digest('hex');

// paddle-correct-6561 draftBlock, with "column by column" made "line by line" and the engine named for what it is.
export const draftBlockLines = (draft) => `
**Draft transcription from another OCR engine.** Below, between ===DRAFT=== and ===END DRAFT===, is a draft transcription of this same page made by a different OCR engine (a line reader: one draft line for each line it found, in the order its line finder put them; it writes no tags, so margins and glosses may be mixed into the body). It may contain misread characters, missing or extra characters, lines out of order or text repeated. The IMAGE is the authority: check the draft against the image line by line, keep what the image confirms, correct what it does not, add what the draft left out, and remove anything the page does not print. Do not change a character that the image supports, even where another character would be more usual. Return the complete corrected transcription in the format described above, not a list of changes.
===DRAFT===
${String(draft).trim()}
===END DRAFT===
`;

// two-read.mjs readInstruction, unchanged.
const readInstruction = () => '\n\n**This call: one page, as five image files in this folder.** `page.jpg` is the whole page (use it for the layout: columns, margins, the order of blocks). `s1.jpg` … `s4.jpg` are overlapping horizontal strips of the same page, top to bottom, at full resolution: READ THE TEXT FROM THE STRIPS. A line that falls in the overlap of two strips appears in both: transcribe it once. Open every file with the Read tool before you answer. Transcribe the page in the format above. '
  + OCR_SENTINEL_INSTRUCTION + '\n';

async function cutStrips(buf, dir) {
  const sharp = (await import('sharp')).default;
  const { width: W, height: H } = await sharp(buf).metadata();
  fs.writeFileSync(path.join(dir, 'page.jpg'), buf);
  const step = Math.ceil(H / STRIPS), ov = Math.round(H * OVERLAP);
  for (let k = 0; k < STRIPS; k++) {
    const top = Math.max(0, k * step - ov), bottom = Math.min(H, (k + 1) * step + ov);
    fs.writeFileSync(path.join(dir, `s${k + 1}.jpg`), await sharp(buf).extract({ left: 0, top, width: W, height: bottom - top }).jpeg({ quality: 92 }).toBuffer());
  }
  return { width: W, height: H, strips: STRIPS, overlap_px: ov };
}

async function main() {
  const sel = JSON.parse(fs.readFileSync(path.join(CELL, 'selection.json'), 'utf8'));
  const pages = ['print', 'manuscript'].flatMap((c) => sel[c].map((p) => ({ ...p, cell: c })));
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const { base, ref } = await liveOcrPrompt(client.db('bookstore'), PERSIAN_INSTRUCTION);
  await client.close();
  fs.mkdirSync(path.join(OUT, 'prompts'), { recursive: true });
  const template = base + draftBlockLines('') + readInstruction();
  const tHash = sha(template).slice(0, 16);
  fs.writeFileSync(path.join(OUT, 'prompts', `${tHash}.txt`), template);
  fs.writeFileSync(path.join(OUT, 'prompt-ref.json'), JSON.stringify({ ...ref, slot: 'PERSIAN_INSTRUCTION', draft_block: 'draftBlockLines', template_hash_empty_draft: tHash }));
  const done = (p) => fs.existsSync(path.join(OUT, `${p.page_id}.meta.json`));
  const todo = pages.filter((p) => !done(p)).slice(0, LIMIT);
  console.log(`${pages.length} pages; ${todo.length} to correct; ${CONCURRENCY} at a time; prompt ${ref.name} v${ref.version} + Persian slot + line draft (${tHash})`);
  const sealRoot = path.join(process.env.TMPDIR || os.tmpdir(), 'persian-makhzan-correct-851');
  let stop = null;

  const write = (p, text, meta) => {
    fs.writeFileSync(path.join(OUT, `${p.page_id}.txt`), text);
    fs.writeFileSync(path.join(OUT, `${p.page_id}.meta.json`), JSON.stringify({ page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, cell: p.cell, model_requested: MODEL, template_hash: tHash, training_data: TRAINING_DATA, ...meta, chars: text.length }, null, 1));
  };
  const one = async (p) => {
    const buf = fs.readFileSync(path.join(CELL, 'img', `${p.page_id}.jpg`));
    let draft = '';
    try { draft = fs.readFileSync(path.join(DRAFTS, `${p.page_id}.txt`), 'utf8').trim(); } catch { /* none */ }
    const image = { image_file: `img/${p.page_id}.jpg`, image_sha256: sha(buf), draft_sha256: sha(draft), draft_chars: draft.length };
    if (!draft) { write(p, '', { exit: 1, error_class: 'no draft', ...image }); return; }
    const prompt = base + draftBlockLines(draft) + readInstruction();
    let last;
    for (let attempt = 0; attempt < 2 && !stop; attempt++) {
      const dir = path.join(sealRoot, `${p.page_id}-${attempt}`);
      fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
      const geom = await cutStrips(buf, dir);
      const r = await claudeCall(prompt, MODEL, dir);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.appendFileSync(path.join(OUT, 'calls.jsonl'), JSON.stringify({ ts: new Date().toISOString(), page_id: p.page_id, attempt, model: r.model, secs: Math.round(r.secs), cls: r.cls, usage: r.usage }) + '\n');
      if (r.cls === 'usage_limit') { stop = `usage limit: ${r.err || String(r.text).slice(0, 200)}`; return; }
      const u = unwrapSentinels(r.text);
      const text = u.inside ?? '';
      const problem = r.cls || (u.inside == null ? 'no BEGIN marker' : !u.closed ? 'cut before END' : u.outside ? 'text outside the markers' : ocrReadProblem(text));
      last = { text, problem, model: r.model, secs: Math.round(r.secs), usage: r.usage, geom, attempts: attempt + 1 };
      if (!problem) break;
    }
    if (stop) return;
    write(p, last.problem ? '' : last.text, { exit: last.problem ? 1 : 0, error_class: last.problem || null, model: last.model, secs: last.secs, attempts: last.attempts, usage: last.usage, strips: last.geom, ...image });
    console.log(`  ${p.cell} ${p.page_id}: ${last.problem || `${last.text.length} chars`} (${last.secs}s)`);
  };
  const queue = [...todo];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => { while (queue.length && !stop) await one(queue.shift()); }));
  if (stop) { console.error(`STOPPED: ${stop}`); process.exit(3); }
  console.log('done');
}

if (import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1] ?? '').href) await main();
