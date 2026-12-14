// WorldCat Search API v2 helper for #2110 (untranslated shelves by subject).
// PRIOR ART: scripts/analysis/translation-gap-paper-954/worldcat-check.mjs — its search() is the model here, but it
// hard-wires inLanguage=eng and limit=50 for the English check; this job also needs counts per subject cell
// (any language, groupRelatedEditions, facets) and /bibs/<ocn> full records, so the token and retry logic is
// restated in one small module instead of importing a CLI script.
// Credentials from the environment only (set -a; . /root/.secrets/oclc.env). Never printed.
// Pace: one request per DELAY ms (default 650 ms, ~1.5/s), shared by every caller in the process; 429 and 5xx wait and
// retry; a run of 5xx stops the process (brief: "if 5xx errors keep coming, stop and report").
import fs from 'node:fs';
export const HOST = 'https://americas.discovery.api.oclc.org/worldcat/search/v2';
const SCOPE = process.env.OCLC_SCOPE || 'wcapi:view_brief_bib wcapi:view_bib';
const DELAY = Number(process.env.WC_DELAY_MS || 650);
const COUNT_FILE = process.env.WC_COUNT_FILE || null;   // appends one line per request, for the call total
let tok = null, exp = 0, last = 0, fiveRun = 0;
export let calls = 0;
async function token() {
  if (tok && Date.now() < exp - 60_000) return tok;
  const id = process.env.OCLC_WSKEY, secret = process.env.OCLC_SECRET;
  if (!id || !secret) throw new Error('OCLC_WSKEY / OCLC_SECRET not set');
  const r = await fetch('https://oauth.oclc.org/token', { method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: SCOPE }) });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) throw new Error(`token HTTP ${r.status}`);
  tok = j.access_token; exp = Date.now() + (j.expires_in || 1200) * 1000; return tok;
}
const sleep = (ms) => new Promise((s) => setTimeout(s, ms));
export async function get(path, params = {}) {
  const u = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null));
  for (let attempt = 1; attempt <= 5; attempt++) {
    const wait = last + DELAY - Date.now(); if (wait > 0) await sleep(wait);
    last = Date.now(); calls++;
    if (COUNT_FILE) fs.appendFileSync(COUNT_FILE, '1\n');
    const r = await fetch(`${HOST}${path}?${u}`, { headers: { Authorization: `Bearer ${await token()}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(60_000) }).catch((e) => ({ status: 504, json: async () => ({ error: String(e) }) }));
    if (r.status === 429) { await sleep(5000 * attempt); continue; }
    if (r.status >= 500) { fiveRun++; if (fiveRun >= 12) throw new Error(`stopping: ${fiveRun} 5xx in a row`); await sleep(4000 * attempt); continue; }
    fiveRun = 0;
    const j = await r.json().catch(() => ({}));
    return { status: r.status, ...j };
  }
  return { status: 'gave_up' };
}
export const brief = (b) => ({ oclc: b.oclcNumber, title: b.title, creator: b.creator, date: b.date, language: b.language,
  format: b.generalFormat, specific: b.specificFormat, publisher: b.publisher, place: b.publicationPlace, work: b.workId,
  edition: b.edition });
