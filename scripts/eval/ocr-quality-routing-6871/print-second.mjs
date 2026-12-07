#!/usr/bin/env node
// PRIOR ART: scripts/eval/paddle-self-agree-6871/print-score.mjs (stage 2's scorer: Paddle flip d against the Opus
// verdicts) and print2-prep.mjs on branch eval/paddle-self-agree-print2-6871 (the bag measure, copied). This adds a
// second ENGINE's read of stage 2's judged pages and scores its bag by PREREG-print-second-engine.md. Files only.
/**
 *   node print-second.mjs prep  <stage2 job dir> <work dir>     → work/req.jsonl (uid, image, prompt), work/paddle.json
 *   python3 scripts/eval/run-cli-arm.py --requests work/req.jsonl --out work/out-flashlow.jsonl --arm flashlow-print-second \
 *       --model gemini-3.8-flash-low --job ocr-quality-routing-6871 --kind ocr --parallel 2 --workdir work/cli-ws
 *   node print-second.mjs score <stage2 job dir> <work dir> <results dir>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bodyText, foldHan } from '../ground-truth-5935/lib.mjs';
import { cer } from '../zh-skqs-5568-kanripo.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const [, , CMD, S2, W, OUT] = process.argv;
const DITTO = /[｜|│┃]/g;
const han = (t) => foldHan(bodyText(t).replace(DITTO, '丨'));
const dis = (a, b) => (a == null || b == null ? null : (cer(a, b) + cer(b, a)) / 2);
const bagOf = (s) => { const m = new Map(); for (const c of s) m.set(c, (m.get(c) || 0) + 1); return m; };
const dBag = (a, b) => { if (a == null || b == null) return null; const A = bagOf(a), B = bagOf(b); let x = 0; for (const [k, v] of A) x += Math.abs(v - (B.get(k) || 0)); for (const [k, v] of B) if (!A.has(k)) x += v; return x / Math.max(1, [...a].length + [...b].length); };
const jsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
const wilson = (k, n, z = 1.96) => { if (!n) return null; const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return { k, n, rate: r3(p), ci: [r3((c - h) / d), r3((c + h) / d)] }; };
const auroc = (s, y) => { const pos = s.filter((_, i) => y[i]), neg = s.filter((_, i) => !y[i]); if (!pos.length || !neg.length) return null; let w = 0; for (const p of pos) for (const q of neg) w += p > q ? 1 : p === q ? 0.5 : 0; return r3(w / (pos.length * neg.length)); };

const opened = (r) => (r.gate_calls || []).some((c) => c === 'read_file' || c === 'view_file');
const key = JSON.parse(fs.readFileSync(path.join(S2, 'judge/key.json'), 'utf8'));
const tpl = fs.readFileSync(path.join(HERE, '../paddle-self-agree-6871/prompt-print.txt'), 'utf8');
const [pre, post] = tpl.split('{TRANSCRIPTION}');
const reqs = jsonl(path.join(S2, 'judge/requests.jsonl')).filter((r) => key[r.uid] && key[r.uid].group !== 'control');

if (CMD === 'prep') {
  fs.mkdirSync(W, { recursive: true });
  const prompt = fs.readFileSync(path.join(HERE, 'print-read-prompt.txt'), 'utf8');
  const paddle = {};
  for (const r of reqs) { if (!r.prompt.startsWith(pre) || !r.prompt.endsWith(post)) throw new Error(`prompt shape: ${r.uid}`); paddle[r.uid] = r.prompt.slice(pre.length, r.prompt.length - post.length); }
  fs.writeFileSync(path.join(W, 'paddle.json'), JSON.stringify(paddle));
  fs.writeFileSync(path.join(W, 'req.jsonl'), reqs.map((r) => JSON.stringify({ uid: r.uid, image: r.image, prompt })).join('\n') + '\n');
  console.log(`${reqs.length} requests → ${W}/req.jsonl`);
} else if (CMD === 'score') {
  const paddle = JSON.parse(fs.readFileSync(path.join(W, 'paddle.json'), 'utf8'));
  const verdict = new Map(jsonl(path.join(S2, 'judge/opus.jsonl')).map((r) => [r.uid, r.json?.verdict ?? null]));
  // amendment 1: a read counts only when the call's tool log shows the image was opened; the retry file wins
  const flash = new Map(); let unopened = 0;
  for (const f of ['out-flashlow.jsonl', 'out-flashlow-retry.jsonl']) if (fs.existsSync(path.join(W, f))) for (const r of jsonl(path.join(W, f))) { if (!r.text || !r.text.trim()) continue; if (opened(r)) flash.set(r.uid, r.text); else unopened++; }
  // stage 2's own arms, for the Paddle-flip bag on the same pages
  const pages = new Map(JSON.parse(fs.readFileSync(path.join(S2, 'pages.json'), 'utf8')).map((p) => [p.pid, p]));
  const leaf = (armDir, p) => { const ts = p.leaves.map((n) => { const f = path.join(S2, armDir, 'out', p.bid, `${n}.txt`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null; }); return ts.some((t) => t == null) ? null : han(ts.join('\n')); };
  const rows = reqs.map((r) => {
    const k = key[r.uid], v = verdict.get(r.uid), p = pages.get(k.pid), hp = han(paddle[r.uid]), hf = flash.has(r.uid) ? han(flash.get(r.uid)) : null;
    const on = p ? leaf('ON', p) : null, off = p ? leaf('OFF', p) : null;
    return { uid: r.uid, pid: k.pid, bid: k.bid, group: k.group, verdict: v, bad: v === 'material' || v === 'unusable', han: [...hp].length, flash_han: hf == null ? null : [...hf].length,
      d_flip: r3(k.d), bag_flip: r3(dBag(on, off)), bag_flash: r3(dBag(hp, hf)), d_flash: r3(dis(hp, hf)) };
  });
  const ok = rows.filter((r) => r.bag_flash != null && r.verdict);
  const ranked = ok.slice().sort((a, b) => b.bag_flash - a.bag_flash);
  const N = Math.round(ok.length * 0.2), top = ranked.slice(0, N), rest = ranked.slice(N);
  const side = (s) => wilson(s.filter((r) => r.bad).length, s.length);
  const rw = (s) => { const f = s.filter((r) => r.group === 'flagged'), u = s.filter((r) => r.group === 'unflagged'); return { flagged: f.length, unflagged: u.length }; };
  const res = {
    prereg: 'scripts/eval/ocr-quality-routing-6871/PREREG-print-second-engine.md', pages: rows.length, read_by_flash: ok.length, replies_without_opening_the_image: unopened, not_read: rows.filter((r) => r.bag_flash == null).map((r) => r.uid),
    base_bad: side(ok), top20pct: { n: N, threshold_lands_at: top.length ? top[top.length - 1].bag_flash : null, bad: side(top), stage2_groups: rw(top) }, rest: { bad: side(rest), stage2_groups: rw(rest) },
    share_of_bad_caught: [top.filter((r) => r.bad).length, ok.filter((r) => r.bad).length],
    median_bag_flash: ranked.length ? ranked[Math.floor(ranked.length / 2)].bag_flash : null,
    auroc: { bag_flash: auroc(ok.map((r) => r.bag_flash), ok.map((r) => r.bad)), d_flash_order_sensitive: auroc(ok.map((r) => r.d_flash), ok.map((r) => r.bad)),
      d_flip_paddle: auroc(ok.map((r) => r.d_flip), ok.map((r) => r.bad)), bag_flip_paddle: auroc(ok.filter((r) => r.bag_flip != null).map((r) => r.bag_flip), ok.filter((r) => r.bag_flip != null).map((r) => r.bad)) },
  };
  res.pass = { half_of_flagged_bad: res.top20pct.bad.k >= Math.ceil(N / 2), twice_the_rest: res.rest.bad.rate === 0 ? res.top20pct.bad.k > 0 : res.top20pct.bad.rate >= 2 * res.rest.bad.rate };
  res.pass.overall = res.pass.half_of_flagged_bad && res.pass.twice_the_rest;
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'print-second-engine.json'), JSON.stringify(res, null, 1));
  fs.writeFileSync(path.join(OUT, 'print-second-engine-rows.json'), '[\n' + rows.map((r) => JSON.stringify(r)).join(',\n') + '\n]\n');
  console.log(JSON.stringify(res, null, 1));
} else if (CMD === 'retry') {
  const good = new Set(jsonl(path.join(W, 'out-flashlow.jsonl')).filter((r) => r.text && r.text.trim() && opened(r)).map((r) => r.uid));
  const todo = jsonl(path.join(W, 'req.jsonl')).filter((r) => !good.has(r.uid));
  fs.writeFileSync(path.join(W, 'req-retry.jsonl'), todo.map((r) => JSON.stringify(r)).join('\n') + (todo.length ? '\n' : ''));
  console.log(`${todo.length} to retry`);
} else { console.error('prep | retry | score'); process.exit(1); }
