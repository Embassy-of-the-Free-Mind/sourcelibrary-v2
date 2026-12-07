// Gemini second judge for cjk-gpu-opus-845 (as #921 / persian-cell2-851): agy gemini-3.8-flash-low, the route judge's
// judgePrompt UNCHANGED, one item a call, a gated workspace holding only page.jpg (judge-second-642 geminiJudge shape).
//   node gemini-judge.mjs <packet.json> <verdicts-gemini.jsonl> [concurrency] [idsfile]
const W = '/root/worktrees/job-cjk-gpu-opus-845/scripts';
import fs from 'fs'; import os from 'os'; import path from 'path'; import crypto from 'crypto';
const { judgePrompt, parseVerdict } = await import(W + '/eval/route-judge-6740/judge.mjs');
const agy = await import(W + '/lib/agy-cli.mjs');
const [PK, VF, C = '3', IDS] = process.argv.slice(2);
const MODEL = 'gemini-3.8-flash-low';
const IMG_AGY = 'the file ./page.jpg in your working directory. Open it with read_file (or view_file) before you answer: that is the only tool available here, and running commands, cropping or any other tool is disabled';
const rows = fs.existsSync(VF) ? fs.readFileSync(VF, 'utf8').split('\n').filter(Boolean).map(JSON.parse) : [];
const tries = new Map(); for (const r of rows) tries.set(r.id, (tries.get(r.id) || 0) + 1);
const done = new Set(rows.filter((r) => r.verdict).map((r) => r.id));
let items = JSON.parse(fs.readFileSync(PK, 'utf8')).items;
if (IDS) { const s = new Set(JSON.parse(fs.readFileSync(IDS, 'utf8'))); items = items.filter((it) => s.has(it.id)); }
const todo = items.filter((it) => !done.has(it.id) && (tries.get(it.id) || 0) < 2);
console.log(`${todo.length} to judge (gemini)`);
let i = 0, stop = false;
await Promise.all(Array.from({ length: Number(C) }, async () => { while (!stop && i < todo.length) { const it = todo[i++];
  const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'gj-'));
  try {
    fs.copyFileSync(it.image_file, path.join(ws, 'page.jpg'));
    const log = agy.installToolGate(ws, { task: 'ocr' });
    const prompt = judgePrompt(it, IMG_AGY); const t0 = Date.now();
    const r = await agy.agyCall(['-p', prompt, '--model', MODEL, ...agy.CLI_SAFE_ARGS], ws);
    if (r.cls === 'quota') { console.log('QUOTA', String(r.err || r.text).slice(0, 200)); stop = true; break; }
    const tools = agy.gateCalls(log); const opened = tools.some((t) => /^(view_file|read_file)$/.test(t));
    const v = parseVerdict(r.text);
    fs.appendFileSync(VF, JSON.stringify({ id: it.id, judge: 'gemini', model: MODEL, verdict: opened ? v : null, cls: !opened ? 'image_not_opened' : v ? null : (r.cls || 'unparsed'), tools, raw: v ? undefined : String(r.text ?? '').slice(0, 1500), usage: r.usage, prompt_sha: crypto.createHash('sha256').update(prompt).digest('hex').slice(0, 16), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
    console.log(`  ${it.id}: ${opened && v ? `accept=${v.accept} ${v.fidelity} (${v.defects.length})` : !opened ? 'image not opened' : 'unparsed'} ${Math.round((Date.now() - t0) / 1000)}s`);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
} }));
