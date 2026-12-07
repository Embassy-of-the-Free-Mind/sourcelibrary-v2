#!/usr/bin/env node
/**
 * NIJL Kokusho Database (国書データベース, kokusho.nijl.ac.jp) → an entries file for
 * scripts/import/iiif-direct-import.mjs. Also the door to Kyoto University's Rare Materials
 * Digital Archive (RMDA): NIJL catalogues RMDA's copies and points their manifests at
 * rmda.kulib.kyoto-u.ac.jp, and RMDA itself has no search a script can use and no copy date on
 * its item pages (#867).
 *
 * PRIOR ART: scripts/import/iiif-direct-import.mjs does the insert (insertBookIfNew, hold at
 * insert, sweep_log) and is reused as is; this file only ENUMERATES. ndl-daoist-import.mjs and the
 * #845 NDL pull read NDL, whose search is a different system. .claude/docs/chinese-iiif-sources.md
 * lists RMDA "by known id" only; its search page is a JS form with no JSON (406), checked 2026-11-24.
 *
 * What it keeps, per record (the rules the #845 job chose, so the two pulls agree):
 *   - a DATED COPY: the catalogue's date for this copy (書写年/刊年, `bpublish[0]`), an era-year
 *     converted by scripts/lib/japanese-era.mjs. Era periods (長禄年間), ranges and 「江戸」 are
 *     refused; a later impression (後印/後刷/求版) is refused because the date is the blocks', not the copy's.
 *   - RIGHTS-CLEAR: a PDM / CC0 / CC BY(-NC)(-SA) condition URL on the NIJL record, or an RMDA
 *     manifest whose `rights` is RMDA's free licence (ccLicence() below). Refused: ND, NoC-CR,
 *     `contact` (permission per use), and manifests on other hosts (NDL's are #845's source).
 *   - >= --min-pages canvases (default 10), and one volume per work (`wid`).
 * Within a half-century it picks round-robin across holding collections, so one library's
 * shelf does not fill a square.
 *
 * Usage (read-only; writes only --out and the --cache dir):
 *   node scripts/import/nijl-kokusho-enumerate.mjs --from=1450 --to=1599 --per-bin=10 \
 *     --out=$JOB_SCRATCH/nijl-entries.json --cache=$JOB_SCRATCH/nijl-cache
 *   then: npx tsx --env-file=.env.production.local scripts/import/screen-candidates.ts --data=<out>   (#1348)
 *         node --env-file=.env.production.local scripts/import/iiif-direct-import.mjs --data=<out minus .json>.import.json --dry-run
 * Options: --bin=50 (years per square)  --per-bin=N  --min-pages=10  --max-pages=800  --delay=1000 (ms between requests)
 *          --skip=<file>  a JSON array of source_id, manifest_url, or `wid:<n>` (a whole work) to leave out
 *                         (e.g. already imported, or works an earlier pass already took a copy of)
 *          --subjects=和算,医学,…  keep only records whose work keyword (`wkeyword`) contains one of these (#1505)
 *          --exclude-subjects=…    the complement: drop those records (the "everything else" pass)
 *          --campaign=<tag> stored as acquisition_campaign
 * Refusals: a 403/429 backs off a minute; a second in a row from the same host stops that host
 * (#1505). kokusho.nijl.ac.jp stopped ends the run; an RMDA stop only refuses RMDA records.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseJapaneseCatalogueDate } from '../lib/japanese-era.mjs';

const BASE = 'https://kokusho.nijl.ac.jp';
const UA = 'SourceLibrary/1.0 (https://sourcelibrary.org; derek@sourcelibrary.org) nijl-kokusho-enumerate';
const args = process.argv.slice(2);
const arg = (n, d) => { const a = args.find(x => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const FROM = +arg('from', 1450), TO = +arg('to', 1599), BIN = +arg('bin', 50);
const PER_BIN = +arg('per-bin', 15), MIN_PAGES = +arg('min-pages', 10), MAX_PAGES = +arg('max-pages', 800), DELAY = +arg('delay', 1000);
const OUT = arg('out'), CACHE = arg('cache'), CAMPAIGN = arg('campaign', 'importers-867');
const SKIP = new Set(arg('skip') ? JSON.parse(fs.readFileSync(arg('skip'), 'utf8')).map(String) : []);
const list = (v) => (v ? v.split(',').map(x => x.trim()).filter(Boolean) : null);
const SUBJECTS = list(arg('subjects')), EXCLUDE_SUBJECTS = list(arg('exclude-subjects'));
/** Does a work keyword string (`wkeyword`, e.g. "和算・暦") name one of `subjects`? */
export const hasSubject = (wkeyword, subjects) => subjects.some(s => String(wkeyword || '').includes(s));

const sleep = ms => new Promise(r => setTimeout(r, ms));
let lastAt = 0;
const refusedInARow = new Map(), stoppedHosts = new Set();
async function getJson(url, cacheKey) {
  const cf = CACHE && cacheKey ? path.join(CACHE, cacheKey.replace(/[^A-Za-z0-9._-]/g, '_') + '.json') : null;
  if (cf && fs.existsSync(cf)) return JSON.parse(fs.readFileSync(cf, 'utf8'));
  const host = new URL(url).host;
  if (stoppedHosts.has(host)) throw Object.assign(new Error(`host stopped after two refusals: ${host}`), { hostStopped: host });
  for (let attempt = 1; attempt <= 2; attempt++) {
    const wait = lastAt + DELAY - Date.now(); if (wait > 0) await sleep(wait);
    lastAt = Date.now();
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json, application/ld+json' }, signal: AbortSignal.timeout(60000) });
      if (res.ok) { refusedInARow.set(host, 0); const j = await res.json(); if (cf) fs.writeFileSync(cf, JSON.stringify(j)); return j; }
      // Two refusals in a row from one host stop that host (the brief's rule, #1505); one is a minute's back-off.
      if (res.status === 403 || res.status === 429) {
        const n = (refusedInARow.get(host) || 0) + 1; refusedInARow.set(host, n);
        console.error(`${res.status} from ${url} (${n} in a row on ${host})`);
        if (n >= 2) { stoppedHosts.add(host); throw Object.assign(new Error(`${res.status} twice in a row from ${host}: host stopped`), { hostStopped: host, fatal: host === new URL(BASE).host }); }
        await sleep(60000); attempt--; continue;
      }
      if (attempt === 2) return null;
    } catch (e) { if (e.hostStopped || e.fatal || attempt === 2) throw e; }
    await sleep(5000);
  }
  return null;
}

const LATER_IMPRESSION = /後印|後刷|求版/;
const CJK_KANBUN = /漢|儒|経書|仏典|仏書/;

/**
 * A Creative Commons / PDM statement we can import under, named; null for anything else. NC is
 * accepted (the library already holds Bodleian and CUDL material under CC BY-NC); ND is refused,
 * and so are rightsstatements.org NoC-CR ("conditions differ among owners") and NIJL's
 * `contact` (permission per use): neither says what we may do.
 */
export function ccLicence(url) {
  const u = String(url || '');
  if (/creativecommons\.org\/publicdomain\/mark\//.test(u)) return 'Public Domain Mark 1.0';
  if (/creativecommons\.org\/publicdomain\/zero\//.test(u)) return 'CC0 1.0';
  const m = /creativecommons\.org\/licenses\/(by(?:-nc)?(?:-sa)?)\/([\d.]+)/.exec(u);
  return m ? `CC ${m[1].toUpperCase()} ${m[2]}` : null;
}

/** Classify rights for one record. Exported shape for the report: { ok, license, license_url, why }. */
export function classifyRights(detail, manifest) {
  const manifestUrl = detail.manifest || '';
  if (manifestUrl.startsWith('https://rmda.kulib.kyoto-u.ac.jp/')) {
    const rights = manifest?.rights || '';
    if (/rmda\.kulib\.kyoto-u\.ac\.jp\/license_icon\/free-license/.test(rights) || ccLicence(rights))
      return { ok: true, license: 'Kyoto University RMDA open licence (free use with credit)', license_url: 'https://rmda.kulib.kyoto-u.ac.jp/reuse', why: rights };
    return { ok: false, why: `rmda rights: ${rights || 'none'}` };
  }
  if (!manifestUrl.startsWith(`${BASE}/`)) return { ok: false, why: `external manifest host: ${manifestUrl.split('/')[2] || 'none'}` };
  // The condition URL is the statement; `licensemsg` is only NIJL's label for it (free / ccby / noccr / contact).
  const url = detail.licensecondurl || detail.licenselink || '';
  const lic = ccLicence(url);
  if (lic) return { ok: true, license: `${lic} (NIJL Kokusho Database)`, license_url: url, why: detail.licensemsg };
  return { ok: false, why: `licensemsg=${detail.licensemsg || 'none'}` };
}

function canvasCount(m) { return m?.items?.length || m?.sequences?.[0]?.canvases?.length || 0; }
const clean = s => String(s || '').replace(/（[^）]*）/g, '').replace(/[\s　]+/g, ' ').trim();

async function searchBin(lo, hi) {
  const rows = [];
  for (let page = 1; ; page++) {
    const q = new URLSearchParams({ searchkbn: 'advance', keyword: '', byear: String(lo), eyear: String(hi), image: '1', kansha: 'all', shubetsu: 'all', sort: 'bid', order: 'asc', page: String(page) });
    const j = await getJson(`${BASE}/api/biblioAdvanceSearch?${q}`, `search-${lo}-${hi}-${page}`);
    if (!j?.data?.length) break;
    rows.push(...j.data);
    if (page >= (j.last_page || 1)) break;
  }
  return rows;
}

async function main() {
  if (!OUT) { console.error('--out=<file> required'); process.exit(2); }
  if (CACHE) fs.mkdirSync(CACHE, { recursive: true });
  const entries = [], report = { refused: {}, bins: {} };
  const refuse = (why) => { const k = why.split(':')[0]; report.refused[k] = (report.refused[k] || 0) + 1; };
  for (let lo = FROM; lo <= TO; lo += BIN) {
    const hi = Math.min(lo + BIN - 1, TO);
    const rows = await searchBin(lo, hi);
    console.log(`[${lo}-${hi}] ${rows.length} records with images`);
    // Cheap filters first (date, work) so details and manifests are fetched only for candidates.
    const seenWork = new Set(), cands = [];
    for (const r of rows) {
      const d = parseJapaneseCatalogueDate(r.year);
      if (d.year == null) { refuse(`date:${d.reason}`); continue; }
      if (d.year < lo || d.year > hi) { refuse('date:outside-bin'); continue; }
      if (r.image !== '1') { refuse('no-image'); continue; }
      if (/書名なし|無題/.test(r.name || '')) { refuse('untitled'); continue; }
      if (SUBJECTS && !hasSubject(r.wkeyword, SUBJECTS)) { refuse('subject:not-listed'); continue; }
      if (EXCLUDE_SUBJECTS && hasSubject(r.wkeyword, EXCLUDE_SUBJECTS)) { refuse('subject:excluded'); continue; }
      cands.push({ r, d });
    }
    // Round-robin across collections, one volume per work.
    const byColl = new Map();
    for (const c of cands) { const k = c.r.collection || '?'; if (!byColl.has(k)) byColl.set(k, []); byColl.get(k).push(c); }
    const queues = [...byColl.values()];
    const picked = [];
    while (picked.length < PER_BIN && queues.some(q => q.length)) {
      for (const q of queues) {
        if (picked.length >= PER_BIN) break;
        while (q.length) {
          const { r, d } = q.shift();
          if (seenWork.has(r.wid)) { refuse('same-work'); continue; }
          if (SKIP.has(`nijl:${r.bid}`) || SKIP.has(`wid:${r.wid}`)) { refuse('skip-list'); continue; }
          const det0 = await getJson(`${BASE}/api/biblioDetail/${r.bid}`, `detail-${r.bid}`);
          const det = Array.isArray(det0) ? det0[0] : det0;
          if (!det?.manifest) { refuse('no-manifest'); continue; }
          if (SKIP.has(det.manifest)) { refuse('skip-list'); continue; }
          const notes = [...(det.chuki || []), ...(det.bpublish || [])].join(' ');
          if (LATER_IMPRESSION.test(notes)) { refuse('later-impression'); continue; }
          let man;
          try { man = await getJson(det.manifest, `manifest-${r.bid}`); }
          catch (e) { if (e.hostStopped && !e.fatal) { refuse(`host-stopped:${e.hostStopped}`); continue; } throw e; }
          if (!man) { refuse('manifest-fetch'); continue; }
          const rights = classifyRights(det, man);
          if (!rights.ok) { refuse(`rights:${rights.why}`); continue; }
          const pages = canvasCount(man);
          if (pages < MIN_PAGES) { refuse('too-few-pages'); continue; }
          // A whole multi-volume set in one manifest (a 2,730-canvas 源氏物語) is a poor first book for an untested OCR cell.
          if (pages > MAX_PAGES) { refuse('too-many-pages'); continue; }
          seenWork.add(r.wid);
          const rmda = det.manifest.includes('rmda.kulib.kyoto-u.ac.jp');
          const title = clean(det.top_shomeih || (det.kshomeipdf || [])[0] || r.name);
          const author = (r.authorlist || []).map(a => a.replace(/／/g, '')).join('; ') || 'Unknown';
          const kanbun = CJK_KANBUN.test(r.wkeyword || '');
          picked.push({
            manifest_url: det.manifest,
            title, author,
            year: d.year,
            published: `${d.year} (${String(r.year).trim()})`,
            language: 'Japanese',
            languages: kanbun ? ['Japanese', 'Classical Chinese'] : ['Japanese'],
            script_type: r.kansha === '写' ? 'handwritten' : 'printed',
            acquisition_campaign: CAMPAIGN,
            provider: rmda ? 'kyoto_rmda' : 'nijl_kokusho',
            provider_name: rmda ? 'Kyoto University Rare Materials Digital Archive' : 'NIJL Kokusho Database',
            source_url: det.doi || `${BASE}/biblio/${r.bid}`,
            source_id: `nijl:${r.bid}`,
            license: rights.license, license_url: rights.license_url,
            contributing_library: clean(det.collection) || (rmda ? 'Kyoto University Library' : 'National Institute of Japanese Literature'),
            iiif_size: rmda ? 'max' : 'full',
            catalog: { nijl_bid: r.bid, nijl_wid: r.wid, date_as_catalogued: r.year, date_bracketed: !!d.bracketed, kansha: r.kansha, keyword: r.wkeyword, pages },
          });
          break;
        }
      }
    }
    report.bins[`${lo}-${hi}`] = { records: rows.length, dated: cands.length, picked: picked.length };
    console.log(`[${lo}-${hi}] dated in bin ${cands.length}, picked ${picked.length}`);
    entries.push(...picked);
  }
  fs.writeFileSync(OUT, JSON.stringify(entries, null, 1));
  console.log(JSON.stringify(report, null, 1));
  console.log(`wrote ${entries.length} entries → ${OUT}`);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e.message); process.exit(1); });
