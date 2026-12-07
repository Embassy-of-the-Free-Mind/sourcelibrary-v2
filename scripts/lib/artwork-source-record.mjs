/**
 * PRIOR ART: scripts/lib/artwork-sources.mjs — fetches a provider's account of an artwork's IMAGE for the
 * integrity audit and returns a few picked fields; it keeps nothing and covers no Commons wikitext, Wikidata,
 * Wellcome, Yale or Getty record. `books.catalog_metadata` (books-known-fields.json) is the per-BOOK verbatim host
 * record for texts; it is a field on `books`, which is the wrong home here (see STORAGE below).
 *
 * artwork-source-record — stage A of the artwork lane (#1362): the provider's record, verbatim, with where and
 * when it was fetched and who holds the object.
 *
 * STORAGE (decided 2026-11-29, #1362): a separate collection, `artwork_source_records`, one row per provider
 * record, `_id` = "<provider>:<identifier>" (e.g. "commons:File:Pinturicchio - Vault decoration - WGA17818.jpg",
 * "met:459052"). Not a field on `books`, because:
 *   - the record is large and verbatim (Commons wikitext + extmetadata + the Wikidata item run to tens of KB) and
 *     no reader surface needs it; on `books` it would ride along every projection-less read of 27K artwork rows;
 *   - the record is the provider's identity, not ours: a Commons file and the museum record of the same object are
 *     two rows here, and stage F (better source) swaps which one a book points at without rewriting either;
 *   - a refetch replaces one row and keeps the hashes of what it replaced (`history`), without touching `books`.
 * The book → record link is the existing `books.source_ids.<provider>` map (23.6K artworks already carry it), so
 * stage A adds no top-level field to `books`. `book_ids` on the record is the reverse link.
 */
import { createHash } from 'node:crypto';

export const COLLECTION = 'artwork_source_records';

/** The artwork rows of `books`, as isArtworkRecord (src/lib/artwork-record.ts) defines them: a resource_type, and a
 *  content_type that is 'artwork' or absent. */
export const ARTWORK_QUERY = { resource_type: { $exists: true, $ne: null }, content_type: { $in: ['artwork', null] } };
export const FETCHER_VERSION = 'artwork-source-v1';
export const UA = 'SourceLibrary/1.0 (https://sourcelibrary.org; derek@sourcelibrary.org)';

/** image_source.provider → the lane provider whose API we read. */
const PROVIDER_ALIASES = {
  wikimedia_commons: 'commons',
  commons: 'commons',
  met: 'met',
  met_openaccess: 'met',
  aic: 'aic',
  cleveland: 'cleveland',
  rijksmuseum: 'rijksmuseum',
  nga: 'nga',
  wellcome: 'wellcome',
  getty: 'getty',
  yale: 'yale',
  smithsonian: 'smithsonian',
};

/** Lane providers stage A can fetch. Smithsonian needs an api.data.gov key we do not hold. */
export const FETCHABLE = new Set(['commons', 'met', 'aic', 'cleveland', 'rijksmuseum', 'nga', 'wellcome', 'getty', 'yale']);

export function recordId(provider, identifier) {
  return `${provider}:${identifier}`;
}

function commonsTitleFromUrl(url) {
  try {
    const u = new URL(url);
    if (!/(^|\.)commons\.wikimedia\.org$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/wiki\/(.+)$/);
    if (!m) return null;
    const t = decodeURIComponent(m[1]).replace(/_/g, ' ');
    return /^File:/i.test(t) ? t.replace(/^file:/i, 'File:') : null;
  } catch {
    return null;
  }
}

const first = (...xs) => xs.find((x) => x != null && String(x).trim() !== '') ?? null;
const match = (s, re) => (typeof s === 'string' ? s.match(re)?.[1] ?? null : null);

/**
 * Which provider record an artwork row came from: `{ provider, identifier }`, or `{ provider, identifier: null }`
 * when the provider is known but the row does not say which record, or null for an unknown provider.
 */
export function sourceKeyFor(book) {
  const is = book?.image_source || {};
  const urls = [is.source_url, book.commons_url, book.source_url].filter(Boolean);
  let provider = PROVIDER_ALIASES[is.provider] || null;
  // A row with no provider but a Commons file link is a Commons row.
  if (!provider && (book.source_ids?.commons || urls.some(commonsTitleFromUrl))) provider = 'commons';
  if (!provider) return null;
  const sid = book.source_ids || {};
  let id = null;
  switch (provider) {
    case 'commons':
      id = first(sid.commons, /^File:/i.test(book.commons_title || '') ? book.commons_title : null, ...urls.map(commonsTitleFromUrl));
      break;
    case 'met':
      id = first(sid.met, book.met_object_id, ...urls.map((u) => match(u, /metmuseum\.org\/art\/collection\/search\/(\d+)/)), match(is.identifier, /^met-(\d+)$/));
      break;
    case 'aic':
      id = first(sid.aic, match(is.identifier, /^aic-(\d+)$/), ...urls.map((u) => match(u, /artic\.edu\/artworks\/(\d+)/)));
      break;
    case 'cleveland':
      id = first(sid.cleveland, match(is.identifier, /^cleveland-(.+)$/), ...urls.map((u) => match(u, /clevelandart\.org\/art\/([^/?#]+)/)));
      break;
    case 'rijksmuseum':
      id = first(
        sid.rijksmuseum,
        ...urls.map((u) => match(u, /rijksmuseum\.nl\/[a-z]{2}\/(?:collectie\/object|collection)\/([A-Z]{1,4}-[A-Z0-9.-]+?)(?:--|$|[?#])/i)),
        match(is.identifier, /^rijks-([A-Z]{1,4}-[A-Z0-9.-]+)$/i),
        /^[A-Z]{1,4}-[A-Z0-9.-]+$/i.test(book.accession_number || '') ? book.accession_number : null,
      );
      break;
    case 'nga':
      id = first(sid.nga, match(is.identifier, /^nga-(\d+)$/), ...urls.map((u) => match(u, /art-object-page\.(\d+)/)));
      break;
    case 'wellcome':
      id = first(sid.wellcome, ...urls.map((u) => match(u, /wellcomecollection\.org\/works\/([a-z0-9]+)/i)));
      break;
    case 'getty':
      id = first(match(is.identifier, /^getty-([0-9a-f-]{36})$/i));
      break;
    case 'yale':
      id = first(match(is.identifier, /^yale-yuag-(\d+)$/), ...urls.map((u) => match(u, /artgallery\.yale\.edu\/collections\/objects\/(\d+)/)));
      break;
    case 'smithsonian':
      id = first(is.identifier);
      break;
  }
  return { provider, identifier: id == null ? null : String(id) };
}

/** The public page a reader can open for this record. */
export function recordUrl(provider, identifier) {
  switch (provider) {
    case 'commons': return `https://commons.wikimedia.org/wiki/${encodeURIComponent(identifier.replace(/ /g, '_')).replace(/%3A/gi, ':').replace(/%2F/gi, '/')}`;
    case 'met': return `https://www.metmuseum.org/art/collection/search/${identifier}`;
    case 'aic': return `https://www.artic.edu/artworks/${identifier}`;
    case 'cleveland': return `https://www.clevelandart.org/art/${identifier}`;
    case 'rijksmuseum': return `https://www.rijksmuseum.nl/en/collection/${identifier}`;
    case 'nga': return `https://www.nga.gov/collection/art-object-page.${identifier}.html`;
    case 'wellcome': return `https://wellcomecollection.org/works/${identifier}`;
    case 'getty': return `https://www.getty.edu/art/collection/object/${identifier}`;
    case 'yale': return `https://artgallery.yale.edu/collections/objects/${identifier}`;
    default: return null;
  }
}

/** Stable hash of a record, so a refetch can tell "same record" from "the provider changed it". */
export function recordHash(record) {
  const canon = (x) => {
    if (Array.isArray(x)) return x.map(canon);
    if (x && typeof x === 'object' && !(x instanceof Date)) {
      return Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon(x[k])]));
    }
    return x;
  };
  return createHash('sha256').update(JSON.stringify(canon(record))).digest('hex');
}

/**
 * Build a `artwork_source_records` row. `record` is the provider's response, verbatim (parsed JSON objects; for
 * Commons the page object plus the linked MediaInfo and Wikidata entities, see fetchCommonsRecords).
 */
export function makeSourceRecord({ provider, identifier, record, api_url = null, status = 'ok', error = null, fetched_by, fetched_at = new Date(), holder = null }) {
  if (!provider || !identifier) throw new Error('makeSourceRecord: provider and identifier are required');
  if (!fetched_by) throw new Error('makeSourceRecord: fetched_by (the script) is required');
  if (status === 'ok' && (record == null || typeof record !== 'object')) throw new Error('makeSourceRecord: an ok record needs the provider record');
  return {
    _id: recordId(provider, identifier),
    provider,
    identifier,
    record_url: recordUrl(provider, identifier),
    api_url,
    status,
    error,
    record: status === 'ok' ? record : null,
    record_sha256: status === 'ok' ? recordHash(record) : null,
    holder,
    fetched_at,
    fetched_by,
    fetcher_version: FETCHER_VERSION,
  };
}

/**
 * Upsert one record and link it to a book. A changed record keeps the previous hash and fetch time in `history`;
 * a failed refetch never overwrites a stored good record.
 */
export async function saveSourceRecord(db, doc, { bookId = null } = {}) {
  const col = db.collection(COLLECTION);
  const now = new Date();
  const prev = await col.findOne({ _id: doc._id }, { projection: { status: 1, record_sha256: 1, fetched_at: 1 } });
  const addBook = bookId ? { $addToSet: { book_ids: String(bookId) } } : {};
  if (doc.status !== 'ok' && prev?.status === 'ok') {
    await col.updateOne({ _id: doc._id }, { $set: { last_error: doc.error, last_error_at: now, updated_at: now }, ...addBook });
    return 'kept';
  }
  const update = { $set: { ...doc, updated_at: now }, $setOnInsert: { created_at: now }, ...addBook };
  delete update.$set._id;
  if (prev?.record_sha256 && prev.record_sha256 !== doc.record_sha256) {
    update.$push = { history: { $each: [{ record_sha256: prev.record_sha256, fetched_at: prev.fetched_at }], $slice: -10 } };
  }
  await col.updateOne({ _id: doc._id }, update, { upsert: true });
  return !prev ? 'inserted' : prev.record_sha256 === doc.record_sha256 ? 'unchanged' : 'updated';
}

// ── fetchers ───────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function httpJson(url, { method = 'GET', body = null, accept = 'application/json', headers = {}, tries = 4, timeoutMs = 30000 } = {}) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        method,
        body,
        headers: { 'User-Agent': UA, Accept: accept, ...headers, ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 404 || res.status === 410) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
      if (res.status === 429 || res.status >= 500) {
        last = `HTTP ${res.status}`;
        const ra = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 60) * 1000 : 2000 * 2 ** i);
        continue;
      }
      if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
      return { ok: true, json: await res.json() };
    } catch (e) {
      last = e.message;
      await sleep(1500 * 2 ** i);
    }
  }
  return { ok: false, status: 0, error: last || 'failed' };
}

const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
/** Wikidata properties kept verbatim: instance, creator, collection, inventory no., location, inception, title, copyright status. */
export const WIKIDATA_PROPS = ['P31', 'P170', 'P195', 'P217', 'P276', 'P571', 'P1476', 'P6216'];

async function mwPost(api, params) {
  const body = new URLSearchParams({ format: 'json', formatversion: '2', maxlag: '10', ...params });
  // Replica lag spikes last minutes (2026-11-30: 10 s+ for ~15 min). Wait it out, up to ~15 min, rather than turn a
  // whole batch of 50 into errors; a rerun retries any error anyway.
  for (let i = 0; i < 60; i++) {
    const r = await httpJson(api, { method: 'POST', body });
    if (r.ok && r.json?.error?.code === 'maxlag') { await sleep(15000); continue; }
    return r;
  }
  return { ok: false, error: 'maxlag' };
}

async function wbEntities(api, ids, props) {
  const out = {};
  for (let i = 0; i < ids.length; i += 50) {
    const r = await mwPost(api, { action: 'wbgetentities', ids: ids.slice(i, i + 50).join('|'), props, languages: 'en' });
    if (!r.ok) throw new Error(`wbgetentities ${api}: ${r.error}`);
    Object.assign(out, r.json.entities || {});
  }
  return out;
}

/**
 * Fetch up to 50 Commons files in one round: the page (imageinfo with extmetadata in English, the current wikitext
 * revision), its MediaInfo (structured data), and the Wikidata item the file depicts with the labels its creator and
 * collection statements need. Returns Map<requested title, { status, record?, api_url, error? }>.
 */
export async function fetchCommonsRecords(titles) {
  const result = new Map();
  if (!titles.length) return result;
  const params = {
    action: 'query', prop: 'imageinfo|revisions', redirects: '1',
    iiprop: 'extmetadata|url|sha1|size|mime', iiextmetadatalanguage: 'en',
    rvprop: 'content|ids|timestamp', rvslots: 'main', titles: titles.join('|'),
  };
  const r = await mwPost(COMMONS_API, params);
  const apiUrl = `${COMMONS_API}?action=query&prop=imageinfo|revisions&iiprop=extmetadata|url|sha1|size|mime&iiextmetadatalanguage=en&rvprop=content|ids|timestamp&rvslots=main&redirects=1&titles=`;
  if (!r.ok) {
    for (const t of titles) result.set(t, { status: 'error', error: r.error });
    return result;
  }
  const q = r.json.query || {};
  const alias = new Map();
  for (const n of q.normalized || []) alias.set(n.from, n.to);
  for (const n of q.redirects || []) alias.set(n.from, n.to);
  const resolve = (t) => { let x = t; for (let i = 0; i < 3 && alias.has(x); i++) x = alias.get(x); return x; };
  const pages = new Map((q.pages || []).map((p) => [p.title, p]));

  const mids = (q.pages || []).filter((p) => p.pageid).map((p) => `M${p.pageid}`);
  const mediainfo = mids.length ? await wbEntities(COMMONS_API, mids, 'claims') : {};

  // The Wikidata item: the Artwork template's own `wikidata=` first, then structured data P6243 (digital representation of).
  const qidFor = new Map();
  for (const p of q.pages || []) {
    const wt = p.revisions?.[0]?.slots?.main?.content || '';
    let qid = wt.match(/\|\s*wikidata\s*=\s*(Q\d+)/i)?.[1] || null;
    if (!qid) {
      const st = (mediainfo[`M${p.pageid}`]?.statements || mediainfo[`M${p.pageid}`]?.claims || {}).P6243?.[0];
      qid = st?.mainsnak?.datavalue?.value?.id || null;
    }
    if (qid) qidFor.set(p.title, qid);
  }
  const qids = [...new Set(qidFor.values())];
  const entitiesFull = qids.length ? await wbEntities(WIKIDATA_API, qids, 'claims|labels') : {};
  const entities = {};
  const refQids = new Set();
  for (const [qid, e] of Object.entries(entitiesFull)) {
    if (e.missing !== undefined) continue;
    const claims = {};
    for (const pid of WIKIDATA_PROPS) if (e.claims?.[pid]) claims[pid] = e.claims[pid];
    entities[qid] = { id: qid, labels: e.labels?.en ? { en: e.labels.en } : {}, claims };
    for (const pid of ['P170', 'P195']) for (const st of claims[pid] || []) {
      const id = st.mainsnak?.datavalue?.value?.id; if (id) refQids.add(id);
    }
  }
  // `{{Institution|wikidata=Q…}}` names the holder by item, so its label is needed too.
  for (const p of q.pages || []) {
    const m = (p.revisions?.[0]?.slots?.main?.content || '').match(/\{\{\s*Institution\s*\|\s*wikidata\s*=\s*(Q\d+)/i);
    if (m) refQids.add(m[1]);
  }
  const labelEntities = refQids.size ? await wbEntities(WIKIDATA_API, [...refQids], 'labels') : {};
  const labels = {};
  for (const [id, e] of Object.entries(labelEntities)) if (e.labels?.en?.value) labels[id] = e.labels.en.value;

  for (const t of titles) {
    const page = pages.get(resolve(t));
    if (!page || page.missing || page.invalid) {
      result.set(t, { status: 'missing', error: 'no such Commons file', api_url: apiUrl + encodeURIComponent(t) });
      continue;
    }
    const qid = qidFor.get(page.title) || null;
    const ents = {};
    if (qid && entities[qid]) ents[qid] = entities[qid];
    const usedLabels = {};
    const relevant = new Set();
    for (const e of Object.values(ents)) for (const pid of ['P170', 'P195']) for (const st of e.claims[pid] || []) relevant.add(st.mainsnak?.datavalue?.value?.id);
    const instQ = (page.revisions?.[0]?.slots?.main?.content || '').match(/\{\{\s*Institution\s*\|\s*wikidata\s*=\s*(Q\d+)/i)?.[1];
    if (instQ) relevant.add(instQ);
    for (const id of relevant) if (id && labels[id]) usedLabels[id] = labels[id];
    result.set(t, {
      status: 'ok',
      api_url: apiUrl + encodeURIComponent(t),
      resolved_title: page.title,
      record: {
        page,
        mediainfo: mediainfo[`M${page.pageid}`] || null,
        wikidata_qid: qid,
        wikidata: ents,
        labels: usedLabels,
      },
    });
  }
  return result;
}

/** One museum record. Returns { status, record?, api_url, error? }. */
export async function fetchMuseumRecord(provider, identifier, ctx = {}) {
  const id = encodeURIComponent(identifier);
  let apiUrl;
  switch (provider) {
    case 'met':
      // The Met's API sits behind a bot wall that answers 403 to datacenter IPs (2026-11-30, gex45). The Met's own
      // open-access CSV is the same catalogue; when the caller loaded it (loadMetCsv), the row is the record.
      if (ctx.metObjects) {
        const row = ctx.metObjects.get(String(identifier));
        if (!row) return { status: 'missing', error: 'Object ID not in MetObjects.csv', api_url: ctx.metSource || null };
        return { status: 'ok', record: { row, csv: ctx.metSource }, api_url: ctx.metSource };
      }
      apiUrl = `https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`; break;
    case 'aic': apiUrl = `https://api.artic.edu/api/v1/artworks/${id}`; break;
    case 'cleveland': apiUrl = `https://openaccess-api.clevelandart.org/api/artworks/${id}`; break;
    case 'wellcome': apiUrl = `https://api.wellcomecollection.org/catalogue/v2/works/${id}?include=identifiers,items,holdings,subjects,genres,contributors,production,notes,languages`; break;
    case 'getty': apiUrl = `https://data.getty.edu/museum/collection/object/${id}`; break;
    case 'yale': apiUrl = `https://manifests.collections.yale.edu/yuag/obj/${id}`; break;
    case 'rijksmuseum': {
      const searchUrl = `https://data.rijksmuseum.nl/search/collection?objectNumber=${id}`;
      const s = await httpJson(searchUrl, { accept: 'application/ld+json' });
      if (!s.ok) return { status: s.status === 404 ? 'missing' : 'error', error: s.error, api_url: searchUrl };
      const objId = s.json.orderedItems?.[0]?.id;
      if (!objId) return { status: 'missing', error: `object number ${identifier} not in Linked Art search`, api_url: searchUrl };
      const o = await httpJson(objId, { accept: 'application/ld+json' });
      if (!o.ok) return { status: 'error', error: o.error, api_url: objId };
      const ids = (o.json.identified_by || []).filter((x) => x.type === 'Identifier').map((x) => x.content);
      if (ids.length && !ids.includes(identifier)) return { status: 'error', error: `record identifies as ${ids.join('/')}, not ${identifier}`, api_url: objId };
      return { status: 'ok', record: { json: o.json, search_url: searchUrl }, api_url: objId };
    }
    case 'nga': {
      // NGA has no live API: the open-data CSVs are the record (loaded by the caller, see loadNgaCsv).
      const row = ctx.ngaObjects?.get(String(identifier));
      if (!row) return { status: 'missing', error: 'objectid not in NGA opendata objects.csv', api_url: ctx.ngaSource || null };
      return { status: 'ok', record: { row, image_row: ctx.ngaImages?.get(String(identifier)) || null, csv: ctx.ngaSource }, api_url: ctx.ngaSource };
    }
    default:
      return { status: 'unsupported', error: `no fetcher for ${provider}` };
  }
  const r = await httpJson(apiUrl, {
    accept: provider === 'getty' ? 'application/ld+json' : 'application/json',
    // AIC's edge refuses a request without its own header (403 behind Cloudflare otherwise).
    headers: provider === 'aic' ? { 'AIC-User-Agent': UA } : {},
  });
  if (!r.ok) return { status: r.status === 404 || r.status === 410 ? 'missing' : 'error', error: r.error, api_url: apiUrl };
  if (provider === 'met' && r.json?.message) return { status: 'missing', error: r.json.message, api_url: apiUrl };
  return { status: 'ok', record: { json: r.json }, api_url: apiUrl };
}

/**
 * Minimal RFC 4180 CSV parser (NGA's opendata files quote fields with embedded newlines). `keep(obj)` filters rows
 * as they are parsed, so a 340 MB file (MetObjects.csv) never holds every row as an object at once.
 */
export function parseCsv(text, { keep = null } = {}) {
  const out = [];
  let head = null;
  let row = [], field = '', q = false;
  const end = () => {
    row.push(field); field = '';
    if (!head) head = row.map((h, i) => (i === 0 ? h.replace(/^\uFEFF/, '') : h));
    else if (row.length > 1) {
      const obj = Object.fromEntries(head.map((h, i) => [h, row[i] ?? '']));
      if (!keep || keep(obj)) out.push(obj);
    }
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') end();
    else if (c !== '\r') field += c;
  }
  if (field || row.length) end();
  return out;
}
