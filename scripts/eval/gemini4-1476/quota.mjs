#!/usr/bin/env node
// v3#1476: the agy pool meter for the Gemini 4 rerun. `/quota` on one pool, read with the real CLI (agy-guard holds
// these homes to flash-low, which agy no longer lists, so the guard and agyQuota() cannot read them today), both
// groups' buckets at full precision. `settle` polls until two reads in a row match (the meter lags the calls).
//
// PRIOR ART: scripts/eval/capacity-1380/meter.mjs (readAgy: the same /quota parse, but it names --model
//   gemini-3.8-flash-low, which agy now refuses, and keeps only the Gemini group); scripts/lib/agy-cli.mjs agyQuota
//   (cached ~10 min and through the guard: two reads minutes apart can be one read).
//
//   node scripts/eval/gemini4-1476/quota.mjs read   --pool=milo|james --log=FILE [--tag=T]
//   node scripts/eval/gemini4-1476/quota.mjs settle --pool=milo|james --log=FILE [--tag=T] [--every=60] [--max-min=30]
// Each read appends {at, pool, tag, gemini:{weekly, h5, weekly_reset, h5_reset}, claude:{...}} to FILE.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const REAL = process.env.AGY_REAL || '/root/.local/bin/agy';
const QUOTA_MODEL = process.env.AGY_QUOTA_MODEL || 'gemini-4-neon-low';

// agy itself ignores AGY_HOME (only agy-guard reads it, and exports HOME=$AGY_HOME): without --home, every read here
// went to the caller's own HOME login (root's /root/.gemini), whatever --pool said (Derek's note 2026-12-01 10:30Z).
// --home sets HOME=/root/.agy-<pool>, so the read is that pool's; the 2026-12-01 writers chain ran without it (pool = root).
const SET_HOME = process.argv.includes('--home');
export function readPool(pool) {
  const r = spawnSync(REAL, ['-p', '/quota', '--output-format', 'json', '--model', QUOTA_MODEL], { encoding: 'utf8', timeout: 90_000, env: { ...process.env, AGY_HOME: `/root/.agy-${pool}`, ...(SET_HOME ? { HOME: `/root/.agy-${pool}` } : {}) } });
  try {
    const j = JSON.parse(r.stdout);
    const grp = (re) => {
      const g = (j.command?.data?.groups || []).find((x) => re.test(x.name));
      const b = (w) => g?.buckets?.find((x) => x.window === w);
      return { weekly: b('weekly')?.remaining_fraction ?? null, h5: b('5h')?.remaining_fraction ?? null, weekly_reset: b('weekly')?.reset_time ?? null, h5_reset: b('5h')?.reset_time ?? null };
    };
    return { gemini: grp(/gemini/i), claude: grp(/claude/i) };
  } catch { return { error: String(r.stderr || r.stdout || '').slice(0, 300) }; }
}

const same = (a, b) => a && b && !a.error && !b.error && a.gemini.weekly === b.gemini.weekly && a.gemini.h5 === b.gemini.h5;

if (process.argv[1]?.endsWith('quota.mjs')) {
  const step = process.argv[2], pool = arg('pool'), log = arg('log'), tag = arg('tag');
  if (!['read', 'settle'].includes(step) || !['milo', 'james'].includes(pool) || !log) { console.error('read|settle --pool=milo|james --log=FILE'); process.exit(2); }
  const one = () => { const q = readPool(pool); const row = { at: new Date().toISOString(), pool, tag, ...q }; fs.appendFileSync(log, JSON.stringify(row) + '\n'); return row; };
  if (step === 'read') console.log(JSON.stringify(one()));
  else {
    const every = Number(arg('every', 60)) * 1000, until = Date.now() + Number(arg('max-min', 30)) * 60_000;
    // --lead: idle seconds before the first read, so a block's last calls have reached both replicas (from 09:25Z
    // 2026-12-01; the first block, Neon Low page reads, settled with no lead, its two reads 1 min apart and equal).
    await new Promise((s) => setTimeout(s, Number(arg('lead', 240)) * 1000));
    let prev = one();
    for (;;) {
      await new Promise((s) => setTimeout(s, every));
      const cur = one();
      if (same(prev, cur)) { console.log(JSON.stringify({ settled: true, ...cur })); break; }
      if (Date.now() > until) { console.log(JSON.stringify({ settled: false, ...cur })); break; }
      prev = cur;
    }
  }
}
