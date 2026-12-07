/**
 * wikidata-work-match.mjs — author-anchored title matching of one of our WORK CLUSTERS against an
 * author's Wikidata works, plus the Wikidata reads it needs (#1704, plan #1689). Pure matching + read-only HTTP.
 *
 * PRIOR ART: scripts/analysis/resolve-work-ids-wikidata.mjs — the per-BOOK matcher this generalises. Its
 * tokenizer, STOP and GENERIC lists, container skips and tie demotion are copied here VERBATIM so a cluster
 * scored with arm `en` is scored exactly as that script scores a book; it reads only books with no work_id
 * and runs at import time, so it cannot be imported. scripts/audit/work-id-qid-class.mjs — the work/edition
 * class sets (WORK_CLASSES / EDITION_CLASSES below are its sets, copied). Switching the old script onto this
 * module is a separate change, deliberately not made here.
 *
 * Two things differ from the per-book script, both by design:
 *   - names: a work can be matched by more than its English label (arms below), each name scored separately;
 *   - unit: a cluster has several titles (its work_title and every book's title), each scored separately;
 *     a work's score is its best (title, name) pair. Titles are never pooled into one token bag, which would
 *     let words from two different books add up to a containment neither title has.
 *
 * Tiers (fixed 2026-12-03 before any judge result was read, #1704):
 *   HIGH    best containment >= 0.8, untied                              (the per-book script's HIGH rule)
 *   MEDIUM  0.5 <= containment < 0.8 with >= 2 shared tokens, untied
 *   LOW     anything else with >= 1 shared token, including every tie (`ambiguous` lists the tied QIDs)
 * A second HIGH rule, HIGH2 = HIGH with >= 2 shared tokens, was fixed the same day, still before any judge
 * result, after the negative control's only HIGHs all came from labels that reduce to ONE token ("Ars Brevis" →
 * `brevis`, "95 Theses" → `theses`, "De Oratore" → `oratore`). The scorer reports both; HIGH stays the primary.
 * The per-book script's own MEDIUM branch ("cont >= 0.8 and a single GENERIC token") is unreachable there: an
 * all-GENERIC label is skipped before scoring. MEDIUM here is therefore a new rule, not that one.
 */
export const UA = 'SourceLibrary-work-resolver/1.0 (https://sourcelibrary.org; team@sourcelibrary.org)';

// ---- verbatim from resolve-work-ids-wikidata.mjs ----
export const deacc = (s) => (s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
export const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'on', 'with', 'to', 'in', 'de', 'book', 'books', 'vol', 'volume', 'part', 'complete', 'selected', 'edition', 'trans', 'translation', 'his', 'her']);
export const GENERIC = new Set(['letters', 'poems', 'poem', 'life', 'lives', 'works', 'fragments', 'fragment', 'history', 'hymns', 'odes', 'epistles', 'dialogues', 'treatise', 'commentary', 'speeches', 'orations', 'elegies', 'epigrams', 'opera', 'tragoediae', 'comoediae', 'fabulae', 'opuscula', 'carmina', 'poetae', 'poetica']);
export const tok = (t) => new Set(deacc(t).replace(/[\(\[].*?[\)\]]/g, ' ').split(/ [—–-] |:| with | trans| edited/)[0]
  .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 3 && !STOP.has(w)));
export const CONTAINER_RE = /with an english translation|amddiffyniad|^opera |^the works of|collected works|complete works/i;
export const Q_EDITION = 'Q3331189';
// ---- verbatim from scripts/audit/work-id-qid-class.mjs ----
export const EDITION_CLASSES = new Set(['Q3331189', 'Q1789489', 'Q57933693', 'Q216665', 'Q7553', 'Q21112633', 'Q1346592', 'Q87167', 'Q48498',
  'Q125309905', 'Q1238720', 'Q213924']);

/** The names a work is matched by, cumulative per arm. `en` is the per-book script's behaviour. */
export const ARMS = ['en', 'en+la', 'en+la+alias', 'en+la+alias+p1476'];
export function namesFor(w, arm) {
  const out = [];
  if (w.en) out.push(w.en);
  if (arm === 'en') return out;
  if (w.la) out.push(w.la);
  if (arm === 'en+la') return out;
  out.push(...(w.aliases || []));
  if (arm === 'en+la+alias') return out;
  out.push(...(w.p1476 || []));
  return [...new Set(out)];
}

/** Token set of a work name after the container skips, or null when the name may not be matched on. */
function nameTokens(name, aTok) {
  const wtt = new Set([...tok(name)].filter((x) => !aTok.has(x)));
  if (!wtt.size) return null;
  if ([...wtt].every((x) => GENERIC.has(x))) return null;
  if (wtt.has('fragments') || wtt.has('fragment')) return null;
  if (CONTAINER_RE.test(name)) return null;
  return wtt;
}

/**
 * Score one cluster against one author's candidate works.
 * @param {string[]} titles   the cluster's titles (work_title + book titles)
 * @param {object[]} works    [{qid, en, la, aliases[], p1476[]}] — edition-class items already removed
 * @param {Set} aTok          author-name tokens to strip (the anchor fixes the author already)
 * @param {string} arm        one of ARMS
 * @returns {{tier:'HIGH'|'MEDIUM'|'LOW'|null, qid?, cont?, inter?, name?, title?, ambiguous?}}
 */
export function matchCluster(titles, works, aTok, arm) {
  const bts = titles.map((t) => [t, new Set([...tok(t)].filter((x) => !aTok.has(x)))]).filter(([, s]) => s.size);
  const scored = [];
  for (const w of works) {
    let best = null;
    for (const name of namesFor(w, arm)) {
      const wtt = nameTokens(name, aTok);
      if (!wtt) continue;
      for (const [t, bt] of bts) {
        let inter = 0; for (const x of wtt) if (bt.has(x)) inter++;
        const cont = inter / wtt.size;
        if (!best || cont > best.cont || (cont === best.cont && inter > best.inter)) best = { qid: w.qid, cont, inter, name, title: t };
      }
    }
    if (best && best.inter > 0) scored.push(best);
  }
  if (!scored.length) return { tier: null };
  scored.sort((a, b) => b.cont - a.cont || b.inter - a.inter);
  const top = scored[0];
  const tied = scored.filter((s) => s.qid !== top.qid && s.cont === top.cont && s.inter === top.inter);
  const r = { qid: top.qid, cont: +top.cont.toFixed(3), inter: top.inter, name: top.name, title: top.title };
  if (tied.length) return { ...r, tier: 'LOW', ambiguous: [top.qid, ...tied.map((t) => t.qid)] };
  if (top.cont >= 0.8) return { ...r, tier: 'HIGH' };
  if (top.cont >= 0.5 && top.inter >= 2) return { ...r, tier: 'MEDIUM' };
  return { ...r, tier: 'LOW' };
}

// ---- Wikidata reads: at most one request a second, backoff on 429/5xx, failures returned, never swallowed ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;
async function politeFetch(url, opts = {}, { tries = 5, minGapMs = 1100 } = {}) {
  let err;
  for (let a = 0; a < tries; a++) {
    const wait = lastCall + minGapMs - Date.now(); if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    try {
      const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) }, signal: AbortSignal.timeout(90000) });
      if (r.ok) return r;
      err = new Error(`HTTP ${r.status}`);
      if (![429, 500, 502, 503, 504].includes(r.status)) throw err;
      const ra = +r.headers.get('retry-after') || 0;
      await sleep(Math.max(ra * 1000, 5000 * 2 ** a));
    } catch (e) { err = e; if (/HTTP 4(?!29)/.test(e.message)) throw e; await sleep(5000 * 2 ** a); }
  }
  throw err;
}

export async function sparql(query) {
  const r = await politeFetch('https://query.wikidata.org/sparql', {
    method: 'POST', headers: { Accept: 'application/sparql-results+json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ query, format: 'json' }),
  });
  return (await r.json()).results.bindings;
}

/** Every P50 item of each author, flagged when it is edition-class (the per-book script's P279* filter).
 *  A batch that fails is split in half and retried down to single authors; only a single author that still
 *  fails is recorded as failed (WDQS times out on a batch holding one prolific author, not on the others). */
export async function authorItems(authorQids, { batch = 40, log = () => {} } = {}) {
  const items = new Map();
  const failed = [];
  let done = 0;
  async function one(b) {
    const q = `SELECT ?author ?w ?ed WHERE { VALUES ?author { ${b.map((x) => `wd:${x}`).join(' ')} }
      ?w wdt:P50 ?author . BIND(EXISTS { ?w wdt:P31/wdt:P279* wd:${Q_EDITION} } AS ?ed) }`;
    try {
      const rows = await sparql(q);
      for (const x of b) items.set(x, []);
      for (const row of rows) items.get(row.author.value.split('/').pop())?.push({ qid: row.w.value.split('/').pop(), edition: row.ed.value === 'true' });
      done += b.length;
    } catch (e) {
      if (b.length > 1) { await one(b.slice(0, b.length >> 1)); await one(b.slice(b.length >> 1)); }
      else { failed.push({ authors: b, err: e.message }); done += 1; }
    }
    log(`authors ${done}/${authorQids.length}${failed.length ? ` failed ${failed.length}` : ''}`);
  }
  for (let i = 0; i < authorQids.length; i += batch) await one(authorQids.slice(i, i + batch));
  return { items, failed };
}

const claimIds = (e, p) => (e?.claims?.[p] || []).map((c) => c.mainsnak?.datavalue?.value?.id).filter(Boolean);
const claimTime = (e, p) => (e?.claims?.[p] || []).map((c) => c.mainsnak?.datavalue?.value?.time).filter(Boolean).map((t) => t.replace(/^\+/, '').slice(0, 4));
/** Compact entity records for QIDs: labels/aliases (en, la), description, P31, P50, P629, P1476, dates. */
export async function entities(qids, { log = () => {} } = {}) {
  const out = new Map(); const failed = [];
  for (let i = 0; i < qids.length; i += 50) {
    const ids = qids.slice(i, i + 50);
    try {
      const r = await politeFetch('https://www.wikidata.org/w/api.php?' + new URLSearchParams({ action: 'wbgetentities', ids: ids.join('|'),
        props: 'labels|aliases|descriptions|claims', languages: 'en|la', format: 'json' }));
      const ents = (await r.json()).entities || {};
      for (const [id, e] of Object.entries(ents)) {
        if (e.missing !== undefined) { out.set(id, { qid: id, missing: true }); continue; }
        out.set(id, {
          qid: id, redirect: e.redirects?.to || null,
          en: e.labels?.en?.value || null, la: e.labels?.la?.value || null,
          aliases: [...(e.aliases?.en || []), ...(e.aliases?.la || [])].map((a) => a.value),
          desc: e.descriptions?.en?.value || e.descriptions?.la?.value || null,
          p31: claimIds(e, 'P31'), p50: claimIds(e, 'P50'), p629: claimIds(e, 'P629'), p361: claimIds(e, 'P361'),
          p1476: (e.claims?.P1476 || []).map((c) => c.mainsnak?.datavalue?.value?.text).filter(Boolean),
          date: [...claimTime(e, 'P577'), ...claimTime(e, 'P571')][0] || null,
        });
      }
    } catch (err) { failed.push({ ids, err: err.message }); }
    log(`entities ${Math.min(i + 50, qids.length)}/${qids.length}${failed.length ? ` failed ${failed.length}` : ''}`);
  }
  return { ents: out, failed };
}
