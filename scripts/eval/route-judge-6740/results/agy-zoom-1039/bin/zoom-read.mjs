// PRIOR ART: scripts/batch/cli-ocr.mjs `read` (one image a call, or N pages a call; no way to send one page as several
// images) — this reuses its agy call path (agyCall, the tool gate, the page-reader agent, the sentinels) and writes
// its read-dir format (<page_id>.txt / .raw.txt / .meta.json, prompt-ref.json) with `prompt_sent_file`, so
// `cli-ocr.mjs apply --out=<dir>` can write a read through the one page-text writer.
//
// Eval only (#1039). Two arms of "agy reads a glossed incunable from enlarged tiles":
//   Z1  one call a page: the whole leaf (page.jpg) + COLSxROWS full-resolution tiles, base prompt + prompts/Z1.md.
//   Z2  one call a tile with prompts/Z2-tile.md, then one stitch call: the whole leaf + the tile texts, base prompt +
//       prompts/Z2-stitch.md.
// The base prompt is the one the kept agy arm was sent (its prompt-base.txt), so the arms differ only in what is shown.
// Every call: --print-timeout 300 s (the live setting); a timeout, an empty reply or a reply without markers is
// recorded and retried ONCE. Usage:
//   node --env-file=… zoom-read.mjs --arm=Z1 --ids=ids.json --kept=<kept agy read dir> --out=DIR [--grid=3x4] [--conc=2]
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { agyCall, agyUsage, installToolGate, installNarrowAgent, gateCalls, gateReads, unwrapRead, CLI_SAFE_ARGS, cliExitCode } from '../../../../../lib/agy-cli.mjs';
import { OCR_SENTINEL_INSTRUCTION, ocrReadProblem } from '../../../../../lib/cli-chatter.mjs';
import { checkWrittenText } from '../../../../../lib/write-text-guard.mjs';
import { contentHash } from '../../../../../lib/write-provenance.mjs';
import { writeTiles, gridWords } from './tiles.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const ARM = arg('arm'), OUT = path.resolve(arg('out')), KEPT = path.resolve(arg('kept'));
const [COLS, ROWS] = arg('grid', '3x4').split('x').map(Number);
const MODEL = arg('model', 'gemini-3.8-flash-low'), CONC = Number(arg('conc', 2));
const ids = JSON.parse(fs.readFileSync(arg('ids'), 'utf8')).map((x) => x.id || x);
if (!['Z1', 'Z2'].includes(ARM) || !arg('out') || !arg('kept')) { console.error('usage: zoom-read.mjs --arm=Z1|Z2 --ids=F --kept=DIR --out=DIR'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const base = fs.readFileSync(path.join(KEPT, 'prompt-base.txt'), 'utf8');
const ref = JSON.parse(fs.readFileSync(path.join(KEPT, 'prompt-ref.json'), 'utf8'));
const prompt = (f) => fs.readFileSync(path.join(HERE, '..', 'prompts', f), 'utf8').trim();
fs.writeFileSync(path.join(OUT, 'prompt-base.txt'), base);
fs.writeFileSync(path.join(OUT, 'prompt-ref.json'), JSON.stringify({ ...ref, name: `${ref.name} + ${ARM} zoom (#1039)`, zoom: { arm: ARM, grid: `${COLS}x${ROWS}`, overlap: 0.1 } }));
const VERSION = spawnSync('agy', ['--version'], { encoding: 'utf8' }).stdout.trim();
const CALLS = path.join(OUT, 'calls.jsonl');
const IMG = path.join(process.env.JOB_SCRATCH || OUT, 'img');
fs.mkdirSync(IMG, { recursive: true });

async function leaf(id) {
  const km = JSON.parse(fs.readFileSync(path.join(KEPT, `${id}.meta.json`), 'utf8'));
  const f = path.join(IMG, `${id}.jpg`);
  if (!fs.existsSync(f)) fs.writeFileSync(f, Buffer.from(await (await fetch(km.image_url)).arrayBuffer()));
  const buf = fs.readFileSync(f), sha = createHash('sha256').update(buf).digest('hex');
  if (sha !== km.image_sha256) throw new Error(`${id}: image bytes differ from the kept read's (${sha.slice(0, 12)} vs ${km.image_sha256.slice(0, 12)})`);
  return { km, buf, sha };
}

/** One gated agy call in `ws`, retried once on a timeout / empty / unmarked reply. Every attempt is a calls.jsonl row. */
async function call(sent, ws, tag, id) {
  const gateLog = installToolGate(ws);
  const agentArgs = installNarrowAgent(ws);
  const attempts = [];
  let r, text = '', problem = null;
  for (let t = 0; t < 2; t++) {
    try { fs.rmSync(gateLog); } catch { /* first attempt */ }
    r = await agyCall(['-p', sent, '--model', MODEL, ...agentArgs, ...CLI_SAFE_ARGS], ws);
    if (r.not_called || r.cls === 'quota') { console.log(`QUOTA at ${tag} ${id}: ${r.err}`); process.exit(3); }
    ({ text, problem } = unwrapRead(r.text));
    const row = { id, tag, attempt: t + 1, secs: Math.round(r.secs * 10) / 10, cls: r.cls, problem, chars: text.length, usage: agyUsage(r.usage), tool_calls: gateCalls(gateLog), opened: gateReads(gateLog).map((p) => path.basename(p)), at: new Date().toISOString() };
    fs.appendFileSync(CALLS, JSON.stringify(row) + '\n');
    attempts.push(row);
    if (!r.cls && !problem && text.trim()) break;
    console.log(`  ${tag} ${id}: ${r.cls || problem || 'empty'} after ${Math.round(r.secs)}s${t === 0 ? ', retrying once' : ''}`);
  }
  return { r, text, problem, attempts };
}

function writeRead(id, km, img, sent, res, t0, extra) {
  const { r, text, problem, attempts } = res;
  fs.writeFileSync(path.join(OUT, `${id}.raw.txt`), r.text);
  fs.writeFileSync(path.join(OUT, `${id}.txt`), text);
  fs.writeFileSync(path.join(OUT, `${id}.prompt.txt`), sent);
  const meta = {
    page_id: id, book_id: km.book_id, page_number: km.page_number, cli: 'agy', cli_version: VERSION, model: MODEL,
    started_at: t0.toISOString(), finished_at: new Date().toISOString(), exit: cliExitCode(r), error_class: r.cls,
    chars: text.length, nudged: false, rereads: attempts.length - 1, calls: extra.calls, usage: extra.usage,
    chatter: text ? ocrReadProblem(text, { header: true }) : null, write_guard: text ? checkWrittenText(text, { kind: 'ocr' }).verdict : null,
    prompt_variant: `zoom-${ARM}-1039`, agent: 'page-reader', wrapper: problem, tool_calls: attempts.at(-1).tool_calls,
    image_url: km.image_url, image_bytes: img.buf.length, image_sha256: img.sha,
    prompt_sent_chars: sent.length, prompt_sent_hash: contentHash(sent), prompt_sent_file: `${id}.prompt.txt`, stderr_tail: r.err,
    zoom: { arm: ARM, grid: `${COLS}x${ROWS}`, overlap: 0.1, images_per_call: extra.images, seconds: extra.seconds, timeouts: extra.timeouts, opened: attempts.at(-1).opened },
  };
  fs.writeFileSync(path.join(OUT, `${id}.meta.json`), JSON.stringify(meta, null, 1));
  return meta;
}

const tileFiles = () => Array.from({ length: COLS * ROWS }, (_, i) => `./t${String(i + 1).padStart(2, '0')}.jpg`);
const sum = (as, f) => as.reduce((s, a) => s + (f(a) || 0), 0);

async function z1(id) {
  const img = await leaf(id); const t0 = new Date();
  const ws = path.join(OUT, `ws-${id}`); fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(ws, 'page.jpg'), img.buf);
  await writeTiles(img.buf, ws, { cols: COLS, rows: ROWS });
  const files = tileFiles();
  const block = prompt('Z1.md').replaceAll('{n}', String(files.length + 1)).replace('{files}', `${files[0]} to ${files.at(-1)}`).replace('{grid}', gridWords(COLS, ROWS));
  const sent = `${base}\n\n${block} ${OCR_SENTINEL_INSTRUCTION}\n`;
  const res = await call(sent, ws, 'Z1', id);
  const m = writeRead(id, img.km, img, sent, res, t0, { calls: res.attempts.length, usage: res.attempts.map((a) => a.usage), images: files.length + 1, seconds: sum(res.attempts, (a) => a.secs), timeouts: res.attempts.filter((a) => a.cls === 'timeout').length });
  console.log(`  Z1 p.${m.page_number} ${m.error_class || m.wrapper || 'ok'} ${m.chars} chars, opened ${m.zoom.opened.length}/${files.length + 1}, ${Math.round(m.zoom.seconds)}s`);
}

async function z2(id) {
  const img = await leaf(id); const t0 = new Date();
  const tdir = path.join(OUT, `tiles-${id}`); fs.mkdirSync(tdir, { recursive: true });
  const { boxes } = await writeTiles(img.buf, tdir, { cols: COLS, rows: ROWS });
  const tilePrompt = `${prompt('Z2-tile.md')} ${OCR_SENTINEL_INSTRUCTION}\n`;
  const all = []; const texts = [];
  for (const b of boxes) {
    const tf = path.join(tdir, b.name.replace('.jpg', '.txt'));
    if (fs.existsSync(tf)) { texts.push(fs.readFileSync(tf, 'utf8')); continue; }
    const ws = path.join(tdir, `ws-${b.name.replace('.jpg', '')}`); fs.mkdirSync(ws, { recursive: true });
    fs.copyFileSync(path.join(tdir, b.name), path.join(ws, 'tile.jpg'));
    const res = await call(tilePrompt, ws, `Z2-${b.name.replace('.jpg', '')}`, id);
    all.push(...res.attempts);
    const t = res.r.cls || res.problem ? '' : res.text.trim();
    fs.writeFileSync(tf, t); texts.push(t);
  }
  const parts = boxes.map((b, i) => `<part file="${b.name.replace('.jpg', '')}" row="${b.row}" column="${b.col}">\n${texts[i] || '(no reading)'}\n</part>`).join('\n\n');
  const ws = path.join(OUT, `ws-${id}`); fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(ws, 'page.jpg'), img.buf);
  const block = prompt('Z2-stitch.md').replaceAll('{n}', String(boxes.length)).replace('{grid}', gridWords(COLS, ROWS)).replace('{parts}', parts);
  const sent = `${base}\n\n${block}\n\n${OCR_SENTINEL_INSTRUCTION}\n`;
  const res = await call(sent, ws, 'Z2-stitch', id);
  all.push(...res.attempts);
  const m = writeRead(id, img.km, img, sent, res, t0, { calls: all.length, usage: all.map((a) => a.usage), images: boxes.length + 1, seconds: sum(all, (a) => a.secs), timeouts: all.filter((a) => a.cls === 'timeout').length });
  console.log(`  Z2 p.${m.page_number} ${m.error_class || m.wrapper || 'ok'} ${m.chars} chars, ${all.length} calls, ${Math.round(m.zoom.seconds)}s, empty tiles ${texts.filter((t) => !t).length}`);
}

const q = ids.filter((id) => !(fs.existsSync(path.join(OUT, `${id}.meta.json`)) && fs.readFileSync(path.join(OUT, `${id}.txt`), 'utf8').length > 5));
console.log(`${ARM}: ${q.length} of ${ids.length} pages to read, grid ${COLS}x${ROWS}, ${MODEL}, agy ${VERSION}, ${CONC} at a time`);
await Promise.all(Array.from({ length: CONC }, async () => { while (q.length) { const id = q.shift(); try { await (ARM === 'Z1' ? z1 : z2)(id); } catch (e) { console.log(`  ${id} FAILED: ${e.message}`); } } }));
