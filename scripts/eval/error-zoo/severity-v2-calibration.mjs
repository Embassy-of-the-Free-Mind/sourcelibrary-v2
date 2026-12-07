#!/usr/bin/env node
// PRIOR ART: scripts/eval/error-zoo/calib-read-opus.sh + calib-score.py (the 2026-11-12 calibration set: whole PAGES
// re-read by Opus and Gemini on the rubric, not one stored finding graded against its scan);
// scripts/eval/agy-judge-calibration-553/run.mjs (agy Opus vs claude -p on whole books). The judge call is
// paired-fifths-check.mjs agyJudgeCall (two images in a gated workspace, read_file only, a reply that did not open both
// images is not a verdict), reused unchanged. What is new: one stored finding per page, graded on the adopted rubric
// with the scan open and blind to its text-only grade, to measure the text-only back-score (#656).
/**
 * severity-v2-calibration — how often does the text-only back-score (severity-v2-backscore.mjs) miss a critical? (#656)
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/error-zoo/severity-v2-calibration.mjs <step> --dir=DIR
 *     draw  [--per-cell=20] [--repeats=12]  a stratified draw from DIR/defects.jsonl: old severity (wrong_text, misleads,
 *            cosmetic) × stratum (uniform, risk) × layer (transcription, english), one finding a book, on pages whose
 *            transcription and English are still the text the check judged → DIR/calib/draw.jsonl; pairs → pairs.jsonl
 *            (two findings from two books a call; `repeats` findings judged a second time in another pair: the noise floor)
 *     judge [--concurrency=2] [--homes=default,/root/.agy-milo]   Opus (agy claude-opus-5-5-high) with both scans open
 *            → DIR/calib/verdicts.jsonl, resumable
 *     score [--grades=grades.jsonl,...]     text grade vs image grade: miss rate on criticals, false-critical rate,
 *            Wilson intervals, unweighted and weighted by each cell's share of the stored findings → DIR/calib/score.json
 *
 * The judge sees the scan, the page's transcription and English (as judged and as served: the same text), and the one
 * finding: its pane, the served words and the first reader's account, which it is told may be wrong. It never sees the
 * old severity or the text-only grade.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { withMongo } from '../../lib/mongo.mjs';
import { contentHash } from '../../lib/write-provenance.mjs';
import { SEVERITY_RUBRIC_TEXT } from '../../lib/severity-rubric.mjs';
import { seededSample } from './severity-v2-backscore.mjs';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);
export const SEVERITIES = ['wrong_text', 'misleads', 'cosmetic'];
export const STRATA = ['uniform', 'risk'];
export const LAYERS = ['transcription', 'english'];
export const cellOf = (d) => `${d.severity}|${d.stratum}|${d.layer}`;
export const PROMPT_VERSION = 'calib-656-v1';

/** Wilson 95% interval for k of n. */
export function wilson(k, n, z = 1.96) {
  if (!n) return [null, null];
  const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [(c - h) / d, (c + h) / d];
}

export function calibPrompt(lang, items) {
  const block = items.map((it, i) => `=== p0${i + 1} (open ./p0${i + 1}.jpg) ===
TRANSCRIPTION (as served):
<<<
${it.ocr}
>>>
ENGLISH (as served):
<<<
${it.tr || '(none)'}
>>>
FINDING TO GRADE: pane "${it.pane}", served words: "${it.quote ?? '(no quote recorded)'}"
The first reader's account (it may be wrong; check it against the scan): ${it.what}`).join('\n\n');
  return `You are checking findings about ${items.length} pages of historical books (${lang}) in a library that publishes each page's transcription and English translation beside its scan. The scans are the only authority.

Open both images with read_file before you answer: ./p01.jpg, ./p02.jpg. For each page there is ONE finding a first reader made. Find the served words in the pane named, read that place on the scan yourself, closely, and decide what is really wrong there, if anything. Then grade it.

${SEVERITY_RUBRIC_TEXT}
  "not_an_error": the served words are right, or the first reader misread the scan.

${block}

Answer with one JSON object only:
{"opened": ["p01.jpg", "p02.jpg"], "findings": [{"page": "p01", "scan": "what the scan shows at that place, briefly", "severity": "critical|major|minor|not_an_error", "sure": true, "why": "one line"}, {"page": "p02", ...}]}`;
}

export function parseCalib(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  try {
    const v = JSON.parse(m[0]);
    if (!Array.isArray(v.findings) || v.findings.length !== 2) return null;
    const by = Object.fromEntries(v.findings.map((f) => [f.page, f]));
    const out = ['p01', 'p02'].map((p) => by[p]);
    if (out.some((f) => !f || !['critical', 'major', 'minor', 'not_an_error'].includes(f.severity) || typeof f.sure !== 'boolean')) return null;
    return out;
  } catch { return null; }
}

async function draw(dir) {
  const cdir = path.join(dir, 'calib'); fs.mkdirSync(cdir, { recursive: true });
  const per = Number(arg('per-cell', 20)), repeats = Number(arg('repeats', 12));
  const all = readJsonl(path.join(dir, 'defects.jsonl')).filter((d) => d.method_version === '2' && STRATA.includes(d.stratum) && LAYERS.includes(d.layer) && SEVERITIES.includes(d.severity) && d.quote);
  const pop = {}; for (const d of all) pop[cellOf(d)] = (pop[cellOf(d)] ?? 0) + 1;
  const usedBooks = new Set(), picked = [];
  await withMongo(async (db) => {
    for (const sev of SEVERITIES) for (const st of STRATA) for (const ly of LAYERS) {
      const cell = `${sev}|${st}|${ly}`;
      let got = 0;
      for (const d of seededSample(all.filter((x) => cellOf(x) === cell), 400, 656 + picked.length)) {
        if (got >= per) break;
        if (usedBooks.has(d.book_id)) continue;
        const row = await db.collection('book_checks').findOne({ _id: await rowId(d.row) }, { projection: { text_provenance: 1 } });
        const prov = row?.text_provenance?.find((t) => t.page_number === d.page_number);
        if (!prov?.ocr_hash || prov.changed_since_check) continue;
        const page = await db.collection('pages').findOne({ book_id: d.book_id, page_number: d.page_number }, { projection: { id: 1, 'ocr.data': 1, 'translation.data': 1 } });
        if (!page || contentHash(page.ocr?.data ?? '') !== prov.ocr_hash || contentHash(page.translation?.data ?? '') !== prov.translation_hash) continue;
        usedBooks.add(d.book_id); picked.push({ ...d, cell, page_id: page.id }); got++;
      }
      console.log(`  ${cell}: ${got} (population ${pop[cell] ?? 0})`);
    }
  }, { noTimeout: true });
  // Pairs: two findings from different books a call, in a seeded order; then `repeats` findings again, each in a new pair.
  const order = seededSample(picked, picked.length, 6560);
  const pairs = [];
  for (let i = 0; i + 1 < order.length; i += 2) pairs.push({ id: `c${String(pairs.length + 1).padStart(3, '0')}`, keys: [order[i].key, order[i + 1].key] });
  const rep = seededSample(picked, repeats * 2, 6561);
  for (let i = 0; i + 1 < rep.length; i += 2) pairs.push({ id: `r${String(i / 2 + 1).padStart(3, '0')}`, keys: [rep[i + 1].key, rep[i].key], repeat: true });
  fs.writeFileSync(path.join(cdir, 'draw.jsonl'), picked.map((d) => JSON.stringify(d)).join('\n') + '\n');
  fs.writeFileSync(path.join(cdir, 'pairs.jsonl'), pairs.map((p) => JSON.stringify(p)).join('\n') + '\n');
  fs.writeFileSync(path.join(cdir, 'population.json'), JSON.stringify(pop, null, 1));
  console.log(`draw: ${picked.length} findings, ${pairs.length} calls (${pairs.filter((p) => p.repeat).length} repeat calls)`);
}

async function rowId(s) { const { ObjectId } = await import('mongodb'); return /^[0-9a-f]{24}$/.test(s) ? new ObjectId(s) : s; }

async function judge(dir) {
  const cdir = path.join(dir, 'calib');
  const { agyJudgeCall, agyAccounts, accountName } = await import('../paired-fifths-check.mjs');
  const { imageFor, clean, PAGE_PROJECTION } = await import('../paired-fifths-8405/run.mjs');
  const { imageUrl } = await import('../confidence-7866/lib.mjs');
  const { agyQuota, agyClaudeJudgeGate } = await import('../../lib/agy-cli.mjs');
  const draws = new Map(readJsonl(path.join(cdir, 'draw.jsonl')).map((d) => [d.key, d]));
  const vfile = path.join(cdir, 'verdicts.jsonl');
  const done = new Set(readJsonl(vfile).map((v) => v.pair));
  const todo = readJsonl(path.join(cdir, 'pairs.jsonl')).filter((p) => !done.has(p.id));
  const want = arg('homes') ? arg('homes').split(',').map((h) => (h === 'default' ? '' : h)) : agyAccounts();
  const homes = want.filter((h) => { const g = agyClaudeJudgeGate(h, { quota: agyQuota(h, { ttlMs: 0 }) }); console.log(`  agy ${accountName(h)}: ${g.reason}`); return g.ok; });
  if (!homes.length) { console.error('no agy account above its Claude floor'); process.exit(3); }
  const conc = Number(arg('concurrency', 2));
  console.log(`judge: ${todo.length} calls to make on ${homes.map(accountName).join(', ')}, ${conc} at once`);
  const out = fs.createWriteStream(vfile, { flags: 'a' });
  let stop = null, n = 0;
  await withMongo(async (db) => {
    await Promise.all(Array.from({ length: conc }, async (_, w) => {
      const home = homes[w % homes.length];
      while (!stop && todo.length) {
        const p = todo.shift();
        const items = [];
        const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'sev2c-'));
        try {
          for (const [i, k] of p.keys.entries()) {
            const d = draws.get(k);
            const page = await db.collection('pages').findOne({ id: d.page_id }, { projection: PAGE_PROJECTION });
            fs.writeFileSync(path.join(ws, `p0${i + 1}.jpg`), await imageFor(page.id, imageUrl(page)));
            items.push({ ocr: clean(page.ocr?.data), tr: clean(page.translation?.data), pane: d.layer, quote: d.quote, what: d.what, lang: d.lang });
          }
          const prompt = calibPrompt([...new Set(items.map((x) => x.lang ?? 'unknown'))].join(' and '), items);
          const r = await agyJudgeCall(prompt, ws, home);
          if (r.cls === 'quota') { stop = `quota on ${accountName(home)}`; todo.unshift(p); break; }
          const v = parseCalib(r.text);
          out.write(JSON.stringify({ pair: p.id, repeat: !!p.repeat, keys: p.keys, ok: !!v, cls: r.cls, findings: v, model: r.model, pool: accountName(home), usage: r.usage, secs: r.secs, prompt_version: PROMPT_VERSION, prompt_sha: crypto.createHash('sha256').update(prompt).digest('hex').slice(0, 16), at: new Date().toISOString(), ...(v ? {} : { raw: String(r.text || '').slice(0, 500) }) }) + '\n');
          n++; if (n % 10 === 0) console.log(`  ${n} calls, ${todo.length} left`);
        } catch (e) { console.log(`  ${p.id}: ${e.message}`); }
        finally { fs.rmSync(ws, { recursive: true, force: true }); }
      }
    }));
  }, { noTimeout: true });
  await new Promise((r) => out.end(r));
  console.log(`judge: ${n} calls made${stop ? `; stopped: ${stop}` : ''}`);
}

function score(dir) {
  const cdir = path.join(dir, 'calib');
  const draws = new Map(readJsonl(path.join(cdir, 'draw.jsonl')).map((d) => [d.key, d]));
  const pop = JSON.parse(fs.readFileSync(path.join(cdir, 'population.json'), 'utf8'));
  const image = new Map(), again = [];
  for (const v of readJsonl(path.join(cdir, 'verdicts.jsonl'))) {
    if (!v.ok) continue;
    v.keys.forEach((k, i) => { if (v.repeat) again.push([k, v.findings[i]]); else image.set(k, v.findings[i]); });
  }
  const noise = again.filter(([k]) => image.has(k));
  const noiseAgree = noise.filter(([k, f]) => (image.get(k).severity === 'critical') === (f.severity === 'critical')).length;
  const out = { at: new Date().toISOString(), n_image: image.size, noise_floor: { n: noise.length, critical_agree: noiseAgree, exact_agree: noise.filter(([k, f]) => image.get(k).severity === f.severity).length }, graders: {} };
  for (const gf of (arg('grades', 'grades.jsonl')).split(',')) {
    const text = new Map(readJsonl(path.join(dir, gf)).map((g) => [g.key, g]));
    const rows = [...image].filter(([k]) => text.has(k)).map(([k, f]) => ({ k, cell: draws.get(k).cell, img: f.severity, img_sure: f.sure, txt: text.get(k).severity, txt_sure: text.get(k).sure }));
    const cnt = (f) => rows.filter(f).length;
    const crit = (r) => r.img === 'critical', tcrit = (r) => r.txt === 'critical';
    const k1 = cnt((r) => crit(r) && !tcrit(r)), n1 = cnt(crit);
    const k2 = cnt((r) => !crit(r) && tcrit(r)), n2 = cnt((r) => !crit(r));
    // Weighted by each cell's share of the stored findings: what the rates are over all 127.7K findings, not the draw.
    const cells = [...new Set(rows.map((r) => r.cell))];
    let wMissNum = 0, wMissDen = 0, wFcNum = 0, wFcDen = 0;
    for (const c of cells) {
      const rc = rows.filter((r) => r.cell === c), w = (pop[c] ?? 0) / rc.length;
      wMissNum += w * rc.filter((r) => crit(r) && !tcrit(r)).length; wMissDen += w * rc.filter(crit).length;
      wFcNum += w * rc.filter((r) => !crit(r) && tcrit(r)).length; wFcDen += w * rc.filter((r) => !crit(r)).length;
    }
    const byCell = Object.fromEntries(cells.sort().map((c) => { const rc = rows.filter((r) => r.cell === c); return [c, { n: rc.length, image_critical: rc.filter(crit).length, text_critical: rc.filter(tcrit).length, missed: rc.filter((r) => crit(r) && !tcrit(r)).length, false_critical: rc.filter((r) => !crit(r) && tcrit(r)).length }]; }));
    const conf = {}; for (const r of rows) { const k = `${r.img} → ${r.txt}`; conf[k] = (conf[k] ?? 0) + 1; }
    out.graders[gf] = {
      n: rows.length, image_critical: n1,
      miss_rate_on_criticals: { k: k1, n: n1, rate: n1 ? k1 / n1 : null, wilson: wilson(k1, n1), weighted: wMissDen ? wMissNum / wMissDen : null },
      false_critical_rate: { k: k2, n: n2, rate: n2 ? k2 / n2 : null, wilson: wilson(k2, n2), weighted: wFcDen ? wFcNum / wFcDen : null },
      image_critical_share_weighted: (() => { let a = 0, b = 0; for (const c of cells) { const rc = rows.filter((r) => r.cell === c), w = (pop[c] ?? 0) / rc.length; a += w * rc.filter(crit).length; b += w * rc.length; } return a / b; })(),
      text_critical_share_weighted: (() => { let a = 0, b = 0; for (const c of cells) { const rc = rows.filter((r) => r.cell === c), w = (pop[c] ?? 0) / rc.length; a += w * rc.filter(tcrit).length; b += w * rc.length; } return a / b; })(),
      confusion: conf, by_cell: byCell,
    };
  }
  fs.writeFileSync(path.join(cdir, 'score.json'), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
}

async function main() {
  const step = process.argv[2], dir = path.resolve(arg('dir', process.env.JOB_SCRATCH ? path.join(process.env.JOB_SCRATCH, 'backscore') : ''));
  if (step === 'draw') await draw(dir);
  else if (step === 'judge') await judge(dir);
  else if (step === 'score') score(dir);
  else { console.error('usage: severity-v2-calibration.mjs draw|judge|score --dir=DIR'); process.exit(2); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
