#!/usr/bin/env node
// v3#1395: the blind judges of the Pali translation cell test. One English text per call, the page image and the stored
// transcription open, the route-judge judgePrompt unchanged (accept, fidelity 1-5, taxonomy-tagged defects with the
// cosmetic | misleads | wrong_text severity that defect-rates.json counts), plus one note, the same for every item:
// grade each defect on the adopted rubric too (severity-rubric.mjs SEVERITY_RUBRIC_TEXT: critical | major | minor, sure).
//
// Items: each arm's English (opus = the live pali-cli-opus reader, sonnet, agy = gemini-3.8-flash-low) and the stored
// English (what a write would replace). Controls: another book's English from the same arm set against this page
// (wrong_page, expected reject). Repeats: the same item judged twice (the noise floor). Ids are hashes; the judge never
// sees which arm wrote a text.
//
// PRIOR ART: scripts/eval/capacity-1380/judge-tr.mjs (the same packet and Opus loop for #1380's four engines; this adds
//   the stored English, the rubric note, the paired-arm key format and the second-family agy judge);
//   scripts/eval/paired-fifths-check.mjs agyJudgeCall (agy with the image in a gated workspace, a reply that did not
//   open the image is no verdict; copied here for one image and a Gemini model);
//   scripts/eval/route-judge-6740/judge.mjs judgePrompt / parseVerdict / opusCall (used as they are).
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/pali-cell-1395/judge.mjs packet --out=RUN
//   node scripts/eval/pali-cell-1395/judge.mjs opus --out=RUN [--par=3]           -> RUN/judge/verdicts-opus.jsonl
//   node scripts/eval/pali-cell-1395/judge.mjs agy-pick --out=RUN [--agree=15]    -> RUN/judge/agy-pick.json
//   node scripts/eval/pali-cell-1395/judge.mjs agy --out=RUN [--max=N]            -> RUN/judge/verdicts-agy.jsonl
// Every stage resumes; RUN/judge.stop stops a loop between calls.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { judgePrompt, parseVerdict, opusCall } from '../route-judge-6740/judge.mjs';
import { SEVERITY_RUBRIC_TEXT } from '../../lib/severity-rubric.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const STEP = process.argv[2], OUT = arg('out'), PAR = Number(arg('par', 3));
const JD = path.join(OUT ?? '.', 'judge');
export const ARMS = ['opus', 'sonnet', 'agy'];
export const CELL = 'pali-tr';
const CONTROLS_PER_ARM = 4, STORED_CONTROLS = 2, REPEATS = 8;
// milo runs gemini-3.8-flash-low only (agy-guard refuses medium there, 2026-11-30): the second judge is the agy arm's own model.
const AGY_JUDGE_MODEL = 'gemini-3.8-flash-low', AGY_HOME = '/root/.agy-milo';
const hx = (s) => crypto.createHash('sha256').update(`pali-cell-1395|${s}`).digest('hex');
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
// The <summary>/<keywords> index blocks are an index field, not the page: removed from every text judged (as #342's packet).
const body = (t) => String(t || '').replace(/<summary>[\s\S]*?<\/summary>/g, '').replace(/<keywords>[\s\S]*?<\/keywords>/g, '').trim();
const readArm = (arm, id) => {
  const dir = path.join(OUT, 'tr', arm);
  try { const m = JSON.parse(fs.readFileSync(path.join(dir, `${id}.meta.json`), 'utf8')); const t = fs.readFileSync(path.join(dir, `${id}.txt`), 'utf8'); return m.exit === 0 && !m.error_class && body(t) ? body(t) : null; } catch { return null; }
};
/** The note every item carries (it is part of the prompt, so the same for every arm). */
export const RUBRIC_NOTE = `In addition to "severity", grade every defect on this rubric, as "severity_v2" ("critical" | "major" | "minor") and "sure" (true | false):
${SEVERITY_RUBRIC_TEXT}`;
const PLANTED_PER_ARM = 2;
/** The longest sentence (>= 60 chars) in the middle third of a text, removed; null when there is none. */
export function cutSentence(text) {
  const spans = [...text.matchAll(/[^.!?\n]{60,}[.!?]["”’]?/g)].map((m) => ({ s: m.index, e: m.index + m[0].length, t: m[0] }));
  const mid = spans.filter((x) => x.s > text.length / 3 && x.e < (2 * text.length) / 3).sort((a, b) => b.t.length - a.t.length)[0];
  return mid ? { text: (text.slice(0, mid.s) + text.slice(mid.e)).replace(/ {2,}/g, ' '), removed: mid.t.trim() } : null;
}
const prompt = (it, imageRef) => judgePrompt({ task: 'translation', lang: 'Pali', source: it.source, text: it.text, judge_note: RUBRIC_NOTE }, imageRef);

async function packet() {
  fs.mkdirSync(JD, { recursive: true });
  const set = JSON.parse(fs.readFileSync(path.join(OUT, 'set.json'), 'utf8'));
  const items = [];
  for (const s of set) {
    const st = JSON.parse(fs.readFileSync(path.join(OUT, 'stored', `${s.page_id}.json`), 'utf8'));
    const img = path.join(OUT, 'img', `${s.page_id}.jpg`);
    const base = { page_id: s.page_id, book_id: s.book_id, second: !!s.second, source: st.ocr, image_file: img, cell: CELL };
    for (const arm of ARMS) {
      const text = readArm(arm, s.page_id);
      if (text) items.push({ ...base, id: hx(`item:${arm}:${s.page_id}`).slice(0, 12), kind: 'item', route: arm, text });
    }
    if (body(st.translation)) items.push({ ...base, id: hx(`item:stored:${s.page_id}`).slice(0, 12), kind: 'item', route: 'stored', text: body(st.translation), stored_model: st.translation_model });
  }
  // Controls: the same arm's English of another BOOK set against this page (expected: reject, fidelity <= 2).
  const real = items.filter((x) => x.kind === 'item');
  for (const arm of [...ARMS, 'stored']) {
    const own = real.filter((x) => x.route === arm).sort((a, b) => hx(`ctl:${a.id}`).localeCompare(hx(`ctl:${b.id}`)));
    let n = 0;
    for (const host of own) {
      if (n >= (arm === 'stored' ? STORED_CONTROLS : CONTROLS_PER_ARM)) break;
      const donor = own.find((d) => d.book_id !== host.book_id && hx(`donor:${d.id}`) > hx(`donor:${host.id}`)) ?? own.find((d) => d.book_id !== host.book_id);
      items.push({ ...host, id: hx(`ctl:${arm}:${host.page_id}`).slice(0, 12), kind: 'wrong_page', donor_page: donor.page_id, text: donor.text });
      n++;
    }
  }
  // Planted: the same arm's own English of THIS page with its longest middle sentence silently cut (a dropped line is
  // critical on the rubric). Expected: reject, or an omission defect. Never kept, never written.
  for (const arm of ARMS) {
    const own = real.filter((x) => x.route === arm).sort((a, b) => hx(`plant:${a.id}`).localeCompare(hx(`plant:${b.id}`)));
    let n = 0;
    for (const host of own) {
      if (n >= PLANTED_PER_ARM) break;
      const cut = cutSentence(host.text);
      if (!cut) continue;
      items.push({ ...host, id: hx(`plant:${arm}:${host.page_id}`).slice(0, 12), kind: 'planted', planted: cut.removed, text: cut.text });
      n++;
    }
  }
  const reps = real.filter((x) => x.route !== 'stored').sort((a, b) => hx(`rep:${a.id}`).localeCompare(hx(`rep:${b.id}`))).slice(0, REPEATS);
  for (const r of reps) items.push({ ...r, id: hx(`rep:${r.id}`).slice(0, 12), kind: 'repeat', repeat_of: r.id });
  items.sort((a, b) => hx(`order:${a.id}`).localeCompare(hx(`order:${b.id}`)));
  // key.json: the paired-arm-judge format (judged_as = the id the judge saw).
  fs.writeFileSync(path.join(JD, 'key.json'), JSON.stringify(items.map(({ source, text, image_file, ...k }) => ({ ...k, judged_as: k.id })), null, 1));
  fs.writeFileSync(path.join(JD, 'packet.json'), JSON.stringify({ items: items.map(({ route, stored_model, donor_page, repeat_of, kind, second, planted, ...x }) => x) }));
  const t = {}; for (const it of items) t[`${it.route}/${it.kind}`] = (t[`${it.route}/${it.kind}`] ?? 0) + 1;
  console.log(`packet: ${items.length} judge calls`, t);
}

const packetItems = () => {
  const { items } = JSON.parse(fs.readFileSync(path.join(JD, 'packet.json'), 'utf8'));
  return items;
};

async function loop(todo, file, call) {
  let i = 0, stop = null;
  const one = async (it) => {
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'pali1395-'));
    try {
      fs.copyFileSync(it.image_file, path.join(ws, 'page.jpg'));
      const t0 = Date.now();
      const r = await call(it, ws);
      if (r.cls === 'quota' || r.cls === 'usage_limit') { stop = `quota reply: ${String(r.err ?? r.text ?? '').slice(0, 120)}`; return; }
      const v = parseVerdict(r.text);
      fs.appendFileSync(file, JSON.stringify({ id: it.id, model: r.model, cls: r.cls ?? null, verdict: v, raw: v ? undefined : String(r.text).slice(0, 500), usage: r.usage, list_usd: r.cost ?? null, ...(r.tool_calls && { tool_calls: r.tool_calls }), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
      console.log(`  ${it.id}: ${v ? `accept=${v.accept} ${v.fidelity}` : `unparsed ${r.cls ?? ''}`}`);
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  await Promise.all(Array.from({ length: PAR }, async () => { while (!stop && i < todo.length) { if (fs.existsSync(path.join(OUT, 'judge.stop'))) { stop = 'judge.stop'; break; } await one(todo[i++]); } }));
  if (stop) { console.log(`STOP: ${stop}`); process.exitCode = 3; }
}

function pending(items, file) {
  const prior = readJsonl(file);
  const done = new Set(prior.filter((r) => r.verdict).map((r) => r.id));
  const tries = new Map(); for (const r of prior) if (!r.verdict) tries.set(r.id, (tries.get(r.id) ?? 0) + 1);
  return items.filter((it) => !done.has(it.id) && (tries.get(it.id) ?? 0) < 2);
}

async function judgeOpus() {
  const file = path.join(JD, 'verdicts-opus.jsonl');
  const todo = pending(packetItems(), file);
  console.log(`${todo.length} to judge (opus)`);
  await loop(todo, file, (it, ws) => opusCall(prompt(it, 'the file ./page.jpg in your working directory (open it with Read before you answer)'), ws));
}

/**
 * Second family: the pages where the Opus judge's accept differs between the three arms (every arm's item there), and
 * `--agree` random pages where it does not (one arm's item each, arms in turn), plus one wrong-page control per arm.
 */
function agyPick() {
  const key = JSON.parse(fs.readFileSync(path.join(JD, 'key.json'), 'utf8'));
  const V = new Map(readJsonl(path.join(JD, 'verdicts-opus.jsonl')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
  const byPage = new Map();
  for (const k of key.filter((x) => x.kind === 'item' && ARMS.includes(x.route))) (byPage.get(k.page_id) ?? byPage.set(k.page_id, []).get(k.page_id)).push(k);
  const disc = [], agree = [];
  for (const [page, ks] of byPage) {
    const acc = ks.filter((k) => V.has(k.id)).map((k) => V.get(k.id).accept);
    if (acc.length < 3) continue;
    (new Set(acc).size > 1 ? disc : agree).push(page);
  }
  const AGREE = Number(arg('agree', 15));
  const agreeSample = agree.sort((a, b) => hx(`agree:${a}`).localeCompare(hx(`agree:${b}`))).slice(0, AGREE);
  const ids = [
    ...disc.flatMap((p) => byPage.get(p).map((k) => k.id)),
    ...agreeSample.map((p, i) => byPage.get(p).find((k) => k.route === ARMS[i % 3])?.id).filter(Boolean),
    ...ARMS.map((arm) => key.find((k) => k.kind === 'wrong_page' && k.route === arm)?.id).filter(Boolean),
  ];
  fs.writeFileSync(path.join(JD, 'agy-pick.json'), JSON.stringify({ discordant_pages: disc, agree_pages: agreeSample, agree_pool: agree.length, ids }, null, 1));
  console.log(`discordant pages ${disc.length}, agree pages ${agree.length} (sampled ${agreeSample.length}); ${ids.length} agy judge calls`);
}

/** One agy call: the prompt on stdin, page.jpg in a gated workspace with read_file the only tool; no open, no verdict. */
async function agyJudgeCall(text, ws) {
  const { agyCall, installToolGate, installNarrowAgent, gateCalls } = await import('../../lib/agy-cli.mjs');
  const log = installToolGate(ws, { task: 'ocr' });
  const agent = installNarrowAgent(ws, 'ocr');
  const args = ['-p', '', '--mode', 'plan', '--print-timeout', '600s', '--input-format', 'stream-json', '--output-format', 'stream-json', '--model', AGY_JUDGE_MODEL, ...agent];
  const msg = JSON.stringify({ event: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n';
  const r = await agyCall(args, ws, { input: msg, turns: 1, killAfterMs: 660_000, agyHome: AGY_HOME });
  const opened = fs.existsSync(log) && fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).some((l) => { try { const x = JSON.parse(l); return x.decision === 'allow' && path.basename(x.path || '') === 'page.jpg'; } catch { return false; } });
  return { text: opened ? r.text : '', cls: r.cls ?? (opened ? null : 'image_not_opened'), err: r.err, model: AGY_JUDGE_MODEL, usage: r.usage, tool_calls: gateCalls(log) };
}

async function judgeAgy() {
  const pick = JSON.parse(fs.readFileSync(path.join(JD, 'agy-pick.json'), 'utf8'));
  const want = new Set(pick.ids);
  const file = path.join(JD, 'verdicts-agy.jsonl');
  const max = Number(arg('max', 1e9));
  // agyCall's local lock check (agyBlocked) reads AGY_HOME from this process, not from the call's agyHome option:
  // without it a milo call is refused as the default pool's lock (seen 2026-11-30, no call made).
  process.env.AGY_HOME = AGY_HOME;
  const todo = pending(packetItems().filter((it) => want.has(it.id)), file).slice(0, max);
  console.log(`${todo.length} to judge (agy ${AGY_JUDGE_MODEL}, ${AGY_HOME})`);
  await loop(todo, file, (it, ws) => agyJudgeCall(prompt(it, 'the file page.jpg in your working directory (open it with read_file before you answer)'), ws));
}

if (STEP === 'packet') await packet();
else if (STEP === 'opus') await judgeOpus();
else if (STEP === 'agy-pick') agyPick();
else if (STEP === 'agy') await judgeAgy();
else if (STEP) { console.error('packet | opus | agy-pick | agy  --out=RUN'); process.exit(2); }
