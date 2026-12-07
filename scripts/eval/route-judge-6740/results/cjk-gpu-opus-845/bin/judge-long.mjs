// judge.mjs's judge stage with the same prompt, seal and verdict file, but no 15-min kill: on this box claude-pace-guard
// holds a call for a slot before it starts, and judge.mjs's 900 s timer counts that wait.
import fs from 'fs'; import os from 'os'; import path from 'path'; import { spawn } from 'child_process';
const W = '/root/worktrees/job-cjk-gpu-opus-845/scripts/eval/route-judge-6740/judge.mjs';
const { judgePrompt, parseVerdict, QUOTA } = await import(W);
const OUT = process.argv[2], CONC = Number(process.argv[3] || 2);
const file = path.join(OUT, 'verdicts-opus.jsonl');
const rows = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
const done = new Set(rows.filter((r) => r.verdict).map((r) => r.id));
const todo = JSON.parse(fs.readFileSync(path.join(OUT, 'packet.json'), 'utf8')).items.filter((it) => !done.has(it.id));
console.log(`${todo.length} to judge`);
const env = { ...process.env }; for (const k of Object.keys(env)) if (/^ANTHROPIC_|^CLAUDE_CODE_USE_|^OPENROUTER/.test(k)) delete env[k];
const call = (prompt, cwd) => new Promise((res) => {
  const c = spawn('claude', ['-p', '--model', 'opus', '--restricted', '--tools', 'Read', '--allowedTools', 'Read', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = ''; const t = setTimeout(() => c.kill('SIGKILL'), 3 * 3600e3);
  c.stdout.on('data', (d) => out += d); c.stderr.on('data', (d) => err += d); c.stdin.end(prompt);
  c.on('close', (code) => { clearTimeout(t); let j = {}; try { j = JSON.parse(out); } catch {} const text = String(j.result ?? '');
    res({ text, cls: (j.is_error || code !== 0) && QUOTA.test(text + out + err) ? 'quota' : code !== 0 ? `exit_${code}` : null, model: Object.keys(j.modelUsage || {})[0] ?? null, usage: j.usage ?? null, cost: j.total_cost_usd ?? null, api_ms: j.duration_ms }); });
});
let i = 0, stop = false;
await Promise.all(Array.from({ length: CONC }, async () => { while (!stop && i < todo.length) { const it = todo[i++];
  const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'rj-opus-'));
  fs.copyFileSync(it.image_file, path.join(ws, 'page.jpg')); const t0 = Date.now();
  const r = await call(judgePrompt(it, 'the file ./page.jpg in your working directory (open it with Read before you answer)'), ws);
  fs.rmSync(ws, { recursive: true, force: true });
  if (r.cls === 'quota') { console.log('QUOTA', r.text.slice(0, 200)); stop = true; break; }
  const v = parseVerdict(r.text);
  fs.appendFileSync(file, JSON.stringify({ id: it.id, judge: 'opus', model: r.model, cls: r.cls, verdict: v, raw: v ? undefined : r.text.slice(0, 500), usage: r.usage, list_usd: r.cost, secs: Math.round((Date.now() - t0) / 1000), api_ms: r.api_ms, at: new Date().toISOString() }) + '\n');
  console.log(`  ${it.id}: ${v ? `accept=${v.accept} ${v.fidelity} (${v.defects.length})` : 'unparsed ' + r.cls} ${Math.round((Date.now() - t0) / 1000)}s`);
} }));
