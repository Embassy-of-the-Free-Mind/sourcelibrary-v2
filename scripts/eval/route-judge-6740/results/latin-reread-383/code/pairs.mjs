// PRIOR ART: scripts/eval/route-judge-6740/paired-arm.mjs + judge.mjs (the instrument; this is a one-off driver over it, not a new judge) and scripts/eval/router-confirm/confirm.mjs (draws fresh books and runs new OCR; this run reuses page_revisions, so no new reads).
// Break view: one paired-fifths P5 call (batchPrompt, no English) per arm per pair. Output: RUN/pair-verdicts.jsonl
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const R = process.env.REPO, RUN = process.env.JOB_SCRATCH + '/run';
const { opusCall } = await import(R + '/scripts/eval/route-judge-6740/judge.mjs');
const { batchPrompt, parseBatch } = await import(R + '/scripts/eval/paired-fifths-check.mjs');
const limits = await import(R + '/scripts/lib/model-limits.mjs');
const pairs = JSON.parse(fs.readFileSync(RUN + '/pairs.json', 'utf8'));
const file = RUN + '/pair-verdicts.jsonl';
const done = new Set(fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.verdict).map((r) => r.id) : []);
const todo = pairs.filter((p) => !done.has(p.id));
console.log('pairs to judge', todo.length);
let i = 0, stop = null;
const one = async (p) => {
  const b = limits.claudeBlocked({ weeklyMax: 85, sessionMax: 95 }); if (b) { stop = b; return; }
  const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'pair-'));
  try {
    for (const [k, q] of p.pages.entries()) { const res = await fetch(q.image_url); if (!res.ok) throw new Error('image ' + res.status); fs.writeFileSync(path.join(ws, `p0${k + 1}.jpg`), Buffer.from(await res.arrayBuffer())); }
    const t0 = Date.now();
    const r = await opusCall(batchPrompt('Latin', p.pages.map((q) => ({ page_number: q.page_number, ocr: q.ocr, tr: '' }))), ws);
    if (r.cls === 'quota') { stop = { reason: 'quota reply' }; return; }
    const v = parseBatch(r.text, 2);
    fs.appendFileSync(file, JSON.stringify({ id: p.id, verdict: v, raw: v ? undefined : String(r.text).slice(0, 800), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
    console.log(p.id, v ? `breaks ${v.breaks.map((x) => x.join).join(',')}` : 'unparsed');
  } catch (e) { console.log(p.id, 'error', e.message); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
};
await Promise.all([0, 1].map(async () => { while (!stop && i < todo.length) await one(todo[i++]); }));
if (stop) { console.log('BLOCKED', JSON.stringify(stop)); process.exit(3); }
console.log('DONE');
