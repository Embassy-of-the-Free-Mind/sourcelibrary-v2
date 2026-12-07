// gpu-use.mjs — how busy the GPU was, from gpu-sample.sh's one-minute lines (v3 #630 step 4).
//
// PRIOR ART: scripts/lib/gpu-idle.mjs decides whether a RENTED GPU is idle enough to power off, from the newest page
// it wrote (one timestamp, no utilisation); scripts/audit/gpu-queue-5660.mjs counts the pages a GPU lane still owes.
// Neither reads utilisation over time. This file turns the sampler's lines into shares of a window: held (a process
// on the card), busy (utilisation at BUSY_UTIL or more), mean utilisation, minutes by project, and idle minutes split
// by whether the OCR filler had pages to give the card.
//
// Pure; pinned by tests/unit/machines.test.ts.

/** A minute counts as busy at this utilisation or more. */
export const BUSY_UTIL = 10;
/** A card holding this much memory with no listed process still has a guest on it (ocr-filler.sh GUEST_IDLE_MIB). */
export const HELD_MIB = 1500;

/** One sampler line → { t, util, mem, total, task, lock, filler, procs, load5, cores }, or null for a bad line. */
export function parseSample(line) {
  const f = String(line).replace(/\r$/, '').split('\t');
  if (f.length < 8) return null;
  const t = Date.parse(f[0]);
  if (!Number.isFinite(t)) return null;
  const n = (x) => (x === '-' || x === '' || x == null ? null : Number(x));
  return {
    t, util: n(f[1]), mem: n(f[2]), total: n(f[3]),
    task: f[4] === '-' ? null : f[4], lock: f[5], filler: f[6], procs: f[7] === '-' ? [] : f[7].split(';').filter(Boolean),
    load5: n(f[8]), cores: n(f[9]),
  };
}

export const parseSamples = (text) => String(text || '').split('\n').map(parseSample).filter(Boolean);

/** Which project a minute on the card belongs to, from the queue task's name (every queue task so far is ours). */
export function projectOf(task) {
  if (!task) return null;
  if (/earth|clearsky|cloud-?layer|(^|-)el-/i.test(task)) return 'earthlove';
  if (/makemode|(^|-)mm-/i.test(task)) return 'makemode';
  return 'sourcelibrary';
}

const held = (s) => s.procs.length > 0 || (s.mem ?? 0) >= HELD_MIB;

/** Summary of the samples in the `hours` before `now`. Null when there are none. */
export function windowSummary(samples, now, hours) {
  const lo = now - hours * 3600e3;
  const w = samples.filter((s) => s.t > lo && s.t <= now);
  if (!w.length) return null;
  let heldN = 0, busyN = 0, utilSum = 0, utilN = 0;
  const byProject = {};
  const idle = { backlog: 0, no_backlog: 0, unknown: 0 };
  const cpu = { idle_card: [], low_util: [] };
  for (const s of w) {
    const h = held(s);
    if (s.util != null) { utilSum += s.util; utilN++; }
    if (s.util != null && s.util >= BUSY_UTIL) busyN++;
    const lpc = s.load5 != null && s.cores ? s.load5 / s.cores : null;
    if (h) {
      heldN++;
      const p = projectOf(s.task) ?? 'out-of-queue';
      byProject[p] = (byProject[p] ?? 0) + 1;
      if (s.util != null && s.util < BUSY_UTIL && lpc != null) cpu.low_util.push(lpc);
    } else {
      // The filler logs only when it acts, so its last line says whether a route had pages when it last looked.
      if (s.filler === 'queued' || s.filler === 'disk') idle.backlog++;
      else if (s.filler === 'none') idle.no_backlog++;
      else idle.unknown++;
      if (lpc != null) cpu.idle_card.push(lpc);
    }
  }
  const mean = (a) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 100) / 100 : null);
  const r2 = (x) => Math.round(x * 1000) / 1000;
  return {
    hours, samples: w.length, coverage: r2(w.length / (hours * 60)),
    held_share: r2(heldN / w.length), busy_share: r2(busyN / w.length), mean_util: utilN ? Math.round((utilSum / utilN) * 10) / 10 : null,
    by_project_min: byProject,
    idle_min: idle,
    idle_backlog_h: Math.round((idle.backlog / 60) * 10) / 10,
    load_per_core: { card_idle: mean(cpu.idle_card), card_held_low_util: mean(cpu.low_util) },
  };
}

/** The heartbeat's `gpu` field: the last 24 h and 7 days. */
export function gpuSummary(samples, now = Date.now()) {
  return { at: new Date(now).toISOString(), busy_util: BUSY_UTIL, h24: windowSummary(samples, now, 24), d7: windowSummary(samples, now, 168) };
}
