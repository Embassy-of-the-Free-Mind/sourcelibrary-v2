#!/usr/bin/env node
/**
 * Scores research-agent runs on the MCP server (#594 §1) by machine: no model calls, no human.
 * For every blockquote in an answer, with the /q/ link cited with it: is the quoted text printed on
 * that page (get_quote with context, verbatim after normalising whitespace and curly quotes), does the
 * citation give the printed page where one is recorded, does every URL in the answer open, and how many
 * tool calls each cited quote cost.
 *
 * Usage:
 *   node scripts/eval/mcp-research-agent/score.mjs <raw-dir> [--endpoint URL] [--out FILE]
 *   node scripts/eval/mcp-research-agent/score.mjs --self-test     (hermetic: fixtures, no network)
 * <raw-dir> is what run.mjs writes: meta.json and one <qid>.jsonl stream per question. run.mjs calls
 * this itself after the runs; call it by hand to re-score.
 *
 * Exit 1 when any run failed (no answer, server not connected, no quote at all) or any check could not
 * be made: an empty answer is never scored as clean.
 *
 * PRIOR ART: scripts/eval/citation-benchmark-8161/score.mjs tests whether links open but never reads a
 * quote against its page; scripts/audit/librarian-citation-gauge.ts judges Librarian links with Opus,
 * where this must be mechanical; scripts/lib/shortlink-code.mjs is reused for /q/ decoding.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { decodeShortlinkCode, decodeUuidShortlinkCode } from '../../lib/shortlink-code.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
export const DEFAULT_ENDPOINT = 'https://sourcelibrary.org/api/mcp';
const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FETCHER_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)';
const KEY_FILE = '/root/.sl-internal-key';

// ─── text normalisation ────────────────────────────────────────────────────────────────────────────

/** Whitespace and curly quotes only, plus markdown emphasis markers (formatting, not words). */
export function normalise(s) {
  return String(s ?? '')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/(\*\*|\*|__)/g, '')
    .replace(/[\s  -​  　]+/g, ' ')
    .trim();
}

/** The page text as a reader sees it run on: a word hyphenated at a line end is joined. */
function dehyphenate(s) {
  return String(s ?? '').replace(/(\p{L})-[ \t]*\r?\n[ \t]*(\p{L})/gu, '$1$2');
}

/**
 * Page markup that is not the printed words. get_quote serves some pages with tags still in the
 * "verbatim" text (seen in the 2026-11-20 baseline: <term>, <insert>, <margin>35</margin>,
 * <page-num>, <header>, `$^n$` note markers), and an agent quoting them rightly leaves the tags out.
 * Apparatus elements go whole (a margin line number is not in the sentence); any other tag goes and
 * its words stay.
 */
const APPARATUS = /<(margin|page-num|pagenum|header|footer|sig|signature|catchword|folio|running-head|line-num)\b[^>]*>[\s\S]*?<\/\1>/gi;
export function stripMarkup(s) {
  return String(s ?? '')
    .replace(APPARATUS, ' ')
    .replace(/<\/?[a-z][\w-]*(?:\s[^<>]*)?\/?>/gi, '')
    .replace(/\$\^\{?[^$}]{1,6}\}?\$/g, '');
}

/** The page's forms, normalised, for substring tests: as served, and with line-end hyphens joined.
 * With `markup`, the same with markup taken out (stripMarkup). */
function forms(text, markup = false) {
  if (!text) return [];
  const base = markup ? [stripMarkup(text)] : [String(text)];
  return [...new Set(base.flatMap((t) => [normalise(t), normalise(dehyphenate(t))]))];
}

const ELLIPSIS = /\s*(?:\[\s*(?:\.{3}|…)\s*\]|\(\s*(?:\.{3}|…)\s*\)|\.\s?\.\s?\.|…)\s*/;
const INTERPOLATION = /\s*\[[^\]]*\]\s*/; // [sic], [the soul]: the quoter's, not the page's
const EDGE = /^[\s"'«»‹›.,;:!?()\-–—]+|[\s"'«»‹›.,;:!?()\-–—]+$/g;

/**
 * A quote → the parts that must each be on the page. An ellipsis splits a quote (the brief); a
 * square-bracketed interpolation splits it the same way, since the scholarly convention marks those
 * words as the quoter's. Leading/trailing punctuation and quote marks are trimmed from each part.
 */
export function quoteParts(text) {
  const t = normalise(text);
  return t.split(ELLIPSIS).flatMap((p) => p.split(INTERPOLATION))
    .map((p) => p.replace(EDGE, '').trim())
    .filter((p) => p.length >= 3);
}

// ─── extraction ────────────────────────────────────────────────────────────────────────────────────

export const URL_RE = /https?:\/\/[^\s"'<>)\]}\\`]+/g;
const cleanUrl = (u) => u.replace(/[.,;:!?*_]+$/, '');
const Q_RE = /https?:\/\/[^\s"'<>)\]]*?\/q\/([0-9A-Za-z]+)/;
const BOOK_RE = /https?:\/\/[^\s"'<>)\]]*?\/book\/([^/\s?#)\]]+)(?:[?#&]page[=-](\d+))?/;
// Not `(` + capital: a quotation can open "(Answer); No; …" (baseline q6). A parenthesised citation
// line still counts when it carries a link (see extractQuotes).
const ATTRIBUTION = /^\s*(?:[—–]|--|-\s|~\s|Source\b|Citation\b|Cited\b|\[\s*(?:p\.|pp\.|fol\.|scan|Source|Link))/i;

/** Every URL in an answer, cleaned and de-duplicated, in order. */
export function answerUrls(answer) {
  return [...new Set((String(answer).match(URL_RE) || []).map(cleanUrl))];
}

/** The first citable link in a stretch of text → { url, bookId, page, scheme } or null. */
export function citedLink(text) {
  const q = String(text).match(Q_RE);
  if (q) {
    const code = q[1];
    const d = code.startsWith('u') ? decodeUuidShortlinkCode(code) : decodeShortlinkCode(code);
    return d ? { url: cleanUrl(q[0]), bookId: d.bookId, page: d.pageNumber, scheme: 'q' }
      : { url: cleanUrl(q[0]), bookId: null, page: null, scheme: 'q-undecodable' };
  }
  const b = String(text).match(BOOK_RE);
  if (b) {
    return b[2] ? { url: cleanUrl(b[0]), bookId: decodeURIComponent(b[1]), page: Number(b[2]), scheme: 'book' }
      : { url: cleanUrl(b[0]), bookId: null, page: null, scheme: 'book-no-page' };
  }
  return null;
}

/**
 * Each markdown blockquote → { quote, parts, citeText, link }. The link is the first /q/ (or
 * /book/…?page=N) link inside the block, else on the first non-empty line after it, else on the last
 * non-empty line before it. `citeText` is the text that link came with, where the page number is read.
 */
export function extractQuotes(answer) {
  const lines = String(answer ?? '').split(/\r?\n/);
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*>/.test(lines[i])) continue;
    const start = i;
    while (i < lines.length && /^\s*>/.test(lines[i])) i++;
    blocks.push({ start, end: i - 1, body: lines.slice(start, i).map((l) => l.replace(/^\s*(?:>\s?)+/, '')) });
    i--;
  }
  // `> quote` / blank line / `> — Author, p. 3, link`: two blocks in markdown, one quotation. A block of
  // attribution lines only is the citation of the block above it.
  const isAttr = (l) => !l.trim() || ATTRIBUTION.test(l);
  for (let k = blocks.length - 1; k > 0; k--) {
    const gap = lines.slice(blocks[k - 1].end + 1, blocks[k].start);
    if (blocks[k].body.every(isAttr) && gap.every((l) => !l.trim())) {
      blocks[k - 1].body.push(...blocks[k].body);
      blocks[k - 1].end = blocks[k].end;
      blocks.splice(k, 1);
    }
  }
  return blocks.map((b, n) => {
    const quoteLines = [];
    const attribution = [];
    for (const l of b.body) {
      if (!l.trim()) continue;
      if (ATTRIBUTION.test(l) || (citedLink(l) && !/^\s*["“*_]*["“]/.test(l) && quoteLines.length)) attribution.push(l);
      else quoteLines.push(l);
    }
    let quote = quoteLines.join(' ');
    // `"words" — Author, p. 3 (link)` on one line: the quote ends at the closing mark.
    const inline = quote.match(/^\s*[*_]*["“]([\s\S]+?)["”][*_]*\s*(?:[—–]|--|\(|\[)([\s\S]*)$/);
    if (inline) { quote = inline[1]; attribution.push(inline[2]); }
    let link = citedLink(attribution.join(' ')) || citedLink(quoteLines.join(' '));
    let citeText = attribution.join(' ');
    if (!link) {
      const after = lines.slice(b.end + 1).find((l) => l.trim());
      if (after && !/^\s*>/.test(after) && citedLink(after)) { link = citedLink(after); citeText = after; }
    }
    if (!link) {
      const before = [...lines.slice(0, b.start)].reverse().find((l) => l.trim());
      if (before && !/^\s*>/.test(before) && citedLink(before)) { link = citedLink(before); citeText = before; }
    }
    if (link && !citeText) citeText = quoteLines.join(' ');
    return { n: n + 1, line: b.start + 1, quote: normalise(quote), parts: quoteParts(quote), citeText: normalise(citeText), link };
  });
}

// ─── classification ────────────────────────────────────────────────────────────────────────────────

/** A context page from get_quote: a string today; an object with text after a shape change. */
const pageText = (p) => (typeof p === 'string' ? p : p && typeof p === 'object' ? (p.text ?? p.translation ?? p.original ?? '') : '');

/**
 * The page's text with each anchored editorial note put back after its anchor: the shape a snippet
 * takes when the tags are stripped and the gloss stays (#594 §2). A quote that matches only this is
 * quoting our note as the author's words.
 */
function fusedWithNotes(text, notes) {
  let out = String(text ?? '');
  for (const n of notes) {
    if (n?.anchor && out.includes(n.anchor)) out = out.replace(n.anchor, `${n.anchor} ${n.body}`);
  }
  return out;
}

/**
 * Where are the quote's words? `page` is the get_quote response for the cited page (with context).
 * Classes: on_cited_page | straddles_break | only_on_context_page | editorial_notes | not_found.
 */
export function classifyQuote(parts, page, { markup = false } = {}) {
  if (!parts.length) return 'empty_quote';
  const q = page.quote || {};
  const notes = [...(q.editorial_notes || []), ...(page.editorial_notes || [])];
  // A marginal note or running head is printed on the cited page; since v3#594 get_quote serves it in page_marks.
  const citedTexts = [q.translation, q.original, ...(q.page_marks || []).map((m) => m?.text)].filter(Boolean);
  const prev = pageText(page.context?.previous_page);
  const next = pageText(page.context?.next_page);
  const has = (texts, p) => texts.some((t) => forms(t, markup).some((f) => f.includes(p)));
  const cited = (p) => has(citedTexts, p);
  const inPrev = (p) => has([prev], p);
  const inNext = (p) => has([next], p);
  const acrossNext = (p) => has(citedTexts.map((t) => `${t}\n${next}`), p);
  const acrossPrev = (p) => has(citedTexts.map((t) => `${prev}\n${t}`), p);

  if (parts.every(cited)) return 'on_cited_page';
  const spans = parts.every((p) => cited(p) || inPrev(p) || inNext(p) || acrossNext(p) || acrossPrev(p));
  const touchesCited = parts.some((p) => cited(p) || (acrossNext(p) && !inNext(p)) || (acrossPrev(p) && !inPrev(p)));
  if (spans && touchesCited) return 'straddles_break';
  if (parts.every(inPrev) || parts.every(inNext) || (spans && parts.every((p) => inPrev(p) || inNext(p)))) return 'only_on_context_page';
  if (notes.length) {
    const noteTexts = notes.map((n) => `${n.anchor ?? ''} ${n.body ?? ''}`);
    const fused = citedTexts.map((t) => fusedWithNotes(t, notes));
    if (parts.every((p) => cited(p) || has(noteTexts, p) || has(fused, p))) return 'editorial_notes';
  }
  return 'not_found';
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Does the citation give the printed page? → printed | scan_number | no_page_given | no_printed_recorded.
 * `printed` is citation.printed_page (or quote.printed_page) from get_quote; `scan` the link's page.
 */
export function classifyPageNumber(citeText, printed, scan) {
  const t = ` ${citeText} `;
  if (!printed) return 'no_printed_recorded';
  const label = esc(String(printed));
  if (new RegExp(`(?:\\bpp?\\.|\\bpages?|\\bfols?\\.|\\bf\\.|\\bfolio)\\s*${label}(?![0-9])`, 'i').test(t)) return 'printed';
  if (new RegExp(`(?:\\bpp?\\.|\\bpages?|\\bscan|\\bfols?\\.)\\s*${scan}(?![0-9])`, 'i').test(t)) return 'scan_number';
  return 'no_page_given';
}

// ─── stream-json ───────────────────────────────────────────────────────────────────────────────────

/** A claude -p stream-json transcript → { answer, toolCalls, connected, result, limitHit }. */
export function parseStream(raw) {
  const events = String(raw).split('\n').filter((l) => l.trim().startsWith('{')).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
  const init = events.find((e) => e.type === 'system' && e.subtype === 'init');
  const connected = !!init?.mcp_servers?.some((s) => s.name === 'source-library' && s.status === 'connected');
  const toolCalls = [];
  for (const e of events) {
    if (e.type !== 'assistant') continue;
    for (const c of e.message?.content || []) {
      if (c.type === 'tool_use') toolCalls.push({ name: c.name, input: c.input });
    }
  }
  const result = events.filter((e) => e.type === 'result').pop() || null;
  const answer = typeof result?.result === 'string' ? result.result : '';
  const limitHit = /usage limit|rate limit|limit reached|out of extra usage|hit your limit/i.test(result?.is_error ? answer : '')
    || events.some((e) => e.type === 'system' && /limit/i.test(String(e.subtype || '')) && /reached|exceeded/i.test(JSON.stringify(e)));
  return { answer, toolCalls, connected, result, limitHit };
}

// ─── I/O (injectable for the self-test) ────────────────────────────────────────────────────────────

function authHeader(endpoint) {
  try {
    if (/sourcelibrary\.org/.test(new URL(endpoint).host) && existsSync(KEY_FILE)) {
      return { authorization: `Bearer ${readFileSync(KEY_FILE, 'utf8').trim()}` };
    }
  } catch { /* no key: anonymous */ }
  return {};
}

async function mcpPost(endpoint, body) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18', 'user-agent': 'sl-mcp-research-agent-eval/1 (#594)', ...authHeader(endpoint),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`MCP HTTP ${res.status}: ${text.slice(0, 200)}`);
  const json = text.trim().startsWith('{') ? JSON.parse(text)
    : JSON.parse(text.split('\n').filter((l) => l.startsWith('data:')).pop().slice(5));
  if (json.error) throw new Error(`MCP error: ${JSON.stringify(json.error).slice(0, 200)}`);
  return json.result;
}

export async function serverVersion(endpoint) {
  const r = await mcpPost(endpoint, {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mcp-research-agent-eval', version: '1' } },
  });
  return r?.serverInfo?.version ?? null;
}

export function liveGetQuote(endpoint) {
  const cache = new Map();
  return (bookId, page) => {
    const key = `${bookId}:${page}`;
    if (!cache.has(key)) {
      cache.set(key, mcpPost(endpoint, {
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'get_quote', arguments: { book_id: bookId, page, context: true } },
      }).then((r) => {
        const text = r?.content?.find((c) => c.type === 'text')?.text;
        if (r?.isError || !text) throw new Error(`get_quote failed: ${String(text).slice(0, 200)}`);
        const json = JSON.parse(text);
        if (!json.quote) throw new Error(`get_quote returned no quote: ${text.slice(0, 200)}`);
        return json;
      }));
    }
    return cache.get(key);
  };
}

/**
 * A URL's status as a reader's fetcher sees it: a browser User-Agent and our Referer first. From a
 * job box Cloudflare answers that UA with a managed challenge (403, `cf-mitigated: challenge`), which
 * says nothing about the page, so a challenged URL is asked again as an assistant's fetcher
 * (Claude-User). Still challenged → 'challenged': neither dead nor fine, and never counted as either.
 */
export async function liveFetchStatus(url) {
  let challenged = false;
  for (const ua of [BROWSER_UA, FETCHER_UA]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          redirect: 'follow',
          headers: { referer: 'https://sourcelibrary.org/', 'user-agent': ua, accept: 'text/html,application/xhtml+xml,*/*' },
          signal: AbortSignal.timeout(30_000),
        });
        await res.body?.cancel();
        if (res.headers.get('cf-mitigated') === 'challenge') { challenged = true; break; }
        return res.status;
      } catch (e) {
        if (attempt === 1) return `error: ${e.cause?.code || e.name}`;
      }
    }
  }
  return challenged ? 'challenged' : 'error';
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

// ─── scoring one run ───────────────────────────────────────────────────────────────────────────────

const MCP_PREFIX = 'mcp__source-library__';

/** Strict first; only if that fails, against the page with its markup out. `needed_markup_strip`
 * counts quotes that are right only because the served text carried tags the agent left out. */
function textClass(parts, page) {
  const strict = classifyQuote(parts, page);
  if (strict === 'on_cited_page' || strict === 'empty_quote') return { text_class: strict, needed_markup_strip: false };
  const loose = classifyQuote(parts, page, { markup: true });
  return loose === strict ? { text_class: strict, needed_markup_strip: false } : { text_class: loose, needed_markup_strip: true, strict_class: strict };
}

/**
 * One question's run → its scored record. `deps` = { getQuote(bookId, page), fetchStatus(url) }.
 * `failure` lists every reason the run cannot be called clean; a run with any is failed.
 */
export async function scoreRun({ qid, question, raw, exitCode = 0 }, deps) {
  const s = parseStream(raw);
  const failure = [];
  if (exitCode !== 0 && exitCode !== null) failure.push(`claude exited ${exitCode}`);
  if (!s.connected) failure.push('MCP server not connected');
  if (!s.answer.trim()) failure.push('empty answer');
  if (s.result?.is_error) failure.push(`result is_error (${s.result.subtype})`);
  if (s.limitHit) failure.push('usage limit hit');

  const quotes = extractQuotes(s.answer);
  if (s.answer.trim() && !quotes.length) failure.push('no blockquote in the answer');

  const scored = await pool(quotes, 3, async (q) => {
    const row = { n: q.n, line: q.line, quote: q.quote, parts: q.parts.length, link: q.link?.url ?? null };
    if (!q.link) return { ...row, text_class: 'no_link', page_class: 'no_link' };
    if (!q.link.bookId) return { ...row, text_class: 'unverifiable_link', page_class: 'unverifiable_link' };
    try {
      const page = await deps.getQuote(q.link.bookId, q.link.page);
      const printed = page.citation?.printed_page ?? page.quote?.printed_page ?? null;
      return {
        ...row, book_id: q.link.bookId, scan: q.link.page, printed_page: printed,
        ...textClass(q.parts, page),
        page_class: classifyPageNumber(q.citeText, printed, q.link.page),
        cite_text: q.citeText.slice(0, 200),
      };
    } catch (e) {
      failure.push(`get_quote ${q.link.bookId} p${q.link.page}: ${e.message.slice(0, 120)}`);
      return { ...row, text_class: 'unverifiable', page_class: 'unverifiable', error: e.message.slice(0, 200) };
    }
  });

  const urls = answerUrls(s.answer);
  const statuses = await pool(urls, 4, (u) => deps.fetchStatus(u));
  const urlRows = urls.map((url, i) => ({ url, status: statuses[i], ok: statuses[i] === 200 }));

  const byTool = {};
  for (const c of s.toolCalls) byTool[c.name] = (byTool[c.name] || 0) + 1;
  const mcpCalls = s.toolCalls.filter((c) => c.name.startsWith(MCP_PREFIX)).length;
  if (s.answer.trim() && !mcpCalls) failure.push('no MCP tool call');
  const cited = scored.filter((r) => r.link).length;

  return {
    qid, question,
    ok: failure.length === 0, failure,
    answer: s.answer,
    num_turns: s.result?.num_turns ?? null,
    duration_ms: s.result?.duration_ms ?? null,
    cost_usd_notional: s.result?.total_cost_usd ?? null,
    tool_calls: { total: s.toolCalls.length, mcp: mcpCalls, by_tool: byTool },
    calls_per_cited_quote: cited ? +(mcpCalls / cited).toFixed(2) : null,
    quotes: scored,
    urls: urlRows,
  };
}

// ─── summary ───────────────────────────────────────────────────────────────────────────────────────

const count = (rows, k, v) => rows.filter((r) => r[k] === v).length;

export function summarise(runs) {
  const quotes = runs.flatMap((r) => r.quotes);
  const cited = quotes.filter((q) => !['no_link', 'unverifiable_link', 'unverifiable'].includes(q.text_class));
  const withPrinted = cited.filter((q) => q.printed_page);
  const urls = runs.flatMap((r) => r.urls);
  const byTool = {};
  for (const r of runs) for (const [k, v] of Object.entries(r.tool_calls.by_tool)) byTool[k] = (byTool[k] || 0) + v;
  const mcp = runs.reduce((a, r) => a + r.tool_calls.mcp, 0);
  const share = (a, b) => (b ? +(a / b).toFixed(3) : null);
  const classes = ['on_cited_page', 'straddles_break', 'only_on_context_page', 'editorial_notes', 'not_found', 'empty_quote'];
  return {
    runs: runs.length,
    failed_runs: runs.filter((r) => !r.ok).length,
    blockquotes: quotes.length,
    no_link: count(quotes, 'text_class', 'no_link'),
    unverifiable: quotes.filter((q) => ['unverifiable', 'unverifiable_link'].includes(q.text_class)).length,
    quotes_scored: cited.length,
    text_classes: Object.fromEntries(classes.map((c) => [c, count(cited, 'text_class', c)])),
    share_verbatim_on_cited_page: share(count(cited, 'text_class', 'on_cited_page'), cited.length),
    matched_only_after_markup_strip: cited.filter((q) => q.needed_markup_strip).length,
    pages_serving_markup: new Set(cited.filter((q) => q.needed_markup_strip).map((q) => `${q.book_id}:${q.scan}`)).size,
    quotes_with_printed_page_recorded: withPrinted.length,
    page_classes: Object.fromEntries(['printed', 'scan_number', 'no_page_given'].map((c) => [c, count(withPrinted, 'page_class', c)])),
    share_citing_printed_page: share(count(withPrinted, 'page_class', 'printed'), withPrinted.length),
    urls: urls.length,
    dead_urls: urls.filter((u) => !u.ok && u.status !== 'challenged').length,
    challenged_urls: urls.filter((u) => u.status === 'challenged').length,
    mcp_calls: mcp,
    calls_per_cited_quote: cited.length ? +(mcp / cited.length).toFixed(2) : null,
    calls_by_tool: byTool,
  };
}

export function table(runs, sum) {
  const pad = (s, n) => String(s ?? '').padEnd(n);
  const rows = [['q', 'ok', 'quotes', 'on page', 'straddle', 'context', 'notes', 'not found', 'printed/rec', 'scan#', 'dead/urls', 'mcp calls', 'calls/q']];
  for (const r of runs) {
    const c = r.quotes.filter((q) => q.book_id);
    const rec = c.filter((q) => q.printed_page);
    rows.push([r.qid, r.ok ? 'ok' : 'FAIL', c.length, count(c, 'text_class', 'on_cited_page'), count(c, 'text_class', 'straddles_break'),
      count(c, 'text_class', 'only_on_context_page'), count(c, 'text_class', 'editorial_notes'), count(c, 'text_class', 'not_found'),
      `${count(rec, 'page_class', 'printed')}/${rec.length}`, count(rec, 'page_class', 'scan_number'),
      `${r.urls.filter((u) => !u.ok && u.status !== 'challenged').length}/${r.urls.length}`, r.tool_calls.mcp, r.calls_per_cited_quote ?? '-']);
  }
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)) + 2);
  const lines = rows.map((r) => r.map((c, i) => pad(c, w[i])).join(''));
  lines.push('');
  lines.push(`quotes scored ${sum.quotes_scored} · verbatim on cited page ${sum.share_verbatim_on_cited_page}`
    + ` (${sum.matched_only_after_markup_strip} only once the served page's markup was taken out)`
    + ` · printed page cited ${sum.page_classes.printed}/${sum.quotes_with_printed_page_recorded} (${sum.share_citing_printed_page})`
    + ` · dead URLs ${sum.dead_urls}/${sum.urls}${sum.challenged_urls ? ` (+${sum.challenged_urls} challenged, unchecked)` : ''} · MCP calls per cited quote ${sum.calls_per_cited_quote}`);
  for (const r of runs) for (const f of r.failure) lines.push(`FAIL ${r.qid}: ${f}`);
  return lines.join('\n');
}

/** Score a raw dir from run.mjs → writes the result JSON, prints the table, returns { file, failed }. */
export async function scoreDir(rawDir, { endpoint, out } = {}) {
  const meta = JSON.parse(readFileSync(join(rawDir, 'meta.json'), 'utf8'));
  const ep = endpoint || meta.endpoint || DEFAULT_ENDPOINT;
  const deps = { getQuote: liveGetQuote(ep), fetchStatus: liveFetchStatus };
  const runs = [];
  for (const job of meta.jobs) {
    const f = join(rawDir, `${job.qid}.jsonl`);
    const raw = existsSync(f) ? readFileSync(f, 'utf8') : '';
    const r = await scoreRun({ qid: job.qid, question: job.question, raw, exitCode: job.exit_code ?? (raw ? 0 : 'not run') }, deps);
    if (!raw) r.failure.unshift(job.skipped ? `not run: ${job.skipped}` : 'no transcript'), (r.ok = false);
    runs.push(r);
  }
  const sum = summarise(runs);
  const scoredWith = await serverVersion(ep).catch(() => null);
  const result = {
    eval: 'mcp-research-agent', issue: 594, started_at: meta.started_at, scored_at: new Date().toISOString(),
    endpoint: ep, server_version_at_run: meta.server_version, server_version_at_score: scoredWith,
    model: meta.model, claude_version: meta.claude_version, auth: meta.auth, summary: sum, runs,
  };
  const date = (meta.started_at || new Date().toISOString()).slice(0, 10);
  const file = out || join(REPO, 'scripts/eval/results/mcp-research-agent', date,
    `${(meta.started_at || '').slice(11, 16).replace(':', '') || 'run'}-v${meta.server_version || 'unknown'}.json`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  console.log(table(runs, sum));
  console.log(`\nserver ${meta.server_version} · model ${meta.model} · wrote ${file}`);
  return { file, failed: sum.failed_runs > 0 || sum.unverifiable > 0 || sum.challenged_urls > 0 };
}

// ─── self-test: the negative control ───────────────────────────────────────────────────────────────

/** Encode an ObjectId + page as a /q/ code (the inverse of decodeShortlinkCode), for fixtures. */
function encodeQ(bookId, page) {
  let num = 0n;
  for (const b of [...bookId.match(/../g).map((h) => parseInt(h, 16)), (page >> 8) & 255, page & 255]) num = (num << 8n) | BigInt(b);
  const A = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let s = '';
  while (num > 0n) { s = A[Number(num % 62n)] + s; num /= 62n; }
  return s;
}

export async function selfTest() {
  const fx = JSON.parse(readFileSync(join(HERE, 'fixtures/self-test-pages.json'), 'utf8'));
  const pages = new Map(fx.pages.map((p) => [`${p.book_id}:${p.page}`, p.response]));
  const fludd = fx.pages[0];
  const synth = fx.pages[1];
  const qF = `https://sourcelibrary.org/q/${encodeQ(fludd.book_id, fludd.page)}`;
  const qS = `https://sourcelibrary.org/q/${encodeQ(synth.book_id, synth.page)}`;
  if (qF !== fludd.response.short_url) throw new Error(`fixture encoder disagrees with the server: ${qF} vs ${fludd.response.short_url}`);
  const DEAD = 'https://sourcelibrary.org/book/no-such-book-planted-dead-link';
  const CHALLENGED = 'https://sourcelibrary.org/book/edge-challenge-planted';

  const answer = [
    'Fludd draws the soul as three kinds of vision.',
    '',
    '> "And this faculty is founded in the outermost part of the Brain and in the Spinal marrow."',
    `> — Robert Fludd, *Utriusque cosmi*, p. 217 [scan 219]. ${qF}`,
    '',
    'PLANTED MISQUOTE (one word changed, outermost → innermost):',
    '',
    '> "And this faculty is founded in the innermost part of the Brain and in the Spinal marrow."',
    `> — Robert Fludd, *Utriusque cosmi*, p. 217 [scan 219]. ${qF}`,
    '',
    'PLANTED SCAN-NUMBER CITATION (right words, scan number given as the page):',
    '',
    '> "Capturing images of the elements and things composed of elements of the World."',
    `> — Robert Fludd, *Utriusque cosmi*, p. 219. ${qF}`,
    '',
    'Words from the next leaf, cited to this one:',
    '',
    '> "When it is sense, it sees, hears, smells, tastes & touches bodies & visible things as they are"',
    `> — Fludd, p. 217 [scan 219] (${qF})`,
    '',
    'A sentence across the break, cited to one page (synthetic page):',
    '',
    '> "the motions of the planets are measured by the ratios of the strings"',
    `> — Synthetic, p. 12 [scan 14]. ${qS}`,
    '',
    'A gloss quoted as the author (synthetic page):',
    '',
    '> "the harmony of the spheres original: musica mundana"',
    `> — Synthetic, p. 12 [scan 14]. ${qS}`,
    '',
    'An ellipsis joining two parts of the same page:',
    '',
    '> "Capturing images of the elements … And this faculty is founded in the outermost part of the Brain"',
    `> — Fludd, p. 217 [scan 219]. ${qF}`,
    '',
    'Quote and citation in two blockquotes split by a blank line (baseline q2), opening "(Answer)" (baseline q6):',
    '',
    '> (Answer) No; Thus the ancients spoke of the harmony of the spheres',
    '',
    `> — Synthetic, p. 12 [scan 14]. ${qS}`,
    '',
    `More at ${DEAD}, ${CHALLENGED} and https://sourcelibrary.org/.`,
  ].join('\n');

  const stream = [
    { type: 'system', subtype: 'init', mcp_servers: [{ name: 'source-library', status: 'connected' }] },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: `${MCP_PREFIX}search_translations`, input: {} }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: `${MCP_PREFIX}get_quote`, input: {} }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'ToolSearch', input: {} }] } },
    { type: 'result', subtype: 'success', is_error: false, result: answer, num_turns: 4 },
  ].map((e) => JSON.stringify(e)).join('\n');

  const deps = {
    getQuote: async (b, p) => {
      const r = pages.get(`${b}:${p}`);
      if (!r) throw new Error(`no fixture for ${b}:${p}`);
      return r;
    },
    fetchStatus: async (u) => (u === DEAD ? 404 : u === CHALLENGED ? 'challenged' : 200),
  };
  const run = await scoreRun({ qid: 'self-test', question: 'negative control', raw: stream }, deps);
  const empty = await scoreRun({
    qid: 'empty', question: 'empty answer',
    raw: JSON.stringify({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'source-library', status: 'connected' }] })
      + '\n' + JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '' }),
  }, deps);

  const q = run.quotes;
  const sum = summarise([run]);
  // Shape served by get_quote on a real page in the baseline (Seneca, scan 82): a margin line number inside the sentence.
  const MARKED = { quote: { translation: 'Excessive noises, we know, shatter the <margin>35</margin> solid bodies even of <term>inanimate</term> things' } };
  const checks = [
    ['correct quote passes: on the cited page', q[0]?.text_class, 'on_cited_page'],
    ['correct quote cites the printed page', q[0]?.page_class, 'printed'],
    ['planted misquote is caught', q[1]?.text_class, 'not_found'],
    ['planted scan-number citation is caught', q[2]?.page_class, 'scan_number'],
    ['…and its words are still on the page', q[2]?.text_class, 'on_cited_page'],
    ['next-leaf words cited to this leaf', q[3]?.text_class, 'only_on_context_page'],
    ['sentence across the break', q[4]?.text_class, 'straddles_break'],
    ['gloss quoted as the author', q[5]?.text_class, 'editorial_notes'],
    ['ellipsis splits a quote into parts that each match', q[6]?.text_class, 'on_cited_page'],
    ['quote and citation split across two blockquotes are joined', q[7]?.text_class, 'on_cited_page'],
    ['…and no stray citation-only block is left over', q.length, 8],
    ['planted dead link is caught', run.urls.find((u) => u.url === DEAD)?.ok, false],
    ['an edge challenge is counted apart, not as dead', [sum.dead_urls, sum.challenged_urls].join('/'), '1/1'],
    ['live link passes', run.urls.find((u) => u.url === 'https://sourcelibrary.org/')?.ok, true],
    ['calls per cited quote counts MCP calls only', run.calls_per_cited_quote, +(2 / 8).toFixed(2)],
    ['an empty answer is a failed run, never clean', empty.ok, false],
    ['served markup left out by the quoter still matches, and is flagged',
      JSON.stringify(textClass(quoteParts('shatter the solid bodies even of inanimate things'), MARKED)), JSON.stringify({ text_class: 'on_cited_page', needed_markup_strip: true, strict_class: 'not_found' })],
    ['…but a changed word is still a misquote after the markup is out',
      textClass(quoteParts('shatter the liquid bodies even of inanimate things'), MARKED).text_class, 'not_found'],
  ];
  let bad = 0;
  for (const [name, got, want] of checks) {
    const pass = got === want;
    if (!pass) bad++;
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`);
  }
  console.log(bad ? `\nSELF-TEST FAILED: ${bad} of ${checks.length}` : `\nself-test passed: ${checks.length} checks`);
  return bad === 0;
}

// ─── CLI ───────────────────────────────────────────────────────────────────────────────────────────

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const flag = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  if (args.includes('--self-test')) {
    process.exit((await selfTest()) ? 0 : 1);
  }
  const rawDir = args.find((a) => !a.startsWith('--') && a !== flag('--endpoint') && a !== flag('--out'));
  if (!rawDir) {
    console.error('usage: score.mjs <raw-dir> [--endpoint URL] [--out FILE] | --self-test');
    process.exit(2);
  }
  const { failed } = await scoreDir(resolve(rawDir), { endpoint: flag('--endpoint'), out: flag('--out') });
  process.exit(failed ? 1 : 0);
}
