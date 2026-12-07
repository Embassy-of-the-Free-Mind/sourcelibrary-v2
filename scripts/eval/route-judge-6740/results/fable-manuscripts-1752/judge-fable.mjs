#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/judge.mjs `judge` (Opus through claude -p or agy; its judgePrompt,
// parseVerdict and opusCall are imported unchanged) and scripts/eval/gpu-flash-vs-opus-7263/xjudge.mjs (a Gemini
// judge over packets built for the Opus judge, through agy). judge.mjs writes one judge, Opus; xjudge needs an agy
// pool above the lane reserves, and on 2026-12-03 none was. This runs the same prompt on another Claude model so a
// test with Fable AND Opus arms has a judge of each arm's own model (v3#1752).
/**
 *   node judge-fable.mjs --out=DIR [--model=claude-fable-5-2] [--name=fable] [--concurrency=4] [--limit=N] [--ids=file]
 * Reads DIR/packet.json (judge.mjs's items), writes DIR/verdicts-<name>.jsonl in judge.mjs's row shape, which
 * paired-arm.mjs score reads as a second judge. One output a call, the image in a sealed folder, Read the only tool.
 * Stops (exit 3) at ROUTE_JUDGE_WEEKLY_MAX of the account's week or on a quota reply; a re-run resumes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { judgePrompt, parseVerdict, opusCall } from '../../judge.mjs';
import { claudeBlocked } from '../../../../lib/model-limits.mjs';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const OUT = arg('out'), MODEL = arg('model', 'claude-fable-5-2'), NAME = arg('name', 'fable');
const file = path.join(OUT, `verdicts-${NAME}.jsonl`);
const rows = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const done = new Set(rows.filter((r) => r.verdict).map((r) => r.id)), tries = new Map();
for (const r of rows) if (!r.verdict) tries.set(r.id, (tries.get(r.id) ?? 0) + 1);
const only = arg('ids') ? new Set(fs.readFileSync(arg('ids'), 'utf8').split('\n').filter(Boolean)) : null;
const todo = JSON.parse(fs.readFileSync(path.join(OUT, 'packet.json'), 'utf8')).items.filter((it) => !done.has(it.id) && (tries.get(it.id) ?? 0) < 3 && (!only || only.has(it.id)));
const limit = Number(arg('limit', Infinity)), WEEKLY = Number(process.env.ROUTE_JUDGE_WEEKLY_MAX || 85);
console.log(`${NAME} (${MODEL}): ${todo.length} items to judge`);
let stop = null, calls = 0;
await Promise.all(Array.from({ length: Math.max(1, Math.min(4, Number(arg('concurrency', 3)))) }, async () => {
  while (!stop && todo.length && calls < limit) {
    const b = claudeBlocked({ weeklyMax: WEEKLY }); if (b) { stop = b.reason; break; }
    const it = todo.shift(); calls++;
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'rj-x-'));
    try {
      if (it.image_file) fs.copyFileSync(it.image_file, path.join(ws, 'page.jpg'));
      else { const res = await fetch(it.image_url); if (!res.ok) { fs.appendFileSync(file, JSON.stringify({ id: it.id, verdict: null, raw: `image HTTP ${res.status}` }) + '\n'); continue; } fs.writeFileSync(path.join(ws, 'page.jpg'), Buffer.from(await res.arrayBuffer())); }
      const r = await opusCall(judgePrompt(it, 'the file ./page.jpg in your working directory (open it with Read before you answer)'), ws, MODEL);
      if (r.cls === 'quota') { stop = 'quota reply'; break; }
      const v = parseVerdict(r.text);
      fs.appendFileSync(file, JSON.stringify({ id: it.id, judge: NAME, model: r.model, via: 'claude-p', cls: r.cls, verdict: v, raw: v ? undefined : String(r.text).slice(0, 500), usage: r.usage, cost: r.cost }) + '\n');
      console.log(`  ${it.id}: ${v ? `accept=${v.accept} ${v.fidelity}` : `unparsed ${r.cls ?? ''}`}`);
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  }
}));
if (stop) { console.log(`BLOCKED (${stop})`); process.exit(3); }
