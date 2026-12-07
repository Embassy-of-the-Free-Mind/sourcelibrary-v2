#!/usr/bin/env node
// PRIOR ART: scripts/batch/claude-ocr.mjs — the Opus-through-claude-p OCR reader whose read directory cli-ocr.mjs apply
// writes; it sends the live OCR prompt and the whole page as one image, which is what failed on Talmud pages (v3#736:
// Rashi script read as letter soup, a Hebrew two-column page read left column first). This reader keeps its read
// directory format (txt + meta + prompts/ + prompt-ref.json) so `cli-ocr.mjs apply --by-eye` writes these reads too,
// and changes the two things under test: the zone prompt (zone-prompt.md) and the image (whole page + six full-size
// tiles). scripts/eval/route-judge-6740/judge.mjs opusCall is the sealed call (Read only, subscription env).
/**
 * Zoned read of Talmud print pages (v3#736, arm Z).
 *
 *   node --env-file=.env.production.local scripts/eval/talmud-print-736/read-zoned.mjs --page-ids-file=F --out=DIR
 *        [--model=opus] [--concurrency=2] [--fresh] [--image-cache=DIR] [--weekly-max=85]
 *
 * v2 (v3#743, the whole-book read): the prompt forbids notes on where a marginal entry sits (the pilot's reads added
 * 58 such English lines); strip-check.mjs strips and flags any that remain before apply. `--image-cache=DIR` takes
 * DIR/<page_id>.jpg (cache-images.mjs) instead of fetching, so the judge sees the same bytes and BSB is fetched once.
 * Stops before a call when the account meter is past --weekly-max (model-limits.mjs claudeBlocked) or on a quota reply.
 *
 * Per page: the page's own image (getPageSource), a whole-page copy at 1568 px on the long side, and six tiles
 * (3 rows x 2 columns, 8% overlap) at full resolution capped to 1800 px, in a sealed folder; one `claude -p` call
 * with zone-prompt.md. Writes DIR/<page_id>.txt and .meta.json. Writes nothing to the database.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tiles } from './tiles.mjs';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { contentHash } from '../../lib/write-provenance.mjs';
import { opusCall } from '../route-judge-6740/judge.mjs';
import { claudeBlocked } from '../../lib/model-limits.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
async function main() {
  const OUT = path.resolve(arg('out'));
  const MODEL = arg('model') || 'opus';
  const CONC = Number(arg('concurrency') || 2);
  const FRESH = process.argv.includes('--fresh');
  const CACHE = arg('image-cache') && path.resolve(arg('image-cache'));
  const WEEKLY = Number(arg('weekly-max') || 85);
  let stopped = null;
  const ids = JSON.parse(fs.readFileSync(arg('page-ids-file'), 'utf8'));
  const TEMPLATE = fs.readFileSync(path.join(HERE, 'zone-prompt.md'), 'utf8');
  const version = spawnSync('claude', ['--version'], { encoding: 'utf8' }).stdout?.trim();
  fs.mkdirSync(path.join(OUT, 'prompts'), { recursive: true });
  fs.writeFileSync(path.join(OUT, 'prompt-ref.json'), JSON.stringify({ name: 'talmud-zoned-736', version: '2', hash: createHash('md5').update(TEMPLATE).digest('hex'), file: 'scripts/eval/talmud-print-736/zone-prompt.md' }));
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI); await client.connect();
  const db = client.db('bookstore');
  const pages = await db.collection('pages').find({ id: { $in: ids } }, { projection: { id: 1, book_id: 1, page_number: 1, archived_photo: 1, cropped_photo: 1, split_from_spread: 1, photo: 1, enhanced_photo: 1, photo_original: 1, 'ocr.model': 1 } }).toArray();
  await client.close();
  const rank = new Map(ids.map((id, i) => [id, i])); pages.sort((x, y) => rank.get(x.id) - rank.get(y.id)); // the ids file's order
  const queue = pages.filter((p) => FRESH || !fs.existsSync(path.join(OUT, `${p.id}.meta.json`)) || JSON.parse(fs.readFileSync(path.join(OUT, `${p.id}.meta.json`), 'utf8')).exit !== 0);
  console.log(`${pages.length} pages, ${queue.length} to read; claude ${version}; model ${MODEL}`);
  const sealRoot = path.join(process.env.TMPDIR || os.tmpdir(), 'zoned-736');
  const one = async (p) => {
    if (stopped) return;
    const b = claudeBlocked({ weeklyMax: WEEKLY });
    if (b) { stopped = b; console.log(`STOP: ${b.reason} (until ${b.until})`); return; }
    const src = getPageSource(p);
    const cached = CACHE && path.join(CACHE, `${p.id}.jpg`);
    const buf = cached && fs.existsSync(cached) ? fs.readFileSync(cached) : Buffer.from(await (await fetch(src)).arrayBuffer());
    const sha = createHash('sha256').update(buf).digest('hex');
    const dir = path.join(sealRoot, p.id); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
    const t = await tiles(buf, dir);
    const sent = TEMPLATE.replace('{files}', 'Files (open each with the Read tool):\n' + t.files.map(([f, d]) => `- ${f}: ${d}`).join('\n'));
    const sentHash = contentHash(sent); const promptFile = path.join('prompts', `${sentHash}.txt`);
    fs.writeFileSync(path.join(OUT, promptFile), sent);
    const t0 = new Date();
    const r = await opusCall(sent, dir, MODEL);
    const secs = (Date.now() - t0) / 1000;
    fs.rmSync(dir, { recursive: true, force: true });
    let text = r.text.trim();
    const first = text.search(/<scan-quality>|<page-type>/); if (first > 0) text = text.slice(first);
    const meta = { page_id: p.id, book_id: p.book_id, page_number: p.page_number, cli: 'claude', cli_version: version, read_site: 'scripts/eval/talmud-print-736/read-zoned.mjs', model: r.model || MODEL, model_requested: MODEL, exit: r.cls ? 1 : 0, error_class: r.cls, started_at: t0.toISOString(), finished_at: new Date().toISOString(), secs: Math.round(secs), prompt_sent_hash: sentHash, prompt_sent_file: promptFile, prompt_sent_chars: sent.length, image_url: src, image_bytes: buf.length, image_sha256: sha, image_size: [t.width, t.height], tiles: t.files.map((f) => f[0]), usage: r.usage, chars: text.length, trimmed_preamble: first > 0 };
    fs.writeFileSync(path.join(OUT, `${p.id}.txt`), text);
    fs.writeFileSync(path.join(OUT, `${p.id}.meta.json`), JSON.stringify(meta, null, 1));
    console.log(`  ${p.book_id} p.${p.page_number}: ${r.cls || 'ok'} ${text.length} chars ${Math.round(secs)}s`);
    if (r.cls === 'quota') { stopped = { reason: 'quota reply' }; console.log('STOP: quota reply'); }
  };
  await Promise.all(Array.from({ length: CONC }, async () => { while (queue.length && !stopped) await one(queue.shift()); }));
  if (stopped) { console.log(`stopped: ${queue.length} pages not read`); process.exitCode = 3; }
}
if (import.meta.url === `file://${process.argv[1]}`) await main();
