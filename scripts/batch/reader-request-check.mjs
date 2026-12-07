#!/usr/bin/env node
// PRIOR ART: scripts/batch/claude-ocr.mjs — its claudeCall (the sealed `claude -p --restricted --tools Read` call,
// subscription env strip, usage-limit classing) is imported here; it READS a page, it does not check a read.
// scripts/audit/leaf-shift-confirm-5021.mjs — a sealed Opus check against page images, but of English against its leaf,
// not of a transcription. scripts/batch/cli-ocr.mjs apply --by-eye — THE consumer of the rows this writes (#6865); until
// now those rows were written by a session by hand (stage 1 of #1346). scripts/lib/book-checks.mjs recordPageVerdicts —
// the recorder, called from recordRouteChecks below.
/**
 * reader-request-check — the Opus check of a candidate read against its page image, for the reader-request lane's
 * refused-page route (#1346; method scripts/eval/methods/reader-request-route-1346.md).
 *
 *   node --env-file=.env.production.local scripts/batch/reader-request-check.mjs --out=DIR
 *
 * DIR is a read folder from cli-ocr.mjs read or claude-ocr.mjs (<page_id>.txt + .meta.json, the meta naming
 * image_url). For each page: the image (the URL the reader read, as p01.jpg) and the read (read.txt) go into a sealed
 * folder, and one `claude -p --model opus --restricted --tools Read` call compares them at named places (every number,
 * every proper name, the first, a middle and the last line, every margin note). It answers in JSON; checkVerdict turns
 * that into pass or fail by rule. Writes:
 *   DIR/by-eye.jsonl   one row a page in cli-ocr.mjs apply --by-eye's shape (verdict 'read-matches-image' on a pass,
 *                      'read-does-not-match' on a fail), with the read's sha256
 *   DIR/checks.json    every page's check: the parsed answer, the rule's verdict and why
 * Writes nothing to the database. Exit 3 when the Claude account is out of quota (nothing checked is a fail).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { claudeCall } from './claude-ocr.mjs';

export const CHECK_MODEL = 'opus';
export const METHOD_ID = 'reader-request-route-1346';
export const METHOD_VERSION = 1;
/** Letters (with their combining marks: Indic vowel signs) a read must carry outside metadata and <unclear> spans to be worth translating (the stage-1 lesson, #1346). */
export const MIN_BODY_LETTERS = 40;
const SERIOUS = Object.freeze(['O1', 'O2', 'O3', 'O7']);

const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

/**
 * The letters a read transcribes from the leaf: its text without the metadata tags (warning, scan-quality, language,
 * script, page-type), without <unclear> spans, and without any other tag. A read whose body is all <unclear> (stage 1
 * of #1346: an honest Opus read of a Sharada leaf) has nothing to translate and is never written.
 */
export function bodyLetters(text) {
  const body = String(text || '')
    .replace(/<(warning|scan-quality|language|script|page-type|unclear)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  return (body.match(/[\p{L}\p{M}]/gu) || []).length;
}

/**
 * The rule's verdict on one check (method reader-request-route-1346): fail on any serious finding (O1 confabulation, O2
 * wrong-script fabrication, O3 recited text, O7 a numeral the leaf does not carry), on a checker that could not read the
 * script word for word (it can only fail a read there, never pass one), on a read the checker says cannot be translated
 * from, on a body with under MIN_BODY_LETTERS letters, and on an answer that does not parse. Pure.
 * Returns { pass, why, page_verdict: show|caveat|fix, outcome, errors, defects }.
 */
export function checkVerdict(answer, text) {
  const fail = (why, errors = []) => ({ pass: false, why, page_verdict: 'fix', outcome: 'serious', errors, defects: [] });
  if (!answer || typeof answer !== 'object') return fail('the check gave no parsable answer', [{ stage: 'ocr', kind: 'other', problem: 'unchecked: no parsable check' }]);
  const serious = (Array.isArray(answer.serious) ? answer.serious : []).filter((s) => SERIOUS.includes(String(s?.class || '').toUpperCase()));
  const errors = serious.map((s) => ({ stage: 'ocr', class: String(s.class).toUpperCase(), problem: `${s.where ? `${s.where}: ` : ''}${s.problem || ''}`.slice(0, 600) }));
  if (errors.length) return fail(`serious: ${errors.map((e) => e.class).join(', ')}`, errors);
  if (answer.read_word_for_word !== true) return fail('the checker could not read the script word for word: it can fail a read there, never pass one', [{ stage: 'ocr', kind: 'other', problem: `unverifiable: ${String(answer.note || 'the checker cannot read the script')}`.slice(0, 600) }]);
  if (answer.translatable !== true) return fail('the checker says the read cannot be translated from', [{ stage: 'ocr', kind: 'other', problem: `untranslatable: ${String(answer.note || 'not enough of the body')}`.slice(0, 600) }]);
  const letters = bodyLetters(text);
  if (letters < MIN_BODY_LETTERS) return fail(`the read's body has ${letters} letters outside <unclear> (< ${MIN_BODY_LETTERS})`, [{ stage: 'ocr', kind: 'other', problem: 'no-body: the body is unread' }]);
  const defects = (Array.isArray(answer.defects) ? answer.defects : []).filter((d) => ['cosmetic', 'misleads'].includes(d?.severity))
    .map((d) => ({ severity: d.severity, what: (`${d.where ? `${d.where}: ` : ''}${d.problem || ''}`.trim() || d.severity).slice(0, 300) }));
  const misleads = defects.some((d) => d.severity === 'misleads');
  return { pass: true, why: misleads ? 'passes, with a misleading slip' : 'passes', page_verdict: misleads ? 'caveat' : 'show', outcome: defects.length ? 'minor' : 'clean', errors: [], defects };
}

/** The JSON object in a reply (bare, or in a ```json fence), or null. */
export function parseAnswer(reply) {
  const s = String(reply || '');
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced ? fenced[1] : s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1);
  try { const j = JSON.parse(raw); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; }
}

export const CHECK_PROMPT = `You are checking a transcription of one page of a historical book against the page image, before it is published and translated for a reader who asked for this page.

Open p01.jpg (the page) and read.txt (the transcription) with the Read tool. Compare them at these places, and name each place you checked:
- every number and numeral on the leaf, and every number in the transcription;
- every proper name (people, deities, places, works);
- the first line, a line in the middle, and the last line of the body;
- every margin note, heading, stamp or shelf mark.

Judge only whether the transcription says what the leaf says. Classes of serious error:
- O1: text that is not on the leaf (invented, smoothed into plausible words);
- O2: glyphs mapped onto a look-alike script, so the words are not the leaf's words;
- O3: a known canonical text recited in place of what the leaf says;
- O7: a numeral the leaf does not carry.
Lesser slips are defects: "cosmetic" (spacing, punctuation, a letter that does not change the word) or "misleads" (a word or numeral that reads wrong although the line is the leaf's).

If you cannot read the leaf's script well enough to compare word for word, say so with read_word_for_word false: you may still report serious errors you can see (wrong numerals, look-alike letters that make no words), but you cannot vouch for the read.

Answer with ONE JSON object and nothing else:
{"places_checked": ["..."], "serious": [{"class": "O1|O2|O3|O7", "where": "...", "problem": "..."}], "defects": [{"severity": "cosmetic|misleads", "where": "...", "problem": "..."}], "read_word_for_word": true|false, "translatable": true|false, "note": "one line"}
"translatable" is true only when the transcription carries enough of the leaf's body, correctly, to translate from.`;

async function fetchImage(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`image ${r.status} ${url}`);
  return Buffer.from(await r.arrayBuffer());
}

/** Check every read in DIR. Returns the checks; writes DIR/by-eye.jsonl and DIR/checks.json. */
export async function checkDir(dir, { call = claudeCall, now = () => new Date().toISOString() } = {}) {
  const metas = fs.readdirSync(dir).filter((f) => f.endsWith('.meta.json')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  const checks = [];
  const eyes = [];
  let quota = false;
  for (const m of metas) {
    const txt = path.join(dir, `${m.page_id}.txt`);
    const text = fs.existsSync(txt) ? fs.readFileSync(txt, 'utf8') : '';
    if (!text.trim() || m.exit !== 0) continue;   // nothing read: nothing to check, apply skips it too
    const base = { page_id: m.page_id, book_id: m.book_id, page_number: m.page_number, read_model: m.model, read_sha256: sha256(text) };
    if (quota) { checks.push({ ...base, ...checkVerdict(null, text), why: 'not checked: Claude quota' }); continue; }
    const seal = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'rr-check-'));
    let r;
    try {
      fs.writeFileSync(path.join(seal, 'p01.jpg'), await fetchImage(m.image_url));
      fs.writeFileSync(path.join(seal, 'read.txt'), text);
      r = await call(CHECK_PROMPT, CHECK_MODEL, seal);
    } catch (e) {
      r = { text: '', cls: 'image', err: String(e.message || e) };
    } finally { fs.rmSync(seal, { recursive: true, force: true }); }
    if (r.cls === 'usage_limit') quota = true;
    const answer = r.cls ? null : parseAnswer(r.text);
    const v = checkVerdict(answer, text);
    const at = now();
    checks.push({ ...base, checked_by: r.model || CHECK_MODEL, at, call_error: r.cls || null, answer, ...v });
    eyes.push({ page_id: m.page_id, read_sha256: base.read_sha256, verdict: v.pass ? 'read-matches-image' : 'read-does-not-match', checked_by: `${r.model || CHECK_MODEL} (${METHOD_ID})`, at, note: `${v.why}${answer?.note ? `: ${String(answer.note).slice(0, 200)}` : ''}` });
    console.log(`  p${m.page_number} ${m.model}: ${v.pass ? 'PASS' : 'FAIL'} — ${v.why}`);
  }
  fs.writeFileSync(path.join(dir, 'by-eye.jsonl'), eyes.map((e) => JSON.stringify(e)).join('\n') + (eyes.length ? '\n' : ''));
  fs.writeFileSync(path.join(dir, 'checks.json'), JSON.stringify(checks, null, 1));
  return { checks, quota };
}

/**
 * Record a refused-page route's checks in book_checks (method reader-request-route-1346, selection `picked`). `pages`:
 * [{ page_id, check, written }] — the last check of each page and whether its read was written. The row judges the
 * text the check was given: for a written page that is the stored text; for a page no read passed, the last candidate
 * (its provenance then reads "rewritten after check", which is true: the stored draft was not what was judged).
 */
export async function recordRouteChecks(db, pages, { runId, route, cell, evidencePath, apply = true }) {
  if (!pages.length) return null;
  const { recordPageVerdicts } = await import('../lib/book-checks.mjs');
  const verdicts = pages.map(({ page_id, check, written, text }) => ({
    page_id, outcome: check.outcome, page_verdict: check.page_verdict, verdict: check.pass ? 'pass' : 'fail',
    note: `${written ? 'written' : 'not written'}: ${check.read_model} read, ${check.why}${check.answer?.note ? `; ${String(check.answer.note).slice(0, 300)}` : ''}`,
    errors: check.errors, defects: check.defects, judged: { ocr: text },
  }));
  return recordPageVerdicts(db, {
    method_id: METHOD_ID, method_version: METHOD_VERSION, run_id: runId, checked_at: new Date(), selection: 'picked', stages: ['ocr'],
    reader: { kind: 'model', model: pages[0].check.checked_by || CHECK_MODEL, image_opened: true }, evidence_path: evidencePath,
    reader_warning: false, frame: { route, cell, issue: 1346 }, note: `reader-request lane refused-page route ${route} (${cell})`, verdicts,
  }, { apply });
}

async function main() {
  const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
  const dir = arg('out') && path.resolve(arg('out'));
  if (!dir || !fs.existsSync(dir)) { console.error('usage: reader-request-check.mjs --out=DIR (a read folder)'); process.exit(2); }
  const { checks, quota } = await checkDir(dir);
  console.log(`checked ${checks.length}: ${checks.filter((c) => c.pass).length} pass`);
  process.exit(quota ? 3 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
