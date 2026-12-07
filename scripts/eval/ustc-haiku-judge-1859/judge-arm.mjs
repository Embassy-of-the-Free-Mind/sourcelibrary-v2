#!/usr/bin/env node
/**
 * v3 #1859: one ARM of the Haiku-vs-Sonnet USTC judge test. Re-judges rows of the #1804 gate
 * (`gate/jfinal.jsonl`, 452 books with candidates) with the linker's own prompt and leaves, on the
 * STRIPPED call (no Claude Code preamble), and keeps every reply's whole JSON envelope.
 *
 *   node --env-file=<checkout>/.env.production.local judge-arm.mjs \
 *     --model haiku|sonnet --gate <dir with jfinal.jsonl, p500.jsonl> --out <verdicts.jsonl> \
 *     [--seed haiku-gate-1859 --n 100] [--ids a,b,c] [--conc 4] [--stop-week 90 --account <email>]
 *
 * Reads only: Mongo `pages` (the leaves). Writes only the two output files (<out> and <out>.env.jsonl).
 * The prompt is the linker's JUDGE constant read out of ustc-edition-link.mjs, so the two cannot drift.
 * An empty reply is a failed call: the row is left out and a re-run picks it up; 12 empties in a row stop.
 * Each row also records whether any leaf the judge saw had its OCR rewritten after the stored judgement
 * (`ocr_changed`), so the comparison can leave those rows out.
 *
 * PRIOR ART: h.mjs (the first 200-row Haiku test on #1804, R2 jobs/ustc-edition-pass-1804/haiku-test/) — the
 * call and scope logic are taken from it; this adds the gate rows, a seeded draw, envelopes, OCR-change flags,
 * resume and the week guard. scripts/eval/ustc-recall-1829/reader.mjs — image reader, not the OCR judge.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { headAndFoot, pickLeaves, FRONT_LEAVES, BACK_LEAVES, imprintCheck } from '../../catalog-coverage/ustc-imprint-check.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (k, d = null) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const MODEL = arg('model'), GATE = arg('gate'), OUT = arg('out'), CONC = +arg('conc', 4);
const STOP_WEEK = +arg('stop-week', 90), ACCOUNT = arg('account');
if (!MODEL || !GATE || !OUT) { console.error('need --model --gate --out'); process.exit(1); }
const ENV_OUT = `${OUT}.env.jsonl`;
const SRC = fs.readFileSync(path.join(HERE, '../../catalog-coverage/ustc-edition-link.mjs'), 'utf8');
export const JUDGE = SRC.match(/const JUDGE = `([\s\S]*?)`;/)[1];
const SYSTEM = 'You are a careful bibliographer. Answer exactly as asked.';
const rl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

const stored = rl(`${GATE}/jfinal.jsonl`);
const P = new Map(rl(`${GATE}/p500.jsonl`).map((r) => [r.book_id, r]));
let rows = stored;
if (arg('seed')) rows = [...stored].sort((a, b) => (sha(`${arg('seed')}:${a.book_id}`) < sha(`${arg('seed')}:${b.book_id}`) ? -1 : 1)).slice(0, +arg('n', 100));
if (arg('ids')) { const want = new Set(arg('ids').split(',')); rows = stored.filter((r) => want.has(r.book_id)); }
const done = new Set(rl(OUT).map((r) => r.book_id));
const todo = rows.filter((r) => !done.has(r.book_id));
console.log(`${MODEL}: rows ${rows.length} · done ${done.size} · to do ${todo.length}`);

// An empty folder, so the CLI finds no project files; the work dir is beside the output.
const CWD = path.join(path.dirname(path.resolve(OUT)), 'empty'); fs.mkdirSync(CWD, { recursive: true });
function call(prompt) {
  return new Promise((res) => {
    const env = { ...process.env }; delete env.ANTHROPIC_API_KEY; // subscription only
    const t0 = Date.now();
    const p = spawn('claude', ['-p', '--model', MODEL, '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--setting-sources', '',
      '--no-session-persistence', '--system-prompt', SYSTEM], { stdio: ['pipe', 'pipe', 'pipe'], env, cwd: CWD });
    let o = '', e = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { e += d; });
    const t = setTimeout(() => p.kill('SIGTERM'), 240000);
    p.on('close', (code) => { clearTimeout(t); let env2 = null; try { env2 = JSON.parse(o); } catch { /* not json */ } res({ env: env2, raw: env2 ? null : o.slice(0, 500), stderr: e.slice(0, 300), code, ms: Date.now() - t0 }); });
    p.stdin.end(prompt);
  });
}
function week() {
  if (!ACCOUNT) return null;
  try { const s = JSON.parse(execFileSync('/root/bin/situation', ['--json'], { encoding: 'utf8', timeout: 60000 })); return s.accounts.find((a) => a.email === ACCOUNT)?.week ?? null; } catch { return null; }
}

const client = new MongoClient(process.env.MONGODB_URI); await client.connect();
const pages = client.db('bookstore').collection('pages');
async function leavesOf(id, since) {
  const proj = { projection: { page_number: 1, 'ocr.data': 1, 'ocr.updated_at': 1 } };
  const front = await pages.find({ book_id: id }, proj).sort({ page_number: 1 }).limit(FRONT_LEAVES).toArray();
  const back = (await pages.find({ book_id: id }, proj).sort({ page_number: -1 }).limit(BACK_LEAVES).toArray()).reverse();
  const changed = [...front, ...back].filter((p) => p.ocr?.updated_at && new Date(p.ocr.updated_at) > new Date(since)).map((p) => p.page_number);
  return { leaves: pickLeaves(front, back).map((l) => ({ n: l.n, text: headAndFoot(l.text) })), changed: [...new Set(changed)] };
}

let empties = 0, k = 0, i = 0, stop = null;
const w0 = week(); console.log(`week at start: ${w0}`);
await Promise.all(Array.from({ length: CONC }, async () => {
  while (i < todo.length && !stop) {
    const j = todo[i++]; const r = P.get(j.book_id);
    const { leaves, changed } = await leavesOf(j.book_id, j.judged_at);
    const text = leaves.length ? leaves.map((l) => `--- leaf ${l.n} ---\n${l.text}`).join('\n') : `(no OCR text on the first ${FRONT_LEAVES} leaves or the last ${BACK_LEAVES})`;
    const cands = j.candidates.map((c) => `sn ${c.sn} | ${c.author_1 ?? ''} | ${c.title} | imprint: ${c.imprint ?? ''} | place: ${c.place ?? ''} | printer: ${c.printer_1 ?? ''} | year: ${c.year} | ${c.format ?? ''} | ${c.pagination ?? ''}`).join('\n');
    const prompt = `${JUDGE}\n\nOUR BOOK\ntitle: ${r.title}\nauthor: ${r.author ?? ''}\nyear: ${r.year ?? ''}\nplace: ${r.place ?? ''}\npublisher: ${r.publisher ?? ''}\nleaves scanned: ${r.pages_count}\n\nFIRST AND LAST LEAVES (OCR)\n${text}\n\nUSTC CANDIDATES\n${cands}`;
    const d = await call(prompt);
    const reply = String(d.env?.result ?? '');
    fs.appendFileSync(ENV_OUT, JSON.stringify({ book_id: j.book_id, model: MODEL, at: new Date().toISOString(), ms: d.ms, code: d.code, prompt_sha: sha(prompt), prompt_chars: prompt.length, leaves: leaves.map((l) => l.n), envelope: d.env, raw: d.raw, stderr: d.stderr }) + '\n');
    if (!reply.trim() || d.env?.is_error) {
      if (++empties >= 12) { stop = `${empties} empty replies in a row`; }
      continue;
    }
    empties = 0;
    let v = null; try { v = JSON.parse(reply.match(/\{[\s\S]*\}/)?.[0] ?? 'null'); } catch { /* unparsed */ }
    fs.appendFileSync(OUT, JSON.stringify({ book_id: j.book_id, model: MODEL, verdict: v?.verdict ?? 'unparsed', sn: v?.sn ?? null, imprint_seen: v?.imprint_seen ?? null,
      imprint_check: v ? imprintCheck(v, leaves) : null, judge: 'v3-leaves-stripped', judged_at: new Date().toISOString(), reason: v?.reason ?? reply.slice(0, 200),
      candidates: j.candidates, year: j.year, title: j.title, leaves: leaves.map((l) => l.n), ocr_changed: changed }) + '\n');
    if (++k % 25 === 0) {
      const w = week(); console.log(`  ${k}/${todo.length} · week ${w}`);
      if (w != null && w >= STOP_WEEK) stop = `week at ${w}% (guard ${STOP_WEEK}%)`;
    }
  }
}));
console.log(`${MODEL}: judged ${k} this run · week at end: ${week()}${stop ? ` · STOPPED: ${stop}` : ''}`);
await client.close();
if (stop) process.exit(3);
