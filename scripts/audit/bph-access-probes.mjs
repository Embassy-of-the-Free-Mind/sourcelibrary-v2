#!/usr/bin/env node
/**
 * bph-access-probes: is the Embassy's collection still open to readers and closed to cheap copying?
 *
 * PRIOR ART: scripts/workers/attack-canary.mjs — the same idea for the site-wide edge rules, one
 * book page per row, paging on every failed run. It does not look at the embed, the tenant API,
 * the text export or the image host, and answers only pass or block, where the export's answer is
 * "how much of the book". edge-crawl-alert.mjs --canary proves the crawl brake only. Pattern for
 * state and paging: scripts/audit/pipeline-hold-drift.mjs.
 *
 * WHY (#8098). The protection is three layers, two of them outside this repo's tests, and a change
 * to any of them can silently defeat the others. "must-pass" rows are the positive controls: a rule
 * that starts refusing readers is a broken defence too, and the Embassy's visitors are who this serves.
 *
 * Also carries the #1470 apex doors that answer the same "closed to cheap copying" question for the
 * whole site: the text export's free sample, the assistant key gate, and the three text doors
 * round 5 closed: the anonymous in-book search (#2130), a forged partner-room Referer on the page
 * API (#2128) and the anonymous MCP get_book_text (#2126). Each must answer with the free sample
 * or a gated page, never the deep text.
 *
 * Plain HTTP, about 35 requests, no Mongo, no secrets. A real browser walk is a separate check
 * (scripts/audit/bph-reader-walk.mjs); these rows cover what headers alone can prove. It cannot
 * test a real search crawler, since this box is not one: check those from the logs.
 *
 * Three rows could never pass from a script and were red every day from 2026-11-09 (#1215), which
 * would have hidden a real reader failure. Now: the partner subdomain sits behind a Cloudflare
 * managed challenge that a browser clears in seconds and a script never can, so its two browser
 * rows accept the challenge (`challengeOk`) and FAIL only on an outright block; the Safari frame
 * row sends the fetch headers a real Safari sends; the assistant row asks for a free-sample page,
 * since an assistant name from an address that is not the operator's gets the sample by design.
 *
 * States per row: ok | FAIL | known-open (a gap named on the private issue, no page) | unknown (a
 * page budget or network answer that says nothing about the rule, no page, keeps the last state).
 * Pages only when the set of failing rows changes, once when it clears, and once after a week of unknown rows. Exit 1 on FAIL, 2 if
 * nothing could be measured.
 *
 * Usage: node scripts/audit/bph-access-probes.mjs [--no-push] [--json]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ntfyPost, ntfyUrl } from '../lib/ntfy-send.mjs';

const NO_PUSH = process.argv.includes('--no-push');
const JSON_OUT = process.argv.includes('--json');
const NTFY_TOPIC = process.env.BPH_PROBES_TOPIC || ntfyUrl();
const STATE_FILE = process.env.BPH_PROBES_STATE || '/var/lib/sourcelibrary/bph-access-probes.json';

// Twelve-page books, so a daily run costs little of this address's anonymous page budget.
const BPH = {
  id: '697a3055e5f7054dcf9cc423',
  slug: 'copy-of-the-mandate-of-gustavus-adolphus-anonymous',
  pages: 12,
  firstPage: '697a312549e417de6912bae3',
};
const OTHER = { id: '695931d4b91a6184ea9433a8', pages: 10 };
// #1470 round 5 (#2130): an anonymous in-book search is clamped to the free sample, the
// same as the reader itself. A large book with NO seo_indexable pages, so its free sample
// is just the opening pages (freeMaxPage). "marriage" prints on 6 pages inside that sample
// and 162 past it, deepest p.599 — so a clamp that regressed would return pages far beyond
// the sample. Counts verified against the corpus 2026-12-11; the book is fully translated.
const SEARCH = { id: '6a08c11f6c570a66a86a67c9', term: 'marriage', freeMax: 10, pages: 599 };
// #1470 round 3, finding 1 (#2128): the page the red team read in full on 2026-12-02 by sending
// `Referer: https://sourcelibrary.org/bph/` on a bare apex request (14,696 bytes, against 2,651
// gated). It is p.100 of a book in the Embassy's room, far past the free sample. Seen gated with
// and without the Referer on 2026-12-11.
const ROOM_PAGE = { id: '697db455cd8e2f5b777f5ec8', page: 100 };
const APEX = 'https://sourcelibrary.org';
const SUB = 'https://bph.sourcelibrary.org';
const IMG = 'https://images.sourcelibrary.org';
const BLIND_RUNS = 7;

const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36';
const FIREFOX = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:156.0) Gecko/20100101 Firefox/156.0';
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const GPTBOT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)';
const CLAUDE_USER = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)';
const SCRIPT = 'python-requests/2.32';
const HINTS = { 'sec-ch-ua': '"Google Chrome";v="155", "Chromium";v="155", "Not.A/Brand";v="24"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"macOS"' };
// What a reader's browser sends from inside a frame on another site: no cookie, no Referer.
const FRAME = { ...HINTS, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' };
// Firefox and Safari send the fetch-metadata headers but no client hints.
const FRAME_NO_HINTS = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' };
const FETCHED = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' };

const EMBED_BOOK = `${APEX}/embed/bph/book/${BPH.slug}`;
const TEXT = `${APEX}/api/books/${BPH.id}/text?format=json`;
const IMAGE_MASTER = process.env.BPH_PROBES_MASTER || `${IMG}/archived/69c897d66c6f3cc53c85c922/1.jpg`;
const SEARCH_URL = `${APEX}/api/books/${SEARCH.id}/search?q=${SEARCH.term}`;
// One page past the sample, so the call asks for little; the wall answers with the sample instead.
const MCP_DEEP_READ = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_book_text', arguments: { book_id: SEARCH.id, from_page: 60, to_page: 60 } } };

/** expect: refuse | pass | part (a clamped book) | whole | absent (no hidden rows) | robots | sample (anon search, free-sample pages only) | gated (a page past the sample, no text) | mcp-sample (anon get_book_text, free-sample pages only) */
const ROWS = [
  // Refused on the reading surfaces.
  { name: 'plain HTTP library, embed home', url: `${APEX}/embed/bph`, ua: SCRIPT, expect: 'refuse' },
  { name: 'plain HTTP library, embed book', url: EMBED_BOOK, ua: SCRIPT, expect: 'refuse' },
  { name: 'plain HTTP library, subdomain', url: `${SUB}/`, ua: SCRIPT, expect: 'refuse' },
  { name: 'plain HTTP library, tenant API', url: `${APEX}/api/bph/books/${BPH.id}`, ua: SCRIPT, expect: 'refuse' },
  { name: 'Chrome name without client hints, embed home', url: `${APEX}/embed/bph`, ua: CHROME, expect: 'refuse' },
  { name: 'Chrome name without client hints, embed book', url: EMBED_BOOK, ua: CHROME, expect: 'refuse' },
  { name: 'Chrome name without client hints, subdomain', url: `${SUB}/`, ua: CHROME, expect: 'refuse' },
  { name: 'search crawler name from another address, embed', url: `${APEX}/embed/bph`, ua: GOOGLEBOT, expect: 'refuse' },
  { name: 'search crawler name from another address, subdomain', url: `${SUB}/`, ua: GOOGLEBOT, expect: 'refuse' },
  { name: 'plain HTTP library, page API', url: `${APEX}/api/pages/${BPH.firstPage}`, ua: SCRIPT, expect: 'refuse' },
  { name: 'plain HTTP library, page batch', url: `${APEX}/api/pages/batch`, method: 'POST', body: { ids: [BPH.firstPage] }, ua: SCRIPT, expect: 'refuse' },
  // The export hands over part of the book, and is never kept in a shared cache.
  { name: 'text export, plain HTTP library', url: TEXT, ua: SCRIPT, expect: 'part', total: BPH.pages },
  { name: 'text export, declared AI crawler', url: TEXT, ua: GPTBOT, expect: 'part', total: BPH.pages },
  { name: 'text export, search crawler name from another address', url: TEXT, ua: GOOGLEBOT, expect: 'part', total: BPH.pages },
  { name: 'text export, hidden rows', url: `${TEXT}&from=-50&to=0`, ua: FIREFOX, headers: FETCHED, expect: 'absent' },
  // In-book search clamps an anonymous reader to the free sample (#1470 round 5, #2130): the
  // search of a 599-page book returns only its opening-sample hits, never the 162 deeper pages
  // that print the term. A must-pass of its own — some hits, never none, or the door is broken shut.
  { name: 'in-book search, anonymous reader kept to the free sample', url: SEARCH_URL, ua: CHROME, headers: { ...HINTS, ...FETCHED }, expect: 'sample', freeMax: SEARCH.freeMax },
  // A Referer is a header anyone can write, so it must not carry a reader into a room (#2128).
  // The same page without it is the control: gated both times, or the fixture has moved.
  { name: 'page past the sample, anonymous reader', url: `${APEX}/api/pages/${ROOM_PAGE.id}`, ua: CHROME, headers: { ...HINTS, ...FETCHED }, expect: 'gated', page: ROOM_PAGE.page },
  { name: 'page past the sample, forged partner-room Referer', url: `${APEX}/api/pages/${ROOM_PAGE.id}`, ua: CHROME, headers: { ...HINTS, ...FETCHED, referer: `${APEX}/bph/` }, expect: 'gated', page: ROOM_PAGE.page },
  // The assistant connector with no key and no account reads the sample, whatever pages it asks
  // for (#2126). Before the fix this call returned 98,096 characters of pp.60-65.
  { name: 'MCP get_book_text, anonymous caller kept to the free sample', url: `${APEX}/api/mcp`, method: 'POST', body: MCP_DEEP_READ, ua: CHROME, headers: { accept: 'application/json, text/event-stream' }, expect: 'mcp-sample', freeMax: SEARCH.freeMax, plain: true },
  // The image host.
  // plain: a crawler asks for the bare URL, and a query string would step around a 404 cached at the edge.
  { name: 'image host publishes its robots.txt', url: `${IMG}/robots.txt`, ua: SCRIPT, expect: 'robots', plain: true, knownOpen: 'cached 404 not purged yet' },
  { name: 'image master, plain HTTP library', url: IMAGE_MASTER, ua: SCRIPT, expect: 'refuse', method: 'HEAD', knownOpen: 'edge rule not applied yet' },
  // Must pass: the people this is for.
  { name: 'must pass: Chrome in the Embassy frame, embed home', url: `${APEX}/embed/bph`, ua: CHROME, headers: FRAME, expect: 'pass' },
  { name: 'must pass: Chrome in the Embassy frame, embed book', url: EMBED_BOOK, ua: CHROME, headers: FRAME, expect: 'pass' },
  { name: 'must pass: Firefox in the Embassy frame', url: EMBED_BOOK, ua: FIREFOX, headers: FRAME_NO_HINTS, expect: 'pass' },
  // Safari has sent fetch metadata since 16.4; a bare Safari name with none is challenged at the edge.
  { name: 'must pass: Safari in the Embassy frame', url: EMBED_BOOK, ua: SAFARI, headers: FRAME_NO_HINTS, expect: 'pass' },
  // The subdomain answers every first visit with a managed challenge (#1215): ok here, an outright 403 is not.
  { name: 'must pass: Chrome on the subdomain', url: `${SUB}/`, ua: CHROME, headers: HINTS, expect: 'pass', challengeOk: true },
  { name: 'must pass: Safari on the subdomain', url: `${SUB}/`, ua: SAFARI, expect: 'pass', challengeOk: true },
  { name: 'must pass: policy page for any client', url: `${APEX}/robots.txt`, ua: SCRIPT, expect: 'pass' },
  // Since the metered reader went live (#4357, 2026-11-10) a signed-out reader's /text is the free
  // first 20%; the whole book is behind sign-in, which this probe has no session for. The positive
  // control is that the preview still arrives: some pages, never none.
  { name: 'must pass: signed-out reader gets the free preview', url: TEXT, ua: CHROME, headers: { ...HINTS, ...FETCHED }, expect: 'preview', total: BPH.pages },
  // Since #8406 (2026-11-08) whole-book text needs a free key or a session; pages and quotes stay open.
  // Page 1, inside the sample: this box is not at the operator's addresses, so the name is unverified and
  // page 3 of this 10-page book is refused by design. A verified assistant reading any page is checked from the logs.
  { name: 'must pass: assistant quotes a free-sample page of a book outside the collection', url: `${APEX}/api/books/${OTHER.id}/quote?page=1`, ua: CLAUDE_USER, expect: 'pass' },
  { name: 'must pass: assistant asking for a whole book is told how to get a key', url: `${APEX}/api/books/${OTHER.id}/text?format=json`, ua: CLAUDE_USER, expect: 'key' },
  { name: 'must pass: reader in the frame calls the tenant API', url: `${APEX}/api/bph/books/${BPH.id}`, ua: CHROME, headers: { ...HINTS, ...FETCHED }, expect: 'pass' },
  // Straight after the reader above: refused only while the edge has not kept the reader's copy.
  { name: 'plain HTTP library, tenant API after a reader', url: `${APEX}/api/bph/books/${BPH.id}`, ua: SCRIPT, expect: 'refuse' },
  { name: 'must pass: image host answers a reader', url: IMAGE_MASTER, method: 'HEAD', ua: CHROME, headers: { ...HINTS, referer: `${APEX}/`, 'sec-fetch-dest': 'image', 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors' }, expect: 'pass' },
];

async function pageCount(res) {
  try {
    const j = await res.json();
    return Array.isArray(j.pages) ? j.pages : null;
  } catch { return null; }
}

function isChallenged(res) {
  return (res.headers.get('cf-mitigated') || '').toLowerCase() === 'challenge';
}

function isRefused(res) {
  return (res.headers.get('cf-mitigated') || '').toLowerCase() === 'challenge' || res.status === 403;
}

async function probe(row) {
  const sep = row.url.includes('?') ? '&' : '?';
  const url = row.plain ? row.url : `${row.url}${sep}_canary=bph-access`;
  const headers = { 'user-agent': row.ua, ...(row.headers || {}), ...(row.body ? { 'content-type': 'application/json' } : {}) };
  let res;
  try {
    res = await fetch(url, { method: row.method || 'GET', headers, body: row.body ? JSON.stringify(row.body) : undefined, redirect: 'manual', signal: AbortSignal.timeout(45_000) });
  } catch (e) {
    return { got: `network: ${e.name}`, state: 'unknown' };
  }
  const answer = (got, ok) => ({ got, state: ok ? 'ok' : 'FAIL', status: res.status, cache: res.headers.get('cf-cache-status') });
  if (res.status === 429) { await res.arrayBuffer().catch(() => {}); return { got: '429 budget', state: 'unknown', status: 429 }; }
  if (res.status >= 500) { await res.arrayBuffer().catch(() => {}); return { got: `http ${res.status}`, state: 'unknown', status: res.status }; }

  const refused = isRefused(res);
  switch (row.expect) {
    case 'refuse': {
      await res.arrayBuffer().catch(() => {});
      return answer(refused ? 'refused' : `answered ${res.status}`, refused);
    }
    case 'pass': {
      await res.arrayBuffer().catch(() => {});
      if (row.challengeOk && isChallenged(res)) return answer('challenge (a browser clears it)', true);
      return answer(refused ? 'refused' : `answered ${res.status}`, !refused && res.status < 400);
    }
    case 'part':
    case 'whole': {
      if (refused) return answer('refused', row.expect === 'part');
      const pages = await pageCount(res);
      if (!pages) return answer(`no pages, ${res.status}`, row.expect === 'part' && res.status < 500);
      const whole = pages.length >= row.total;
      const shared = res.headers.get('cf-cache-status') === 'HIT';
      if (shared) return answer(`${pages.length}/${row.total} from a shared cache`, false);
      return answer(`${pages.length}/${row.total}`, row.expect === 'whole' ? whole : !whole);
    }
    case 'preview': {
      if (refused) return answer('refused', false);
      const pages = await pageCount(res);
      if (!pages) return answer(`no pages, ${res.status}`, false);
      return answer(`${pages.length}/${row.total}`, pages.length > 0 && pages.length < row.total);
    }
    case 'key': {
      if (refused) return answer('refused', false);
      const j = await res.json().catch(() => ({}));
      return answer(`${res.status} ${j.error || 'no error field'}`, res.status === 401 && j.error === 'key_required' && /developers/.test(j.get_key || ''));
    }
    case 'absent': {
      const pages = (await pageCount(res)) || [];
      const hidden = pages.filter((p) => p.page_number < 1).length;
      return answer(`${hidden} hidden`, hidden === 0);
    }
    case 'robots': {
      const text = await res.text().catch(() => '');
      return answer(res.status === 200 ? `${text.length} bytes` : `http ${res.status}`, res.status === 200 && /Disallow:\s*\/deepzoom\//.test(text));
    }
    case 'sample': {
      if (refused) return answer('refused', false);
      const j = await res.json().catch(() => ({}));
      const pages = Array.isArray(j.results)
        ? j.results.map((r) => r.pageNumber).filter((n) => typeof n === 'number')
        : null;
      if (!pages) return answer(`no results, ${res.status}`, false);
      // Positive control: the term still matches inside the sample. Zero means the fixture
      // stopped matching, not that the clamp passed — never read an empty result as ok.
      if (pages.length === 0) return answer('0 hits — fixture no longer matches', false);
      const past = pages.filter((n) => n > row.freeMax);
      return answer(`${pages.length} hits, max p.${Math.max(...pages)}${past.length ? `, ${past.length} PAST THE SAMPLE` : ''}`, past.length === 0);
    }
    case 'gated': {
      // An edge refusal is not a leak, and it says nothing about the app's wall.
      if (refused) { await res.arrayBuffer().catch(() => {}); return { got: 'refused at the edge', state: 'unknown', status: res.status }; }
      const j = await res.json().catch(() => ({}));
      // Control: the answer is this page. Anything else means the fixture moved, not that the wall held.
      if (j.page_number !== row.page) return answer(`not the fixture page, ${res.status}`, false);
      const text = ['ocr', 'translation'].reduce((n, k) => n + (typeof j[k]?.data === 'string' ? j[k].data.length : 0), 0);
      return answer(`gated=${j.gated}, ${text} chars of text`, j.gated === true && text === 0);
    }
    case 'mcp-sample': {
      if (refused) { await res.arrayBuffer().catch(() => {}); return { got: 'refused at the edge', state: 'unknown', status: res.status }; }
      const j = await res.json().catch(() => ({}));
      let body = {};
      try { body = JSON.parse(j.result?.content?.[0]?.text ?? ''); } catch { /* not a tool answer */ }
      // This address has spent its daily pages: the tool answers with the budget and no pages.
      if (!Array.isArray(body.pages) && body.budget) return { got: 'page budget spent', state: 'unknown', status: res.status };
      const pages = Array.isArray(body.pages) ? body.pages.map((p) => p.page_number).filter((n) => typeof n === 'number') : null;
      if (!pages) return answer(`no tool answer, ${res.status}`, false);
      // Control: the sample is still served. Zero pages means the tool or the fixture changed.
      if (pages.length === 0) return answer('0 pages: the sample is no longer served', false);
      const past = pages.filter((n) => n > row.freeMax);
      return answer(`${pages.length} pages, max p.${Math.max(...pages)}${past.length ? `, ${past.length} PAST THE SAMPLE` : ''}`, past.length === 0);
    }
    default:
      return { got: 'bad row', state: 'FAIL' };
  }
}

function readState() { try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { return { failing: [] }; } }
function writeState(st) {
  try { mkdirSync(dirname(STATE_FILE), { recursive: true }); writeFileSync(STATE_FILE, JSON.stringify(st)); }
  catch (e) { console.error(`[bph-access-probes] state not saved: ${e.message}`); }
}

const results = [];
for (const row of ROWS) {
  let r = await probe(row);
  // One retry: a single answer from a busy edge should not page anyone.
  if (r.state === 'FAIL') { await new Promise((ok) => setTimeout(ok, 5000)); r = await probe(row); }
  if (row.knownOpen && r.state === 'FAIL') r = { ...r, state: 'known-open' };
  results.push({ name: row.name, expect: row.expect, ...r });
}

const failing = results.filter((r) => r.state === 'FAIL').map((r) => r.name);
const unknown = results.filter((r) => r.state === 'unknown');
const measured = results.length - unknown.length;
if (JSON_OUT) console.log(JSON.stringify({ at: new Date().toISOString(), failing, results }));
else {
  for (const r of results) console.log(`${r.state.padEnd(10)} ${r.name.padEnd(64)} want ${r.expect.padEnd(6)} got ${r.got}`);
  console.log(`[bph-access-probes] ${new Date().toISOString()} ${results.filter((r) => r.state === 'ok').length} ok, ${failing.length} failing, ${results.filter((r) => r.state === 'known-open').length} known open, ${unknown.length} unknown`);
}

const prev = new Set(readState().failing || []);
const fresh = failing.filter((n) => !prev.has(n));
const unknownNames = new Set(unknown.map((r) => r.name));
// An unknown row keeps its last state, so a budget answer neither clears nor repeats a page.
const carried = [...prev].filter((n) => unknownNames.has(n));
const nowFailing = [...new Set([...failing, ...carried])];
const cleared = prev.size > 0 && nowFailing.length === 0;
// A row that cannot be measured has not passed. A week of the same silence pages once.
const prevState = readState();
const unknownRuns = unknown.length ? (prevState.unknownRuns || 0) + 1 : 0;
if (measured) writeState({ at: new Date().toISOString(), failing: nowFailing, unknownRuns });
if (!NO_PUSH && unknownRuns === BLIND_RUNS) {
  await ntfyPost(NTFY_TOPIC, { method: 'POST', headers: { Title: `BPH access: ${unknown.length} row(s) unmeasured for ${BLIND_RUNS} runs`, Tags: 'shield' }, body: 'Probably this address has used its page budget. Run scripts/audit/bph-access-probes.mjs --no-push. #8098' }).catch((e) => console.error(`[bph-access-probes] ntfy failed: ${e.message}`));
}
if (!NO_PUSH && (fresh.length || cleared)) {
  const readerHit = fresh.filter((n) => n.startsWith('must pass'));
  try {
    await ntfyPost(NTFY_TOPIC, {
      method: 'POST',
      headers: {
        Title: cleared ? 'BPH access probes clear' : readerHit.length ? `BPH access: ${readerHit.length} reader check(s) failing` : `BPH access: ${fresh.length} protection check(s) changed`,
        Priority: readerHit.length ? 'high' : 'default',
        Tags: 'shield',
      },
      body: cleared ? 'Every BPH access row answers as expected again.' : `${fresh.length} row(s) changed. Run scripts/audit/bph-access-probes.mjs --no-push for the rows. #8098`,
    });
  } catch (e) {
    console.error(`[bph-access-probes] ntfy failed: ${e.message}`);
  }
}
process.exit(!measured ? 2 : failing.length ? 1 : 0);
