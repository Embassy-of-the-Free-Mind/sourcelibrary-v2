// GPU>Opus correction for cjk-gpu-opus-845. Sealed `claude -p --model opus --restricted --tools Read` (subscription; API
// keys stripped as judge-long.mjs / claude-ocr.mjs do), one leaf a call: the workspace holds only page.jpg (text-block crop)
// and t1..t4.jpg (full-resolution tiles). Prompt = prompts/<cell>-opus.txt with {draft}. Output: OUT/<page_id>.{raw.txt,txt,meta.json}.
//   node opus-correct.mjs <items.jsonl> <OUT> [concurrency]
// items: {page_id, cell, prompt_file, draft_file, page, tiles[]}
import fs from 'fs'; import os from 'os'; import path from 'path'; import { spawn } from 'child_process'; import { createHash } from 'crypto';
const [ITEMS, OUT, C = '3'] = process.argv.slice(2); fs.mkdirSync(OUT, { recursive: true });
const items = fs.readFileSync(ITEMS, 'utf8').trim().split('\n').map(JSON.parse).filter((it) => !fs.existsSync(path.join(OUT, it.page_id + '.meta.json')));
const QUOTA = /usage limit|limit reached|hit your (?:usage )?limit|out of extra usage|rate.?limit|\b429\b/i;
const env = { ...process.env }; for (const k of Object.keys(env)) if (/^ANTHROPIC_|^CLAUDE_CODE_USE_|^OPENROUTER/.test(k)) delete env[k];
const sha = (b) => createHash('sha256').update(b).digest('hex');
const call = (prompt, cwd) => new Promise((res) => {
  const c = spawn('claude', ['-p', '--model', 'opus', '--restricted', '--tools', 'Read', '--allowedTools', 'Read', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = ''; const t = setTimeout(() => c.kill('SIGKILL'), 3 * 3600e3);
  c.stdout.on('data', (d) => out += d); c.stderr.on('data', (d) => err += d); c.stdin.end(prompt);
  c.on('close', (code) => { clearTimeout(t); let j = {}; try { j = JSON.parse(out); } catch {} const text = String(j.result ?? '');
    res({ text, code, quota: (j.is_error || code !== 0) && QUOTA.test(text + out + err), model: Object.keys(j.modelUsage || {})[0] ?? null, usage: j.usage ?? null, list_usd: j.total_cost_usd ?? null, err: err.slice(-300) }); });
});
console.log(`${items.length} to correct`);
let i = 0, stop = false;
await Promise.all(Array.from({ length: Number(C) }, async () => { while (!stop && i < items.length) { const it = items[i++];
  const draft = fs.readFileSync(it.draft_file, 'utf8').trim();
  const prompt = fs.readFileSync(it.prompt_file, 'utf8').replace('{draft}', draft);
  const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'oc-'));
  fs.copyFileSync(it.page, path.join(ws, 'page.jpg')); it.tiles.forEach((f, k) => fs.copyFileSync(f, path.join(ws, `t${k + 1}.jpg`)));
  const t0 = Date.now(); let r = await call(prompt, ws), tries = 1;
  let m = r.text.match(/<<<BEGIN>>>\s*([\s\S]*?)\s*<<<END>>>/);
  if (!m && !r.quota) { r = await call(prompt, ws); tries = 2; m = r.text.match(/<<<BEGIN>>>\s*([\s\S]*?)\s*<<<END>>>/); }
  fs.rmSync(ws, { recursive: true, force: true });
  if (r.quota) { console.log('QUOTA', r.text.slice(0, 200)); stop = true; break; }
  const body = m ? m[1].trim() : '';
  const kind = !m ? 'unparsed' : /^UNCHANGED$/.test(body) ? 'unchanged' : /^CONTAIN:/.test(body) ? 'contain' : 'corrected';
  fs.writeFileSync(path.join(OUT, it.page_id + '.raw.txt'), r.text);
  fs.writeFileSync(path.join(OUT, it.page_id + '.txt'), kind === 'corrected' ? body : kind === 'unchanged' ? draft : '');
  fs.writeFileSync(path.join(OUT, it.page_id + '.meta.json'), JSON.stringify({ page_id: it.page_id, cell: it.cell, kind, reply: kind === 'contain' ? body : undefined, model: r.model, cli: 'claude', exit: r.code, tries,
    prompt_file: path.basename(it.prompt_file), prompt_sha256: sha(fs.readFileSync(it.prompt_file)), draft_file: it.draft_file, draft_sha256: sha(draft),
    page_sha256: sha(fs.readFileSync(it.page)), tiles_sha256: it.tiles.map((f) => sha(fs.readFileSync(f))), usage: r.usage, list_usd: r.list_usd, secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }, null, 1));
  console.log(`  ${it.cell} ${it.page_id}: ${kind} ${body.length} chars ${Math.round((Date.now() - t0) / 1000)}s ${r.model}`);
} }));
