#!/usr/bin/env node
// v3#1397 part A (second window, per Derek's note of 2026-11-30 10:25Z): Haiku list dollars per weekly-meter point,
// from ticker.mjs's ticks.jsonl. Rate = Haiku list $ between the first and the last tick / the points between them,
// less the points this job's own Opus session spent in the same window (its transcript priced at Opus list, converted at
// #1380's 20.80 $/point). Range: each tick happened between the read before it and its own read (Haiku $ at both ends),
// and the session's points use #1380's 13.4..24.96 $/point.
// PRIOR ART: capacity-1380/capacity.mjs (the session-pricing loop and the Opus list prices, copied here: it is a script,
//   not a module); results/part-a.json (the first, contaminated window, superseded by this).
//   node scripts/eval/haiku-uses-1397/part-a-rate.mjs --ticks=RUN/ticks.jsonl --session-dir=DIR --calls=calls.jsonl
//        --cache=derived-cache.jsonl --panel-usd=1.813 --panel-pages=919 > results/part-a.json
import fs from 'node:fs';
import path from 'node:path';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const lines = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
const OPUS = { in: 5, out: 25, cache_read: 0.5, cache_write_1h: 10, cache_write_5m: 6.25 };
const OPUS_PT = { mid: 20.8, lo: 13.4, hi: 24.96 };

const rows = lines(arg('ticks'));
const allTicks = rows.map((r, i) => ({ ...r, pre: rows[i - 1] })).filter((r) => r.tick > 0);
// --from-tick=N starts the window at the Nth tick (0-based): the headline skips an interval where this job's own session
// spent most of a point, because #1380's 13.4..24.96 $/point range then swamps the subtraction.
const ticks = allTicks.slice(Number(arg('from-tick', 0)));
const first = ticks[0], last = ticks.at(-1);
const points = last.percent - first.percent;

function sessionUsd(from, to) {
  let usd = 0;
  const dir = arg('session-dir');
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))) {
    const seen = new Set();
    for (const r of lines(path.join(dir, f))) {
      const u = r.message?.usage; if (!u || r.type !== 'assistant' || !r.timestamp) continue;
      if (r.timestamp < from || r.timestamp > to) continue;
      const id = r.message?.id; if (id && seen.has(id)) continue; if (id) seen.add(id);
      const cw1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0, cw5 = u.cache_creation?.ephemeral_5m_input_tokens ?? Math.max(0, (u.cache_creation_input_tokens || 0) - cw1h);
      usd += ((u.input_tokens || 0) * OPUS.in + (u.output_tokens || 0) * OPUS.out + (u.cache_read_input_tokens || 0) * OPUS.cache_read + cw1h * OPUS.cache_write_1h + cw5 * OPUS.cache_write_5m) / 1e6;
    }
  }
  return usd;
}

const rate = (haiku, sess, opusPt) => haiku / (points - sess / opusPt);
const haikuMid = last.haiku_usd - first.haiku_usd;
const haikuLo = last.pre.haiku_usd - first.haiku_usd, haikuHi = last.haiku_usd - first.pre.haiku_usd;
const sess = sessionUsd(first.meter_at, last.meter_at);
const intervals = allTicks.slice(1).map((t, i) => {
  const s = sessionUsd(allTicks[i].meter_at, t.meter_at);
  return { from: allTicks[i].meter_at, to: t.meter_at, percent: `${allTicks[i].percent}->${t.percent}`, haiku_list_usd: +(t.haiku_usd - allTicks[i].haiku_usd).toFixed(3), session_opus_list_usd: +s.toFixed(3), haiku_usd_per_point_net: +((t.haiku_usd - allTicks[i].haiku_usd) / (1 - s / OPUS_PT.mid)).toFixed(2) };
});

const mid = rate(haikuMid, sess, OPUS_PT.mid);
const combos = [haikuLo, haikuHi].flatMap((h) => [OPUS_PT.lo, OPUS_PT.hi].map((o) => rate(h, sess, o)));
const lo = Math.min(...combos), hi = Math.max(...combos);

// Work done: categorize calls (25 pictures each) in the window, and every picture the job has categorized.
const calls = lines(arg('calls')).filter((c) => /haiku/.test(c.model || '') && c.list_cost_usd != null);
const inWin = calls.filter((c) => c.at > first.meter_at && c.at <= last.meter_at);
const picsWin = inWin.reduce((a, c) => a + (c.items || 0), 0), usdWin = inWin.reduce((a, c) => a + c.list_cost_usd, 0);
const allPics = new Set(lines(arg('cache')).map((r) => r.id ?? r._id ?? r.image_id).filter(Boolean)).size;
const usdPer1kPics = (usdWin / picsWin) * 1000;
const pageUsd = Number(arg('panel-usd')) / Number(arg('panel-pages'));

const out = {
  issue: 1397,
  at: new Date().toISOString(),
  window: { from: first.meter_at, to: last.meter_at, meter: `${first.percent}% -> ${last.percent}%`, points, tick_bracket_reads: { first: [first.pre.meter_at, first.meter_at], last: [last.pre.meter_at, last.meter_at] } },
  why_this_window: 'the first window (results superseded below) overlapped another job on the same login (Opus, 10:19Z-11:06Z); this one starts at the first tick after that job ended and ran Haiku only, apart from this job\'s own session turns, which are subtracted',
  haiku_list_usd_in_window: { mid: +haikuMid.toFixed(3), lo: +haikuLo.toFixed(3), hi: +haikuHi.toFixed(3) },
  haiku_calls_in_window: last.calls - first.calls,
  haiku_tokens_in_window: { in: last.tokens_in - first.tokens_in, out: last.tokens_out - first.tokens_out },
  session_opus_list_usd_in_window: +sess.toFixed(3),
  session_points_at_20_80: +(sess / OPUS_PT.mid).toFixed(3),
  haiku_usd_per_point: { mid: +mid.toFixed(2), lo: +lo.toFixed(2), hi: +hi.toFixed(2) },
  per_interval: intervals,
  sonnet_opus_usd_per_point_1380: OPUS_PT,
  ratio_to_sonnet_opus: +(mid / OPUS_PT.mid).toFixed(2),
  categorize: { pictures_in_window: picsWin, calls_in_window: inWin.length, list_usd_in_window: +usdWin.toFixed(3), list_usd_per_1000_pictures: +usdPer1kPics.toFixed(3), points_per_1000_pictures: +(usdPer1kPics / mid).toFixed(4), pictures_categorized_total: allPics },
  ocr_page: { list_usd_per_page: +pageUsd.toFixed(5), source: 'part B1 sealed panels, Haiku through claude -p, 919 pages', points_per_page: +(pageUsd / mid).toFixed(6), points_per_1000_pages: +((pageUsd / mid) * 1000).toFixed(3) },
};
console.log(JSON.stringify(out, null, 1));
