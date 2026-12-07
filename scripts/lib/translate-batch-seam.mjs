// PRIOR ART: scripts/eval/translation-batch-continuity-ab.mjs — arm Et (#4912/#4973) is the
// design this ships; its repair prompt and tail seed are PORTED here byte for byte (the eval
// file reads its arm from argv at import time and runs a CLI, so it cannot be imported by a
// worker). scripts/workers/translate-worker.mjs — the block partition, the block prompt and
// the response parse mirror its effectiveBatchSize / translateBatch (it runs main() on
// import, so it cannot be imported either). scripts/batch/retranslate-stale.mjs and
// scripts/workers/pipeline-orchestrator.mjs — the Batch API submit with key rotation on
// quota / FAILED_PRECONDITION; scripts/workers/batch-collector.mjs — the result shape
// (metadata.key, candidates[0].content.parts). None of them does a SECOND pass that reads the
// first pass's output, which is the whole point here. Writes go through translate-core's
// writePageTranslation (the one door, #3725); metering through supabase-usage-logger's
// placeholder + completeBatchUsage pair (#3452).
/**
 * translate-batch-seam — translation on the Gemini Batch API, with a seam-repair pass.
 *
 * WHY. Realtime translation chains: each block of 8 pages is sent with the end of the
 * previous block's fresh translation, so a sentence carried over the page break is picked up
 * correctly. The Batch API takes every request up front, so no request can contain another's
 * output. Measured in #4912 / #4973 (arm Et): translating every block unseeded and then
 * repairing ONLY the first page of each block against the previous block's last page
 * translation TIES chained production on a blind judge, at ≈58% of its cost. It is a tie, not
 * an improvement; against plain batch it is a clear improvement at the seam.
 *
 * SHAPE OF A RUN (one book, one document in `translate_batch_runs`):
 *
 *   plan ─► translate job (Batch API, one request per block, NO continuity seed)
 *        ─► repair job   (Batch API, one request per block boundary: page N's draft
 *                         translation + page N+1's source + page N+1's draft → revised N+1)
 *        ─► write        (every page through writePageTranslation; the seam page gets the
 *                         repaired text when it passes the health gate, else its draft)
 *
 * The repair rewrites page N+1 only — page N is context, exactly as measured. Both pages of a
 * pair are still written, through the same door, as ordinary members of their blocks.
 *
 * WHY NOT `batch_jobs`. The batch collector (scripts/workers/batch-collector.mjs) collects
 * EVERY pending `batch_jobs` row, whatever its type, and writes the pages itself. A translate
 * job parked there would be written unrepaired before this lane saw it. So runs live in their
 * own collection and nothing else reads it.
 *
 * Pure helpers are exported for tests; the run functions take every side effect (Gemini,
 * meter, writes) as an injected dependency so the unit tests can drive a whole run with no
 * network and no spend.
 */
import {
  buildTranslationPrompt,
  buildBlockTranslationPrompt,
  LEAF_BREAK_ONLY,
  pageBreakVariant,
  dropLeafSeamBreaches,
  sanitizeTranslationTags,
  assessTranslationHealth,
  isTranslatablePage,
  translatablePageFilter,
  sameLanguageReason,
  FACING_EDITION_REASON,
  writePageTranslation,
  syncBookTranslationCounters,
  getTranslateModelForBook,
  contentHash,
  SAFETY_SETTINGS,
} from './translate-core.mjs';
import { codeVersion, host, notRecorded, NOT_RECORDED } from './write-provenance.mjs';
import { checkWrittenText } from './write-text-guard.mjs';
import { isPaused } from './pause.mjs';
import { shouldBypassPause, hasScope, resolveScopeBookIds } from '../workers/lib/selective-unpause.mjs';
import { isHeld } from './pipeline-hold.mjs';
import { ocrTrustGate } from './ocr-trust-gate.mjs';
import { applyPreTranslationGate, preGateBookReason } from './pre-translation-gate.mjs';
import { translateModelRefusal, TRANSLATE_NOT_ON_API } from './ocr-lite-gate.mjs';
import { dropDriftedPages, translationProse } from './block-drift.mjs';
import { stripAnchor } from './block-page-guard.mjs';
import { echoedSource, readingLength } from './page-integrity.mjs';
import { sumBatchResponseUsage } from '../workers/lib/supabase-usage-logger.mjs';
import { parseFolioMarkedText } from './folio-markers.mjs';
import { costOf, BATCH_MULTIPLIER } from './model-pricing.mjs';

// ── Constants (mirrors of production where noted) ──────────────────────────
export const BLOCK_SIZE = 8;                  // translate-worker BATCH_SIZE
export const MAX_BLOCK_OCR_CHARS = 20000;     // translate-worker MAX_BATCH_OCR_CHARS
export const MIN_OCR_CHARS_FOR_BLOCK = 200;   // translate-worker MIN_OCR_CHARS_FOR_BATCH
export const SEAM_SEED_CHARS = 2000;          // the repair prompt's previous-page window (arm Et)
export const MAX_PAGES_PER_RUN = 300;         // retranslate-stale MAX_PAGES_PER_BATCH; keeps the run doc small
export const RUNS_COLLECTION = 'translate_batch_runs';
/** `seam_outcomes[].source` when the run chose the repair over the draft. Readers (the eval harness) import this rather than re-typing the literal. */
export const SEAM_SOURCE_REPAIR = 'repair';
export const ENDPOINT = 'hetzner/translate-batch-seam';
export const REPAIR_PROMPT_VERSION = 'seam-repair-e2-tail'; // the label arm Et was metered under
export const REVISION_NOTE = 'translate-batch-seam';

/** Run phases. Terminal: written, shadow_complete, failed. */
export const PHASE = Object.freeze({
  TRANSLATE_SUBMITTED: 'translate_submitted',
  REPAIR_SUBMITTED: 'repair_submitted',
  READY_TO_WRITE: 'ready_to_write',
  WRITTEN: 'written',
  SHADOW_COMPLETE: 'shadow_complete',
  FAILED: 'failed',
});
export const TERMINAL_PHASES = [PHASE.WRITTEN, PHASE.SHADOW_COMPLETE, PHASE.FAILED];

const DONE_STATES = new Set(['JOB_STATE_SUCCEEDED']);
const DEAD_STATES = new Set(['JOB_STATE_FAILED', 'JOB_STATE_CANCELLED', 'JOB_STATE_EXPIRED']);

// ── Planning ───────────────────────────────────────────────────────────────

/**
 * Partition pages (already in page order) into blocks exactly as the realtime worker
 * does: up to BLOCK_SIZE pages, ended early by a page under MIN_OCR_CHARS_FOR_BLOCK or by
 * the block passing MAX_BLOCK_OCR_CHARS; a short first page is a block of one. `maxChars` is the source-character
 * budget of one call (#8399: the marked per-call lane sizes its blocks by page density, so dense pages go 1–2 a call
 * and light pages up to blockSize); a first page over the budget is still a block of one.
 */
export function planBlocks(pages, { blockSize = BLOCK_SIZE, maxChars = MAX_BLOCK_OCR_CHARS } = {}) {
  const blocks = [];
  let i = 0;
  while (i < pages.length) {
    const rest = pages.slice(i);
    let size = 0;
    if (blockSize > 1 && (rest[0].ocr?.data || '').length >= MIN_OCR_CHARS_FOR_BLOCK) {
      let chars = 0;
      for (let j = 0; j < Math.min(rest.length, blockSize); j++) {
        const len = (rest[j].ocr?.data || '').length;
        if (len < MIN_OCR_CHARS_FOR_BLOCK) break;
        chars += len;
        if (chars > maxChars) break;
        size++;
      }
    }
    size = Math.max(1, size);
    blocks.push(rest.slice(0, size));
    i += size;
  }
  return blocks;
}

/** translate-worker maxOutputTokensFor (#3826): cap generation so a loop stops billing early. */
export function maxOutputTokensFor(pages) {
  const ocrChars = pages.reduce((n, p) => n + (p.ocr?.data || '').length, 0);
  return Math.min(32768, Math.max(4096, Math.ceil(ocrChars) + 1200 * pages.length));
}

/**
 * The block prompt with NO continuity seed. A block of one uses the single-page prompt
 * (buildTranslationPrompt without a previous translation), as the realtime worker does; a
 * longer block uses translate-core's block prompt (buildBlockTranslationPrompt, which since
 * 2026-09-25 IS the worker's multi-page wording — this file carried a byte-identical copy of it
 * until #5260, and the copy is gone so the two cannot drift).
 *
 * `LEAF_BREAK_ONLY` (#5260): a page carrying `<leaf-break/>` gets the leaf note and the leaf
 * rule; every other page — and this lane's page-break behaviour, which was never measured with
 * the #5103 devices — is byte-identical to what was sent before.
 */
/**
 * Folio markers (#5678): `TRANSLATE_FOLIO_MARKERS=1` asks a multi-page block for ONE continuous
 * English text with `<pb n="N"/>` where each source page begins (translate-core
 * FOLIO_MARKER_RULE), and parseBlockResponse then splits it into page spans. OFF by default:
 * unset, every prompt and every parse is byte-identical to before. Missed its bar on this lane's model
 * (flash-lite, #5678) and stays off here; the CLI lane (3.8 Flash) runs markers on its page pairs (#7118).
 */
export function folioMarkersEnabled(env = process.env) {
  return env.TRANSLATE_FOLIO_MARKERS === '1';
}

export function blockPrompt({ prompts, book, pages, folioMarkers = folioMarkersEnabled() }) {
  if (pages.length === 1) {
    const { prompt, promptRef, isEnglish } = buildTranslationPrompt({ prompts, book, ocrText: pages[0].ocr.data, pageBreak: LEAF_BREAK_ONLY });
    return { prompt, promptRef, isEnglish };
  }
  const { prompt, promptRef, isEnglish } = buildBlockTranslationPrompt({ prompts, book, pages, pageBreak: LEAF_BREAK_ONLY, ...(folioMarkers ? { folioMarkers: true } : {}) });
  return { prompt, promptRef, isEnglish };
}

/**
 * Parse one block's response into Map<page_number, text>. Mirrors translate-worker
 * translateBatch: the 15%-of-OCR reject for a misparsed/truncated page and the positional
 * fallback when the model renumbers pages, and the #5021 drift reject (block-drift.mjs): a
 * boundary whose opening clause landed on the previous page drops both its pages. A block of
 * one takes the whole response.
 */
export function parseBlockResponse(responseText, pages, { onDrift, onTruncated, lang, folioMarkers = folioMarkersEnabled() } = {}) {
  const out = new Map();
  if (!responseText) return out;
  // #5055: the write guard on each page's text as returned, before sanitizeTranslationTags closes a cut tail tag. A
  // truncated page gets no draft, so it goes back to the queue.
  const cut = (p, raw) => {
    if (!p) return false;
    const g = checkWrittenText(raw, { kind: 'translation', source: p.ocr?.data, lang, type: p.page_type });
    if (g.verdict !== 'truncated') return false;
    if (onTruncated) onTruncated({ page_number: p.page_number, reasons: g.reasons });
    return true;
  };
  if (pages.length === 1) {
    const raw = String(responseText).trim();
    const text = sanitizeTranslationTags(raw);
    if (text && !cut(pages[0], raw)) out.set(pages[0].page_number, text);
    return out;
  }
  // Folio markers (#5678): each page takes its own span, the markers read by position. A page the
  // parse could not place is left undrafted (back to the queue), and so is the page before it, whose
  // span ran on over it: never a neighbour's words. A rejected block leaves every page undrafted.
  if (folioMarkers) {
    const parsed = parseFolioMarkedText(responseText, pages.map((p) => p.page_number));
    const overrun = new Set(parsed.overrun);
    for (const pg of parsed.pages) {
      if (pg.span && !overrun.has(pg.page_number) && !cut(pages.find((p) => p.page_number === pg.page_number), pg.span)) out.set(pg.page_number, sanitizeTranslationTags(pg.span));
    }
    return out;
  }
  const tooShort = (p, text) => !!p && (p.ocr?.data || '').length > 100 && text.length < (p.ocr?.data || '').length * 0.15;
  const re = /<translation\s+page="(\d+)">([\s\S]*?)<\/translation>/g;
  const entries = [];
  let m;
  while ((m = re.exec(responseText)) !== null) {
    const n = parseInt(m[1], 10);
    // An anchor line (#5021 block-page-guard.mjs) is never English: off before the tags are sanitised.
    const raw = stripAnchor(m[2]).text;
    const text = sanitizeTranslationTags(raw);
    if (tooShort(pages.find(p => p.page_number === n), text)) continue;
    if (cut(pages.find(p => p.page_number === n), raw)) continue;
    out.set(n, text);
    entries.push(text);
  }
  if (entries.length === pages.length && entries.length > 0
      && pages.filter(p => out.has(p.page_number)).length < pages.length) {
    out.clear();
    pages.forEach((p, i) => { if (!tooShort(p, entries[i])) out.set(p.page_number, entries[i]); });
  }
  // A clause moved across an in-block page break (#5021): both pages of the boundary are left
  // undrafted, so they are not written from this block and go back to the queue.
  const { drifted } = dropDriftedPages(pages, out);
  if (drifted.length && onDrift) onDrift(drifted);
  // A leaf seam the block bridged (#5260): undrafted, back to the queue, same as a drift.
  const { breached } = dropLeafSeamBreaches(pages, out);
  if (breached.length && onDrift) onDrift(breached.map((b) => ({ prev: b.page, next: b.page, kind: 'leaf-seam', fragment: `${b.ocr} seam(s) in source, ${b.tr} in translation` })));
  return out;
}

// ── The seam repair (arm Et, #4973) ────────────────────────────────────────

/** The END of the previous page's translation, editorial blocks stripped, '...' in front. */
export function seamSeed(prevTranslation) {
  const body = String(prevTranslation || '').replace(/<(meta|summary|keywords|vocab|warning)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi, '').trim();
  return body.length > SEAM_SEED_CHARS ? `...${body.slice(-SEAM_SEED_CHARS)}` : body;
}

/**
 * Arm Et's prompt, byte for byte (seamRepairPrompt with --tail in the eval harness). Changing
 * a word here changes the thing that was judged — re-run the #4912 judge if you do.
 */
export function seamRepairPrompt({ book, prevTranslation, ocr, draft }) {
  return `You are revising one page of an English translation of a ${book.language || 'Latin'} book so that it continues seamlessly from the page before it. The page was translated without sight of the previous page.

Change ONLY what continuity requires: a sentence carried over the page break that was picked up wrongly, a name or technical term rendered differently from the previous page, a formatting convention (headers, notes, markup) that differs from the previous page. Change NOTHING else. Do not improve, shorten or expand the translation. Do not add anything that is not in the source text. Keep all markup tags exactly as they are. If nothing needs changing, return the page unchanged.

Return the full revised page and nothing else.

**Previous page translation (its end):**
${seamSeed(prevTranslation)}

**Source text of this page:**
${ocr}

**Translation of this page, to revise:**
${draft}`;
}

/** The repair response as the eval kept it: code fences off, tags closed. */
export function cleanRepairResponse(text) {
  if (!text) return '';
  return sanitizeTranslationTags(String(text).replace(/^```[a-z]*\n?|```\s*$/g, '').trim());
}

/**
 * The block boundaries to repair: (last page of block k-1, first page of block k) for every
 * k ≥ 1 where BOTH drafts came back. A boundary with a missing draft has nothing to repair
 * against (or nothing to repair) and is left to its draft — recorded, not dropped.
 */
export function seamPairs(blocks, drafts) {
  const pairs = [];
  const skipped = [];
  for (let k = 1; k < blocks.length; k++) {
    const prev = blocks[k - 1][blocks[k - 1].length - 1];
    const seam = blocks[k][0];
    if (drafts.has(prev.id) && drafts.has(seam.id)) pairs.push({ prevId: prev.id, seamId: seam.id });
    else skipped.push({ prevId: prev.id, seamId: seam.id, reason: drafts.has(seam.id) ? 'prev-draft-missing' : 'seam-draft-missing' });
  }
  return { pairs, skipped };
}

/** A repair whose translated prose is this much shorter than the draft's lost text (#5085). */
export const SEAM_REPAIR_MIN_LENGTH_RATIO = 0.85;

/**
 * What goes on the seam page: the repair when there is one and it passes the same health
 * gate the write door applies, otherwise the draft. A bad repair never costs the page its
 * translation.
 *
 * Two more gates, both measured against the DRAFT (#5085, rejudge of 2026-09-25): a blind
 * junction judge cannot see either defect and rewarded both.
 *  - repair-echo: the repair carries the source verbatim (echoedSource) where the draft did
 *    not. 2 of 63 judged seams; the draft was a translation on both.
 *  - repair-short: the repair's translated prose is under 85% of the draft's — it dropped the
 *    sentence carried across the break. Removing a duplicated fragment costs far less.
 */
export function chooseSeamText({ ocr, draft, repaired }) {
  if (!repaired) return { text: draft, source: 'draft', reason: 'repair-missing' };
  const health = assessTranslationHealth(ocr, repaired);
  if (!health.healthy) return { text: draft, source: 'draft', reason: `repair-${health.reason}` };
  if (echoedSource({ ocr, tr: repaired }).echo && !echoedSource({ ocr, tr: draft }).echo) return { text: draft, source: 'draft', reason: 'repair-echo' };
  const lenDraft = readingLength(translationProse(draft)), lenRepair = readingLength(translationProse(repaired));
  if (lenDraft > 0 && lenRepair < SEAM_REPAIR_MIN_LENGTH_RATIO * lenDraft) return { text: draft, source: 'draft', reason: 'repair-short' };
  return { text: repaired, source: SEAM_SOURCE_REPAIR, reason: repaired === draft ? 'repair-unchanged' : 'repair-changed' };
}

// ── Batch API response helpers ─────────────────────────────────────────────

/**
 * Text of one batch response (all parts joined), plus its finish reason — and its per-request
 * ERROR. A Batch job can reach JOB_STATE_SUCCEEDED with every request inside it failed
 * (`{ metadata, error: { code, message } }` in place of `response`): the first live run
 * (2026-09-24, #4681) got 3 jobs × "The operation was cancelled." that way, and a reader of
 * `response` alone saw empty text, parsed nothing, and called the run complete.
 */
export function responseTextOf(r) {
  const cand = r?.response?.candidates?.[0];
  const text = (cand?.content?.parts || []).map(p => p?.text || '').join('');
  const error = r?.error ? `${r.error.code ?? ''} ${r.error.message ?? JSON.stringify(r.error)}`.trim() : null;
  return { key: r?.metadata?.key ?? r?.key ?? null, text, finishReason: cand?.finishReason || null, error };
}

/** One line for a run's failure record: how many requests errored and the commonest message. */
export function summarizeResponseErrors(responses) {
  const errors = (responses || []).map(responseTextOf).filter(t => t.error);
  if (!errors.length) return null;
  const counts = new Map();
  for (const e of errors) counts.set(e.error, (counts.get(e.error) || 0) + 1);
  const [top, n] = [...counts].sort((a, b) => b[1] - a[1])[0];
  return { errored: errors.length, of: (responses || []).length, top: `${top} (×${n})` };
}

/** One Batch API request in the SDK's inline shape. thinkingBudget: 0 is mandatory (#4581) — never remove it. */
export function batchRequest({ key, prompt, maxOutputTokens }) {
  return {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    config: {
      safetySettings: SAFETY_SETTINGS,
      maxOutputTokens,
      thinkingConfig: { thinkingBudget: 0 },
    },
    metadata: { key },
  };
}

/**
 * The same request as one line of a Batch API input FILE (JSONL, REST shape): `config` becomes
 * `generationConfig` with `safetySettings` beside it, `metadata.key` stays where the result line
 * will echo it. File-based input is how the OCR orchestrator submits to the Lite model — its
 * comment records 300 inline Lite jobs stuck against 1,995 file-based successes — and on
 * 2026-09-24 this lane's inline Lite jobs were cancelled about every second job while the
 * file-based OCR lane had a normal day.
 */
export function batchRequestToJsonlLine(req) {
  const { safetySettings, ...generationConfig } = req.config || {};
  return {
    request: {
      contents: req.contents,
      ...(safetySettings ? { safetySettings } : {}),
      generationConfig,
    },
    metadata: req.metadata,
  };
}

// ── Cost estimate (printed before any submit; the operator approves a ceiling) ──

/**
 * Conservative batch-price estimate for a planned run: input ≈ prompt chars / 3.5 tokens,
 * output ≈ OCR chars / 2.5 tokens (translations run longer than their source once notes are
 * added), repair pass priced from its real shape (previous-page seed + seam source + seam
 * draft ≈ 3 pages of text in, one page out, per boundary).
 */
export function estimateRunUsd({ prompts, book, blocks, model }) {
  let inChars = 0, outChars = 0, repairIn = 0, repairOut = 0;
  blocks.forEach((pages, k) => {
    inChars += blockPrompt({ prompts, book, pages }).prompt.length;
    outChars += pages.reduce((n, p) => n + (p.ocr?.data || '').length, 0);
    if (k > 0) {
      const seamLen = (pages[0].ocr?.data || '').length;
      repairIn += 1500 + SEAM_SEED_CHARS + 2 * seamLen;
      repairOut += seamLen;
    }
  });
  const translate = costOf(model, inChars / 3.5, outChars / 2.5) * BATCH_MULTIPLIER;
  const repair = costOf(model, repairIn / 3.5, repairOut / 2.5) * BATCH_MULTIPLIER;
  return { translate_usd: +translate.toFixed(4), repair_usd: +repair.toFixed(4), total_usd: +(translate + repair).toFixed(4) };
}

// ── Page selection ─────────────────────────────────────────────────────────

/**
 * The pages the realtime worker would translate for this book, in order: the canonical
 * translatable filter, no translation yet, not health-blocked, and every page re-checked
 * with isTranslatablePage (blank-from-OCR, empty body, looping source #4850).
 *
 * Page-level targeting (opt-in, both default off so the gap-fill and the #5309 driver are
 * unchanged): `pageIds` narrows the queue to those pages; `excludeWithheld` skips pages carrying
 * `translation_withheld` — a repair lane (#5309, #4523) owns those, and a finish pass that
 * translated them would race it. The #5309 driver deliberately translates withheld pages, which
 * is why this is not the default.
 *
 * The pre-translation gate (#5915, scripts/lib/pre-translation-gate.mjs) runs last, on the pages
 * that would be queued; `gate.book` is set when the whole book is refused (under half transcribed).
 */
export async function selectPages(db, bookId, { limit = MAX_PAGES_PER_RUN, pageIds = null, excludeWithheld = false, recordGate = false, lane = 'batch' } = {}) {
  const docs = await db.collection('pages').find({
    book_id: bookId,
    ...(pageIds ? { id: { $in: [...pageIds] } } : {}),
    ...(excludeWithheld ? { translation_withheld: { $exists: false } } : {}),
    ...translatablePageFilter(),
    'translation.health_blocked': { $exists: false },
    $or: [
      { 'translation.data': { $exists: false } },
      { 'translation.data': null },
      { 'translation.data': '' },
    ],
  }, { projection: { id: 1, book_id: 1, page_number: 1, page_type: 1, ocr: 1, translation: 1 } })
    .sort({ page_number: 1 }).toArray();
  const pages = [];
  const excluded = {};
  // #1256: a facing-page edition's leaves are never translated (translate-core facingEditionLeaf); only the flag is
  // read, so an English book is still judged where it was (planRun), not here.
  const facing = docs.length ? await db.collection('books').findOne({ id: bookId }, { projection: { _id: 0, facing_translation: 1 } }) : null;
  for (const p of docs) {
    const v = isTranslatablePage(p);
    if (!v.ok) { excluded[v.reason] = (excluded[v.reason] || 0) + 1; continue; }
    // #5154: an English page is never sent to be "translated" into English
    const same = sameLanguageReason({ book: facing, page: p });
    if (same === FACING_EDITION_REASON) { excluded.facing_edition = (excluded.facing_edition || 0) + 1; continue; }
    if (same) { excluded.same_language = (excluded.same_language || 0) + 1; continue; }
    pages.push(p);
    if (pages.length >= limit) break;
  }
  // #5915: the pre-translation gate, on the pages about to be queued. A plan or a dry run judges
  // and counts (`excluded['pre-gate:<reason>']`) without writing; a real enrol passes recordGate,
  // which stamps the refused pages so no lane selects them again.
  // An explicit page list is an operator's pilot, not the book: the book rule is not applied to it.
  const gate = await applyPreTranslationGate(db, bookId, pages, { record: recordGate, lane, bookRule: !pageIds });
  for (const [reason, n] of Object.entries(gate.counts)) excluded[`pre-gate:${reason}`] = n;
  return { pages: gate.pages, excluded, gate };
}

// ── Run lifecycle ──────────────────────────────────────────────────────────
//
// deps = {
//   gemini:  { submit({ model, requests, displayName }) → { name, keyIndex },
//              fetch(name) → { state, responses } },
//   logUsage(params, db), completeBatchUsage(params, db),   // supabase-usage-logger
//   budgetAllows(db, label) → boolean,                     // spend-guard (see gateAllowsBook)
//   writePage?  (defaults to translate-core writePageTranslation),
//   syncPage?   (Supabase dual-write, optional),
//   log?        (defaults to console.log),
//   now?        () → Date
// }

/**
 * Does a scoped spend-guard verdict (`budgetAllowsDispatchScoped`) let THIS book run?
 * Same rule the realtime translate-worker applies to its candidates: the global dial open
 * covers every book; the global dial closed covers only the books inside an OPEN scope
 * envelope (#4540). A boolean gate (`budgetAllowsDispatch`) cannot see envelopes, which is
 * why the first shadow runs (2026-09-24) were refused on a day the realtime lane was
 * dispatching envelope work.
 */
export function gateAllowsBook(gate, bookId) {
  if (!gate?.allowed) return false;
  if (gate.envelopeIds == null) return true;
  return gate.envelopeIds.has(bookId);
}

/**
 * May the batch translation lanes (this one and the chained lane) SUBMIT anything right now?
 * Read fresh from processing_control before each submit (#5492): until then neither lane read
 * the pause at all, so the chained lane — the main translation lane — kept submitting through
 * every pause, and only the dial stopped it. Returns { stop, scopeIds }:
 *   stop      the reason nothing may be sent ('translate step paused' | 'pipeline paused'), or null
 *   scopeIds  under a global pause with a selective-unpause scope, the only books that may run
 * A step pause is absolute; a scope bypasses only the global pause, as for every other lane.
 */
export async function translateSubmitBrake(db) {
  const control = await db.collection('system_config').findOne({ _id: 'processing_control' });
  if (isPaused(control, 'translate')) return { stop: 'translate step paused', scopeIds: null };
  if (!shouldBypassPause(control)) return { stop: 'pipeline paused', scopeIds: null };
  if (control?.paused && hasScope(control)) return { stop: null, scopeIds: await resolveScopeBookIds(db, control) };
  return { stop: null, scopeIds: null };
}

/** The brake's verdict for one book: a reason it may not be sent, or null. */
export function brakeStopsBook(brake, bookId) {
  if (brake?.stop) return brake.stop;
  if (brake?.scopeIds && !brake.scopeIds.has(String(bookId))) return 'pipeline paused (book outside the selective-unpause scope)';
  return null;
}

const newRunId = () => `tbs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

function meterPlaceholder(deps, db, { run, jobName, pageCount, kind }) {
  return deps.logUsage({
    type: 'translation', mode: 'batch', model: run.model,
    book_id: run.book_id, page_count: pageCount,
    input_tokens: 0, output_tokens: 0, status: 'submitted',
    batch_job_id: jobName, endpoint: `${ENDPOINT}/${kind}`,
    prompt_version: kind === 'repair' ? REPAIR_PROMPT_VERSION : String(run.prompt_ref?.version ?? ''),
    triggered_by: 'manual',
  }, db);
}

function meterComplete(deps, db, { run, jobName, pageCount, kind, responses, status = 'success', error }) {
  // Per RESPONSE, thinking included (#3452, #4581): a discarded response was billed too.
  const { inputTokens, outputTokens } = sumBatchResponseUsage(responses);
  return deps.completeBatchUsage({
    type: 'translation', mode: 'batch', model: run.model,
    book_id: run.book_id, page_count: pageCount,
    input_tokens: inputTokens, output_tokens: outputTokens,
    status, ...(error ? { error_message: error } : {}),
    batch_job_id: jobName, endpoint: `${ENDPOINT}/${kind}`,
    prompt_version: kind === 'repair' ? REPAIR_PROMPT_VERSION : String(run.prompt_ref?.version ?? ''),
    triggered_by: 'manual',
    // A job that died with no responses billed nothing; do not invent a $0 row.
    ...(responses?.length ? {} : { insertIfMissing: false }),
  }, db);
}

/**
 * Plan a run for one book without touching Gemini: the blocks, the seams, the refusals.
 * Returns { ok, reason?, book, pages, blocks, excluded, model }.
 */
export async function planRun(db, bookId, { limit = MAX_PAGES_PER_RUN, pageIds = null, excludeWithheld = false, recordRefusal = false } = {}) {
  const book = await db.collection('books').findOne({ id: bookId });
  if (!book) return { ok: false, reason: 'book-not-found' };
  if (isHeld(book)) return { ok: false, reason: `book-held (${book.pipeline_auto.hold.reason})`, book };
  if (sameLanguageReason({ book })) return { ok: false, reason: 'english-book (not translated, #5154)', book };
  // Only Flash-Lite may run on the paid Batch API (#7075): any other engine waits for the CLI lane. Never a fallback.
  const notOnApi = translateModelRefusal(getTranslateModelForBook(book));
  if (notOnApi) return { ok: false, reason: `${TRANSLATE_NOT_ON_API} (${notOnApi.message})`, book };
  // #5700: a book in a stratum whose OCR was measured untrusted is not translated until re-read.
  // A bare plan is read-only; the submit path passes recordRefusal so its refusal is recorded.
  const trust = await ocrTrustGate(db, book, { lane: 'seam', record: recordRefusal });
  if (!trust.ok) return { ok: false, reason: trust.reason, book };
  // The realtime lane owns a book in translate_submitted; running both would pay twice.
  if (book.pipeline_auto?.status === 'translate_submitted') return { ok: false, reason: 'realtime-lane-owns-book (pipeline_auto.status=translate_submitted)', book };
  const open = await db.collection(RUNS_COLLECTION).findOne({ book_id: bookId, phase: { $nin: TERMINAL_PHASES } });
  if (open) return { ok: false, reason: `open-run ${open.id} (${open.phase})`, book };
  const { pages, excluded, gate } = await selectPages(db, bookId, { limit, pageIds, excludeWithheld, recordGate: recordRefusal, lane: 'seam' });
  if (gate?.book) return { ok: false, reason: preGateBookReason(gate.book), book, excluded };
  if (pages.length === 0) return { ok: false, reason: 'nothing-to-translate', book, excluded };
  const blocks = planBlocks(pages);
  return { ok: true, book, pages, blocks, excluded, model: getTranslateModelForBook(book) };
}

/**
 * Submit the translate job for one book and record the run. Refuses (returns { ok:false }),
 * sending nothing to Gemini, on any planRun refusal, when the estimate exceeds the operator's
 * `approvedUsd`, or when the spend dial is closed.
 */
export async function startRun(db, bookId, deps, { prompts, approvedUsd, shadow = false, limit } = {}) {
  const log = deps.log || console.log;
  const plan = await planRun(db, bookId, { limit, recordRefusal: true });
  if (!plan.ok) return plan;
  const { book, blocks, model } = plan;
  const estimate = estimateRunUsd({ prompts, book, blocks, model });
  if (!(Number(approvedUsd) >= estimate.total_usd)) {
    return { ok: false, reason: `estimate $${estimate.total_usd} exceeds approved $${approvedUsd ?? 0}`, book, estimate };
  }
  const paused = brakeStopsBook(await translateSubmitBrake(db), bookId);
  if (paused) return { ok: false, reason: paused, book, estimate };
  if (!(await deps.budgetAllows(db, `translate-batch-seam ${bookId}`))) return { ok: false, reason: 'spend-dial-closed', book, estimate };

  let promptRef = null;
  // Per block: the exact prompt text sent (hashed) and the output cap sent — the two things
  // that differ between blocks and that every page of the block must be able to cite (#4613).
  const blockSent = [];
  const requests = blocks.map((pages, k) => {
    const built = blockPrompt({ prompts, book, pages });
    promptRef = built.promptRef;
    const maxOutputTokens = maxOutputTokensFor(pages);
    blockSent.push({ prompt_sent_hash: contentHash(built.prompt), prompt_sent_chars: built.prompt.length, max_output_tokens: maxOutputTokens });
    return batchRequest({ key: `b${k}`, prompt: built.prompt, maxOutputTokens });
  });
  const runId = newRunId();
  const job = await deps.gemini.submit({ model, requests, displayName: `tbs-translate-${bookId}-${runId}` });
  const now = deps.now ? deps.now() : new Date();
  const run = {
    id: runId,
    book_id: bookId,
    model,
    shadow: !!shadow,
    phase: PHASE.TRANSLATE_SUBMITTED,
    prompt_ref: promptRef,
    blocks: blocks.map((pages, k) => ({
      key: `b${k}`,
      ...blockSent[k],
      pages: pages.map(p => ({ id: p.id, page_number: p.page_number, ocr_hash: contentHash(p.ocr.data) })),
    })),
    // Submit-time half of every page's provenance (#4613); writeRun completes it per page.
    code_version: await codeVersion(),
    host: host(),
    page_count: plan.pages.length,
    excluded: plan.excluded,
    estimate,
    approved_usd: Number(approvedUsd),
    translate_job: { name: job.name, key_index: job.keyIndex, submitted_at: now },
    created_at: now,
    updated_at: now,
  };
  await db.collection(RUNS_COLLECTION).insertOne(run);
  await meterPlaceholder(deps, db, { run, jobName: job.name, pageCount: plan.pages.length, kind: 'translate' });
  log(`[translate-batch-seam] ${bookId}: run ${runId} — ${plan.pages.length} pages in ${blocks.length} blocks → ${job.name}${shadow ? ' (SHADOW: pages will not be written)' : ''}`);
  return { ok: true, run };
}

async function setPhase(db, run, phase, set = {}, deps) {
  const now = deps.now ? deps.now() : new Date();
  await db.collection(RUNS_COLLECTION).updateOne({ id: run.id }, { $set: { phase, ...set, updated_at: now } });
  Object.assign(run, { phase, ...set, updated_at: now });
}

/** Load page docs for the run's pages, keyed by id, with the fields the prompts and guards need. */
async function loadPages(db, run) {
  const ids = run.blocks.flatMap(b => b.pages.map(p => p.id));
  const docs = await db.collection('pages').find({ id: { $in: ids } },
    { projection: { id: 1, book_id: 1, page_number: 1, page_type: 1, ocr: 1, translation: 1 } }).toArray();
  return new Map(docs.map(d => [d.id, d]));
}

/**
 * Move a run one step forward if its current Batch job has finished. Idempotent: calling it
 * on a run whose job is still running does nothing and says so.
 * Returns { phase, advanced, note }.
 */
export async function advanceRun(db, run, deps) {
  const log = deps.log || console.log;

  if (run.phase === PHASE.TRANSLATE_SUBMITTED) {
    // Collecting the finished translate job is free and is NOT stopped by a pause: the job is
    // already paid for, and a pause that outlasts Gemini's result retention would lose it
    // (#5496 review). Only the repair SUBMIT below is paid, so only it asks the brake.
    const { state, responses } = await deps.gemini.fetch(run.translate_job.name);
    if (DEAD_STATES.has(state)) {
      await meterComplete(deps, db, { run, jobName: run.translate_job.name, pageCount: run.page_count, kind: 'translate', responses, status: 'failed', error: state });
      await setPhase(db, run, PHASE.FAILED, { failure: `translate job ${state}` }, deps);
      return { phase: run.phase, advanced: true, note: state };
    }
    if (!DONE_STATES.has(state)) return { phase: run.phase, advanced: false, note: state };

    const pageDocs = await loadPages(db, run);
    const byKey = new Map((responses || []).map(r => { const t = responseTextOf(r); return [t.key, t]; }));
    const drafts = new Map();
    const blockNotes = [];
    for (const b of run.blocks) {
      const pages = b.pages.map(p => pageDocs.get(p.id)).filter(Boolean);
      const r = byKey.get(b.key);
      let drifted = null;
      const truncated = [];
      const parsed = r?.error ? new Map() : parseBlockResponse(r?.text, pages, { onDrift: (d) => { drifted = d; }, onTruncated: (t) => truncated.push(`${t.page_number}:${t.reasons[0]}`) });
      for (const p of pages) if (parsed.has(p.page_number)) drafts.set(p.id, parsed.get(p.page_number));
      if (!r) blockNotes.push({ key: b.key, note: 'no-response' });
      else if (r.error) blockNotes.push({ key: b.key, note: 'request-error', error: r.error });
      else if (parsed.size < pages.length) blockNotes.push({ key: b.key, note: `parsed ${parsed.size}/${pages.length}`, finish_reason: r.finishReason, ...(drifted ? { drifted } : {}), ...(truncated.length ? { truncated } : {}) });
    }
    // A SUCCEEDED job is a statement about the job, not about its requests. Every request can
    // come back as an error (2026-09-24: 3 jobs × "The operation was cancelled."), and a run
    // that then marks itself ready/complete with zero drafts reports success for a lane that
    // produced nothing. No draft at all is a FAILED run with the reason on it; some drafts
    // missing is a partial run, recorded per block and on the meter row.
    const responseErrors = summarizeResponseErrors(responses);
    const errorNote = responseErrors ? `${responseErrors.errored}/${responseErrors.of} requests errored — ${responseErrors.top}` : null;
    if (drafts.size === 0) {
      const failure = `translate job returned no drafts: ${errorNote || `${(responses || []).length} responses, none parsed`}`;
      await meterComplete(deps, db, { run, jobName: run.translate_job.name, pageCount: run.page_count, kind: 'translate', responses, status: 'failed', error: failure });
      await setPhase(db, run, PHASE.FAILED, { failure, block_notes: blockNotes, response_errors: responseErrors }, deps);
      log(`[translate-batch-seam] ${run.book_id}: FAILED — ${failure}`);
      return { phase: run.phase, advanced: true, note: failure };
    }
    await meterComplete(deps, db, {
      run, jobName: run.translate_job.name, pageCount: run.page_count, kind: 'translate', responses,
      ...(errorNote ? { status: 'partial', error: errorNote } : {}),
    });
    // A page deleted since submit has no source to show the repair; its boundary keeps its draft.
    const present = new Map([...drafts].filter(([id]) => pageDocs.has(id)));
    const { pairs, skipped } = seamPairs(run.blocks.map(b => b.pages), present);
    const draftRows = [...drafts].map(([id, text]) => ({ id, text }));
    log(`[translate-batch-seam] ${run.book_id}: translate job done — ${drafts.size}/${run.page_count} drafts, ${pairs.length} seams to repair`);

    if (pairs.length === 0) {
      await setPhase(db, run, PHASE.READY_TO_WRITE, { drafts: draftRows, block_notes: blockNotes, seams: [], seams_skipped: skipped, repairs: [] }, deps);
      return { phase: run.phase, advanced: true, note: 'no seams' };
    }
    // The translate job is metered above, so the run must leave translate_submitted now, or the
    // next --advance would meter it again. Under a pause it goes straight to ready_to_write with
    // the drafts — as a dead repair job does: the seams lose their repair, the book keeps its
    // translation, and nothing new is sent.
    const paused = brakeStopsBook(await translateSubmitBrake(db), run.book_id);
    if (paused) {
      await setPhase(db, run, PHASE.READY_TO_WRITE, {
        drafts: draftRows, block_notes: blockNotes, seams: pairs, seams_skipped: skipped,
        repairs: [], repair_failure: `repair not submitted: ${paused}`,
      }, deps);
      log(`[translate-batch-seam] ${run.book_id}: ${paused} — repair not submitted, writing drafts`);
      return { phase: run.phase, advanced: true, note: `${paused} — repair not submitted, writing drafts` };
    }
    const book = await db.collection('books').findOne({ id: run.book_id });
    const requests = pairs.map(({ prevId, seamId }) => {
      const seam = pageDocs.get(seamId);
      const prompt = seamRepairPrompt({ book, prevTranslation: drafts.get(prevId), ocr: seam.ocr.data, draft: drafts.get(seamId) });
      return batchRequest({ key: seamId, prompt, maxOutputTokens: maxOutputTokensFor([seam]) });
    });
    const job = await deps.gemini.submit({ model: run.model, requests, displayName: `tbs-repair-${run.book_id}-${run.id}` });
    await setPhase(db, run, PHASE.REPAIR_SUBMITTED, {
      drafts: draftRows, block_notes: blockNotes, seams: pairs, seams_skipped: skipped,
      repair_job: { name: job.name, key_index: job.keyIndex, submitted_at: deps.now ? deps.now() : new Date() },
    }, deps);
    await meterPlaceholder(deps, db, { run, jobName: job.name, pageCount: pairs.length, kind: 'repair' });
    return { phase: run.phase, advanced: true, note: `repair job ${job.name}` };
  }

  if (run.phase === PHASE.REPAIR_SUBMITTED) {
    const { state, responses } = await deps.gemini.fetch(run.repair_job.name);
    if (DEAD_STATES.has(state)) {
      // The drafts are still good; a dead repair job costs the seams their repair, not the book its translation.
      await meterComplete(deps, db, { run, jobName: run.repair_job.name, pageCount: run.seams.length, kind: 'repair', responses, status: 'failed', error: state });
      await setPhase(db, run, PHASE.READY_TO_WRITE, { repairs: [], repair_failure: state }, deps);
      return { phase: run.phase, advanced: true, note: `repair job ${state} — writing drafts` };
    }
    if (!DONE_STATES.has(state)) return { phase: run.phase, advanced: false, note: state };
    const parsed = (responses || []).map(responseTextOf).filter(t => t.key && run.seams.some(s => s.seamId === t.key));
    const repairs = parsed.filter(t => !t.error)
      .map(t => ({ id: t.key, text: cleanRepairResponse(t.text), finish_reason: t.finishReason }));
    // An errored repair request costs that seam its repair (chooseSeamText falls back to the
    // draft); it is recorded here so a run of all-errored repairs does not read as "0 repairs
    // chosen" for no visible reason.
    const repairErrors = summarizeResponseErrors(responses);
    const errorNote = repairErrors ? `${repairErrors.errored}/${repairErrors.of} repair requests errored — ${repairErrors.top}` : null;
    await meterComplete(deps, db, {
      run, jobName: run.repair_job.name, pageCount: run.seams.length, kind: 'repair', responses,
      ...(errorNote ? { status: repairs.length ? 'partial' : 'failed', error: errorNote } : {}),
    });
    await setPhase(db, run, PHASE.READY_TO_WRITE, { repairs, ...(errorNote ? { repair_failure: errorNote, repair_errors: repairErrors } : {}) }, deps);
    return { phase: run.phase, advanced: true, note: `${repairs.length}/${run.seams.length} repairs back${errorNote ? ` (${errorNote})` : ''}` };
  }

  if (run.phase === PHASE.READY_TO_WRITE) {
    const result = await writeRun(db, run, deps);
    return { phase: run.phase, advanced: true, note: JSON.stringify(result.counts) };
  }

  return { phase: run.phase, advanced: false, note: 'terminal' };
}

/**
 * Write every page of a finished run through translate-core's door. Per page, in order:
 *   - the OCR it was translated from must still be the OCR on the page (a Batch job can take
 *     a day; a re-OCR in between makes the translation a translation of something else),
 *   - the page must still have no translation (the realtime lane or a human may have
 *     written one meanwhile — never overwrite that with a batch result),
 *   - the page must still pass isTranslatablePage (loop guard #4850, empty body #4960, …),
 *   - then writePageTranslation with refuseUnhealthy (health gate #3756, refused text kept
 *     as evidence #3826), which also enforces the human-edit guard, snapshots a revision
 *     first, and clears the stale-translation marker.
 * A shadow run stops before any of this and keeps its texts on the run document only.
 */
export async function writeRun(db, run, deps) {
  const log = deps.log || console.log;
  const writePage = deps.writePage || writePageTranslation;
  const drafts = new Map((run.drafts || []).map(d => [d.id, d.text]));
  const repairs = new Map((run.repairs || []).map(r => [r.id, r.text]));
  const seamIds = new Set((run.seams || []).map(s => s.seamId));
  const counts = { written: 0, repaired: 0, repair_rejected: 0, no_draft: 0, ocr_changed: 0, already_translated: 0, not_translatable: 0, unhealthy: 0, protected: 0 };
  const seamOutcomes = [];

  const pageDocs = await loadPages(db, run);
  if (run.shadow) {
    for (const id of seamIds) {
      const choice = chooseSeamText({ ocr: pageDocs.get(id)?.ocr?.data, draft: drafts.get(id), repaired: repairs.get(id) });
      seamOutcomes.push({ id, source: choice.source, reason: choice.reason });
    }
    await setPhase(db, run, PHASE.SHADOW_COMPLETE, { seam_outcomes: seamOutcomes }, deps);
    log(`[translate-batch-seam] ${run.book_id}: SHADOW run complete — ${drafts.size} drafts, ${repairs.size} repairs kept on run ${run.id}; nothing written to pages`);
    return { counts, seamOutcomes };
  }

  const book = await db.collection('books').findOne({ id: run.book_id });
  const promptRef = run.prompt_ref;
  for (const b of run.blocks) {
    for (const ref of b.pages) {
      const page = pageDocs.get(ref.id);
      const draft = drafts.get(ref.id);
      if (!page || !draft) { counts.no_draft++; continue; }
      if (contentHash(page.ocr?.data || '') !== ref.ocr_hash) { counts.ocr_changed++; continue; }
      if (page.translation?.data) { counts.already_translated++; continue; }
      if (!isTranslatablePage(page).ok) { counts.not_translatable++; continue; }
      if (sameLanguageReason({ book, page })) { counts.same_language = (counts.same_language || 0) + 1; continue; }

      let text = draft;
      if (seamIds.has(ref.id)) {
        const choice = chooseSeamText({ ocr: page.ocr.data, draft, repaired: repairs.get(ref.id) });
        text = choice.text;
        seamOutcomes.push({ id: ref.id, source: choice.source, reason: choice.reason });
        if (choice.source === SEAM_SOURCE_REPAIR) counts.repaired++;
        else if (repairs.get(ref.id)) counts.repair_rejected++;
      }
      const res = await writePage(db, {
        page, book, text, promptRef, model: run.model,
        jobId: run.id, note: REVISION_NOTE, refuseUnhealthy: true,
        // What produced this text (#4613): the block's prompt (by hash) and cap as sent, the
        // Batch job, and whether the seam repair's text won over the draft.
        // A run submitted before these were kept says so (markers), rather than guessing.
        call: {
          call_site: 'scripts/lib/translate-batch-seam.mjs', api: 'batch', model: run.model,
          prompt_sent_hash: b.prompt_sent_hash || NOT_RECORDED, prompt_sent_chars: b.prompt_sent_chars,
          generationConfig: b.max_output_tokens ? { maxOutputTokens: b.max_output_tokens, thinkingConfig: { thinkingBudget: 0 } } : notRecorded(`run ${run.id} was submitted before #4613 recorded generation settings`),
          run: { batch_job_id: run.translate_job?.name, job_id: run.id, code_version: run.code_version || NOT_RECORDED, host: run.host || NOT_RECORDED },
          context: { block: { key: b.key, pages: b.pages.length }, seam: seamIds.has(ref.id) ? (seamOutcomes.find((s) => s.id === ref.id)?.source ?? null) : null, previous_translation: true, page_break: pageBreakVariant(LEAF_BREAK_ONLY) },
        },
      });
      if (res.written) {
        counts.written++;
        if (deps.syncPage) deps.syncPage(page.id, { translation: { data: res.text, language: 'English', model: run.model, source: 'ai', prompt_version: String(promptRef?.version ?? ''), prompt_id: promptRef?.id, prompt_hash: promptRef?.content_hash, prompt_name: promptRef?.name, updated_at: new Date() } });
      } else if (res.truncated) {
        counts.truncated = (counts.truncated || 0) + 1; // #5055: recorded by the door; the page stays in the queue
      } else if (res.unhealthy) {
        counts.unhealthy++;
        // Same stamp the realtime worker puts on a refused page, so the page leaves the queue.
        await db.collection('pages').updateOne({ id: page.id }, { $set: { 'translation.health_blocked': res.reason, 'translation.health_blocked_at': new Date(), updated_at: new Date() } });
      } else if (res.protected) counts.protected++;
    }
  }
  if (counts.written > 0) await syncBookTranslationCounters(db, run.book_id);
  await setPhase(db, run, PHASE.WRITTEN, { write_counts: counts, seam_outcomes: seamOutcomes }, deps);
  log(`[translate-batch-seam] ${run.book_id}: wrote ${counts.written} pages (${counts.repaired} seams repaired) — ${JSON.stringify(counts)}`);
  return { counts, seamOutcomes };
}
