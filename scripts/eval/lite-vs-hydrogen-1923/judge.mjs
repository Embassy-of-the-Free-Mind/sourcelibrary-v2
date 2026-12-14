#!/usr/bin/env node
// PRIOR ART: scripts/eval/gemini4-1476/judge-tr.mjs (the #1380/#1476 blind translation judge: same judgePrompt and
//   parseVerdict, same neutral ids, controls and repeats in one shuffled stream). It does not fit as is: its arms are
//   five fixed folders, it calls opusCall (a bare `claude -p`), and its key.json is not the paired-arm.mjs layout
//   (route / judged_as / cell). route-judge-6740/judge.mjs is the instrument but is wired to named OCR cells.
//   This file builds paired-arm.mjs's files for #1923 and judges through scripts/lib/claude-cli.mjs (the lean call).
//
// v3#1923.
//   packet-a --out=DIR   Part A: Hydrogen Low's stored #1476 English and Flash-Lite's English of the same 70 pages,
//                        one blind stream; the source and image are the ones the #1476 judge read.
//   packet-b --out=DIR --draw=FILE   Part B: served Spanish (ai-pivot-en, flash-lite) judged against the English it was
//                        made from, page image open (FILE from draw-b.mjs).
//   judge --out=DIR [--par=3] [--weekly-stop=92]   -> DIR/verdicts-opus.jsonl (resumable)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { judgePrompt, parseVerdict, TAXONOMY } from '../route-judge-6740/judge.mjs';
import { claudeCall } from '../../lib/claude-cli.mjs';
import { claudeUsage } from '../../lib/model-limits.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const STEP = process.argv[2], OUT = arg('out');
const SCR = process.env.JOB_SCRATCH || '/root/jobs/lite-vs-hydrogen-tr-1923';
const hx = (s) => crypto.createHash('sha256').update(`lite-vs-hydrogen-1923|${s}`).digest('hex').slice(0, 12);
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

function finish(items) {
  items.sort((a, b) => hx(`order:${a.id}`).localeCompare(hx(`order:${b.id}`)));
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'key.json'), JSON.stringify(items.map(({ source, text, image_file, ...k }) => ({ ...k, judged_as: k.id, image: path.basename(image_file) })), null, 1));
  // The packet the judge sees: no arm, no kind.
  fs.writeFileSync(path.join(OUT, 'packet.json'), JSON.stringify({ items: items.map(({ id, lang, task, source, text, image_file, judge_note }) => ({ id, lang, task, source, text, image_file, ...(judge_note && { judge_note }) })) }));
  const t = {}; for (const it of items) t[`${it.route}/${it.kind}`] = (t[`${it.route}/${it.kind}`] ?? 0) + 1;
  console.log(`packet: ${items.length} judge calls`, t);
}

function controlsAndRepeats(items, perArm, repsPerArm, sameLang = true) {
  const out = [];
  for (const route of [...new Set(items.map((x) => x.route))]) {
    const own = items.filter((x) => x.route === route).sort((a, b) => hx(`ctl:${a.id}`).localeCompare(hx(`ctl:${b.id}`)));
    let n = 0;
    for (const host of own) {
      if (n >= perArm) break;
      const donor = own.find((d) => (sameLang ? d.lang === host.lang : true) && d.book_id !== host.book_id && d.page_id !== host.page_id);
      if (!donor) continue;
      out.push({ ...host, id: hx(`ctl:${route}:${host.page_id}`), kind: 'wrong_page', donor_page: donor.page_id, text: donor.text });
      n++;
    }
    const reps = own.slice().sort((a, b) => hx(`rep:${a.id}`).localeCompare(hx(`rep:${b.id}`))).slice(0, repsPerArm);
    for (const r of reps) out.push({ ...r, id: hx(`rep:${r.id}`), kind: 'repeat', repeat_of: r.id });
  }
  return out;
}

function packetA() {
  const OLD = '/root/jobs/gemini4-1476';
  const src = new Map(J(path.join(OLD, 'tr-judge', 'packet.json')).items.filter((x) => x.kind === 'item').map((x) => [x.page_id, x]));
  const imgDir = path.join(SCR, 'img-a'); fs.mkdirSync(imgDir, { recursive: true });
  const ARMS = { 'hydrogen-low': path.join(OLD, 'arms', 'gemini-4-hydrogen-low', 'tr'), 'flash-lite': path.join(SCR, 'arms', 'flash-lite', 'tr') };
  const items = [];
  for (const s of J(path.join(OLD, 'run1380', 'tr-set.json'))) {
    const p = src.get(s.page_id);
    if (!p) { console.log(`no #1476 source for ${s.page_id}`); continue; }
    const img = path.join(imgDir, `${s.page_id}.jpg`);
    if (!fs.existsSync(img)) fs.copyFileSync(p.image_file, img);
    for (const [route, dir] of Object.entries(ARMS)) {
      const m = J(path.join(dir, `${s.page_id}.meta.json`));
      if (m.exit !== 0) { console.log(`${route} has no read of ${s.page_id}`); continue; }
      items.push({ id: hx(`item:${route}:${s.page_id}`), kind: 'item', route, cell: 'translation', page_id: s.page_id, book_id: s.book_id, lang: s.language, task: 'translation', source: p.source, text: fs.readFileSync(path.join(dir, `${s.page_id}.txt`), 'utf8'), image_file: img, ...(m.lenient && { lenient: true }), ...(m.tag_mismatch && { tag_mismatch: true }) });
    }
  }
  finish([...items, ...controlsAndRepeats(items, 6, 4)].map((x) => (x.kind === 'item' ? x : { ...x, lenient: undefined })));
}

// Part B. The library's judgePrompt reads "a candidate English translation of one page of a historical <lang> book"
// with the TRANSCRIPTION as its source. Here the candidate is Spanish made from the stored English; the prompt below is
// the same rubric, taxonomy and JSON answer, with the source block naming the English and the defects the brief asks for.
export function judgePromptEs(it, imageRef) {
  return `You are checking a candidate SPANISH translation of one page of a historical ${it.lang} book, for a library that publishes it beside the original. The Spanish was made from the library's ENGLISH translation of the page, given below; the English may itself have errors. The page image is the authority for what the page says; the English is what the Spanish was asked to render.

The page image is attached: ${imageRef}

ENGLISH TRANSLATION THE SPANISH WAS MADE FROM:
"""
${it.source}
"""

CANDIDATE SPANISH TRANSLATION:
"""
${it.text}
"""

Questions:
- accept: would a Spanish-speaking reader of this library be served by publishing this candidate as this page's Spanish translation (the page's statements, negations, names and numbers, as the English gives them; style aside), with nothing that matters lost, added or changed against the English, and no error the English does not have? true or false.
- fidelity: 1-5 to the English and the page (5 = faithful and complete, 4 = small slips that mislead no one, 3 = usable with real errors, 2 = substantially wrong or incomplete, 1 = not this page's translation at all).
- defects: every defect in the CANDIDATE that the English does not have, each tagged with ONE class code from this list (E2 only if nothing fits):
${TAXONOMY}
  For this task use in particular: T9 omission (a sentence, line, note or clause of the English missing in the Spanish); T7 or O1 invented text (Spanish that says something neither the English nor the page says); T8 or O6 wrong sense; T2 untranslated English left in (English words or sentences left as English, other than names and terms the English itself keeps in the original language); T1 broken or truncated output (cut off, garbled, repeated, markup broken). Give each a short verbatim quote of the offending span from the candidate and a severity: "cosmetic" (no reader is misled), "misleads" (a reader would understand something not quite as the English says) or "wrong_text" (the candidate says something the English does not: invented, duplicated, dropped, another page, a wrong word that changes the sense).
- reader_note: one line, what a Spanish reader of this page would notice.

Tags such as <note>, <meta>, <margin>, <term>, <gloss>, <summary>, <keywords> and markdown are the library's markup; judge them only where they misplace or drop the page's content.

Answer with one JSON object only: {"accept": bool, "fidelity": n, "defects": [{"class": "T9", "quote": "...", "severity": "misleads", "what": "a few words"}], "reader_note": "..."}`;
}

function packetB() {
  const draw = J(arg('draw'));
  const imgDir = path.join(SCR, 'img-b'); fs.mkdirSync(imgDir, { recursive: true });
  const items = draw.items.map((d) => ({ id: hx(`es:${d.page_id}`), kind: 'item', route: 'flash-lite-es', cell: 'es-from-en', page_id: d.page_id, book_id: d.book_id, lang: d.lang, task: 'es', source: d.en, text: d.es, image_file: path.join(imgDir, `${d.page_id}.jpg`) }));
  // Wrong-page controls: the Spanish of ANOTHER page of the same book, set against this page's image and English.
  const ctl = [];
  for (const c of draw.controls) {
    const host = items.find((x) => x.page_id === c.host_page_id);
    ctl.push({ ...host, id: hx(`es-ctl:${c.host_page_id}`), kind: 'wrong_page', donor_page: c.donor_page_id, text: c.donor_es });
  }
  const reps = items.slice().sort((a, b) => hx(`rep:${a.id}`).localeCompare(hx(`rep:${b.id}`))).slice(0, 5).map((r) => ({ ...r, id: hx(`rep:${r.id}`), kind: 'repeat', repeat_of: r.id }));
  finish([...items, ...ctl, ...reps]);
}

async function judge() {
  const { items } = J(path.join(OUT, 'packet.json'));
  const file = path.join(OUT, 'verdicts-opus.jsonl');
  const prior = readJsonl(file);
  const done = new Set(prior.filter((r) => r.verdict).map((r) => r.id));
  const tries = new Map(); for (const r of prior) if (!r.verdict) tries.set(r.id, (tries.get(r.id) ?? 0) + 1);
  const todo = items.filter((it) => !done.has(it.id) && (tries.get(it.id) ?? 0) < 3);
  const PAR = Number(arg('par', 3)), WSTOP = Number(arg('weekly-stop', 92)), LIMIT = Number(arg('limit', Infinity));
  console.log(`${todo.length} of ${items.length} to judge`);
  let i = 0, calls = 0, stop = null;
  const one = async (it) => {
    const ws = fs.mkdtempSync(path.join(SCR, 'ws-'));
    try {
      fs.copyFileSync(it.image_file, path.join(ws, 'page.jpg'));
      const ref = 'the file ./page.jpg in your working directory (open it with Read before you answer)';
      const prompt = it.task === 'es' ? judgePromptEs(it, ref) : judgePrompt({ task: 'translation', lang: it.lang, source: it.source, text: it.text }, ref);
      const r = await claudeCall(prompt, { model: 'opus', tools: ['Read'], cwd: ws, addDirs: [ws], timeoutMs: 600_000, label: `1923:${it.id}` });
      if (!r.ok && /usage limit|limit reached|hit your (?:usage )?limit|out of extra usage/i.test(r.error || '')) { stop = `quota: ${r.error}`; return; }
      const v = r.ok ? parseVerdict(r.text) : null;
      fs.appendFileSync(file, JSON.stringify({ id: it.id, judge: 'opus', via: 'claude-cli.mjs', verdict: v, raw: v ? undefined : String(r.text || r.error).slice(0, 500), usage: r.usage, list_usd: r.costUsd, secs: Math.round(r.ms / 1000), at: new Date().toISOString() }) + '\n');
      console.log(`  ${it.id}: ${v ? `accept=${v.accept} ${v.fidelity} (${(v.defects || []).length})` : `unparsed ${r.error ?? ''}`}`);
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  await Promise.all(Array.from({ length: PAR }, async () => {
    while (!stop && i < todo.length && calls < LIMIT) {
      if (fs.existsSync(path.join(SCR, 'judge.stop'))) { stop = 'judge.stop'; break; }
      const u = claudeUsage();
      if (u?.weekly != null && u.weekly >= WSTOP) { stop = `weekly ${u.weekly}% >= ${WSTOP}%`; break; }
      calls++;
      await one(todo[i++]);
    }
  }));
  if (stop) { console.log(`STOP: ${stop}`); process.exitCode = 3; }
}

if (STEP === 'packet-a') packetA();
else if (STEP === 'packet-b') packetB();
else if (STEP === 'judge') await judge();
else { console.error('packet-a | packet-b --draw=F | judge  --out=DIR'); process.exit(2); }
