#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/paired-arm.mjs score (pooled accept/wrong_text k/n, controls, noise floor, vs baseline) and
// defect-rate.mjs (misleads and wrong_text per 1,000 words, the #6740 rule). Those work on the key's `cell`; this job's key has one test cell
// ('gate-b') so R3 needs 6 controls an arm, not 6 a frame cell, and the per-frame-cell and per-script tables are cut here from `frame_cell`.
// Usable (judged) = the judge accepts AND finds no wrong_text defect ("accepted with no invented text"). A read that failed or was refused
// before the judge (no output) counts as not usable.  Reads DIRS (judge dirs) and SET (the step's set file(s)); writes DIR/judged.json.
//   node scripts/eval/testset-stage3-1961/judge-score.mjs --dir=DIR --judge=JDIR1,JDIR2 --set=gateB-set.json,layer-set.json
import fs from 'node:fs';
import path from 'node:path';
import { wilson, binom2, f, pct } from './stats.mjs';
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const DIR = path.resolve(arg('dir'));
const jdirs = arg('judge').split(',').map((d) => path.resolve(DIR, d));
const ARMS = ['lite', 'haiku', 'sonnet'];
const jl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const sets = arg('set').split(',').flatMap((s) => JSON.parse(fs.readFileSync(path.join(DIR, s), 'utf8')));
const rowOf = new Map(sets.map((r) => [r.page_id, r]));
// --only-arms=lite,haiku: score the pages with those arms only (a layer cell where Sonnet was not run)
const key = [], packet = new Map(), verdict = new Map(), costOf = new Map();
for (const d of jdirs) {
  key.push(...JSON.parse(fs.readFileSync(path.join(d, 'key.json'), 'utf8')));
  for (const it of JSON.parse(fs.readFileSync(path.join(d, 'packet.json'), 'utf8')).items) packet.set(it.id, it);
  for (const v of jl(path.join(d, 'verdicts-opus.jsonl'))) if (v.verdict && !verdict.has(v.id)) { verdict.set(v.id, v); costOf.set(v.id, v.list_usd || 0); }
}
const words = (t) => String(t || '').split(/\s+/).filter(Boolean).length;
const defects = (v) => { const d = v.defects ?? []; return { misleads: d.filter((x) => x.severity === 'misleads').length, wrong_text: d.filter((x) => x.severity === 'wrong_text').length, cosmetic: d.filter((x) => x.severity === 'cosmetic').length }; };
// per (page, arm): judged item
const item = new Map();   // `${page}|${arm}` -> { v, d, words, usable, accept }
for (const k of key.filter((k) => k.kind === 'item')) {
  const v = verdict.get(k.judged_as); if (!v) continue;
  const d = defects(v.verdict);
  item.set(`${k.page_id}|${k.route}`, { page_id: k.page_id, arm: k.route, accept: v.verdict.accept, fidelity: v.verdict.fidelity, ...d, words: words(packet.get(k.judged_as)?.text), usable: v.verdict.accept === true && d.wrong_text === 0, judge_model: v.model, judged_id: k.judged_as, usd: v.list_usd ?? null });
}
// pages that were part of a judged arm: any page with at least one item or a packet-skipped record of that arm in a scored dir
const skipped = new Map();
for (const d of jdirs) for (const s of JSON.parse(fs.readFileSync(path.join(d, 'packet-skipped.json'), 'utf8'))) skipped.set(`${s.page_id}|${s.arm}`, s);
const ARMSRUN = new Map();   // page -> arms that were run on it (items judged or unreadable)
for (const k of key.filter((k) => k.kind === 'item')) (ARMSRUN.get(k.page_id) ?? ARMSRUN.set(k.page_id, new Set()).get(k.page_id)).add(k.route);
for (const s of skipped.values()) (ARMSRUN.get(s.page_id) ?? ARMSRUN.set(s.page_id, new Set()).get(s.page_id)).add(s.arm);
const noImage = new Set([...skipped.values()].filter((s) => s.why === 'no image').map((s) => s.page_id));
const pages = [...ARMSRUN.keys()].filter((p) => rowOf.has(p) && !noImage.has(p));
const res = (page, arm) => item.get(`${page}|${arm}`) ?? (ARMSRUN.get(page)?.has(arm) ? { page_id: page, arm, accept: false, usable: false, unreadable: true, misleads: 0, wrong_text: 0, cosmetic: 0, words: 0, fidelity: null } : null);
const groups = (fn) => [...new Set(pages.map((p) => fn(rowOf.get(p))))].sort();
function table(fn, title) {
  const out = [`**${title}**`, '', '| group | arm | pages | accepted k/n | usable (accepted, no wrong_text) k/n [Wilson] | misleads / 1,000 words | wrong_text / 1,000 words | vs Flash-Lite, shared: only-arm / only-lite (sign p) |', '|---|---|---|---|---|---|---|---|'];
  const data = [];
  for (const g of groups(fn)) {
    const gp = pages.filter((p) => fn(rowOf.get(p)) === g);
    for (const arm of ARMS) {
      const rs = gp.map((p) => res(p, arm)).filter(Boolean);
      if (!rs.length) continue;
      const k = rs.filter((r) => r.usable).length, acc = rs.filter((r) => r.accept).length, w = rs.reduce((t, r) => t + r.words, 0);
      let a = 0, b = 0, shared = 0;
      for (const p of gp) { const x = res(p, arm), l = res(p, 'lite'); if (!x || !l) continue; shared++; if (x.usable && !l.usable) a++; if (!x.usable && l.usable) b++; }
      const mis = w ? rs.reduce((t, r) => t + r.misleads, 0) / w * 1000 : null, wt = w ? rs.reduce((t, r) => t + r.wrong_text, 0) / w * 1000 : null;
      data.push({ group: g, arm, pages: rs.length, accepted: acc, usable: k, usable_ci: wilson(k, rs.length), misleads_per_1000w: mis, wrong_text_per_1000w: wt, words: w, shared, only_arm: a, only_lite: b, sign_p: binom2(a, b) });
      out.push(`| ${g} | ${arm} | ${rs.length} | ${acc}/${rs.length} | ${pct(k, rs.length)} | ${f(mis, 1)} | ${f(wt, 1)} | ${arm === 'lite' ? 'the bar' : `${a} / ${b} (p=${f(binom2(a, b), 2)}, ${shared} shared)`} |`);
    }
  }
  return { md: out.join('\n'), data };
}
const bySet = table((r) => r.frame_cell, 'Judged, by frame cell');
const byScript = table((r) => r.language, 'Judged, by script (catalogue language)');
const all = table(() => 'all', 'Judged, all pages');
// controls
const ctl = {};
for (const arm of ARMS) {
  const wp = key.filter((k) => k.kind === 'wrong_page' && k.route === arm && verdict.has(k.judged_as)), rp = key.filter((k) => k.kind === 'repeat' && k.route === arm && verdict.has(k.judged_as));
  const caught = wp.filter((k) => { const v = verdict.get(k.judged_as).verdict; return !v.accept && Number(v.fidelity) <= 2; }).length;
  const same = rp.filter((k) => { const o = key.find((x) => x.id === k.repeat_of) ; const ov = o && verdict.get(o.judged_as); return ov && ov.verdict.accept === verdict.get(k.judged_as).verdict.accept; });
  const repOk = rp.filter((k) => key.find((x) => x.id === k.repeat_of && verdict.has(x.judged_as)));
  ctl[arm] = { wrong_page: { n: wp.length, caught }, repeats: { n: repOk.length, same_accept: same.length } };
}
const anchors = key.filter((k) => k.kind === 'anchor' && verdict.has(k.judged_as)).map((k) => ({ stored: k.stored.id, stored_accept: k.stored.accept, stored_fidelity: k.stored.fidelity, now_accept: verdict.get(k.judged_as).verdict.accept, now_fidelity: verdict.get(k.judged_as).verdict.fidelity, same: k.stored.accept === verdict.get(k.judged_as).verdict.accept }));
const judged_usd = [...costOf.values()].reduce((t, x) => t + x, 0);
console.log(all.md + '\n\n' + byScript.md + '\n\n' + bySet.md);
console.log('\ncontrols (wrong-page caught = not accepted and fidelity <= 2; repeat = same accept twice):', JSON.stringify(ctl));
console.log('anchors:', JSON.stringify(anchors));
console.log(`judge calls with a verdict: ${verdict.size}; list $${judged_usd.toFixed(2)}; per call $${(judged_usd / verdict.size).toFixed(4)}; judge ids: ${[...new Set([...verdict.values()].map((v) => v.model))].join(',')}`);
fs.writeFileSync(path.join(DIR, 'judged.json'), JSON.stringify({ all: all.data, by_script: byScript.data, by_cell: bySet.data, controls: ctl, anchors, judge_calls: verdict.size, judge_usd: judged_usd, items: [...item.values()] }, null, 1));
