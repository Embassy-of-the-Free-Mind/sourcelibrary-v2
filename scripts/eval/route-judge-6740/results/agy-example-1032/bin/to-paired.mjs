// PRIOR ART: /data/scratch/sl/jobs/speculum-reread-1004/bin (the #1004 judge, reused) and scripts/eval/route-judge-6740/paired-arm.mjs — this file is the #1032 job's copy, kept so the run can be repeated; paired-arm.mjs scores, it does not judge multi-arm packets
// Convert judge5.mjs output (one multi-arm verdict per page) into paired-arm.mjs files: key.json rows per (page, arm)
// and verdicts-opus.jsonl. accept = main text and commentary present, no loop, invented + wrong numbers <= ACCEPT_MAX
// (9 = 1.5 x Opus's #1004 rate of 6.1 a page, the brief's decision line). fidelity = -(invented + wrong numbers).
// Optional: a repeat judge dir (#1004's 3-arm judge) whose labels map to arm names via REPEAT_MAP (e.g. agy=B,opus=C).
import fs from 'node:fs'; import crypto from 'node:crypto';
const [judgeDir, outDir, book, cell, repeatDir, repeatMap] = process.argv.slice(2);
const MAX = Number(process.env.ACCEPT_MAX || 9);
fs.mkdirSync(outDir, { recursive: true });
const cnt = (a) => (a || []).reduce((s, i) => s + (Number(i.count) || 1), 0);
const conv = (x) => { const inv = cnt(x.invented), num = cnt(x.wrong_numbers); const ok = x.main_text === 'present' && x.commentary === 'present' && !x.looped;
  const defects = [...(x.invented || []).map((i) => ({ severity: 'misleads', kind: 'invented', printed: i.printed, written: i.written, count: i.count })), ...(x.wrong_numbers || []).map((i) => ({ severity: 'misleads', kind: 'number', printed: i.printed, written: i.written }))];
  if (x.main_text !== 'present') defects.push({ severity: 'wrong_text', kind: 'main_text_' + x.main_text }); if (x.looped) defects.push({ severity: 'wrong_text', kind: 'loop' });
  return { accept: ok && inv + num <= MAX, fidelity: -(inv + num), defects, invented: inv, wrong_numbers: num, main_text: x.main_text, commentary: x.commentary, looped: !!x.looped }; };
const id = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);
const key = [], ver = [];
const load = (dir, map, kind) => { const k = JSON.parse(fs.readFileSync(dir + '/key.json', 'utf8'));
  for (const l of fs.readFileSync(dir + '/verdicts.jsonl', 'utf8').split('\n').filter(Boolean)) { const r = JSON.parse(l); if (!r.verdict) continue;
    for (const [L, arm0] of Object.entries(k[r.page_id])) { if (L.length !== 1) continue; const arm = map ? map[arm0] : arm0; if (!arm) continue; const i = id(kind + r.page_id + arm);
      key.push({ id: i, judged_as: i, cell, route: arm, kind, page_id: r.page_id, book_id: book }); ver.push({ id: i, verdict: conv(r.verdict[L]) }); } } };
load(judgeDir, null, 'item');
if (repeatDir) load(repeatDir, Object.fromEntries(repeatMap.split(',').map((p) => p.split('='))), 'repeat');
fs.writeFileSync(outDir + '/key.json', JSON.stringify(key, null, 1)); fs.writeFileSync(outDir + '/verdicts-opus.jsonl', ver.map((v) => JSON.stringify(v)).join('\n') + '\n');
console.log('rows', key.length, 'items', key.filter((k) => k.kind === 'item').length, 'repeats', key.filter((k) => k.kind === 'repeat').length);
