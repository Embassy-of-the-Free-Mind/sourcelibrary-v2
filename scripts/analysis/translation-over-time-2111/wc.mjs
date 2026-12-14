// WorldCat Search API v2 client for #2111 (English translation over time), with a request log and a pace of <= 2/s.
// PRIOR ART: scripts/analysis/translation-gap-paper-954/worldcat-check.mjs — the same token and search calls, but it is
// a one-shot sample prober that runs on import, so its getToken/search cannot be imported; this module copies their
// shape (60 s timeout, 429/5xx backoff) and adds the bib endpoint, facets and a global call counter.
// Credentials from the environment only (OCLC_WSKEY, OCLC_SECRET); never printed.
import fs from 'node:fs';
export const HOST = 'https://americas.discovery.api.oclc.org/worldcat/search/v2';
const SCOPE = process.env.OCLC_SCOPE || 'wcapi:view_brief_bib wcapi:view_bib';
const LOG = process.env.WC_LOG || `${process.env.JOB_SCRATCH || '/tmp'}/wc-calls.log`;
const MIN_GAP = Number(process.env.WC_GAP_MS || 600);
let tok = null, exp = 0, last = 0, fiveXX = 0;
export let calls = 0;
async function token() {
  if (tok && Date.now() < exp - 60e3) return tok;
  const id = process.env.OCLC_WSKEY, secret = process.env.OCLC_SECRET;
  if (!id || !secret) throw new Error('OCLC_WSKEY and OCLC_SECRET must be set');
  const r = await fetch('https://oauth.oclc.org/token', { method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: SCOPE }) });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) throw new Error(`token HTTP ${r.status}`);
  tok = j.access_token; exp = Date.now() + (j.expires_in || 1200) * 1000; return tok;
}
const sleep = (ms) => new Promise((s) => setTimeout(s, ms));
export async function get(path, params = {}) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.set(k, String(v));
  for (let attempt = 1; attempt <= 5; attempt++) {
    const wait = last + MIN_GAP - Date.now(); if (wait > 0) await sleep(wait);
    last = Date.now(); calls++;
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${path}\n`);
    const r = await fetch(`${HOST}${path}?${u}`, { headers: { Authorization: `Bearer ${await token()}`, Accept: 'application/json' }, signal: AbortSignal.timeout(60e3) })
      .catch((e) => ({ status: 504, json: async () => ({}) }));
    if (r.status === 429) { await sleep(5000 * attempt); continue; }
    if (r.status >= 500) { fiveXX++; if (fiveXX > 25) throw new Error('too many 5xx; stopping'); await sleep(8000 * attempt); continue; }
    fiveXX = Math.max(0, fiveXX - 1);
    const j = await r.json().catch(() => ({}));
    return { status: r.status, ...j };
  }
  return { status: 'gave_up' };
}
export const brief = (p) => get('/brief-bibs', { itemType: 'book', ...p });
export const bib = (ocn) => get(`/bibs/${ocn}`);
