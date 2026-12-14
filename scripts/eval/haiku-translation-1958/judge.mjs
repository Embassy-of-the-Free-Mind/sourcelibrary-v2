#!/usr/bin/env node
// PRIOR ART: scripts/eval/lite-vs-hydrogen-1923/judge.mjs `judge` (the #1923/#1948 driver: judgePrompt and parseVerdict
//   from route-judge-6740/judge.mjs, one lean claude-cli.mjs call per item with the image as ./page.jpg, resumable
//   verdicts-opus.jsonl). It does not fit as is on two counts: its judge is fixed to Opus, and the self-preference check
//   for the Opus arm (Derek 2026-12-08 15:20Z) needs the same prompt read by Sonnet; and its packet must carry images on
//   the box's own disk, while this run's packet is built on one box and judged on another. This is that loop with
//   --model and an image fetched from image_url when image_file is absent.
//
// v3#1958.
//   MAX_THINKING_TOKENS=0 node scripts/eval/haiku-translation-1958/judge.mjs --out=DIR [--model=opus|sonnet]
//        [--ids=FILE (a JSON list of packet ids: a subsample)] [--par=3] [--weekly-stop=90]
// Writes DIR/verdicts-<model>.jsonl (one row a call; resumable; an item that failed to parse 3 times is left).
// Stops on a usage-limit reply, on DIR/judge.stop, or when the login's week passes --weekly-stop.
import fs from 'node:fs';
import path from 'node:path';
import { judgePrompt, parseVerdict } from '../route-judge-6740/judge.mjs';
import { claudeCall } from '../../lib/claude-cli.mjs';
import { claudeUsage } from '../../lib/model-limits.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const OUT = arg('out'), MODEL = arg('model', 'opus');
if (!OUT || !['opus', 'sonnet'].includes(MODEL)) { console.error('--out=DIR [--model=opus|sonnet]'); process.exit(2); }
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const SCR = process.env.JOB_SCRATCH || OUT;
const IMG = path.join(OUT, 'img');
fs.mkdirSync(IMG, { recursive: true });

async function imageFor(it) {
  if (it.image_file && fs.existsSync(it.image_file)) return it.image_file;
  const f = path.join(IMG, `${it.page_id}.jpg`);
  if (fs.existsSync(f)) return f;
  const r = await fetch(it.image_url);
  if (!r.ok) throw new Error(`image HTTP ${r.status}`);
  fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
  return f;
}

const { items } = J(arg('packet') || path.join(OUT, 'packet.json'));
const only = arg('ids') ? new Set(J(arg('ids'))) : null;
// Post-hoc (Derek, inbox 17:04Z): --settings=JSON is passed to `claude -p --settings` (e.g. {"alwaysThinkingEnabled":false});
// --tag names the verdicts file (verdicts-<tag>.jsonl) so a re-judge never mixes with the main run; --packet another packet.
const SETTINGS = arg('settings'), TAG = arg('tag', MODEL);
const file = path.join(OUT, `verdicts-${TAG}.jsonl`);
const prior = readJsonl(file);
const done = new Set(prior.filter((r) => r.verdict).map((r) => r.id));
const tries = new Map(); for (const r of prior) if (!r.verdict) tries.set(r.id, (tries.get(r.id) ?? 0) + 1);
const todo = items.filter((it) => (!only || only.has(it.id)) && !done.has(it.id) && (tries.get(it.id) ?? 0) < 3);
const PAR = Number(arg('par', 3)), WSTOP = Number(arg('weekly-stop', 90));
console.log(`${MODEL}: ${todo.length} of ${only ? only.size : items.length} to judge`);
let i = 0, stop = null;
async function one(it) {
  const ws = fs.mkdtempSync(path.join(SCR, 'ws-'));
  try {
    let img;
    try { img = await imageFor(it); } catch (e) { fs.appendFileSync(file, JSON.stringify({ id: it.id, judge: MODEL, verdict: null, raw: String(e.message) }) + '\n'); return; }
    fs.copyFileSync(img, path.join(ws, 'page.jpg'));
    const ref = 'the file ./page.jpg in your working directory (open it with Read before you answer)';
    const prompt = judgePrompt({ task: 'translation', lang: it.lang, source: it.source, text: it.text }, ref);
    const r = await claudeCall(prompt, { model: MODEL, tools: ['Read'], cwd: ws, addDirs: [ws], timeoutMs: 600_000, label: `1958:${TAG}:${it.id}`, extraArgs: SETTINGS ? ['--settings', SETTINGS] : [] });
    if (!r.ok && /usage limit|limit reached|hit your (?:usage )?limit|out of extra usage/i.test(`${r.error || ''} ${r.text || ''}`)) { stop = `quota: ${r.error}`; return; }
    const v = r.ok ? parseVerdict(r.text) : null;
    fs.appendFileSync(file, JSON.stringify({ id: it.id, judge: MODEL, model: r.model, via: 'claude-cli.mjs', max_thinking_tokens_env: process.env.MAX_THINKING_TOKENS ?? null, settings: SETTINGS ?? null, thinking_tokens: r.usage?.thinking ?? null, reply_chars: (r.text || '').length, verdict: v, raw: v ? undefined : String(r.text || r.error).slice(0, 500), usage: r.usage, list_usd: r.costUsd, secs: Math.round(r.ms / 1000), at: new Date().toISOString() }) + '\n');
    console.log(`  ${it.id}: ${v ? `accept=${v.accept} ${v.fidelity} (${(v.defects || []).length})` : `unparsed ${r.error ?? ''}`}`);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
}
await Promise.all(Array.from({ length: PAR }, async () => {
  while (!stop && i < todo.length) {
    if (fs.existsSync(path.join(OUT, 'judge.stop'))) { stop = 'judge.stop'; break; }
    const u = claudeUsage();
    if (u?.weekly != null && u.weekly >= WSTOP) { stop = `weekly ${u.weekly}% >= ${WSTOP}%`; break; }
    await one(todo[i++]);
  }
}));
if (stop) { console.log(`STOP: ${stop}`); process.exitCode = 3; }
