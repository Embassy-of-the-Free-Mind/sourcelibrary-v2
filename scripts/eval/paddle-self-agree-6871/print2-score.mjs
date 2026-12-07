#!/usr/bin/env node
// Stage 3 scorer (PREREG-print2.md): per rule (A order >= 0.20, B bag >= 0.08), the material-or-worse rate on every
// judged page the rule flags, against the pages neither rule flags; controls; flag rates.  node print2-score.mjs [DIR]
import fs from 'node:fs';
import path from 'node:path';
import { wilson } from '../ground-truth-5935/lib.mjs';
const DIR = process.argv[2] || '/root/jobs/paddle-self-agree-6871/print2';
const key = JSON.parse(fs.readFileSync(path.join(DIR, 'judge/key.json'), 'utf8'));
const rd = new Map(fs.readFileSync(path.join(DIR, 'judge/opus.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.json).map((r) => [r.uid, r.json]));
const flags = JSON.parse(fs.readFileSync(path.join(DIR, 'flags.json'), 'utf8')).filter((p) => p.d != null);
const bad = (v) => v === 'material' || v === 'unusable';
const judged = Object.entries(key).filter(([u]) => rd.has(u)).map(([u, k]) => ({ ...k, uid: u, verdict: rd.get(u).verdict, errors: rd.get(u).errors || [] }));
const rate = (xs) => ({ n: xs.length, bad: xs.filter((x) => bad(x.verdict)).length, verdicts: Object.fromEntries(['clean', 'minor', 'material', 'unusable'].map((v) => [v, xs.filter((x) => x.verdict === v).length])), wilson: xs.length ? wilson(xs.filter((x) => bad(x.verdict)).length, xs.length) : null });
const pages = judged.filter((x) => x.group !== 'control');
const N = rate(pages.filter((x) => !x.A && !x.B)), A = rate(pages.filter((x) => x.A)), B = rate(pages.filter((x) => x.B));
const ctrl = judged.filter((x) => x.group === 'control');
const caught = ctrl.filter((x) => { const listed = x.errors.map((e) => `${e.transcription || ''}|${e.page || ''}`).join(' '); return bad(x.verdict) || x.planted.every((p) => [...p.text].slice(0, 3).some((c) => listed.includes(c))); }).length;
const passes = (R) => R.n > 0 && R.bad / R.n >= 0.5 && (N.bad === 0 ? R.bad > 0 : (R.bad / R.n) / (N.bad / N.n) >= 2);
const res = {
  flag_rate: { pages: flags.length, A: flags.filter((p) => p.A).length, B: flags.filter((p) => p.B).length, both: flags.filter((p) => p.A && p.B).length },
  A, B, neither: N, controls: { n: ctrl.length, caught },
  pass: { A: passes(A) && caught === ctrl.length, B: passes(B) && caught === ctrl.length },
  missing: Object.keys(key).filter((u) => !rd.has(u)),
};
fs.writeFileSync(path.join(DIR, 'results.json'), JSON.stringify(res, null, 1));
console.log(JSON.stringify(res, null, 1));
