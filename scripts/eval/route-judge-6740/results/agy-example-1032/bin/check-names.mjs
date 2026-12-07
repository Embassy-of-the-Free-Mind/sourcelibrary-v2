// PRIOR ART: /data/scratch/sl/jobs/speculum-reread-1004/bin (the #1004 judge, reused) and scripts/eval/route-judge-6740/paired-arm.mjs — this file is the #1032 job's copy, kept so the run can be repeated; paired-arm.mjs scores, it does not judge multi-arm packets
// #1032 stage 2 step 1: one Opus call per example page checks every personal name and number of the Opus read against
// the leaf and enlarged crops, and returns the read with those places fixed. Usage: check-names.mjs <ids.json> <readDir> <wsRoot> <outDir>
import fs from 'node:fs'; import { spawn } from 'node:child_process';
const [idsFile, readDir, ws, OUT] = process.argv.slice(2); fs.mkdirSync(OUT, { recursive: true });
const env = { ...process.env }; for (const k of Object.keys(env)) if (/^ANTHROPIC_|^CLAUDE_CODE_USE_|^OPENROUTER/.test(k)) delete env[k];
const prompt = (t) => `Below is a transcription of ONE page of a glossed early printed Latin law book (Decretales Gregorii IX with the ordinary gloss, 1494): main text in two columns framed by commentary in smaller type, heavily abbreviated. It will be used as the checked example page from which another reader learns this book's conventions, so its names and numbers must be exactly as printed.

Open page.jpg (the whole leaf) and every crop (r1c1.jpg ... r3c2.jpg: rows top to bottom, columns left to right, overlapping) with the Read tool.

Check EVERY personal name (jurists, popes, authors, sigla such as "Inno.", "Hosti.", "Io. an.", "Gof.", "ber.", "vin.", "lau.", "tan.") and EVERY number (roman or arabic: books, titles, chapters, distinctions, causae, questiones, laws, paragraphs, "l. ii.", "q. iii.", "xxiij. di.") in the transcription against the crops. Names and citations must stay abbreviated as printed (do not expand an abbreviated name); a number must have the printed value. Where the transcription is wrong, fix it to what is printed. Change nothing else: keep every tag, line, ¶ and all other words exactly as they are. Where a place cannot be read, leave it as it is.

Answer with: first a JSON list of your changes between <<<CHANGES>>> and <<<END CHANGES>>> ([{"was": ..., "now": ..., "where": "crop name"}]), then the full corrected transcription between <<<BEGIN>>> and <<<END>>>.

===== TRANSCRIPTION =====
${t}
`;
function call(p, cwd) { return new Promise((res) => { const ch = spawn('claude', ['-p', '--model', 'claude-opus-5-5', '--restricted', '--tools', 'Read', '--allowedTools', 'Read', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }); let o = '', e = ''; ch.stdout.on('data', (d) => o += d); ch.stderr.on('data', (d) => e += d); ch.stdin.end(p); ch.on('close', (code) => { let j = {}; try { j = JSON.parse(o); } catch {} res({ code, raw: String(j.result || ''), err: e.slice(-300), usage: j.usage }); }); }); }
for (const id of JSON.parse(fs.readFileSync(idsFile, 'utf8'))) {
  if (fs.existsSync(`${OUT}/${id}.txt`)) continue;
  const t = fs.readFileSync(`${readDir}/${id}.txt`, 'utf8'); const t0 = Date.now();
  const r = await call(prompt(t), `${ws}/${id}`);
  if (/usage limit|limit reached|out of extra usage/i.test(r.raw + r.err)) { console.log('USAGE LIMIT'); process.exit(3); }
  const ch = r.raw.match(/<<<CHANGES>>>([\s\S]*?)<<<END CHANGES>>>/); const body = r.raw.match(/<<<BEGIN>>>\n?([\s\S]*?)\n?<<<END>>>/);
  fs.writeFileSync(`${OUT}/${id}.raw.txt`, r.raw);
  if (!body) { console.log('FAILED', id); continue; }
  fs.writeFileSync(`${OUT}/${id}.txt`, body[1].trim() + '\n'); fs.writeFileSync(`${OUT}/${id}.changes.json`, ch ? ch[1].trim() : '[]');
  console.log('checked', id, Math.round((Date.now() - t0) / 1000) + 's', 'chars', t.length, '->', body[1].length);
}
