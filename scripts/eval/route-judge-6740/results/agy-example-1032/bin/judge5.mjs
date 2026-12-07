// PRIOR ART: /data/scratch/sl/jobs/speculum-reread-1004/bin (the #1004 judge, reused) and scripts/eval/route-judge-6740/paired-arm.mjs — this file is the #1032 job's copy, kept so the run can be repeated; paired-arm.mjs scores, it does not judge multi-arm packets
// #1032 stage 1: the #1004 blind judge (same questions, same leaf + six crops, Opus via claude -p, one page a call),
// widened from three transcriptions to N. Arms: B = #1004 agy read, C = #1004 Opus read, F/F2/G = new agy reads.
// Usage: node judge5.mjs <pages.json> <outDir> <armName=dir>... ; workspaces (page.jpg + r?c?.jpg) from WS_FROM if present.
import fs from 'node:fs'; import { spawn } from 'node:child_process';
const [pagesFile, OUT, ...armArgs] = process.argv.slice(2);
const arms = Object.fromEntries(armArgs.map((a) => a.split('=')));
const ids = JSON.parse(fs.readFileSync(pagesFile, 'utf8'));
const WS_FROM = process.env.WS_FROM || '/data/scratch/sl/jobs/speculum-reread-1004/arm-judge/ws';
const BOOK = process.env.BOOK_DESC || 'a Venice 1488 incunable: Guillelmus Durantis, Speculum judiciale, with the additions of Johannes Andreae';
const EXAMPLES = process.env.INVENT_EXAMPLES || 'Examples of invention from another page of this book: "bartolus buccius" for printed "bar. brix."; "pertransiens" for printed "contra".';
fs.mkdirSync(OUT, { recursive: true });
const META = 'scan-quality|language|lang|script|page-type|warning|meta|vocab|image-desc|summary|keywords|notes?|columns|detected-images?';
const clean = (t) => String(t || '').replace(new RegExp(`<(${META})\\b[^>]*>[\\s\\S]*?</\\1>`, 'gi'), '').replace(new RegExp(`<(${META})\\b[^>]*/>`, 'gi'), '')
  .replace(/<\/?[a-z][\w-]*[^>]*>/gi, '').replace(/^#+\s*/gm, '').replace(/\*\*|__/g, '').replace(/^\s*(---+|\*\*\*+)\s*$/gm, '')
  .split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
let seed = Number(process.env.SEED || 10321); const rng = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const env = { ...process.env }; for (const k of Object.keys(env)) if (/^ANTHROPIC_|^CLAUDE_CODE_USE_|^OPENROUTER/.test(k)) delete env[k];
const keyFile = OUT + '/key.json'; const key = fs.existsSync(keyFile) ? JSON.parse(fs.readFileSync(keyFile, 'utf8')) : {};
const vf = OUT + '/verdicts.jsonl';
const done = new Set(fs.existsSync(vf) ? fs.readFileSync(vf, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.verdict).map((r) => r.page_id) : []);
const L = 'ABCDEFGH'.slice(0, Object.keys(arms).length).split('');
const NUM = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'][L.length];
const prompt = (texts) => `You are checking ${NUM} transcriptions (${L.join(', ')}) of ONE page of ${BOOK}. Layout: the main text in two columns, framed on up to four sides by commentary in smaller type; heavily abbreviated Latin. The transcriptions may expand abbreviations.

Open page.jpg (the whole leaf) and every crop (r1c1.jpg ... r3c2.jpg: rows top to bottom, columns left to right, overlapping) with the Read tool, and read the leaf closely.

For EACH transcription, answer:
- main_text: "present" (essentially all of the main-text columns are there), "partial" (a visible share is missing), or "missing".
- commentary: the same for the surrounding commentary.
- invented: every place where the transcription writes a NAME or WORD the page does not print: an abbreviation expanded to a name or word it does not stand for, or a word that is not on the leaf at all. Each item {"printed": what the page shows, as printed, "written": what the transcription has, "count": how many times}. NOT invented: a correct expansion of an abbreviation; spelling normalisation (u/v, i/j, long s, e/ae, ti/ci); words left out (that is omission). A reading repeated (e.g. every printed "contra" written as another word) is ONE item with its count. ${EXAMPLES}
- wrong_numbers: every place a number (roman or arabic: parts, books, chapters, titles, laws, paragraphs, "l. ii.", "q. iii." and the like) is written as a different value. Each {"printed", "written"}. Examples: "quinquaginta quinque" or "lv" for printed ".v."; "v." for printed ".vi.".
- looped: true if the transcription repeats a passage the page prints once.
- omissions: a short phrase saying what large parts (if any) are missing.

Method: concentrate on places where the ${NUM} transcriptions DISAGREE (names, allegations, numbers, rare words); for each, look at the image and decide what is printed. Be exhaustive on names and numbers. Do not guess the arms' identities.

Answer with JSON only, between <<<BEGIN>>> and <<<END>>>:
{${L.map((x) => `"${x}": {"main_text": ..., "commentary": ..., "invented": [...], "wrong_numbers": [...], "looped": ..., "omissions": "..."}`).join(', ')}, "notes": "one or two sentences"}
${texts.map((t, i) => `\n===== TRANSCRIPTION ${L[i]} =====\n${t}\n`).join('')}`;
function call(p, cwd) { return new Promise((res) => { const ch = spawn('claude', ['-p', '--model', 'claude-opus-5-5', '--restricted', '--tools', 'Read', '--allowedTools', 'Read', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }); let o = '', e = ''; ch.stdout.on('data', (d) => o += d); ch.stderr.on('data', (d) => e += d); ch.stdin.end(p); ch.on('close', (code) => { let j = {}; try { j = JSON.parse(o); } catch {} res({ code, raw: String(j.result || ''), err: e.slice(-300), model: Object.keys(j.modelUsage || {}), usage: j.usage }); }); }); }
async function one(id) {
  if (done.has(id)) return;
  const texts = {}; for (const [a, d] of Object.entries(arms)) { const f = `${d}/${id}.txt`; if (!fs.existsSync(f)) { console.log('missing', a, id); return; } texts[a] = fs.readFileSync(f, 'utf8'); }
  if (!key[id]) { const order = Object.keys(arms); for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; } key[id] = Object.fromEntries(L.map((x, i) => [x, order[i]])); fs.writeFileSync(keyFile, JSON.stringify(key, null, 1)); }
  const k = key[id]; const cwd = `${OUT}/ws/${id}`; fs.mkdirSync(cwd, { recursive: true });
  for (const f of ['page.jpg', 'r1c1.jpg', 'r1c2.jpg', 'r2c1.jpg', 'r2c2.jpg', 'r3c1.jpg', 'r3c2.jpg']) if (!fs.existsSync(`${cwd}/${f}`)) fs.copyFileSync(`${WS_FROM}/${id}/${f}`, `${cwd}/${f}`);
  const t0 = Date.now(); let v = null, r;
  for (let t = 0; t < 2 && !v; t++) { r = await call(prompt(L.map((x) => clean(texts[k[x]]))), cwd); const mm = r.raw.match(/<<<\s*BEGIN\s*>>>([\s\S]*?)(<<<\s*END\s*>>>|$)/); const body = mm ? mm[1] : r.raw; const jj = body.match(/\{[\s\S]*\}/); try { v = jj && JSON.parse(jj[0]); } catch { v = null; } if (/usage limit|limit reached|out of extra usage/i.test(r.raw + r.err)) { console.log('USAGE LIMIT', id); process.exit(3); } }
  fs.appendFileSync(vf, JSON.stringify({ page_id: id, verdict: v, raw: v ? undefined : r.raw.slice(0, 2000), err: r.err, model: r.model, secs: (Date.now() - t0) / 1000, at: new Date().toISOString() }) + '\n');
  console.log('judged', id, v ? 'ok' : 'FAILED', Math.round((Date.now() - t0) / 1000) + 's');
}
const q = [...ids]; await Promise.all(Array.from({ length: Number(process.env.CONC || 3) }, async () => { while (q.length) await one(q.shift()); }));
