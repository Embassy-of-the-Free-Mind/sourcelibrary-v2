#!/usr/bin/env node
// PRIOR ART: none — cli-ocr.mjs apply reads --only (page ids) and --by-eye (JSONL rows); this joins check.mjs's open
// check (eye.jsonl), the session's own opens (session-eye.jsonl) and the blind judge (verdicts-opus.jsonl) into those two
// files for one book. The gate: the open check says read-matches-image on exactly this read, no session open says
// otherwise, and the blind judge (where it judged the page) lists no invented span of 3 words or more.
//   node scripts/eval/collate-write-744/batch.mjs <short>   -> $S/batches/<short>.{only.json,by-eye.jsonl,excluded.json}
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { S, readJsonl } from './lib.mjs';
const short = process.argv[2];
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const dir = path.join(S, 'reads', short);
const last = new Map(); for (const r of readJsonl(path.join(dir, 'pages.jsonl'))) last.set(r.page_id, r);
const placed = [...last.values()].filter((r) => r.status === 'placed').sort((a, b) => a.page_number - b.page_number);
const latest = (rows) => { const m = new Map(); for (const r of rows) m.set(r.page_id, r); return m; };
const eye = latest(readJsonl(path.join(S, 'eye.jsonl')));
const sess = latest(readJsonl(path.join(S, 'session-eye.jsonl')));
const RES = path.resolve('scripts/eval/route-judge-6740/results/collate-write-744');
const key = fs.existsSync(path.join(RES, 'key.json')) ? JSON.parse(fs.readFileSync(path.join(RES, 'key.json'), 'utf8')) : [];
const verdicts = new Map(readJsonl(path.join(RES, 'verdicts-opus.jsonl')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
const LOW = 0.3;
const only = [], byEye = [], excluded = [];
for (const r of placed) {
  const h = sha(fs.readFileSync(path.join(dir, `${r.page_id}.txt`), 'utf8').trim());
  const e = eye.get(r.page_id), s = sess.get(r.page_id);
  const judged = key.filter((k) => k.kind === 'item' && k.page_id === r.page_id && k.read_sha256 === h).map((k) => verdicts.get(k.id)).filter(Boolean);
  let why = null;
  if (!e?.v || e.read_sha256 !== h) why = 'no open check on this read';
  else if (e.v.verdict !== 'read-matches-image') why = `open check: ${e.v.verdict}`;
  else if (s && s.read_sha256 === h && s.verdict !== 'read-matches-image') why = `session open: ${s.verdict}`;
  else if (judged.some((v) => (v.invented_spans || []).some((x) => Number(x.words) >= 3))) why = 'blind judge: invented span of 3+ words';
  // Low overlap with the edition is where the edition leaks in (Vat. ebr. 186 p.100: a Hebrew paraphrase leaf read
  // back in the edition's Aramaic, and the open check cannot see it without the edition). Write only if opened here.
  else if ((r.placed?.score ?? 0) < LOW && !(s && s.read_sha256 === h && s.verdict === 'read-matches-image')) why = `placement score ${r.placed?.score} < ${LOW} and not opened in session`;
  if (why) { excluded.push({ page_id: r.page_id, page_number: r.page_number, why }); continue; }
  only.push(r.page_id);
  const own = s && s.read_sha256 === h ? s : null;
  byEye.push({ page_id: r.page_id, read_sha256: h, verdict: 'read-matches-image', checked_by: own ? own.checked_by : `Opus 5.5 open check via claude -p (${e.model}), collate-write-744 check.mjs eye`, at: (own ?? e).at, note: own ? own.note : (e.v.note || '').slice(0, 300) });
}
const out = path.join(S, 'batches');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, `${short}.only.json`), JSON.stringify(only));
fs.writeFileSync(path.join(out, `${short}.by-eye.jsonl`), byEye.map((r) => JSON.stringify(r)).join('\n') + '\n');
fs.writeFileSync(path.join(out, `${short}.excluded.json`), JSON.stringify(excluded, null, 1));
const c = {}; for (const x of excluded) c[x.why] = (c[x.why] || 0) + 1;
console.log(`${short}: ${placed.length} placed, ${only.length} to write, excluded`, c);
