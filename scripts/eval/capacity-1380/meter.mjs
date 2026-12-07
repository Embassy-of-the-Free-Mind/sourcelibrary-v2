#!/usr/bin/env node
// v3#1380: the meters, read while the run goes, so each whole-point step can be dated against the list dollars spent
// up to it. Reads only: /root/bin/claude-login-read.py (this box's Claude login, its own token, no model call) every
// --every seconds, and agy `/quota` on the milo pool (spends no tokens) every --agy-every seconds, uncached.
//
// PRIOR ART: scripts/lib/agy-cli.mjs agyQuota (cached ~10 min, so two reads minutes apart can be one read: the cache
//   is bypassed here); scripts/lib/model-limits.mjs claudeBlocked (reads the climits file, which is main's, not this
//   login's); climits on main (whole-point history; not reachable from this box).
//
//   nohup node scripts/eval/capacity-1380/meter.mjs --out=DIR [--every=90] [--agy-every=600] &
// appends DIR/meter.jsonl rows {at, claude:{percent, resets_at}} and {at, agy:{weekly, five_hour}}; stops on DIR/meter.stop
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const OUT = arg('out');
const EVERY = Number(arg('every', 90)) * 1000, AGY_EVERY = Number(arg('agy-every', 600)) * 1000;
const AGY_HOME = '/root/.agy-milo';
const log = (row) => fs.appendFileSync(path.join(OUT, 'meter.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');

export function readClaude() {
  const r = spawnSync('python3', ['/root/bin/claude-login-read.py'], { encoding: 'utf8', timeout: 60_000 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('USAGE '));
  if (!line) return { error: (r.stderr || r.stdout || '').slice(0, 200) };
  const [, account, ...rest] = line.split(' ');
  try {
    const j = JSON.parse(rest.join(' '));
    const all = (j.limits || []).find((x) => x.kind === 'weekly_all');
    return { account, percent: all?.percent ?? j.seven_day?.utilization ?? null, utilization: j.seven_day?.utilization ?? null, resets_at: j.seven_day?.resets_at ?? null, five_hour: j.five_hour?.utilization ?? null };
  } catch (e) { return { error: String(e).slice(0, 200) }; }
}

export function readAgy() {
  const r = spawnSync('agy', ['-p', '/quota', '--output-format', 'json', '--model', 'gemini-3.8-flash-low'], { encoding: 'utf8', timeout: 90_000, env: { ...process.env, AGY_HOME } });
  try {
    const j = JSON.parse(r.stdout);
    // command.data.groups[] → buckets[] with window and remaining_fraction; keep the Gemini group's two buckets.
    const g = (j.command?.data?.groups || []).find((x) => /gemini/i.test(x.name));
    const b = (w) => g?.buckets?.find((x) => x.window === w);
    return { weekly: b('weekly')?.remaining_fraction ?? null, weekly_reset: b('weekly')?.reset_time ?? null, five_hour: b('5h')?.remaining_fraction ?? null };
  } catch { return { error: (r.stderr || r.stdout || '').slice(0, 300) }; }
}

if (process.argv[1]?.endsWith('meter.mjs') && OUT) {
  let lastAgy = 0;
  for (;;) {
    if (fs.existsSync(path.join(OUT, 'meter.stop'))) break;
    log({ claude: readClaude() });
    if (Date.now() - lastAgy >= AGY_EVERY) { log({ agy: readAgy() }); lastAgy = Date.now(); }
    await new Promise((res) => setTimeout(res, EVERY));
  }
}
