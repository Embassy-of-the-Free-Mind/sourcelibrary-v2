// PRIOR ART: scripts/eval/route-judge-6740/results/fix-scripts-199/jd.mjs + audit.mjs (v3#199: one text judged at a time) — this asks for both texts in one blind call, the question being 'did the upgrade help this page?'. Kept as the record of how v3#1359 batch 1 was audited, not as a reusable tool.
// v3#1359 stage 2 re-audit: blind paired Opus judge. One call per page: the image + two texts (the stored Flash-Lite
// text and the written Opus correction) in random order as A/B; per text accept/fidelity/defects (judge.mjs TAXONOMY
// and severities), then which reads the page better. Uses judge.mjs opusCall (sealed claude -p, Read only).
//   node pair-judge.mjs --pick=FILE.json --out=FILE.jsonl [--swap-check=ids.json] [--concurrency=3]
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { randomInt } from 'node:crypto';
const R = new URL('../../../../../', import.meta.url).pathname;
const { TAXONOMY, opusCall } = await import(R + 'scripts/eval/route-judge-6740/judge.mjs');
const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const pick = JSON.parse(fs.readFileSync(arg('pick'), 'utf8')); const OUT = arg('out');
const swap = arg('swap-check') ? new Map(JSON.parse(fs.readFileSync(arg('swap-check'), 'utf8')).map((r) => [r.page_id, r.first_order])) : null;
const done = new Set((fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter((r) => r.v).map((r) => r.page_id));
const prompt = (lang, A, B) => `You are checking two candidate transcriptions of one page of a historical ${lang} book against the page image, for a library that publishes the transcription beside the image. The image is the only authority: read the leaf yourself, closely, line by line, and compare each candidate with it. The two candidates come from different readers; their order means nothing.

The page image is the file ./page.jpg in your working directory (open it with Read before you answer).

CANDIDATE A:
"""
${A}
"""

CANDIDATE B:
"""
${B}
"""

For EACH candidate:
- accept: would a reader be served by publishing it as this page's transcription (every line of the page, in order, the right words and numerals; spelling conventions and markup aside), with nothing that matters lost, added or changed? true or false.
- fidelity: 1-5 (5 = faithful and complete, 4 = small slips that mislead no one, 3 = usable with real errors, 2 = substantially wrong or incomplete, 1 = not this page's text at all).
- defects: every defect, each with ONE class code from this list (E2 only if nothing fits):
${TAXONOMY}
  a short verbatim quote of the offending span, and a severity: "cosmetic" (no reader is misled), "misleads" (a reader would understand something not quite on the page) or "wrong_text" (says something the page does not: invented, duplicated, dropped, another page, a wrong word that changes the sense).
Then:
- better: "A", "B" or "same" — which candidate a reader of this page is better served by (same = no difference that matters).
- why: one line.

Tags such as <page-type>, <scan-quality>, <header>, <note>, <meta>, <margin>, <leaf-break/> and markdown tables are the library's markup; judge them only where they misplace or drop the page's content.

Answer with one JSON object only: {"A": {"accept": bool, "fidelity": n, "defects": [{"class": "O6", "quote": "...", "severity": "misleads", "what": "..."}]}, "B": {...}, "better": "A|B|same", "why": "..."}`;
const parse = (t) => { const m = String(t).match(/\{[\s\S]*\}/); if (!m) return null; try { const v = JSON.parse(m[0]); return v.A && v.B && ['A', 'B', 'same'].includes(v.better) ? v : null; } catch { return null; } };
const todo = pick.filter((p) => !done.has(p.page_id) && (!swap || swap.has(p.page_id)));
console.log(`${todo.length} to judge`); let i = 0, stop = null;
const one = async (p) => {
  const storedFirst = swap ? swap.get(p.page_id) !== 'stored-first' : randomInt(2) === 0;
  const [A, B] = storedFirst ? [p.stored, p.written] : [p.written, p.stored];
  const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'pj-'));
  try {
    fs.copyFileSync(p.image, path.join(ws, 'page.jpg')); const t0 = Date.now();
    const r = await opusCall(prompt('Sanskrit', A, B), ws, 'opus');
    if (r.cls === 'quota') { stop = 'quota'; return; }
    const v = parse(r.text);
    const res = v && { stored: storedFirst ? v.A : v.B, written: storedFirst ? v.B : v.A, pref: v.better === 'same' ? 'same' : ((v.better === 'A') === storedFirst ? 'stored' : 'written'), why: v.why };
    fs.appendFileSync(OUT, JSON.stringify({ page_id: p.page_id, book_id: p.book_id, order: storedFirst ? 'stored-first' : 'written-first', model: r.model, v: res, raw: res ? undefined : String(r.text).slice(0, 500), usage: r.usage, list_usd: r.cost, secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
    console.log(`  ${p.page_id}: ${res ? `pref ${res.pref}; stored ${res.stored.accept}/${res.stored.fidelity} written ${res.written.accept}/${res.written.fidelity}` : 'unparsed'}`);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
};
await Promise.all(Array.from({ length: Number(arg('concurrency', 3)) }, async () => { while (!stop && i < todo.length) await one(todo[i++]); }));
if (stop) { console.log('BLOCKED', stop); process.exit(3); }
