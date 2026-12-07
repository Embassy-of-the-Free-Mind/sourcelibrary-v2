#!/usr/bin/env node
/**
 * Kyujanggak, Seoul National University (kyudb.snu.ac.kr) → an entries file for
 * scripts/import/iiif-direct-import.mjs, which inserts it (`page_urls` mode: Kyujanggak has no IIIF).
 *
 * PRIOR ART: scripts/import/iiif-direct-import.mjs does the insert (insertBookIfNew, hold at insert,
 * sweep_log) and is reused; this file only ENUMERATES. No Kyujanggak code existed (git grep kyudb /
 * kyujanggak, 2026-11-24); the #845 job reported kyu.snu.ac.kr as a timeout (its https certificate
 * is bad; kyudb.snu.ac.kr is fine). scripts/import/nijl-kokusho-enumerate.mjs is the sibling for NIJL.
 *
 * The source (probed 2026-11-24, #867):
 *   list    GET /book/list.do?mid=MOK&book_cate=SB|SBHG|711&pageUnit=100&pageIndex=N — the 한국본
 *           (Korean books) list, 32,839 records, server-rendered; no year filter, so the crawl reads
 *           every page once (cached, resumable) and filters itself.
 *   detail  GET /book/view.do?book_cd=B&target=master — 간행연도 (the copy's date: 「明宗19年(1564)」),
 *           판본사항 (筆寫本 = manuscript, else print), and the image viewer's item_cd.
 *   images  GET /pf01/rendererImg.do?item_cd=I&book_cd=B&vol_no=&page_no= (the image directory)
 *           GET /pf01/viewImgList.do?item_cd=I&book_cd=B&vol_no=0001 (JSON, one FILE_NM per side)
 *           GET /ImageServlet.do?imgFileNm=F&path=DIR/F — a 600-dpi JPEG served with NO Content-Type
 *           and `X-Content-Type-Options: nosniff`, so the host goes on the /api/image proxy list
 *           only (image-proxy-hosts.ts), never on the CSP list: a browser may refuse it directly.
 *   rights  http://kyu.snu.ac.kr/about/guide1/ — 「홈페이지에 공개된 자료는 출처를 명기하면 누구나 자유롭게
 *           이용할 수 있습니다」: free use with the source credited (서울대학교 규장각한국학연구원). Books on
 *           loan from SNU Central Library (call numbers 古, 가람古, 想白古, 一蓑古 …) credit it too.
 *
 * Kept: a Korean book with images whose catalogue date is one CE year, or a range inside one
 * half-century (stored as its first year), in --from..--to. Refused: 未詳, 以後/以前/頃 (not a date),
 * a range across a half-century, a later printing (後刷/後印), fewer than --min-pages sides.
 * Volume 1 only (one volume per work, the #845 rule); language Korean, languages [Korean, Classical
 * Chinese] (hanmun; language-fields.md: a Korean book in hanmun is not mislabelled).
 *
 * Usage (read-only; writes only --out and --cache):
 *   node scripts/import/kyujanggak-enumerate.mjs --crawl --cache=$JOB_SCRATCH/kyu-cache        # list pages, resumable
 *   node scripts/import/kyujanggak-enumerate.mjs --from=1350 --to=1599 --per-bin=10 \
 *     --cache=$JOB_SCRATCH/kyu-cache --out=$JOB_SCRATCH/kyu-entries.json [--skip=file]
 *   then: npx tsx --env-file=.env.production.local scripts/import/screen-candidates.ts --data=$JOB_SCRATCH/kyu-entries.json   (#1348)
 *         node --env-file=.env.production.local scripts/import/iiif-direct-import.mjs --data=$JOB_SCRATCH/kyu-entries.import.json
 * Options: --bin=50  --merge-before=1450 (one square for everything earlier)  --quota='{"0":10,"1450":9}'  --min-pages=10  --max-pages=800  --delay=1500  --max-list-pages=N (a crawl slice)
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'https://kyudb.snu.ac.kr';
const UA = 'Mozilla/5.0 (compatible; SourceLibrary/1.0; +https://sourcelibrary.org; public-domain library importer)';
const LIST_CATE = 'SB|SBHG|711';
const args = process.argv.slice(2);
const has = n => args.includes(`--${n}`);
const arg = (n, d) => { const a = args.find(x => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };

/**
 * Parse a Kyujanggak 간행연도. Returns { year, until, raw } or { year: null, reason, raw }.
 * 「明宗19年(1564)」 → 1564; 「1904」 → 1904; 「[15世紀 前半(1418-1450)]」 → 1418–1450 (a range);
 * 「刊年未詳」 → refused; 「[1585以後]」 → refused.
 */
export function parseKoreanCatalogueDate(raw) {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return { year: null, reason: 'empty', raw };
  if (/未詳|미상|未詳/.test(s)) return { year: null, reason: 'undated', raw };
  if (/以後|以前|이후|이전|頃|경\b|\?|？/.test(s)) return { year: null, reason: 'open-or-approximate', raw };
  if (/後刷|後印|후쇄/.test(s)) return { year: null, reason: 'later-impression', raw };
  const range = /(\d{3,4})\s*[-~〜－]\s*(\d{3,4})/.exec(s);
  if (range) {
    const a = +range[1], b = +range[2];
    if (b < a) return { year: null, reason: 'bad-range', raw };
    return { year: a, until: b, raw };
  }
  const years = [...s.matchAll(/(?<!\d)(\d{4})(?!\d)/g)].map(m => +m[1]);
  const uniq = [...new Set(years)];
  if (uniq.length === 1) return { year: uniq[0], raw };
  if (uniq.length > 1) return { year: null, reason: 'several-years', raw };
  return { year: null, reason: 'no-ce-year', raw };
}

/**
 * Which half-century a parsed date sits in, or null when a range straddles two. Everything that
 * ends before `mergeBefore` is one square (the quality map's "Korean before 1450"), keyed 0.
 */
export function binOf(d, bin = 50, mergeBefore = 0) {
  if (d.year == null) return null;
  if (mergeBefore && (d.until ?? d.year) < mergeBefore) return 0;
  const lo = d.year - (d.year % bin);
  if (d.until != null && d.until > lo + bin - 1) return null;
  return lo;
}

/** List-page HTML → [{ book_cd, title, callno, author, form, date, hasImage }]. */
export function parseListPage(html) {
  const out = [];
  for (const li of html.split(/<li>\s*<dl>/).slice(1)) {
    const cd = /data-book_cd="([^"]+)" data-target="master"/.exec(li)?.[1];
    if (!cd) continue;
    const text = (re) => (re.exec(li)?.[1] || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    out.push({
      book_cd: cd,
      title: text(/<strong class="view-anchor"[^>]*>\s*(?:\d+\.)?([\s\S]*?)<\/strong>/).replace(/^\d+\.\s*/, ''),
      callno: text(/청구기호 :([\s\S]*?)<\/span>/),
      author: text(/편저자 :([\s\S]*?)<\/span>/).split(' / ')[0],
      form: text(/판본사항 :([\s\S]*?)<\/span>/),
      date: text(/발행년도 :([\s\S]*?)<\/span>/),
      hasImage: /img-viewer-anchor/.test(li),
    });
  }
  return out;
}

/** Detail-page HTML → { title, author, date, form, extent, item_cd }. */
export function parseDetail(html) {
  const cell = (label) => {
    const re = new RegExp(`<t[hd][^>]*>\\s*${label}\\s*</t[hd]>\\s*<td[^>]*>([\\s\\S]*?)</td>`);
    return (re.exec(html)?.[1] || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  };
  const line = (label) => (new RegExp(`${label}\\s*:\\s*([^<]*)<`).exec(html)?.[1] || '').replace(/\s+/g, ' ').trim();
  return {
    title: cell('원서명'),
    author: cell('편저자\\(한자\\)') || line('편저자'),
    date: cell('간행연도') || line('간행연도'),
    form: cell('판본사항') || line('판본사항'),
    extent: cell('책권수') || line('책권수'),
    item_cd: /item_cd=([A-Z0-9]+)&(?:amp;)?book_cd=/.exec(html)?.[1] || null,
  };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
let lastAt = 0;
async function get(url, cacheFile, { json = false, delay = 1500 } = {}) {
  if (cacheFile && fs.existsSync(cacheFile)) { const t = fs.readFileSync(cacheFile, 'utf8'); return json ? JSON.parse(t) : t; }
  for (let attempt = 1; attempt <= 2; attempt++) {
    const wait = lastAt + delay - Date.now(); if (wait > 0) await sleep(wait);
    lastAt = Date.now();
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(90000) });
      if (res.status === 403 || res.status === 429) throw Object.assign(new Error(`${res.status} from ${url}`), { fatal: true });
      if (res.ok) { const t = await res.text(); if (cacheFile) fs.writeFileSync(cacheFile, t); return json ? JSON.parse(t) : t; }
      if (attempt === 2) return null;
    } catch (e) { if (e.fatal || attempt === 2) throw e; }
    await sleep(5000);
  }
  return null;
}

async function main() {
  const CACHE = arg('cache'); if (!CACHE) { console.error('--cache=<dir> required'); process.exit(2); }
  const DELAY = +arg('delay', 1500);
  for (const d of ['list', 'detail', 'img']) fs.mkdirSync(path.join(CACHE, d), { recursive: true });
  const listUrl = (n) => `${BASE}/book/list.do?mid=MOK&book_cate=${encodeURIComponent(LIST_CATE)}&pageUnit=100&pageIndex=${n}`;

  if (has('crawl')) {
    const first = await get(listUrl(1), path.join(CACHE, 'list', 'p1.html'), { delay: DELAY });
    const total = +(/검색된 자료는 총[\s\S]*?([\d,]+)[\s\S]*?건/.exec(first)?.[1] || '0').replace(/,/g, '');
    const pagesN = Math.ceil(total / 100), maxNew = +arg('max-list-pages', 100000);
    let fetched = 0;
    for (let n = 1; n <= pagesN && fetched < maxNew; n++) {
      const f = path.join(CACHE, 'list', `p${n}.html`);
      if (fs.existsSync(f)) continue;
      await get(listUrl(n), f, { delay: DELAY }); fetched++;
    }
    const have = fs.readdirSync(path.join(CACHE, 'list')).length;
    console.log(`crawl: ${total} records, ${pagesN} list pages, ${have} cached (${fetched} fetched now)`);
    return;
  }

  const OUT = arg('out'); if (!OUT) { console.error('--out=<file> required'); process.exit(2); }
  const FROM = +arg('from', 1350), TO = +arg('to', 1599), BIN = +arg('bin', 50), PER_BIN = +arg('per-bin', 10), MERGE = +arg('merge-before', 1450);
  const QUOTA = arg('quota') ? JSON.parse(arg('quota')) : null;   // e.g. {"0":10,"1450":9} — per-bin caps, overriding --per-bin
  const cap = (b) => (QUOTA && QUOTA[b] != null ? QUOTA[b] : PER_BIN);
  const MIN_PAGES = +arg('min-pages', 10), MAX_PAGES = +arg('max-pages', 800), CAMPAIGN = arg('campaign', 'importers-867');
  const SKIP = new Set(arg('skip') ? JSON.parse(fs.readFileSync(arg('skip'), 'utf8')) : []);
  const rows = [];
  for (const f of fs.readdirSync(path.join(CACHE, 'list'))) rows.push(...parseListPage(fs.readFileSync(path.join(CACHE, 'list', f), 'utf8')));
  const seen = new Set(), refused = {};
  const refuse = (k) => { refused[k] = (refused[k] || 0) + 1; };
  // List dates are truncated (「[15世紀 前半(1418-1450)]」 lists as 1418), so prefilter loosely on the list
  // and decide on the detail page's 간행연도.
  const cands = rows.filter(r => {
    if (seen.has(r.book_cd)) return false; seen.add(r.book_cd);
    if (!r.hasImage) { refuse('no-image'); return false; }
    const y = parseKoreanCatalogueDate(r.date).year;
    if (y == null || y < FROM - 100 || y > TO) { refuse('list-date-outside'); return false; }
    return true;
  });
  console.log(`${rows.length} list rows (${seen.size} unique), ${cands.length} imaged candidates by list date`);
  // Spread picks across the alphabet (the list is in 가나다 order) by walking candidates in a shuffled-but-stable order.
  cands.sort((a, b) => (a.book_cd.split('').reverse().join('') < b.book_cd.split('').reverse().join('') ? -1 : 1));
  const byBin = new Map(), entries = [];
  for (const r of cands) {
    const sourceUrl = `${BASE}/book/view.do?book_cd=${r.book_cd}`;
    if (SKIP.has(sourceUrl) || SKIP.has(`kyujanggak:${r.book_cd}`)) { refuse('skip-list'); continue; }
    const listBin = binOf(parseKoreanCatalogueDate(r.date), BIN, MERGE);
    if (listBin != null && (byBin.get(listBin) || 0) >= cap(listBin)) continue;   // that square is full already
    const html = await get(`${sourceUrl}&target=master`, path.join(CACHE, 'detail', `${r.book_cd}.html`), { delay: DELAY });
    if (!html) { refuse('detail-fetch'); continue; }
    const det = parseDetail(html);
    const d = parseKoreanCatalogueDate(det.date || r.date);
    if (d.year == null) { refuse(`date:${d.reason}`); continue; }
    const b = binOf(d, BIN, MERGE);
    if (b == null) { refuse('date:range-across-bins'); continue; }
    if (d.year < FROM || d.year > TO) { refuse('date:outside'); continue; }
    if ((byBin.get(b) || 0) >= cap(b)) continue;
    if (!det.item_cd) { refuse('no-item-cd'); continue; }
    const rend = await get(`${BASE}/pf01/rendererImg.do?item_cd=${det.item_cd}&book_cd=${r.book_cd}&vol_no=&page_no=`, path.join(CACHE, 'img', `${r.book_cd}.render.html`), { delay: DELAY });
    const dir = /(\/data\d*\/stream\/[A-Z0-9]+\/IMG\/[^"'\s<>]+?\/)[^"'\s<>/]*\.jpg/.exec(rend || '')?.[1];
    if (!dir) { refuse('no-image-dir'); continue; }
    const list = await get(`${BASE}/pf01/viewImgList.do?item_cd=${det.item_cd}&book_cd=${r.book_cd}&vol_no=0001`, path.join(CACHE, 'img', `${r.book_cd}.list.json`), { json: true, delay: DELAY });
    const files = (list?.list || []).map(x => x.FILE_NM).filter(Boolean);
    if (files.length < MIN_PAGES) { refuse('too-few-pages'); continue; }
    if (files.length > MAX_PAGES) { refuse('too-many-pages'); continue; }
    const page_urls = files.map(f => `${BASE}/ImageServlet.do?imgFileNm=${encodeURIComponent(f)}&path=${encodeURIComponent(dir + f)}`);
    const manuscript = /筆寫|필사/.test(det.form || r.form);
    const loan = /^(古|가람古|想白古|一蓑古|經古|古貴|가람古貴|想白古貴|一蓑古貴)/.test(r.callno);
    byBin.set(b, (byBin.get(b) || 0) + 1);
    entries.push({
      source_url: sourceUrl, page_urls,
      title: det.title || r.title, author: (det.author || r.author || 'Unknown').trim() || 'Unknown',
      year: d.year,
      published: d.until ? `${d.year}–${d.until} (${det.date || r.date})` : `${d.year} (${det.date || r.date})`,
      language: 'Korean', languages: ['Korean', 'Classical Chinese'],
      script_type: manuscript ? 'handwritten' : 'printed',
      acquisition_campaign: CAMPAIGN,
      provider: 'kyujanggak', provider_name: 'Kyujanggak Institute for Korean Studies, Seoul National University',
      source_id: `kyujanggak:${r.book_cd}`,
      license: 'Free use with the source credited (Kyujanggak Institute for Korean Studies, SNU)',
      license_url: 'http://kyu.snu.ac.kr/about/guide1/',
      contributing_library: loan ? 'Seoul National University Library (on deposit at Kyujanggak)' : 'Kyujanggak Institute for Korean Studies, Seoul National University',
      catalog: { book_cd: r.book_cd, callno: r.callno, item_cd: det.item_cd, date_as_catalogued: det.date || r.date, form: det.form || r.form, extent: det.extent, sides: files.length, range_until: d.until ?? null },
    });
    console.log(`  + ${d.year} ${manuscript ? 'MS' : 'print'} ${files.length}p ${r.book_cd} ${(det.title || r.title).slice(0, 30)}`);
  }
  fs.writeFileSync(OUT, JSON.stringify(entries, null, 1));
  console.log(JSON.stringify({ bins: Object.fromEntries(byBin), refused }, null, 1));
  console.log(`wrote ${entries.length} entries → ${OUT}`);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e.message); process.exit(1); });
