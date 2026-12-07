#!/usr/bin/env node
// PRIOR ART: scripts/eval/english-repair-342/record-checks.mjs — the same mapping from route-judge verdicts to
// recordPageVerdicts, for that test's stored arm only. This one records BOTH arms of the #851 Persian cell test, one run
// id per arm (book_checks keeps one row per book per run, and both arms read the same page of each book).
/**
 * Record the #851 Persian cell test's Opus-judge verdicts in book_checks (method persian-cell-851 v1,
 * reader_warning false).
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/route-judge-6740/persian-cell-851/record-checks.mjs \
 *        --results=DIR --arms=DIR_OF_READS [--test=persian-cell2-851 --routes=strips:strips,two-read:two-read] [--apply]
 * --arms holds one read directory per route (<page_id>.txt), the text each verdict judged: agy/ and opus/ for test 1;
 * --routes=route:dir,... names them for another test on the same method (test 2: strips, two-read). --test sets the
 * run ids, the evidence path and the frame (default persian-cell-851).
 * Without --apply it builds every row and writes nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { recordPageVerdicts, readMethod } from '../../../lib/book-checks.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const RES = path.resolve(arg('results')), ARMS = path.resolve(arg('arms')), apply = process.argv.includes('--apply');
const METHOD = 'persian-cell-851';
const TEST = arg('test') || 'persian-cell-851';
const DIRS = arg('routes') ? Object.fromEntries(arg('routes').split(',').map((x) => x.split(':'))) : { agy: 'agy', 'opus-read': 'opus' };
const jsonl = (p) => fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const vs = new Map(jsonl(path.join(RES, 'verdicts-opus.jsonl')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
const items = new Map(JSON.parse(fs.readFileSync(path.join(RES, 'packet.json'), 'utf8')).items.map((it) => [it.id, it]));
const key = JSON.parse(fs.readFileSync(path.join(RES, 'key.json'), 'utf8')).filter((k) => k.kind === 'item');

const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const out = {};
try {
  for (const [route, dir] of Object.entries(DIRS)) {
    const verdicts = [];
    for (const k of key.filter((x) => x.route === route)) {
      const v = vs.get(k.judged_as);
      if (!v) continue;
      const text = fs.readFileSync(path.join(ARMS, dir, `${k.page_id}.txt`), 'utf8').trim();
      if (text !== items.get(k.judged_as)?.text) throw new Error(`${route} ${k.page_id}: read on disk is not the text judged`);
      const bad = (v.defects || []).filter((d) => d.severity === 'wrong_text' || d.severity === 'misleads');
      const wrongPage = (v.defects || []).some((d) => d.class === 'I1');
      verdicts.push({ page_id: k.page_id, note: `[${k.cell}] ${String(v.reader_note || '')}`.trim(),
        outcome: bad.length || wrongPage ? 'serious' : (v.defects || []).length ? 'minor' : 'clean',
        page_verdict: bad.some((d) => d.severity === 'wrong_text') ? 'fix' : bad.length || wrongPage ? 'caveat' : 'show',
        verdict: v.accept ? 'accepted' : 'not accepted', ...(wrongPage ? { wrong_page: true } : {}),
        errors: bad.map((d) => ({ stage: 'ocr', ...(d.class ? { class: d.class } : {}), problem: `${d.severity}: ${d.what ?? ''} «${String(d.quote ?? '').slice(0, 200)}»`.slice(0, 600) })),
        defects: v.defects || [], judged: { ocr: text, translation: '' } });
    }
    const r = await recordPageVerdicts(c.db('bookstore'), {
      method_id: METHOD, method_version: readMethod(METHOD).version, run_id: `${TEST}-${route}`, checked_at: new Date(),
      selection: 'picked', stages: ['ocr'], reader: { kind: 'model', model: 'claude -p --model opus', image_opened: true },
      evidence_path: `scripts/eval/route-judge-6740/results/${TEST}/`, reader_warning: false, exposure: 'live',
      note: `Persian cell test (#851, ${TEST}), arm ${route}: a fresh read judged blind against the page image, one page per book; the read was not written.`,
      frame: { test: TEST, arm: route, cells: ['print', 'manuscript'], pages_drawn: verdicts.length },
      verdicts }, { apply });
    out[route] = { verdicts: verdicts.length, rows: r.rows.length, inserted: r.inserted, already: r.already, n_failed: r.failed.length, failed: r.failed.slice(0, 5),
      verdict_counts: r.rows.reduce((m, x) => ({ ...m, [x.verdict]: (m[x.verdict] || 0) + 1 }), {}) };
  }
  fs.writeFileSync(path.join(RES, `record-checks${apply ? '' : '-dry'}.json`), JSON.stringify({ apply, ...out }, null, 1));
  console.log(JSON.stringify({ apply, ...out }));
} finally { await c.close(); }
