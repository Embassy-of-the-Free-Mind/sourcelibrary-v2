#!/usr/bin/env node
// v3#1397 part A, second window (Derek's note of 2026-11-30 10:25Z): an accurate Haiku price on the weekly meter, not a
// bound. capacity-1380/meter.mjs reads the login's weekly meter every 90 s into RUN/meter.jsonl; this script, every
// minute, takes every meter read it has not yet logged and writes, beside it, this job's cumulative Haiku list dollars
// and tokens up to that moment (every Haiku call the job made since --since, from each caller's own log). A row where
// the percent goes up one is a tick: the price of a point is the list dollars between the first and the last tick,
// divided by the ticks between them, and the read before each tick brackets it. It also writes the stop file when the
// meter reaches --stop-at (the window's last tick) or --max-week.
// PRIOR ART: part-a.sh's watcher (stop file only, no cost at each read), capacity-1380/meter.mjs (the reads; no cost).
//   node scripts/eval/haiku-uses-1397/ticker.mjs --run=RUN --job=JOBDIR --calls=OUTD/calls.jsonl --since=ISO
//        --stop-file=F --stop-at=13 [--max-week=60]
import fs from 'node:fs';
import path from 'node:path';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const RUN = arg('run'), JOB = arg('job'), CALLS = arg('calls'), SINCE = Date.parse(arg('since'));
const STOP = arg('stop-file'), STOP_AT = Number(arg('stop-at', 13)), MAX_WEEK = Number(arg('max-week', 60));
const OUT = path.join(RUN, 'ticks.jsonl');
const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);
const ls = (d, re) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => re.test(f)).map((f) => path.join(d, f)) : []);

// Every Haiku call this job makes, as {t, usd, in, out} (in = uncached + cache write + cache read tokens).
function haikuCalls() {
  const rows = [];
  const push = (at, usd, i, o, src) => { const t = Date.parse(at); if (t >= SINCE && usd != null) rows.push({ t, usd, in: i || 0, out: o || 0, src }); };
  for (const r of lines(CALLS)) if (/haiku/.test(r.model || '')) push(r.at, r.list_cost_usd, (r.usage?.input_tokens || 0) + (r.usage?.cache_creation_input_tokens || 0) + (r.usage?.cache_read_input_tokens || 0), r.usage?.output_tokens, 'categorize');
  for (const st of ls(path.join(JOB, 'bench'), /./)) for (const r of lines(path.join(st, 'out', 'claude-haiku-5-5+claude-cli', '_meter.jsonl'))) push(r.at, r.listUsd, (r.inputTokens || 0) + (r.cacheWrite || 0) + (r.cacheRead || 0), r.outputTokens, 'panel');
  for (const d of [path.join(JOB, 'c1', 'haiku', 'reads'), path.join(JOB, 'b2', 'reads-haiku')]) for (const f of ls(d, /\.meta\.json$/)) {
    try { const m = JSON.parse(fs.readFileSync(f, 'utf8')); const u = m.call_usage || {}; if (/haiku/.test(m.model || '')) push(m.finished_at, u.list_cost_usd, (u.input || 0) + (u.cache_read || 0) + (u.cache_creation || u.cache_write || 0), u.output, 'ocr'); } catch { /* partial write */ }
  }
  for (const t of ['c2', 'c3']) for (const f of ls(path.join(JOB, 'fn', t, 'haiku'), /\.json$/)) {
    try { const r = JSON.parse(fs.readFileSync(f, 'utf8')); const u = r.usage || {}; push(r.at, r.list_cost_usd, (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), u.output_tokens, t); } catch { /* partial write */ }
  }
  for (const r of lines(path.join(JOB, 'fn', 'c4', 'haiku', 'replies.jsonl'))) { const u = r.usage || {}; push(r.at, r.list_cost_usd, (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), u.output_tokens, 'c4'); }
  return rows;
}

const logged = new Set(lines(OUT).map((r) => r.meter_at));
let last = lines(OUT).filter((r) => r.percent != null).pop()?.percent ?? null;
for (;;) {
  const reads = lines(path.join(RUN, 'meter.jsonl')).filter((r) => r.claude?.percent != null && Date.parse(r.at) >= SINCE && !logged.has(r.at));
  if (reads.length) {
    const calls = haikuCalls();
    for (const r of reads) {
      const t = Date.parse(r.at), upTo = calls.filter((c) => c.t <= t);
      const p = r.claude.percent;
      const row = { meter_at: r.at, percent: p, tick: last != null && p > last ? p - last : 0, haiku_usd: +upTo.reduce((a, c) => a + c.usd, 0).toFixed(5), tokens_in: upTo.reduce((a, c) => a + c.in, 0), tokens_out: upTo.reduce((a, c) => a + c.out, 0), calls: upTo.length, by_source: Object.fromEntries([...new Set(upTo.map((c) => c.src))].map((s) => [s, upTo.filter((c) => c.src === s).length])) };
      fs.appendFileSync(OUT, JSON.stringify(row) + '\n');
      logged.add(r.at); last = p;
      if (p >= STOP_AT && STOP) fs.writeFileSync(STOP, `meter ${p} >= ${STOP_AT}\n`);
      if (p >= MAX_WEEK && STOP) fs.writeFileSync(STOP, `week ${p} >= ${MAX_WEEK}\n`);
    }
  }
  if (STOP && fs.existsSync(STOP) && fs.existsSync(path.join(RUN, 'ticker.done'))) break;
  await new Promise((r) => setTimeout(r, 60_000));
}
