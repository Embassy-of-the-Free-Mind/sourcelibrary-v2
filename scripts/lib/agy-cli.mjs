// PRIOR ART: scripts/batch/cli-ocr.mjs — this is its call, tool gate and marker unwrap (#6523), moved here unchanged
// so the CLI translation runner (scripts/batch/cli-translate.mjs) uses the same code rather than a second copy.
// The block split (splitPageBlocks, #7522) follows claude-ocr.mjs splitPages, which lives in a script with no
// sentinel markers and reads `===== PAGE pNN =====` lines.
// scripts/eval/run-cli-arm.py is the eval runner's Python copy of the same call (install_gate, call()).
/**
 * agy-cli.mjs — one headless `agy -p` call, the way the #6523 dev rounds settled it:
 *   - plan mode, never auto-approve (#6345; tests/unit/no-cli-auto-approve.test.ts sweeps for the flag);
 *   - a PreToolUse hook (scripts/lib/agy-tool-gate.py) in the call's own workspace allows view_file inside it and
 *     denies every other tool WITH A REASON, so the turn goes on to the answer instead of ending empty;
 *   - the answer between <<<BEGIN>>> / <<<END>>> markers, nothing outside them (cli-chatter.mjs holds the wording);
 *   - at --print-timeout agy returns the PARTIAL reply with exit 0: that is a timeout, never a read.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { unwrapSentinels, TRANSLATION_SENTINEL_INSTRUCTION } from './cli-chatter.mjs';
import { agyBlocked, agyLimitLane, agyResetFromText, noteLimitHit } from './model-limits.mjs';
import { AGY_BULK_MODEL, AGY_BULK_HISTORY } from './agy-bulk-model.mjs';
import { engineSkipLine, enginesOrNull } from './engines.mjs';
export { AGY_BULK_MODEL, AGY_FLASH_LOW, AGY_ROUTE, agyRouteStage, routeForModel } from './agy-bulk-model.mjs';

export const CLI = 'agy';
export const QUOTA = /RESOURCE_EXHAUSTED|quota reached|quota exceeded|exhausted your|\b429\b/i;
// agy-guard's refusal for a setup mistake (an AGY_HOME with no login, a model that account may not run). It reads as
// quota so the caller stops once, but the account's pool is not spent, so no limit stop is written for it.
export const GUARD_CONFIG_REFUSAL = /agy-guard: quota reached \(refused \(config\)\)/;
// Where a quota error can appear: stderr and agy's JSON envelope — never the model's own reply, unless the reply is
// short enough to BE an error message. A transcription is long and can say "429" (a year, a folio): on 2026-10-12
// one Latin page matched `\b429\b`, was taken for a quota stop 39 times, and held the whole read run for 6.5 h.
const QUOTA_REPLY_MAX = 400;
// #5309 (2026-11-08): a short answer is not only an error message. A leaf-identity screen replies in one line of JSON
// ("Page 429 is numbered 331 …"), matched a bare 429, and locked flash-medium on the box for an hour. In a reply, 429
// counts only beside error words.
const QUOTA_IN_REPLY = /RESOURCE_EXHAUSTED|quota reached|quota exceeded|exhausted your|\b429\b[^\n]{0,80}(?:too many|rate.?limit|error)|(?:too many|rate.?limit|error)[^\n]{0,80}\b429\b/i;
export function isQuotaError({ out = '', err = '', j = {}, text = '' }) {
  // The envelope's counters are numbers, not errors: a page whose usage.input_tokens was 429 matched `\b429\b` on
  // every retry and stopped its whole read (#6559, 2026-10-18).
  const envelope = j && Object.keys(j).length ? JSON.stringify({ ...j, response: undefined, usage: undefined, duration_seconds: undefined, num_turns: undefined, conversation_id: undefined }) : out;
  if (QUOTA.test(err) || QUOTA.test(envelope)) return true;
  return text.length > 0 && text.length <= QUOTA_REPLY_MAX && QUOTA_IN_REPLY.test(text);
}
// #6523: 300 s, not 120: at high thinking 3.8 Flash takes 70–240 s on a dense page, and at the limit agy returns a cut reply.
export const CLI_SAFE_ARGS = ['--mode', 'plan', '--print-timeout', '300s', '--output-format', 'json'];
/**
 * The same call with the prompt on STDIN (#7628). One argv string is capped at 128 KB (MAX_ARG_STRLEN), so a whole
 * book cannot ride in `-p`. agy reads one NDJSON message per line with --input-format stream-json, which requires
 * --output-format stream-json; `-p ''` turns print mode on and the message is the prompt. Measured 2026-10-28, agy 1.4.8:
 * the message shape is {"event":"user","message":{"role":"user","content":[{"type":"text","text":…}]}}, and the reply
 * ends with one {"event":"result","result":{status, response, usage, …}} line, the `json` envelope's fields.
 */
// agy CUTS one stdin message at ~190K characters, silently: asked about a 265K-character message the model said the
// text ended at line 2540 "at the truncation limit" (probe, 2026-10-28, agy 1.4.9). A longer prompt goes as several
// messages of one conversation (one turn each: a request each); 150K characters a message leaves room.
export const STDIN_MESSAGE_MAX = 150_000;
export const stdinArgs = (printTimeoutS = 300) => ['-p', '', '--mode', 'plan', '--print-timeout', `${printTimeoutS}s`, '--input-format', 'stream-json', '--output-format', 'stream-json'];
export const stdinMessage = (text) => JSON.stringify({ event: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n';
/** How many turns of a stream-json reply have finished (their `result` events). */
export const resultCount = (out) => String(out || '').split('{"event":"result"').length - 1;
/** Token counts summed over every turn's `result` event (a multi-message call), or null when there are none. */
export function streamUsage(out) {
  let u = null;
  for (const part of String(out || '').split('{"event":"result"').slice(1)) {
    let e;
    try { e = JSON.parse('{"event":"result"' + part.split('\n')[0]); } catch { continue; }
    const x = e?.result?.usage;
    if (!x) continue;
    u ??= {};
    for (const [k, v] of Object.entries(x)) if (typeof v === 'number') u[k] = (u[k] || 0) + v;
  }
  return u;
}
/** The final envelope of a stream-json reply (its `result` event), or of a json reply; {} when there is none yet. */
export function replyEnvelope(out) {
  const s = String(out || '').trim();
  if (!s) return {};
  try { const j = JSON.parse(s); return j?.event === 'result' ? j.result || {} : j; } catch { /* stream-json: one event per line */ }
  const at = s.lastIndexOf('{"event":"result"');
  if (at < 0) return {};
  try { return JSON.parse(s.slice(at).split('\n')[0]).result || {}; } catch { return {}; /* a partial line */ }
}

// What the CLI translation runner appends to the translation prompt (part of the prompt SENT, so of what is hashed).
export const TRANSLATE_SUFFIX = `\n\nDo not open, read or write any file and do not use any tool: the text is above. ${TRANSLATION_SENTINEL_INSTRUCTION}\n`;

const TOOL_GATE = path.join(path.dirname(new URL(import.meta.url).pathname), 'agy-tool-gate.py');
/**
 * Install the tool gate in `dir` (the call's workspace). `task` picks the denial reason the model reads: 'ocr' points
 * it at view_file on the attached image; 'translate' says the text is in the prompt and no tool is needed.
 * Returns the gate's log (one row per tool call and decision; gateCalls() reads it).
 */
export function installToolGate(dir, { task = 'ocr' } = {}) {
  fs.mkdirSync(path.join(dir, '.agents'), { recursive: true });
  const log = path.join(dir, '.agents', 'gate.jsonl');
  const command = `AGY_GATE_ROOT='${dir}' AGY_GATE_LOG='${log}' AGY_GATE_TASK='${task}' python3 '${TOOL_GATE}'`;
  fs.writeFileSync(path.join(dir, '.agents', 'hooks.json'), JSON.stringify({ [`${task}-tool-gate`]: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command, timeout: 10 }] }] } }));
  return log;
}
/**
 * #8330: by default agy sends about 60 tool definitions with every turn (7.8K input tokens on a one-word prompt, agy
 * 1.5.3), and each turn of a call re-sends them. A custom agent in the call's workspace narrows that list: 2.9K with
 * no tools, 3.1K with read_file alone. A tool that is not listed cannot be asked for, so there is no denied-shell turn
 * either. This does not replace installToolGate: the gate is the safety layer and stays on every call; the agent only
 * decides what is offered. Returns the arguments that select it.
 */
const NARROW_AGENTS = {
  // The open-once line matters: without it 6 of 14 calls opened their images twice, a whole extra turn each (#8330).
  ocr: { name: 'page-reader', tools: ['read_file'], does: 'Reads the page images it is pointed at.', body: 'Open each named file once with read_file, in one step if you can. Do not open a file twice. Then answer.' },
  translate: { name: 'page-translator', tools: [], does: 'Works on the text in the prompt. No tools.', body: 'Follow the instructions in the request exactly.' },
};
export function installNarrowAgent(dir, task = 'ocr') {
  const a = NARROW_AGENTS[task];
  if (!a) throw new Error(`no narrow agent for task ${task}`);
  fs.mkdirSync(path.join(dir, '.agents', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.agents', 'agents', `${a.name}.md`), `---\nname: ${a.name}\ndescription: ${a.does}\ntools: [${a.tools.join(', ')}]\n---\n${a.body}\n`);
  return ['--agent', a.name];
}
export const gateCalls = (log) => { try { return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => { const r = JSON.parse(l); return r.tool + (r.decision === 'allow' ? '' : ':deny'); }); } catch { return []; } };

/**
 * #5274: an agy read that never opened its image. The model sees a page only through its own allowed read_file /
 * view_file turn (#7558). When every such turn was denied (seen 2026-11-04: the model asked for books/<page_id>/…
 * where the file was books/<book_id>/…), it still answered: a blank-page stub, or a whole invented page (a Latin
 * legal treatise on a Dào Dé Jīng leaf), and the reply passed every text guard. A read recorded with the gate's
 * `tool_calls` and no allowed read is that case. A read with no `tool_calls` field (before the gate, or another CLI)
 * is not judged here.
 */
// #8110: the exit a read's meta records. agyCall ends a CLI that printed a whole SUCCESS reply and then never exited
// (#7503) with SIGKILL, so its code is null, but it returns that reply as the call's result (`hung_after_reply`, no
// error class). That is a delivered reply: exit 0. A kill with no complete reply stays -9 (agyCall classes it 'timeout').
export const cliExitCode = (r) => (r.code === null ? (r.hung_after_reply ? 0 : -9) : r.code);

export function imageNeverOpened(meta) {
  if (!meta || meta.cli !== 'agy' || !Array.isArray(meta.tool_calls)) return false;
  return !meta.tool_calls.some((t) => t === 'read_file' || t === 'view_file');
}

/**
 * #5309: the model asked for the page image under a path the gate refused, after (or instead of) the one it was given.
 * On the 2026-11-08 offleaf pilot, 14 written reads had this shape (`read_file`, then `read_file:deny` on an invented
 * absolute path): 13 of them were another book's page entirely (a Latin life of St Jerome on a Spanish herbal page), read
 * blind by Opus against the image. Of the 315 without one, 289 agreed with an earlier read of their leaf and the 26 that
 * did not were all read as their own leaf by Opus.
 */
export function imageReadDenied(meta) {
  if (!meta || meta.cli !== 'agy' || !Array.isArray(meta.tool_calls)) return false;
  return meta.tool_calls.some((t) => t === 'read_file:deny' || t === 'view_file:deny');
}

/** The paths the gate let the model read, from the same log. */
export const gateReads = (log) => { try { return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.decision === 'allow' && r.path).map((r) => r.path); } catch { return []; } };

/** The answer inside the markers, and why the reply is not a clean one (null when it is). */
export function unwrapRead(raw) {
  const u = unwrapSentinels(raw);
  if (u.inside == null) return { text: String(raw || '').trim(), problem: String(raw || '').trim() ? 'no <<<BEGIN>>> marker' : null };
  // #6871: a reply that opens a second <<<BEGIN>>> inside the block (seen: a correction that stops mid-page, then
  // "<<<BEGIN>>>\nUNCHANGED") is neither the transcription nor the one-word answer; unwrapped, it stored the cut page
  // with the marker in it, and every guard passed it. Never clean: re-read once, then refused at apply.
  const problem = u.outside ? 'text outside the markers' : !u.closed ? 'reply cut before <<<END>>>'
    : /<<<\s*(?:BEGIN|END)\s*>>>/.test(u.inside) ? 'a second marker inside the block' : null;
  return { text: u.inside, problem };
}

/**
 * An OCR call of several page images (cli-ocr.mjs read --per-call=N, #7522). The images sit in the call's workspace
 * under neutral names (p01.jpg …), so no page id or number in a file name can be read as text. The wrapper below is
 * part of the prompt SENT, so of what is hashed; it follows the live OCR prompt in place of the one-page sentence.
 */
export const pageBlockFile = (i) => `p${String(i + 1).padStart(2, '0')}.jpg`;
// #7558: the model sees an image only through its own read_file turn (`@./file` attaches nothing in agy -p). Said up
// front, so the call does not spend a turn on a denied shell first (cli-ocr.mjs --prompt-variant=read-file-7558).
export const OCR_READ_FILE_INSTRUCTION = 'Open it with read_file (or view_file): that is the only tool available here, and running commands, cropping or any other tool is disabled.';
export function ocrBlockInstruction(n, { variant = 'sentinels-6523' } = {}) {
  if (variant === 'read-file-7558') {
    const files = Array.from({ length: n }, (_, i) => `page ${i + 1}: ./${pageBlockFile(i)}`).join(', ');
    return `\n\nThis call: ${n} page images, consecutive pages of one book, in page order, as files in this directory: ${files}. ${OCR_READ_FILE_INSTRUCTION.replace('Open it', 'Open each')} ${BLOCK_RULES(n)}\n`;
  }
  const list = Array.from({ length: n }, (_, i) => `page ${i + 1}: @./${pageBlockFile(i)}`).join(', ');
  return `\n\nThis call: ${n} page images, consecutive pages of one book, in page order: ${list}. ${BLOCK_RULES(n)}\n`;
}
const BLOCK_RULES = (n) => `Transcribe each page separately and completely in the format above, following every rule above as if it were the only page: never carry text, a header or a heading over from a neighbouring page, and where a word or sentence runs over a page break, end that page with its last printed word and begin the next page with its own first printed word. Write each page between its own two marker lines: <<<PAGE 1 BEGIN>>> and <<<PAGE 1 END>>> around page 1, then <<<PAGE 2 BEGIN>>> and <<<PAGE 2 END>>> around page 2, and so on up to page ${n}. Output nothing outside the markers: no preamble, no plan, no summary, no offers, no questions.`;

/**
 * A CORRECTION of N consecutive pages in one call (#7701 arm C, `cli-ocr.mjs read --correct-prompt --per-call=N`). The
 * one-page correction template (#5924 fc template, fc-prompt.mjs) is the live OCR prompt, then a "This call: correct
 * one existing transcription" paragraph, its {draft} slot and the image line. The block prompt keeps everything before
 * that paragraph byte for byte and replaces the rest: the same three answers (UNCHANGED, CONTAIN, the corrected page)
 * asked PER PAGE, each draft between its own numbered DRAFT lines, each answer between the <<<PAGE n BEGIN>>> /
 * <<<PAGE n END>>> markers splitPageBlocks reads, then the images in page order. Returns null when the template has no
 * such paragraph (a template this cannot rebuild is never guessed at).
 */
export const CORRECT_ONE_PAGE_MARK = '**This call: correct one existing transcription against the page image.**';
export function correctBlockPrompt(template, drafts) {
  const at = String(template).indexOf(CORRECT_ONE_PAGE_MARK);
  const n = drafts.length;
  if (at < 0 || !(n >= 2) || !String(template).includes('{draft}')) return null;
  const marks = Array.from({ length: n }, (_, i) => `<<<PAGE ${i + 1} BEGIN>>> and <<<PAGE ${i + 1} END>>> around page ${i + 1}`);
  const images = Array.from({ length: n }, (_, i) => `page ${i + 1}: @./${pageBlockFile(i)}`).join(', ');
  return `${String(template).slice(0, at)}**This call: correct ${n} existing transcriptions, one a page, against their page images.** The ${n} images, attached at the end of this message, are consecutive pages of one book, in page order. For each page n, the draft between the lines DRAFT n START and DRAFT n END below is the transcription a library currently gives readers for page n, made by an OCR engine. It may contain misread words, letters or numbers, dropped or repeated lines, a missed column or marginal note, or text that is not on the page. Open each image. The IMAGE is the authority.
Check each draft against ITS OWN page image line by line and answer, for each page separately, with exactly one of:
- \`UNCHANGED\` (that word alone) — the draft is a faithful transcription of its leaf: any differences from the image are spacing, punctuation, line breaks or conventions (tags, abbreviation expansion, the long s) that do not change what a reader learns.
- \`CONTAIN: <one sentence>\` — the draft is not its leaf's text (another page's text, a different work, an invention), or the leaf cannot be read; say which and why.
- The complete corrected transcription of the page, not a list of changes, in the format above: its metadata tags as the format above defines them, always including <page-type>, even where the draft uses older tags (such as <lang>). Keep the draft's conventions and layout where the image does not contradict them; change what the image contradicts, add what the draft left out, remove what the page does not print. Do not change a word the image supports, even where another reading would be more usual. Transcribe each page on its own: never carry text, a header or a heading over from a neighbouring page or its draft, and where a word or sentence runs over a page break, end that page with its last printed word and begin the next page with its own first printed word.
Write each page's one answer (UNCHANGED, CONTAIN: …, or the corrected transcription) between its own two marker lines: ${marks.join(', then ')}. Output nothing outside the markers: no preamble, no plan, no summary, no offers, no questions.

${drafts.map((d, i) => `DRAFT ${i + 1} START\n${d}\nDRAFT ${i + 1} END`).join('\n\n')}

The page images, in page order: ${images}`;
}

/**
 * Split a block OCR reply into its n pages. Returns the n texts in page order, or null unless the reply is exactly
 * <<<PAGE 1 BEGIN>>> … <<<PAGE 1 END>>> … <<<PAGE n END>>>, in order, each page non-empty, nothing but whitespace
 * outside them and no other marker inside them. Strict on purpose: a reply is attributed to pages ONLY by its markers,
 * so a dropped, merged, repeated, renumbered or reordered page refuses the whole call (its pages are then read one per
 * call) rather than putting one page's text on another.
 */
export function splitPageBlocks(reply, n) {
  const s = String(reply || '');
  const re = /<<<\s*PAGE\s+(\d+)\s+(BEGIN|END)\s*>>>/g;
  const marks = [...s.matchAll(re)];
  if (!(n >= 1) || marks.length !== 2 * n) return null;
  const texts = [];
  let at = 0;
  for (let i = 0; i < n; i++) {
    const b = marks[2 * i], e = marks[2 * i + 1];
    if (Number(b[1]) !== i + 1 || b[2] !== 'BEGIN' || Number(e[1]) !== i + 1 || e[2] !== 'END') return null;
    if (s.slice(at, b.index).trim()) return null;
    const inside = s.slice(b.index + b[0].length, e.index);
    if (/<<<\s*(?:BEGIN|END)\s*>>>/.test(inside)) return null;
    const t = inside.trim();
    if (!t) return null;
    texts.push(t);
    at = e.index + e[0].length;
  }
  if (s.slice(at).trim()) return null;
  return texts;
}

/**
 * The sentence agy prints at the end of a reply that Gemini's output filter cut (#68). Measured on the first-read
 * lane's November 2026 calls (gex45, 38,833 block calls): 6,820 were refused for their markers, and 3,631 of those
 * replies ended with this notice after zero or more whole pages. The model was transcribing; the service stopped it.
 */
export const GEMINI_CUT_NOTICE = "This request was blocked by Gemini's filters";

/**
 * The whole pages at the head of a block reply the filter cut (#68): the texts of pages 1..k, 0 <= k <= n, or null when
 * the reply is not such a reply. As strict as splitPageBlocks on what it keeps: pages 1..k in order, each between its
 * own two markers and non-empty, nothing but whitespace between them. After page k the reply may hold only the page the
 * filter cut (<<<PAGE k+1 BEGIN>>>, its partial text, no END) and the notice. Any other marker, or text outside a
 * page, returns null: the call is then a plain refusal and none of it is kept.
 */
export function cutReplyPages(reply, n) {
  const s = String(reply || '');
  const cut = s.lastIndexOf(GEMINI_CUT_NOTICE);
  // The notice is the reply's last sentences (about 330 characters with its two links), never a quotation inside a page.
  if (!(n >= 2) || cut < 0 || s.length - cut > 600) return null;
  const body = s.slice(0, cut);
  const marks = [...body.matchAll(/<<<\s*PAGE\s+(\d+)\s+(BEGIN|END)\s*>>>/g)];
  const texts = [];
  let at = 0;
  while (texts.length < n) {
    const i = texts.length, b = marks[2 * i], e = marks[2 * i + 1];
    if (!b || !e || Number(b[1]) !== i + 1 || b[2] !== 'BEGIN' || Number(e[1]) !== i + 1 || e[2] !== 'END') break;
    const inside = body.slice(b.index + b[0].length, e.index);
    if (body.slice(at, b.index).trim() || /<<<\s*(?:BEGIN|END)\s*>>>/.test(inside) || !inside.trim()) return null;
    texts.push(inside.trim());
    at = e.index + e[0].length;
  }
  const k = texts.length, rest = marks.slice(2 * k);
  if (rest.length > 1) return null;
  if (rest.length === 1) {
    const b = rest[0];
    if (k >= n || Number(b[1]) !== k + 1 || b[2] !== 'BEGIN' || body.slice(at, b.index).trim()) return null;
  } else if (body.slice(at).trim()) return null;
  return texts;
}

/**
 * What to read next when a block of n pages delivered only its first `kept` pages (#68). The same block sent again was
 * refused again 2,896 times in 3,750 (77%), and one-page reads of the same pages landed 11,602 times in 11,638, so the
 * block is not sent again at its size. `cut`: the filter fired inside page kept+1, so that page is read alone. The
 * pages after it go out in blocks of half the size (`cap`, which the caller also applies to the rest of the book: the
 * block after a refused one was refused 55% of the time, against 7% after an accepted one).
 * Returns indexes into the block: { cap, alone: [i…], blocks: [[i…]…] }.
 */
export function refusedBlockPlan(n, kept, { cut = false } = {}) {
  const cap = Math.max(1, Math.floor(n / 2));
  const rest = Array.from({ length: Math.max(0, n - kept) }, (_, i) => kept + i);
  const alone = cut && rest.length ? [rest.shift()] : [];
  const blocks = [];
  for (let i = 0; i < rest.length; i += cap) blocks.push(rest.slice(i, i + cap));
  return { cap, alone, blocks };
}

/**
 * An agy account's pools, read from `agy -p "/quota" --output-format json` (free: no model turn). Each account has two
 * groups, Gemini and "Claude and GPT", each with a weekly and a 5-hour bucket. Returns
 * { gemini: {weekly, h5}, claude: {weekly, h5} } as remaining fractions (0..1), or null when unreadable.
 * Cached ~10 min per account in AGY_QUOTA_CACHE/<account>.json (the raw reply; agy-guard.sh reads and writes the same
 * file), so a lane does not ask before every call, and a reset is seen within one cache period.
 */
export const AGY_QUOTA_CACHE = process.env.AGY_QUOTA_CACHE || '/root/agy-quota/quota';
export const AGY_QUOTA_TTL_MS = 10 * 60_000;
/**
 * Is this account suspended by Google for 'violation of Terms of Service' (v3 #182)? agy-guard.sh keeps the flag in
 * $AGY_TOS_DIR (default: beside the quota cache)/<account>.suspended, where <account> is 'main' for the default login,
 * and refuses every call to a flagged account, /quota included, until the flag is removed by hand (2026-12-07). A /quota
 * read answers normally on a suspended account, so a gate that
 * reads only the quota opens an account whose every model call is refused (v3 #1409, 2026-12-06: the spare lane
 * started an agy-opus route test on .agy-james, flagged since 12-04). Returns the flag's timestamp, or null.
 */
/** The engines-file line when infrastructure/engines.json marks agy unavailable (#2182), else null; an unreadable file stops nothing. */
// Inside a vitest worker (VITEST set) it is off unless a test names a fixture file: the agyCall unit tests drive a fake CLI
// and are about the call, not the engines file; tests/unit/engines-skip.test.ts runs the backstop in a child process.
// The reason is worded unlike a lane's skip line (no "since …", no "Exit 0."), so engineOffLine never reads a caller that
// stopped on this answer as a lane that ended where it should.
export const agyEngineOff = () => {
  if (process.env.VITEST && !process.env.SL_ENGINES_FILE) return null;
  const t = enginesOrNull().table;
  return t && engineSkipLine(t, 'agy', 'agy-cli') ? 'agy-cli: the agy engine is marked unavailable in infrastructure/engines.json (#2182); agy not started, answered as a quota stop' : null;
};
export const AGY_TOS_DIR = () => process.env.AGY_TOS_DIR || path.join(path.dirname(AGY_QUOTA_CACHE), 'tos');
export function agyTosSuspended(agyHome = process.env.AGY_HOME || '', dir = AGY_TOS_DIR()) {
  const acct = agyHome ? path.basename(agyHome) : 'main';
  try { return fs.readFileSync(path.join(dir, `${acct}.suspended`), 'utf8').trim() || 'yes'; } catch { return null; }
}
// The model named on a /quota read (no model turn runs, but agy refuses a name it no longer knows: v3 #1472).
export const AGY_QUOTA_MODEL = process.env.AGY_QUOTA_MODEL || AGY_BULK_MODEL;
export function parseAgyQuota(raw) {
  let j;
  try { j = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return null; }
  const groups = j?.command?.data?.groups;
  if (!Array.isArray(groups)) return null;
  const pick = (re) => {
    const g = groups.find((x) => re.test(x?.name || ''));
    const b = (w) => { const f = g?.buckets?.find((x) => x.window === w)?.remaining_fraction; return typeof f === 'number' && f >= 0 && f <= 1 ? f : null; };
    // weeklyReset: when the weekly window ends (ISO), or null. A group nobody has used this week reports the epoch:
    // its window starts at its first call.
    return { weekly: b('weekly'), h5: b('5h'), weeklyReset: g?.buckets?.find((x) => x.window === 'weekly')?.reset_time ?? null };
  };
  const q = { gemini: pick(/^gemini/i), claude: pick(/claude/i) };
  return q.gemini.weekly == null ? null : q;
}
const quotaMem = new Map();
export function agyQuota(agyHome = process.env.AGY_HOME || '', { now = Date.now(), dir = AGY_QUOTA_CACHE, ttlMs = AGY_QUOTA_TTL_MS } = {}) {
  // #2182: an engine infrastructure/engines.json marks unavailable gets no /quota read: unreadable, so every gate fails closed
  if (agyEngineOff()) return null;
  const acct = agyHome ? path.basename(agyHome) : 'main';
  const file = path.join(dir, `${acct}.json`);
  const mem = quotaMem.get(acct);
  if (mem && now - mem.at < ttlMs) return mem.q;
  try {
    const st = fs.statSync(file);
    // A file dated in the future is not fresh: it would hold the gate open past a reset. A minute of clock skew is
    // allowed (a file's mtime carries sub-millisecond digits that Date.now() drops).
    const age = now - st.mtimeMs;
    const q = age >= -60_000 && age < ttlMs ? parseAgyQuota(fs.readFileSync(file, 'utf8')) : null;
    if (q) { quotaMem.set(acct, { at: st.mtimeMs, q }); return q; }
  } catch { /* no cache yet */ }
  // Through agy-guard, on the same account (AGY_HOME), with a model so the guard adds none. /quota spends nothing.
  const r = spawnSync(CLI, ['-p', '/quota', '--output-format', 'json', '--model', AGY_QUOTA_MODEL], { encoding: 'utf8', timeout: 90_000, env: { ...process.env, ...(agyHome ? { AGY_HOME: agyHome } : {}) } });
  const q = r.status === 0 ? parseAgyQuota(r.stdout) : null;
  if (!q) return null; // unreadable: not cached, so the next call asks again
  quotaMem.set(acct, { at: now, q });
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${file}.tmp${process.pid}`, r.stdout); fs.renameSync(`${file}.tmp${process.pid}`, file); } catch { /* memory only */ }
  return q;
}
/** The one model an AGY_HOME account is held to (its allowed-model file, agy-guard.sh), or null. */
export const agyAllowedModel = (agyHome = process.env.AGY_HOME || '') => { try { return agyHome ? fs.readFileSync(path.join(agyHome, 'allowed-model'), 'utf8').trim() || null : null; } catch { return null; } };
// The Claude group is left alone below this much of either bucket (#7545): the fallback stops before the pool is dry.
export const AGY_CLAUDE_FLOOR = 0.10;
// "Empty" is below this, not exactly 0: a spent pool reads a residue such as 0.00028 (shown as 0% by /quota) and never
// reaches 0 exactly, so a strict zero test kept the gate shut on 2026-10-30 with the pool spent (#7545).
export const AGY_GEMINI_EMPTY = 0.005;
/**
 * May this account run Claude through agy right now? Only when its Gemini WEEKLY bucket is empty (under AGY_GEMINI_EMPTY) and both of its Claude
 * buckets are at or above AGY_CLAUDE_FLOOR (#7545; Derek 2026-10-27/28). Fails CLOSED: an unreadable quota is "no".
 * Returns { ok, reason, quota }.
 */
export function agyClaudeGate(agyHome = process.env.AGY_HOME || '', { quota, held = agyAllowedModel(agyHome) } = {}) {
  const acct = agyHome ? path.basename(agyHome) : 'main';
  // An account held to one model (AGY_HOME/allowed-model, agy-guard.sh) runs that model only, Claude included.
  if (held && !/^claude-/.test(held)) return { ok: false, reason: `${acct} is held to ${held} (allowed-model)`, quota: null };
  if (quota === undefined) quota = agyQuota(agyHome);
  if (!quota) return { ok: false, reason: `quota for ${acct} unreadable`, quota };
  if (quota.gemini.weekly >= AGY_GEMINI_EMPTY) return { ok: false, reason: `${acct} Gemini weekly ${(quota.gemini.weekly * 100).toFixed(1)}% left`, quota };
  const low = ['weekly', 'h5'].find((k) => !(quota.claude[k] >= AGY_CLAUDE_FLOOR));
  if (low) return { ok: false, reason: `${acct} Claude ${low} ${quota.claude[low] == null ? 'unreadable' : `${(quota.claude[low] * 100).toFixed(1)}% left`} (< ${AGY_CLAUDE_FLOOR * 100}%)`, quota };
  return { ok: true, reason: `${acct} Gemini weekly empty; Claude weekly ${(quota.claude.weekly * 100).toFixed(0)}%, 5h ${(quota.claude.h5 * 100).toFixed(0)}%`, quota };
}
export const agyGeminiExhausted = (agyHome = process.env.AGY_HOME || '', opts = {}) => agyClaudeGate(agyHome, opts).ok;

/**
 * Quality JUDGING may run Claude Opus through agy at any time (Derek, 2026-11-19, v3 #553): the "Claude and GPT" pool sat
 * 100% unused on all three Ultra accounts. The exception covers book and page checks only, never OCR, translation or
 * any text write, so it is open only to a call tagged `purpose: 'judge'` (the check runners pass it) and only to an Opus
 * model. It skips the Gemini-empty rule and an account's allowed-model hold (both protect the GEMINI pool, which a
 * Claude call does not touch) and keeps the Claude floor: both Claude buckets at AGY_CLAUDE_FLOOR or more. Fails closed.
 */
export const AGY_JUDGE_MODEL = /^claude-opus-/;
export function agyClaudeJudgeGate(agyHome = process.env.AGY_HOME || '', { quota } = {}) {
  const acct = agyHome ? path.basename(agyHome) : 'main';
  if (quota === undefined) quota = agyQuota(agyHome);
  if (!quota) return { ok: false, reason: `quota for ${acct} unreadable`, quota };
  const low = ['weekly', 'h5'].find((k) => !(quota.claude[k] >= AGY_CLAUDE_FLOOR));
  if (low) return { ok: false, reason: `${acct} Claude ${low} ${quota.claude[low] == null ? 'unreadable' : `${(quota.claude[low] * 100).toFixed(1)}% left`} (< ${AGY_CLAUDE_FLOOR * 100}%)`, quota };
  return { ok: true, reason: `${acct} judging; Claude weekly ${(quota.claude.weekly * 100).toFixed(0)}%, 5h ${(quota.claude.h5 * 100).toFixed(0)}%`, quota };
}

// Gemini, and Claude only once the account's Gemini pool is empty. agy can also reach Claude models. Claude runs
// through the Claude subscription (`claude -p`, subagents), and through agy only on an account whose Gemini weekly
// pool reads 0 (Derek, 2026-10-14 after #6721 dated 6,452 books with claude-sonnet via agy; amended 2026-10-27, #7545).
// agyClaudeGate is re-read every cache period, so a reset switches the account back to Gemini.
// purpose 'judge' (v3 #553): an Opus model may run on the Claude floor alone (agyClaudeJudgeGate); any other model, or
// Claude without the tag, is held to the rule above.
export function assertGeminiModel(args, { agyHome = process.env.AGY_HOME || '', gate = agyClaudeGate, purpose = null, judgeGate = agyClaudeJudgeGate } = {}) {
  const i = args.indexOf('--model');
  const model = i >= 0 ? String(args[i + 1] || '') : '';
  if (/^gemini-/.test(model)) return;
  if (purpose === 'judge' && AGY_JUDGE_MODEL.test(model)) {
    const g = judgeGate(agyHome);
    if (g.ok) return;
    throw new Error(`agy-cli: refusing judge call on "${model}": ${g.reason} (v3 #553)`);
  }
  if (/^claude-/.test(model)) {
    const g = gate(agyHome);
    if (g.ok) return;
    throw new Error(`agy-cli: refusing --model "${model}": agy runs Gemini models only until the account's Gemini pool is empty (${g.reason}); use claude -p for Claude (#7545)`);
  }
  throw new Error(`agy-cli: refusing --model "${model}": agy runs Gemini models only; use claude -p for Claude`);
}

/**
 * The per-job call ledger and the heavy-model daily cap (#7118). Every agy call made through here appends
 * `at,job,model` to JOB_LEDGER/<UTC date>.csv, so the meter can say WHICH job spent the shared Google account. A job on
 * a heavy model (argon, pro, any *-high tier) stops at AGY_HEAVY_DAILY_CAP calls per UTC day: on 2026-10-19 one
 * argon-high re-OCR locked every model, the cheap one that seam repair and translation run on included, for 4.5 days.
 * The refusal is cls 'quota', so every caller already treats it as "stop spending, wait". The job is AGY_JOB, else
 * the script's file name. No ledger dir (a laptop): no ledger, no cap.
 */
export const JOB_LEDGER = process.env.AGY_JOB_LEDGER || '/root/agy-quota/jobs';
// An allowlist since 2026-11-13 (v3 #47): every Gemini model except the bulk model (Gemini 4 Hydrogen low since v3 #1472,
// 2026-12-01) and the withdrawn 3.8 Flash low/medium is heavy, so a model agy adds is capped from its first call.
// Keep in step with agy-guard.sh FREE_GEMINI. Built from AGY_BULK_HISTORY, so the automatic swap (v3 #1599) frees the
// model it moves the lanes to without an edit here.
const FREE_GEMINI = ['gemini-3.8-flash-medium', ...AGY_BULK_HISTORY];
export const HEAVY_MODEL = new RegExp(`^gemini(?!${FREE_GEMINI.map((m) => `${m.slice('gemini'.length).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`).join('|')})`, 'i');
export const HEAVY_DAILY_CAP = Number(process.env.AGY_HEAVY_DAILY_CAP || 300);
export const agyJob = () => (process.env.AGY_JOB || path.basename(process.argv[1] || 'unknown').replace(/\.[cm]?js$/, '')).replace(/[^\w.-]/g, '_');
export function jobCallsToday(job, { heavyOnly = true, dir = JOB_LEDGER, now = new Date() } = {}) {
  let rows = [];
  try { rows = fs.readFileSync(path.join(dir, `${now.toISOString().slice(0, 10)}.csv`), 'utf8').split('\n'); } catch { return 0; }
  return rows.filter((l) => { const [, j, m] = l.split(','); return j === job && (!heavyOnly || HEAVY_MODEL.test(m || '')); }).length;
}
/** null when the call may go, else the refusal message. Records the call when it may. */
export function ledgerGate(model, { dir = JOB_LEDGER, cap = HEAVY_DAILY_CAP, job = agyJob(), now = new Date() } = {}) {
  if (!fs.existsSync(path.dirname(dir))) return null;
  fs.mkdirSync(dir, { recursive: true });
  if (HEAVY_MODEL.test(model) && jobCallsToday(job, { dir, now }) >= cap) return `agy-cli: job ${job} reached its daily cap of ${cap} calls on heavy models (${model}); set AGY_HEAVY_DAILY_CAP to change it (#7118)`;
  fs.appendFileSync(path.join(dir, `${now.toISOString().slice(0, 10)}.csv`), `${now.toISOString()},${job},${model}\n`);
  return null;
}

/**
 * The per-call usage log (v3 #1330): one JSON line per agy call, `{at, job, model, turns, secs, cls, usage}`, to
 * USAGE_LOG/<UTC date>.jsonl beside the job ledger. The ledger counts calls BEFORE they go (and a call a locked model
 * refuses is still a ledger row); this records what each call carried, after it returns, with agy's own token counts.
 * A call that never started (`not_called`) is a row too, so the two can be reconciled. Before this, OCR, the seam
 * pass and split detection logged no tokens anywhere a meter could read. Read by scripts/analytics/spend-vs-output.mjs.
 * `job` is the script (caps read it); `claude_job` is the claude-job it ran inside, for the job's token total (#1879).
 * Advisory: a write that fails never fails the call. No ledger dir (a laptop): no log.
 */
export const USAGE_LOG = process.env.AGY_USAGE_LOG || path.join(path.dirname(JOB_LEDGER), 'usage');
// `account` (v3 #1514): the agy login the call ran on, as agyQuota names it (AGY_HOME basename, or `main` for the
// default login), so each pool's /quota drop can be set against its own tokens. Rows before 2026-12-01 have none.
export const agyAccount = (agyHome = process.env.AGY_HOME || '') => (agyHome ? path.basename(agyHome) : 'main');
export function logCallUsage(row, { dir = USAGE_LOG, now = new Date(), job = agyJob(), account = agyAccount() } = {}) {
  try {
    if (!fs.existsSync(path.dirname(dir))) return false;
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `${now.toISOString().slice(0, 10)}.jsonl`), JSON.stringify({ at: now.toISOString(), job, claude_job: process.env.JOB_NAME || null, account, ...row }) + '\n');
    return true;
  } catch { return false; }
}

const EXIT_GRACE_MS = 10_000;
/** One `agy -p` call, async so several pages can be in flight. Resolves {text, conversation, denied, code, cls, err, secs}. */
// `purpose: 'judge'` and `agyHome` (v3 #553): a judging call on an Opus model, on the named account. The tag reaches
// agy-guard.sh as AGY_PURPOSE=judge in the CLI's environment only, so the guard holds the same exception.
export function agyCall(args, cwd, { killAfterMs = 360_000, exitGraceMs = EXIT_GRACE_MS, input = null, turns = 1, purpose = null, agyHome } = {}) {
  assertGeminiModel(args, { ...(agyHome !== undefined && { agyHome }), purpose });
  const model = String(args[args.indexOf('--model') + 1] || '');
  // `turns`: messages on stdin, one model request each; every turn is a row of the job ledger.
  let capped = null;
  for (let t = 0; t < turns && !capped; t++) capped = ledgerGate(model);
  if (capped) return Promise.resolve({ text: '', conversation: null, denied: [], code: null, cls: 'quota', err: capped, secs: 0, usage: null, capped: true });
  // A locked model is never called, not even to see whether it has reset (model-limits.mjs): the reply is a quota
  // result made here, with `locked_until`, and agy is not started.
  // #2182 step 2, the backstop for every caller a lane gate does not cover: with agy unavailable in
  // infrastructure/engines.json the CLI is not started; the reply is a quota result, as for a locked model, so a caller
  // stops as it does at a quota (no call, no probe; agy-guard and the per-login flags are unchanged beneath this).
  const off = agyEngineOff();
  if (off) {
    logCallUsage({ model, turns, secs: 0, cls: 'quota', not_called: true, usage: null }, { account: agyAccount(agyHome ?? process.env.AGY_HOME) });
    return Promise.resolve({ text: '', conversation: null, denied: [], code: null, cls: 'quota', err: off, secs: 0, usage: null, not_called: true, engine_unavailable: true });
  }
  const blocked = agyBlocked(model);
  if (blocked) {
    logCallUsage({ model, turns, secs: 0, cls: 'quota', not_called: true, usage: null }, { account: agyAccount(agyHome ?? process.env.AGY_HOME) });
    return Promise.resolve({ text: '', conversation: null, denied: [], code: null, cls: 'quota', err: blocked.reason, secs: 0, usage: null, locked_until: blocked.until || null, not_called: true });
  }
  return new Promise((done) => {
    // Every result is logged once with what it carried (logCallUsage), then returned.
    const resolve = (r) => { logCallUsage({ model, turns, secs: Math.round(r.secs * 10) / 10, cls: r.cls, ...(purpose && { purpose }), usage: r.usage }, { account: agyAccount(agyHome ?? process.env.AGY_HOME) }); done(r); };
    const t0 = Date.now();
    const env = purpose || agyHome !== undefined ? { ...process.env, ...(agyHome !== undefined && { AGY_HOME: agyHome }), ...(purpose && { AGY_PURPOSE: purpose }) } : undefined;
    const child = spawn(CLI, args, { cwd, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], ...(env && { env }) });
    if (input != null) { child.stdin.on('error', () => { /* the CLI exited first: its own error says why */ }); child.stdin.end(input); }
    let out = '', err = '', printed = false, grace = null;
    child.stdout.on('data', (d) => {
      out += d;
      // #7503: agy 1.4.8 sometimes prints its whole final JSON (status SUCCESS, usage and all) and then never exits.
      // The 360 s kill then threw a complete reply away as a timeout (13 of ~570 Siku block calls on 2026-10-27, each
      // retried and hung again). Once the reply is printed, give the CLI a few seconds to exit, then end it.
      if (!printed && /\}\s*$/.test(out)) {
        printed = replyEnvelope(out)?.status === 'SUCCESS' && (input == null || resultCount(out) >= turns);
        if (printed) grace = setTimeout(() => child.kill('SIGKILL'), exitGraceMs);
      }
    });
    child.stderr.on('data', (d) => { err += d; });
    // No agy on PATH (ENOENT) or not executable: a result, not an unhandled 'error' event that kills the caller (#1078:
    // the pipeline orchestrator's main loop now asks agy, and cron's PATH may not hold it).
    child.on('error', (e) => { clearTimeout(timer); resolve({ text: '', conversation: null, denied: [], code: null, cls: 'spawn_error', err: String(e.message).slice(-300), secs: (Date.now() - t0) / 1000, usage: null }); });
    const timer = setTimeout(() => child.kill('SIGKILL'), killAfterMs); // past --print-timeout: a caller raising it raises this too
    child.on('close', (code) => {
      clearTimeout(timer); clearTimeout(grace);
      // Not JSON: an error or an old CLI. A stream-json reply's envelope is its last `result` event.
      const j = replyEnvelope(out);
      const text = String((j && j.response) ?? (Object.keys(j).length || input != null ? '' : out)).trim();
      const denied = (j.denied_actions || []).map((d) => d.action);
      // Killed only after it printed a whole SUCCESS reply: that reply is the call's result, not a timeout.
      const hungAfterReply = code === null && printed;
      // #6523: at --print-timeout agy returns the PARTIAL reply with exit 0 ("print timeout … returning partial output").
      // A stream-json reply carries the model's text in step_update deltas: never read those as a quota error.
      const envOut = input == null ? out : out.split('\n').filter((l) => !l.includes('"step_update"')).join('\n');
      const cls = isQuotaError({ out: envOut, err, j, text }) ? 'quota' : (code === null && !hungAfterReply) || /print timeout/i.test(envOut + err) ? 'timeout' : code !== 0 && !hungAfterReply ? `exit_${code}` : !text ? (denied.length ? 'denied_tool' : 'empty') : null;
      // `usage`: agy's own token counts ({input_tokens, output_tokens, thinking_tokens, …}), null on an old CLI (#6728).
      // The first quota reply stops every later call on this box until Google's quoted reset (or one hour).
      if (cls === 'quota' && !GUARD_CONFIG_REFUSAL.test(err)) noteLimitHit(agyLimitLane(model), { until: agyResetFromText(out + err + text), reason: (err || text).slice(-200) });
      // Every turn's result is not the last turn's: a reply with fewer results than turns was cut short.
      const short = input != null && turns > 1 && resultCount(out) < turns && !cls;
      resolve({ text, conversation: j.conversation_id || null, denied, code, cls: short ? 'timeout' : cls, err: err.slice(-300), secs: (Date.now() - t0) / 1000, usage: (input != null ? streamUsage(out) : null) || j.usage || null, ...(input != null && { turns_done: resultCount(out) }), ...(hungAfterReply && { hung_after_reply: true }) });
    });
  });
}

/**
 * agy's usage envelope in the shape claude-translate.mjs records (`call_usage`), or null when the CLI gave none.
 * On agy 1.5.3 `input` leaves out `cache_read`: a page's tokens are the two added (#8330; the same prompt read 6.5K + 4K
 * cached and 10.7K + 0). Comparing `input` alone flatters an arm that hits the cache.
 */
export function agyUsage(u) {
  if (!u) return null;
  return { input: u.input_tokens ?? null, output: u.output_tokens ?? null, thinking: u.thinking_tokens ?? null, cache_read: u.cache_read_tokens ?? null, total: u.total_tokens ?? null };
}

/**
 * A text-only task (a translation) in a fresh, EMPTY, gated workspace: nothing to wander into, and a denied tool
 * comes back with a reason instead of ending the turn. Up to `attempts` calls while the reply is empty or the call
 * failed (never on quota: the caller decides). Resolves agyCall()'s result plus { calls, requests (model turns: a
 * stdin call of n messages is n), tool_calls, answer, problem }:
 * `answer` is the text between the markers and `problem` why the reply is not a clean one (unwrapRead).
 */
export async function gatedTextCall(sent, { model, task = 'translate', attempts = 3, tmp = os.tmpdir(), onCall, stdin = false, printTimeoutS = 300 } = {}) {
  // stdin: `sent` may be an array of messages, each under STDIN_MESSAGE_MAX: one conversation, a turn per message.
  const messages = Array.isArray(sent) ? sent : [sent];
  if (Array.isArray(sent) && !stdin) throw new Error('agy-cli: several messages go only on stdin');
  if (stdin && messages.some((m) => m.length > STDIN_MESSAGE_MAX + 30_000)) throw new Error(`agy-cli: a stdin message over ${STDIN_MESSAGE_MAX + 30_000} characters would be cut by agy`);
  let r, calls = 0, requests = 0, tools = [];
  while (calls < attempts) {
    const ws = fs.mkdtempSync(path.join(tmp, `agy-${task}-`));
    const log = installToolGate(ws, { task });
    // #8330: a translation needs no tool at all. AGY_ALL_TOOLS=1 sends the full list (the A/B's control arm).
    const agentArgs = task === 'translate' && !process.env.AGY_ALL_TOOLS ? installNarrowAgent(ws, task) : [];
    // stdin: the prompt goes in as a stream-json message (stdinArgs), for a prompt past the 128 KB argv cap.
    r = stdin
      ? await agyCall([...stdinArgs(printTimeoutS), '--model', model, ...agentArgs], ws, { input: messages.map(stdinMessage).join(''), turns: messages.length, killAfterMs: (printTimeoutS + 60) * 1000 })
      : await agyCall(['-p', sent, '--model', model, ...agentArgs, ...CLI_SAFE_ARGS], ws); calls++;
    requests += stdin ? messages.length : 1;
    tools = tools.concat(gateCalls(log));
    fs.rmSync(ws, { recursive: true, force: true });
    if (onCall) onCall(r);
    if (!r.cls || r.cls === 'quota') break;
  }
  const { text: answer, problem } = unwrapRead(r.text);
  return { ...r, calls, requests, tool_calls: tools, answer, problem, ...(process.env.AGY_ALL_TOOLS || task !== 'translate' ? {} : { agent: NARROW_AGENTS.translate.name }) };
}

/**
 * One question about one image (a gutter, leaf boxes, a page frame) in a fresh gated workspace: the JPEG is written
 * there as `image.jpg` and attached with `@./image.jpg`, which `promptFor(name)` places in its prompt. Retries like
 * gatedTextCall(); the reply is NOT unwrapped (these prompts ask for one line of JSON), so `text` is the raw answer.
 * Measured for splitting 2026-10-28 (#5771): 3.8 Flash low got 80/80 pecha leaf counts and 33/33 spreads, cuts a
 * median 3/1000 from the reviewed ones, ~16 s a call.
 */
export async function gatedImageCall(promptFor, jpegBuf, { model = AGY_BULK_MODEL, attempts = 2, tmp = os.tmpdir(), onCall } = {}) {
  let r, calls = 0;
  while (calls < attempts) {
    const ws = fs.mkdtempSync(path.join(tmp, 'agy-image-'));
    fs.writeFileSync(path.join(ws, 'image.jpg'), jpegBuf);
    installToolGate(ws, { task: 'ocr' });
    r = await agyCall(['-p', promptFor('image.jpg'), '--model', model, ...CLI_SAFE_ARGS], ws); calls++;
    fs.rmSync(ws, { recursive: true, force: true });
    if (onCall) onCall(r);
    if (!r.cls || r.cls === 'quota') break;
  }
  return { ...r, calls };
}

/** The first `{…}` or `[…]` JSON value in a reply, or null. */
export function firstJson(text, open = '{') {
  const re = open === '[' ? /\[[\s\S]*\]/ : /\{[^{}]*\}/;
  const m = String(text || '').match(re);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

/**
 * gatedTextCall with one image: the image is written into the call's own workspace and ATTACHED with `@./file`
 * (cli-ocr.mjs's arrangement), and the gate allows view_file on it. The prompt should ask for the answer between the
 * markers. Same result shape as gatedTextCall. Used by the illustrated-edition passes (#5849). Not gatedImageCall()
 * above: that one takes a prompt builder and returns the raw reply; this one takes a plain prompt and unwraps the read.
 */
export async function gatedImageRead(prompt, image, { model, task = 'ocr', attempts = 2, tmp = os.tmpdir(), onCall } = {}) {
  let r, calls = 0, tools = [];
  while (calls < attempts) {
    const ws = fs.mkdtempSync(path.join(tmp, `agy-${task}-`));
    fs.writeFileSync(path.join(ws, 'page.jpg'), image);
    const log = installToolGate(ws, { task });
    r = await agyCall(['-p', `${prompt}\n\nThe page image is attached: @./page.jpg`, '--model', model, ...CLI_SAFE_ARGS], ws); calls++;
    tools = tools.concat(gateCalls(log));
    fs.rmSync(ws, { recursive: true, force: true });
    if (onCall) onCall(r);
    if (!r.cls || r.cls === 'quota') break;
  }
  const { text: answer, problem } = unwrapRead(r.text);
  return { ...r, calls, tool_calls: tools, answer, problem };
}
