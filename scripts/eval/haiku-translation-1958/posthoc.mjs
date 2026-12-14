#!/usr/bin/env node
// v3#1958 POST-HOC additions (Derek's inbox notes 2026-12-08 16:41Z, 17:04Z, 17:18Z), labelled post-hoc in the report:
//   A. Haiku with thinking really off (`claude -p --settings '{"alwaysThinkingEnabled":false}'`), Haiku's saved prompts.
//   B. Judge thinking check: 40 judged items (the main packet's 30 repeat originals + 10 more), Opus with thinking
//      really off on all 40, and a plain as-run repeat on the 10 that have none.
//   C. Translator wobble: 40 Haiku pages translated once more exactly as run, judged once by the Opus judge as run.
// PRIOR ART: scripts/batch/claude-translate.mjs read (the writer; not used here because a fresh read is kept as a
//   reusable read of the same model and prompt, and a thinking-off read must never be reused as an as-run one; this
//   file imports its claudeCall and splitBlockReply instead); judge.mjs (the judge, now with --settings/--tag/--packet);
//   score.mjs (the rule; this file reuses its weights and per-page denominator).
//
//   node posthoc.mjs pick   --run=R                       -> R/posthoc/{wobble-ids,check40,check10}.json
//   node posthoc.mjs write  --run=R --arm=nothink|wobble  -> R/posthoc/<arm>/<page_id>.{txt,meta.json}, calls.jsonl
//   node posthoc.mjs packet --run=R                       -> R/posthoc/packet.json, key.json
//   node posthoc.mjs score  --main=DIR --ph=DIR           (DIR: key/packet/verdicts; prints and writes posthoc-scores.json)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { makeRng } from '../lib/paired-stats.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const MODE = process.argv[2];
const J = (f) => JSON.parse(fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : zlib.gunzipSync(fs.readFileSync(f + '.gz')).toString('utf8'));
const hx = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);
const NOTHINK = '{"alwaysThinkingEnabled":false}';
const R = arg('run'), PH = R && path.join(R, 'posthoc');

if (MODE === 'pick') {
  fs.mkdirSync(PH, { recursive: true });
  const key = J(path.join(R, 'judge', 'key.json'));
  const haiku = key.filter((k) => k.kind === 'item' && k.route === 'haiku');
  // C: 40 Haiku pages, spread over languages (round robin over languages, fixed order by hash).
  const byLang = Object.values(Object.groupBy(haiku.sort((a, b) => hx(`wob:${a.id}`).localeCompare(hx(`wob:${b.id}`))), (k) => k.lang));
  const wob = []; for (let i = 0; wob.length < 40; i++) { let any = false; for (const g of byLang) if (g[i] && wob.length < 40) { wob.push(g[i].page_id); any = true; } if (!any) break; }
  // B: the 30 repeat originals, plus 10 more items spread over arms and languages.
  const reps = key.filter((k) => k.kind === 'repeat').map((k) => k.repeat_of);
  const pool = key.filter((k) => k.kind === 'item' && !reps.includes(k.id)).sort((a, b) => hx(`chk:${a.id}`).localeCompare(hx(`chk:${b.id}`)));
  const extra = []; const seen = new Set();
  for (const k of pool) { const g = `${k.route}|${k.lang}`; if (extra.length < 10 && !seen.has(g)) { extra.push(k.id); seen.add(g); } }
  fs.writeFileSync(path.join(PH, 'wobble-ids.json'), JSON.stringify(wob));
  fs.writeFileSync(path.join(PH, 'check40.json'), JSON.stringify([...reps, ...extra]));
  fs.writeFileSync(path.join(PH, 'check10.json'), JSON.stringify(extra));
  fs.writeFileSync(path.join(PH, 'nothink-ids.json'), JSON.stringify([...new Set(haiku.map((k) => k.page_id))]));
  console.log(`picked: wobble ${wob.length} pages, check ${reps.length}+${extra.length} items, nothink ${new Set(haiku.map((k) => k.page_id)).size} pages`);
} else if (MODE === 'write') {
  const { claudeCall, splitBlockReply } = await import('../../batch/claude-translate.mjs');
  const { takeAnchors } = await import('../../lib/block-page-guard.mjs');
  const ARM = arg('arm'); if (!['nothink', 'wobble'].includes(ARM)) throw new Error('--arm=nothink|wobble');
  const FROM = path.join(R, 'arms', 'haiku'), OUT = path.join(PH, ARM); fs.mkdirSync(OUT, { recursive: true });
  const ids = J(path.join(PH, ARM === 'nothink' ? 'nothink-ids.json' : 'wobble-ids.json'));
  const extraArgs = ARM === 'nothink' ? ['--settings', NOTHINK] : [];
  const todo = ids.filter((id) => !fs.existsSync(path.join(OUT, `${id}.meta.json`)) && fs.existsSync(path.join(FROM, `${id}.meta.json`)));
  console.log(`${ARM}: ${todo.length} of ${ids.length} to write`);
  let stop = null, checked = ARM !== 'nothink' || fs.readdirSync(OUT).some((f) => f.endsWith('.meta.json'));
  const one = async (id) => {
    const m = J(path.join(FROM, `${id}.meta.json`));
    if (m.exit !== 0 || !m.prompt_sent_file) { console.log(`  ${id}: no as-run read to repeat`); return; }
    const sent = fs.readFileSync(path.join(FROM, m.prompt_sent_file), 'utf8');
    const ws = fs.mkdtempSync(path.join(process.env.JOB_SCRATCH || os.tmpdir(), 'ph-'));
    const r = await claudeCall(sent, 'haiku', ws, { extraArgs });
    fs.rmSync(ws, { recursive: true, force: true });
    const row = { ts: new Date().toISOString(), arm: ARM, page_id: id, model: r.model, settings: ARM === 'nothink' ? NOTHINK : null, secs: Math.round(r.secs * 10) / 10, cls: r.cls, usage: r.usage, reply_chars: r.text.length };
    fs.appendFileSync(path.join(OUT, 'calls.jsonl'), JSON.stringify(row) + '\n');
    if (r.cls === 'usage_limit') { stop = `usage limit: ${r.err}`; return; }
    let texts = null;
    for (const n of [...new Set([m.page_label, m.page_number, ...[...sent.matchAll(/<translation page="(\d+)">/g)].map((x) => Number(x[1]))].filter((x) => x != null))]) { texts = splitBlockReply(r.text, [n]); if (texts) break; }
    if (texts) takeAnchors(texts);
    const text = texts ? [...texts.values()][0] : '';
    fs.writeFileSync(path.join(OUT, `${id}.txt`), text);
    fs.writeFileSync(path.join(OUT, `${id}.meta.json`), JSON.stringify({ page_id: id, book_id: m.book_id, page_number: m.page_number, posthoc: ARM, model: r.model, settings: row.settings, prompt_sent_hash: m.prompt_sent_hash, prompt_from: `${FROM}/${m.prompt_sent_file}`, ocr_hash: m.ocr_hash, call_usage: r.usage, secs: row.secs, exit: text ? 0 : 1, error_class: r.cls || (text ? null : 'page_tags_mismatch') }, null, 1));
    console.log(`  ${id}: ${text ? `ok ${text.length} chars` : r.cls || 'refused'} out=${r.usage?.output} think=${r.usage?.thinking} (${row.secs}s)`);
    return { r, text };
  };
  if (!checked && todo.length) {
    // The first thinking-off call proves the setting before the rest run (Derek 16:41Z).
    const x = await one(todo.shift());
    const th = x?.r?.usage?.thinking, out = x?.r?.usage?.output ?? 0, est = Math.round((x?.r?.text?.length ?? 0) / 3.2);
    console.log(`thinking check: thinking_tokens=${th} output=${out} reply≈${est} tokens`);
    if (th == null ? out > 1.6 * est + 200 : th > 0) { console.log('STOP: thinking is not off on the first call'); process.exit(4); }
  }
  const PAR = Number(arg('par', 3)); let i = 0;
  await Promise.all(Array.from({ length: PAR }, async () => { while (!stop && i < todo.length) await one(todo[i++]); }));
  if (stop) { console.log(`STOP: ${stop}`); process.exit(3); }
} else if (MODE === 'packet') {
  const P = new Map(J(path.join(R, 'judge', 'packet.json')).items.map((x) => [x.id, x]));
  const key = J(path.join(R, 'judge', 'key.json')).filter((k) => k.kind === 'item' && k.route === 'haiku');
  const items = [], keys = [];
  for (const arm of String(arg('arms', 'nothink,wobble')).split(',')) for (const k of key) {
    const f = path.join(PH, arm, `${k.page_id}.txt`); if (!fs.existsSync(f)) continue;
    const text = fs.readFileSync(f, 'utf8'); if (!text.trim()) continue;
    const base = P.get(k.id), id = hx(`ph:${arm}:${k.page_id}`);
    items.push({ ...base, id, text }); keys.push({ id, judged_as: id, kind: 'item', route: `haiku-${arm}`, of: k.id, page_id: k.page_id, book_id: k.book_id, lang: k.lang, cell: k.cell, words: text.split(/\s+/).filter(Boolean).length });
  }
  items.sort((a, b) => hx(`o:${a.id}`).localeCompare(hx(`o:${b.id}`)));
  fs.writeFileSync(path.join(PH, 'packet.json'), JSON.stringify({ items }));
  fs.writeFileSync(path.join(PH, 'key.json'), JSON.stringify(keys, null, 1));
  console.log(`post-hoc packet: ${items.length} items`, Object.fromEntries(Object.entries(Object.groupBy(keys, (k) => k.route)).map(([r, v]) => [r, v.length])));
} else if (MODE === 'score') {
  const MAIN = arg('main'), PHD = arg('ph');
  const { W } = { W: { cosmetic: 0, misleads: 1, wrong_text: 3 } };
  const verd = (f) => { const m = new Map(); if (!fs.existsSync(f)) return m; for (const l of fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)) { const r = JSON.parse(l); if (r.verdict) m.set(r.id, r); } return m; };
  const key = J(path.join(MAIN, 'key.json')), text = new Map(J(path.join(MAIN, 'packet.json')).items.map((x) => [x.id, x.text]));
  const words = (t) => String(t || '').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
  const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
  const den = new Map(); for (const [pid, ks] of Object.entries(Object.groupBy(key.filter((k) => k.kind === 'item'), (k) => k.page_id))) den.set(pid, median(ks.map((k) => words(text.get(k.id)))));
  const byId = new Map(key.map((k) => [k.id, k]));
  const rate = (row, pid) => (1000 * (row.verdict.defects || []).reduce((t, d) => t + (W[d.severity] ?? 0), 0)) / Math.max(1, den.get(pid));
  const ser = (row) => (row.verdict.defects || []).some((d) => d.severity === 'wrong_text');
  const main = verd(path.join(MAIN, 'verdicts-opus.jsonl'));
  // pairs: [{book, a, b, sa, sb}] -> mean |diff|, mean diff with 90% by-book bootstrap, serious flips, accept flips
  const summ = (pairs) => {
    if (!pairs.length) return null;
    const d = pairs.map((p) => p.b - p.a), books = Object.values(Object.groupBy(pairs, (p) => p.book)), rng = makeRng(1958), bs = [];
    for (let i = 0; i < 2000; i++) { const ps = []; for (let j = 0; j < books.length; j++) ps.push(...books[Math.floor(rng() * books.length)]); bs.push(ps.reduce((t, p) => t + p.b - p.a, 0) / ps.length); }
    bs.sort((x, y) => x - y);
    return { n: pairs.length, mean_a: +(pairs.reduce((t, p) => t + p.a, 0) / pairs.length).toFixed(2), mean_b: +(pairs.reduce((t, p) => t + p.b, 0) / pairs.length).toFixed(2), mean_abs_diff: +(d.reduce((t, x) => t + Math.abs(x), 0) / d.length).toFixed(2), mean_diff: +(d.reduce((t, x) => t + x, 0) / d.length).toFixed(2), ci90: [+bs[100].toFixed(2), +bs[1899].toFixed(2)], serious_flips: pairs.filter((p) => p.sa !== p.sb).length, serious_a: pairs.filter((p) => p.sa).length, serious_b: pairs.filter((p) => p.sb).length, accept_flips: pairs.filter((p) => p.aa !== p.ab).length };
  };
  const pair = (ra, rb, pid, book) => ({ book, a: rate(ra, pid), b: rate(rb, pid), sa: ser(ra), sb: ser(rb), aa: ra.verdict.accept, ab: rb.verdict.accept });
  const calls = (rows) => { const r = [...rows]; if (!r.length) return null; const m = (f) => +(r.reduce((t, x) => t + (f(x) ?? 0), 0) / r.length).toFixed(1); return { n: r.length, output_tokens: m((x) => x.usage?.output), thinking_tokens: m((x) => x.usage?.thinking ?? x.thinking_tokens), thinking_reported: r.filter((x) => (x.usage?.thinking ?? x.thinking_tokens) != null).length, secs: m((x) => x.secs), list_usd: +(r.reduce((t, x) => t + (x.list_usd ?? 0), 0)).toFixed(3) }; };
  const out = {};
  // B. judge thinking check.
  const nothink = verd(path.join(MAIN, 'verdicts-opus-nothink.jsonl')), rep10 = verd(path.join(MAIN, 'verdicts-opus-repeat.jsonl'));
  const repMain = new Map(key.filter((k) => k.kind === 'repeat' && main.has(k.id)).map((k) => [k.repeat_of, main.get(k.id)]));
  const chk = [...nothink.keys()].filter((id) => main.has(id));
  out.judge_check = {
    as_run_vs_repeat: summ(chk.filter((id) => repMain.has(id) || rep10.has(id)).map((id) => pair(main.get(id), repMain.get(id) ?? rep10.get(id), byId.get(id).page_id, byId.get(id).book_id))),
    as_run_vs_nothink: summ(chk.map((id) => pair(main.get(id), nothink.get(id), byId.get(id).page_id, byId.get(id).book_id))),
    calls: { as_run: calls(chk.map((id) => main.get(id))), repeat10: calls(rep10.values()), nothink: calls(nothink.values()) },
  };
  // A and C. Haiku thinking off, and Haiku call to call, each judged by the Opus judge as run.
  const phKey = J(path.join(PHD, 'key.json')), phV = verd(path.join(PHD, 'verdicts-opus.jsonl'));
  for (const arm of ['nothink', 'wobble']) {
    const ks = phKey.filter((k) => k.route === `haiku-${arm}` && phV.has(k.id) && main.has(k.of));
    out[`haiku_${arm}`] = { vs_as_run: summ(ks.map((k) => pair(main.get(k.of), phV.get(k.id), k.page_id, k.book_id))),
      by_language: Object.fromEntries(Object.entries(Object.groupBy(ks, (k) => k.lang)).map(([L, xs]) => [L, summ(xs.map((k) => pair(main.get(k.of), phV.get(k.id), k.page_id, k.book_id)))])) };
    const cf = path.join(PHD, arm, 'calls.jsonl');
    if (fs.existsSync(cf)) out[`haiku_${arm}`].writer_calls = calls(fs.readFileSync(cf, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((x) => ({ ...x, list_usd: x.usage?.list_cost_usd })));
  }
  fs.writeFileSync(path.join(PHD, 'posthoc-scores.json'), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
} else { console.error('pick|write|packet|score (see the header)'); process.exit(2); }
