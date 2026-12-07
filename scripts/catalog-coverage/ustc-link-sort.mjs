#!/usr/bin/env node
/**
 * Sort the scan links USTC lists for a set of editions (#1779): which library
 * each link really points at, whether we can import it today, whether it
 * answers, and whether `import_candidates` already holds the same object.
 *
 * PRIOR ART: scripts/catalog-coverage/harvest-ustc-holdings.mjs collects the links
 * and tallies USTC's own provider labels, which are unreliable (a Munich URN is
 * labelled "University and State Library of Saxony-Anhalt" in the March sample)
 * and spelled four ways for one library. scripts/iiif-discovery/sources/*.mjs map
 * a library's OWN catalogue to manifests, not a foreign link. src/lib/holdings-check.ts
 * parses some library URLs for dedup (`ourBookRef`, fingerprints) but does not
 * classify providers or derive manifests. None fits; the manifest patterns below are
 * the ones import_candidates rows already carry for each source.
 *
 * Steps (each reads the previous step's file; none writes to Mongo):
 *   sort        ustc_holdings rows for --sns-file  →  <out>/links.jsonl (one row per link)
 *               and <out>/editions.jsonl (one row per number asked, with its status). The
 *               catalogue fields (title, author, place, printer, imprint, year) come from OUR
 *               copy of the catalogue, Postgres `ustc_editions` (read-only), not from the page;
 *               the page's fields are the fallback only where the table has no row (Derek,
 *               2026-12-03). `meta_source` says which.
 *   check       GET each OPEN link once (≤ 1 request/s per host, redirects followed),
 *               fills link_status / final_url, and derives the manifest where only the
 *               redirect target names the object (Berlin, Göttingen, e-rara DOIs)
 *   candidates  looks each derived object up in import_candidates (read-only)
 *   daily       one summary line for the standing harvest unit (ustc-links-1779): numbers
 *               asked in the last --hours (default 24) under --run, found with a link, open
 *               links by library, refused; appended to --log (a systemd timer runs it daily)
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-link-sort.mjs sort --sns-file=sns.txt --out=DIR
 *   node scripts/catalog-coverage/ustc-link-sort.mjs check --out=DIR
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-link-sort.mjs candidates --out=DIR
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-link-sort.mjs daily --run=ustc-links-1779 --log=FILE
 */
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { createClient } from '@supabase/supabase-js';
import { habFacsimileUrl, wlbMetsUrl, slubMetsUrl } from '../lib/derived-manifest.mjs';
import { fetchMindingErara, isEraraUrl } from '../lib/erara-fetch.mjs';

const argVal = (name) => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const STEP = process.argv[2];
const OUT = argVal('out');
// The repo's one identity for library servers (#7771). This script never contacts USTC.
const UA = 'SourceLibrary/1.0 (https://sourcelibrary.org; derek@sourcelibrary.org) ustc-link-check';

// ── Classes ─────────────────────────────────────────────────────────────────
// importable   open, and code in this repo already turns the object into a IIIF manifest
//              (a wave source in import_candidates or an /api/import route)
// blocked      open, importer exists, but the host refuses our boxes (Gallica, BNE: 403)
// adapter      open scan, no manifest resolver in the repo yet
// paywalled    EEBO / ProQuest / Early European Books
// google       Google Books
// other        a catalogue record, a broken link, or something that is not a scan
export const CLASSES = ['importable', 'blocked', 'adapter', 'paywalled', 'google', 'other'];

const BSB_MANIFEST = id => `https://api.digitale-sammlungen.de/iiif/presentation/v2/${id}/manifest`;
const ERARA_MANIFEST = id => `https://www.e-rara.ch/i3f/v21/${id}/manifest`;
const SBB_MANIFEST = ppn => `https://content.staatsbibliothek-berlin.de/dc/${ppn}/manifest`;
const GOE_MANIFEST = ppn => `https://manifests.sub.uni-goettingen.de/iiif/presentation/${ppn}/manifest`;
const HD_MANIFEST = id => `https://digi.ub.uni-heidelberg.de/diglit/iiif/${id}/manifest.json`;
const ONB_MANIFEST = id => `https://iiif.onb.ac.at/presentation/ABO/${id}/manifest/`;
const VAT_MANIFEST = id => `https://digi.vatlib.it/iiif/${id}/manifest.json`;
const IA_MANIFEST = id => `https://iiif.archive.org/iiif/${id}/manifest.json`;
const GALLICA_MANIFEST = ark => `https://gallica.bnf.fr/iiif/${ark}/manifest.json`;
// HAB: manuscripts have IIIF manifests; printed books (drucke, inkunabeln, …) only a facsimile.xml image list,
// which scripts/lib/derived-manifest.mjs turns into a manifest at every fetch (#1873).
const HAB_MSS_MANIFEST = id => `https://iiif.hab.de/object/mss_${id}/manifest`;
const HAB_IMPORTER = 'scripts/catalog-coverage/ustc-link-import.mjs (source hab; prints via scripts/lib/derived-manifest.mjs)';
/** A diglib.hab.de link → the importable fields, or null when it names no object. Pure. */
export function habLink(url) {
  const mss = /^https?:\/\/diglib\.hab\.de\/mss\/([^/?#]+)/i.exec(url);
  if (mss) return { provider: 'hab', class: 'importable', importer: HAB_IMPORTER, source: 'hab', source_id: `mss/${mss[1]}`, manifest_url: HAB_MSS_MANIFEST(mss[1]) };
  const f = habFacsimileUrl(url);
  if (f) return { provider: 'hab', class: 'importable', importer: HAB_IMPORTER, source: 'hab', source_id: `${f.collection}/${f.object}`, manifest_url: f.url };
  return null;
}
// ULB Düsseldorf (Visual Library; digital.ub.uni-duesseldorf.de now redirects to digital.ulb.hhu.de, #1873).
const DUS_MANIFEST = id => `https://digital.ulb.hhu.de/i3f/v20/${id}/manifest`;
const DUS_IMPORTER = 'scripts/catalog-coverage/ustc-link-import.mjs (source duesseldorf)';
/** The Visual Library object id in a Düsseldorf URL or page (/id/N, /titleinfo/N, /i3f/v20/N), or null. Pure. */
export function duesseldorfId(text) {
  const m = /\/(?:id|titleinfo|i3f\/v2\d)\/(\d{4,})\b/.exec(String(text || ''));
  return m ? m[1] : null;
}

// WLB Stuttgart and SLUB Dresden: the manifest URL is the library's METS, which
// scripts/lib/derived-manifest.mjs turns into a manifest at every fetch (#1873).
const METS_IMPORTER = src => `scripts/catalog-coverage/ustc-link-import.mjs (source ${src}; METS via scripts/lib/derived-manifest.mjs)`;
/** The SLUB record id (PPN) in a digital.slub-dresden.de URL or page (/id<PPN>, /ppn<PPN>, OAI id-<PPN>), or null. Pure. */
export function slubId(text) {
  const m = /digital\.slub-dresden\.de\/(?:id|ppn)([0-9]{6,}[0-9X])\b/i.exec(String(text || ''))
    || /oai:de:slub-dresden:db:id-([0-9]{6,}[0-9X])\b/i.exec(String(text || ''));
  return m ? m[1].toUpperCase() : null;
}

/** The WLB record id `bsz<PPN>` in a purl or a digibib URN (whose last character is the URN check digit). Pure. */
export function wlbPpn(text) {
  const t = String(text || '');
  const purl = /\/purl\/(bsz[0-9]{8,}[0-9X])\b/i.exec(t);
  if (purl) return purl[1].toLowerCase();
  const urn = /urn:nbn:de:bsz:24-digibib-(bsz[0-9]{8,}[0-9X])[0-9]\b/i.exec(t);
  return urn ? urn[1].toLowerCase() : null;
}

/** Where an NBN URN points, by its namespace (the DNB's assignment of sub-namespaces to libraries). */
function nbnProvider(urn) {
  const u = urn.toLowerCase();
  const bsb = /bvb:12-(bsb\d{8})/.exec(u);
  if (bsb) return { provider: 'bsb', id: bsb[1] };
  if (u.includes('de:gbv:3:')) return { provider: 'halle' };
  if (u.includes('de:gbv:ha33')) return { provider: 'halle-francke' };
  if (u.includes('de:gbv:23')) return { provider: 'hab' };
  if (u.includes('de:gbv:7')) return { provider: 'goettingen' };
  if (u.includes('de:gbv:9')) return { provider: 'greifswald' };
  if (u.includes('de:gbv:28')) return { provider: 'rostock' };
  if (u.includes('de:gbv:32')) return { provider: 'weimar' };
  if (u.includes('de:bvb:29')) return { provider: 'erlangen' };
  if (u.includes('de:bvb:')) return { provider: 'bavaria-other' };
  if (u.includes('de:urmel')) return { provider: 'jena' };
  if (u.includes('de:hbz:061')) return { provider: 'duesseldorf' };
  if (u.includes('de:hbz:')) return { provider: 'nrw-other' };
  if (u.includes('de:kobv:')) return { provider: 'berlin-brandenburg-other' };
  if (u.includes('de:bsz:14')) return { provider: 'slub' };
  if (u.includes('de:bsz:24')) return { provider: 'wlb-stuttgart' };
  if (u.includes('de:bsz:')) return { provider: 'bsz-other' };
  if (u.includes('de:hebis:')) return { provider: 'hessen-other' };
  if (u.includes('de:tuda') || u.includes('ulbd')) return { provider: 'darmstadt' };
  if (u.startsWith('urn:nbn:fi')) return { provider: 'finland' };
  if (u.startsWith('urn:nbn:nl') || u.startsWith('urn:gvn')) return { provider: 'kb-nl' };
  if (u.startsWith('urn:nbn:ch')) return { provider: 'swiss-other' };
  return { provider: 'nbn-other' };
}

/**
 * One link → { provider, class, importer?, manifest_url?, source?, source_id?, needs_redirect? }.
 * Pure. The provider is folded from the URL, never from USTC's label.
 */
export function foldLink(rawUrl) {
  const url = String(rawUrl || '').trim().replace(/\s.*$/, '');   // "…/content $z Jagiellonska…" → the URL
  let u;
  try { u = new URL(url); } catch { return { provider: 'unparseable', class: 'other' }; }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const full = decodeURIComponent(url);

  if (/proquest\.com$/.test(host) || /chadwyck/.test(host) || /eebo/.test(host)) return { provider: 'proquest-eebo', class: 'paywalled' };
  if (/^books\.google\./.test(host) || host === 'play.google.com') return { provider: 'google-books', class: 'google' };

  // Munich: URN resolvers, the old daten.* viewer, the new viewer, OPACplus.
  const bsb = /\b(bsb\d{8})\b/.exec(full);
  if (bsb && (/mdz|digitale-sammlungen|bsb-muenchen|nbn-resolving/.test(host))) {
    return { provider: 'bsb', class: 'importable', importer: 'scripts/iiif-discovery/import-wave.mjs (source bsb); /api/import/mdz', source: 'bsb', source_id: bsb[1], manifest_url: BSB_MANIFEST(bsb[1]) };
  }
  if (/nbn-resolving\.(de|org)$/.test(host)) {
    const urn = /urn:nbn:[^&\s]+|urn=([^&\s]+)/i.exec(full);
    const p = nbnProvider(urn ? (urn[1] || urn[0]) : full);
    if (p.provider === 'goettingen') return { provider: 'goettingen', class: 'importable', importer: 'import-wave.mjs (source goettingen)', source: 'goettingen', needs_redirect: true };
    if (p.provider === 'wlb-stuttgart') {
      const mets = wlbMetsUrl(full);
      if (mets) return { provider: 'wlb-stuttgart', class: 'importable', importer: METS_IMPORTER('wlb-stuttgart'), source: 'wlb-stuttgart', source_id: wlbPpn(full), manifest_url: mets };
    }
    if (p.provider === 'slub') return { provider: 'slub', class: 'importable', importer: METS_IMPORTER('slub'), source: 'slub', needs_redirect: true };
    if (p.provider === 'hab') return { provider: 'hab', class: 'importable', importer: HAB_IMPORTER, source: 'hab', needs_redirect: true };
    if (p.provider === 'duesseldorf') return { provider: 'duesseldorf', class: 'importable', importer: DUS_IMPORTER, source: 'duesseldorf', needs_redirect: true };
    return { provider: p.provider, class: 'adapter' };   // a URN names a digital object, so it is a scan somewhere
  }
  if (host === 'e-rara.ch') {
    const id = /titleinfo\/(\d+)/.exec(url) || /\/(?:view|structure|pageview)\/(\d+)/.exec(url);
    if (id) return { provider: 'e-rara', class: 'importable', importer: 'import-wave.mjs (source erara); /api/import/e-rara', source: 'erara', source_id: id[1], manifest_url: ERARA_MANIFEST(id[1]) };
    return { provider: 'e-rara', class: 'importable', importer: 'import-wave.mjs (source erara)', source: 'erara', needs_redirect: true };
  }
  if ((host === 'doi.org' || host === 'dx.doi.org') && /e-rara/i.test(url)) {
    return { provider: 'e-rara', class: 'importable', importer: 'import-wave.mjs (source erara)', source: 'erara', needs_redirect: true };
  }
  if (/staatsbibliothek-berlin\.de$/.test(host)) {
    const ppn = /PPN[0-9X]+/i.exec(url);
    if (ppn) return { provider: 'sbb', class: 'importable', importer: 'import-wave.mjs (source sbb); /api/import/sbb', source: 'sbb', manifest_url: SBB_MANIFEST(ppn[0].replace(/^ppn/i, 'PPN')) };
    return { provider: 'sbb', class: 'importable', importer: 'import-wave.mjs (source sbb); /api/import/sbb', source: 'sbb', needs_redirect: true };
  }
  if (/sub\.uni-goettingen\.de$/.test(host)) {
    const ppn = /PPN[0-9X]+(?:_[0-9A-Za-z]+)?/i.exec(url);
    if (ppn) return { provider: 'goettingen', class: 'importable', importer: 'import-wave.mjs (source goettingen)', source: 'goettingen', manifest_url: GOE_MANIFEST(ppn[0]) };
    return { provider: 'goettingen', class: 'importable', importer: 'import-wave.mjs (source goettingen)', source: 'goettingen', needs_redirect: true };
  }
  if (host === 'digi.ub.uni-heidelberg.de') {
    const id = /diglit\/([^/?#]+)/.exec(url);
    if (id) return { provider: 'heidelberg', class: 'importable', importer: 'import-wave.mjs (source heidelberg)', source: 'heidelberg', source_id: id[1], manifest_url: HD_MANIFEST(id[1]) };
  }
  if (host === 'data.onb.ac.at' || host === 'digital.onb.ac.at' || host === 'onb.digital') {
    const id = /(\+Z\d+)/.exec(full);
    if (id) return { provider: 'onb', class: 'importable', importer: '/api/import/onb', source: 'onb', source_id: id[1], manifest_url: ONB_MANIFEST(id[1]) };
    return { provider: 'onb', class: 'adapter' };
  }
  if (host === 'digi.vatlib.it') {
    const id = /\/view\/([^/?#]+)/.exec(url);
    if (id) return { provider: 'vatican', class: 'importable', importer: '/api/import/vatlib; harvest-vatican.mjs', source: 'vatican', source_id: id[1], manifest_url: VAT_MANIFEST(id[1]) };
  }
  if (host === 'archive.org') {
    const id = /\/details\/([^/?#]+)/.exec(url);
    if (id) return { provider: 'internet-archive', class: 'importable', importer: '/api/import/ia; import-wave.mjs (ia_language)', source: 'ia', source_id: id[1], manifest_url: IA_MANIFEST(id[1]) };
  }
  if (host === 'gallica.bnf.fr') {
    const ark = /(ark:\/12148\/[a-z0-9]+)/i.exec(url);
    return { provider: 'gallica', class: 'blocked', importer: '/api/import/gallica (403 to our boxes)', source: 'gallica', ...(ark ? { source_id: ark[1], manifest_url: GALLICA_MANIFEST(ark[1]) } : {}) };
  }
  if (host === 'diglib.hab.de') {
    const h = habLink(url);
    if (h) return h;
    return { provider: 'hab', class: 'adapter' };
  }
  if (host === 'digital.wlb-stuttgart.de') {
    const mets = wlbMetsUrl(full);
    if (mets) return { provider: 'wlb-stuttgart', class: 'importable', importer: METS_IMPORTER('wlb-stuttgart'), source: 'wlb-stuttgart', source_id: wlbPpn(full), manifest_url: mets };
    // /purl/bsz<PPN>: the METS name carries a URN check digit, so it is read off the viewer page in `check`.
    const ppn = wlbPpn(url);
    if (ppn) return { provider: 'wlb-stuttgart', class: 'importable', importer: METS_IMPORTER('wlb-stuttgart'), source: 'wlb-stuttgart', source_id: ppn, needs_redirect: true };
    return { provider: 'wlb-stuttgart', class: 'adapter' };
  }
  if (host === 'digital.slub-dresden.de' || host === 'sachsen.digital') {
    const id = slubId(full);
    if (id) return { provider: 'slub', class: 'importable', importer: METS_IMPORTER('slub'), source: 'slub', source_id: id, manifest_url: slubMetsUrl(id) };
    if (/\/werkansicht\/|\/werk\//.test(url)) return { provider: 'slub', class: 'importable', importer: METS_IMPORTER('slub'), source: 'slub', needs_redirect: true };
    return { provider: 'slub', class: 'adapter' };
  }
  if (host === 'digital.ub.uni-duesseldorf.de' || host === 'digital.ulb.hhu.de') {
    const id = duesseldorfId(url);
    if (id) return { provider: 'duesseldorf', class: 'importable', importer: DUS_IMPORTER, source: 'duesseldorf', source_id: id, manifest_url: DUS_MANIFEST(id) };
    return { provider: 'duesseldorf', class: 'adapter' };
  }
  if (/bne\.es$/.test(host)) return { provider: 'bne', class: 'blocked', importer: 'none (403 to our boxes)' };

  // Open scans with no resolver in the repo yet.
  const ADAPTER = [
    [/diglib\.hab\.de$/, 'hab'], [/bibliothek\.uni-halle\.de$/, 'halle'], [/slub-dresden\.de$/, 'slub'],
    [/uni-rostock\.de$/, 'rostock'], [/tu-darmstadt\.de$/, 'darmstadt'], [/klassik-stiftung\.de$/, 'weimar'],
    [/wlb-stuttgart\.de$/, 'wlb-stuttgart'], [/uni-duesseldorf\.de$/, 'duesseldorf'], [/uni-leipzig\.de$/, 'leipzig'],
    [/uni-jena\.de$|urmel/, 'jena'], [/resolver\.kb\.nl$|delpher\.nl$/, 'kb-nl'], [/bj\.uj\.edu\.pl$/, 'jagiellonian'],
    [/bibliotekacyfrowa\.pl$|polona\.pl$|\.pl$/, 'poland-other'], [/nkp\.cz$|vkol\.cz$|kramerius|digitalniknihovna\.cz$|manuscriptorium\.com$/, 'czech'],
    [/kansalliskirjasto\.fi$|urn\.fi$/, 'finland'], [/hathitrust\.org$/, 'hathitrust'], [/cervantesvirtual\.com$/, 'cervantes'],
    [/us\.es$/, 'sevilla'], [/ucm\.es$/, 'complutense'], [/derechoaragones\.es$/, 'aragon'], [/bvpb\.mcu\.es$|mcu\.es$/, 'bvpb'],
    [/alvin-portal\.org$/, 'alvin'], [/europeana\.eu$/, 'europeana'], [/internetculturale\.it$/, 'internet-culturale'],
    [/uni-muenchen\.de$/, 'lmu'], [/ub\.uni-frankfurt\.de$/, 'frankfurt'], [/uni-koeln\.de$/, 'koeln'],
    [/e-manuscripta\.ch$/, 'e-manuscripta'], [/uni-mannheim\.de$/, 'mannheim'], [/sachsen\.digital$/, 'slub'],
    [/uni-tuebingen\.de$/, 'tuebingen'], [/uni-augsburg\.de$/, 'augsburg'], [/uni-regensburg\.de$/, 'regensburg'],
    [/uni-wuerzburg\.de$/, 'wuerzburg'], [/thulb|jena/, 'jena'], [/lib\.cam\.ac\.uk$/, 'cambridge'], [/bodleian/, 'bodleian'],
    [/wellcomecollection\.org$/, 'wellcome'], [/bl\.uk$/, 'british-library'], [/kb\.se$/, 'kb-sweden'], [/kb\.dk$/, 'kb-denmark'],
    [/onb\.ac\.at$/, 'onb'], [/uibk\.ac\.at$/, 'innsbruck'], [/univie\.ac\.at$/, 'vienna-univ'], [/digitale-sammlungen\.de$/, 'bsb'],
    [/bnc\.cat$|mdc\.csuc\.cat$/, 'catalonia'], [/bnportugal\.gov\.pt$/, 'portugal'], [/digi\.ub\.uni-heidelberg/, 'heidelberg'],
    [/\.ugent\.be$|lib\.ugent/, 'ghent'], [/kuleuven\.be$/, 'leuven'], [/uliege\.be$|hdl\.handle\.net/, 'handle'],
    [/biblissima|bnf\.fr$/, 'bnf-other'], [/sbb\.berlin$/, 'sbb'], [/fondosdigitales/, 'sevilla'],
  ];
  if (host === 'hdl.handle.net' && /\/2027\//.test(url)) return { provider: 'hathitrust', class: 'adapter' };
  if (host === 'hdl.handle.net' && /\/2268\./.test(url)) return { provider: 'liege', class: 'adapter' };
  for (const [re, p] of ADAPTER) if (re.test(host)) return { provider: p, class: 'adapter' };

  // Catalogue records (OPACs), not scans.
  if (/record=b\d+|func=direct|\/F\/\?|opac|aleph|primo|catalog(ue)?\./i.test(url)) return { provider: `catalogue:${host}`, class: 'other' };
  return { provider: host, class: 'adapter', unknown_host: true };
}

// ── helpers ─────────────────────────────────────────────────────────────────
const readJsonl = f => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const writeJsonl = (f, rows) => fs.writeFileSync(f, rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));

async function mongo() {
  const client = new MongoClient(process.env.MONGODB_URI, { socketTimeoutMS: 120000 });
  await client.connect();
  return { client, db: client.db('bookstore') };
}

// ── sort ────────────────────────────────────────────────────────────────────
async function sort() {
  const sns = [...new Set(fs.readFileSync(argVal('sns-file'), 'utf8').split(/\s+/).filter(s => /^\d+$/.test(s)))];
  const { client, db } = await mongo();
  const rows = await db.collection('ustc_holdings').find({ ustc_sn: { $in: sns } }).toArray();
  await client.close();
  const by = new Map(rows.map(r => [r.ustc_sn, r]));
  // Our catalogue copy. sn is unique, so a chunk of 500 stays under the 1,000-row response cap.
  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const cat = new Map();
  for (let i = 0; i < sns.length; i += 500) {
    const { data, error } = await sb.from('ustc_editions')
      .select('sn,title,author_1,place,printer_1,imprint,year,language_1,type')
      .in('sn', sns.slice(i, i + 500).map(Number));
    if (error) throw new Error(`ustc_editions: ${error.message}`);
    for (const d of data) cat.set(String(d.sn), d);
  }
  const editions = [], links = [];
  // A rerun keeps what later steps found for a link it already listed.
  const LATER = ['link_status', 'final_url', 'link_ok', 'link_error', 'manifest_url', 'source_id', 'candidate', 'holdings'];
  const prev = new Map(readJsonl(path.join(OUT, 'links.jsonl')).map(l => [`${l.sn}|${l.url}`, l]));
  for (const sn of sns) {
    const r = by.get(sn);
    // A row from before #1779 has no status; it was written only when the page had copies or links.
    const status = !r ? 'never_asked' : r.status || ((r.digitisations || []).length ? 'links' : 'no_link');
    const c = cat.get(sn);
    editions.push({ sn, status, http_status: r?.http_status ?? null,
      ...(c ? { meta_source: 'ustc_editions', year: c.year ?? null, place: c.place || '', printer: c.printer_1 || '', imprint: c.imprint || '',
        title: c.title || '', author: c.author_1 || '', language_1: c.language_1 || '', type: c.type || '' }
        : { meta_source: r ? 'ustc_page' : null, year: r?.year ?? null, place: r?.place || '', printer: r?.edition?.printer_name_1 || '',
          imprint: r?.edition?.std_imprint || '', title: r?.title || '', author: r?.author || '', language_1: r?.edition?.language_1 || '' }),
      copies: r?.copies_count ?? null, links: (r?.digitisations || []).length });
    for (const d of r?.digitisations || []) {
      const row = { sn, provider_label: d.provider, url: d.url, ...foldLink(d.url) };
      const old = prev.get(`${sn}|${d.url}`);
      if (old) for (const k of LATER) if (old[k] !== undefined && row[k] === undefined) row[k] = old[k];
      links.push(row);
    }
  }
  fs.mkdirSync(OUT, { recursive: true });
  writeJsonl(path.join(OUT, 'editions.jsonl'), editions);
  writeJsonl(path.join(OUT, 'links.jsonl'), links);
  const tally = {};
  for (const l of links) tally[`${l.class}\t${l.provider}`] = (tally[`${l.class}\t${l.provider}`] || 0) + 1;
  const st = {};
  for (const e of editions) st[e.status] = (st[e.status] || 0) + 1;
  const meta = {};
  for (const e of editions) meta[e.meta_source] = (meta[e.meta_source] || 0) + 1;
  console.log(JSON.stringify({ editions: editions.length, status: st, meta_source: meta, links: links.length }, null, 1));
  for (const [k, v] of Object.entries(tally).sort((a, b) => b[1] - a[1])) console.log(`${v}\t${k}`);
  const unknown = links.filter(l => l.unknown_host);
  if (unknown.length) console.log('\nunknown hosts (classed adapter; check by eye):\n' + [...new Set(unknown.map(l => l.url))].slice(0, 40).join('\n'));
}

// ── check ───────────────────────────────────────────────────────────────────
const lastHit = new Map();
async function politeGet(url) {
  const host = (() => { try { return new URL(url).hostname; } catch { return '?'; } })();
  const wait = (lastHit.get(host) || 0) + 1000 - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastHit.set(host, Date.now());
  try {
    // A DOI that resolves to e-rara must not reach it past the door: follow the resolver by hand,
    // and send the e-rara hop through fetchMindingErara (#1868: 43 DOI links reached e-rara after
    // its stop had latched, because the door only sees the first URL).
    for (let hop = 0; hop < 5 && !isEraraUrl(url) && /(^|\.)doi\.org$/i.test(host); hop++) {
      const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30000), headers: { 'User-Agent': UA } });
      r.body?.cancel().catch(() => {});
      const loc = r.headers.get('location');
      if (!loc || r.status < 300 || r.status >= 400) break;
      url = new URL(loc, url).href;
      if (!/(^|\.)doi\.org$/i.test(new URL(url).hostname)) break;
    }
    // e-rara links go through the one door (v3#466): its rate, no retry, and a latched stop.
    const res = await fetchMindingErara(url, { redirect: 'follow', signal: AbortSignal.timeout(30000), headers: { 'User-Agent': UA } });
    const body = res.ok && /html|text/.test(res.headers.get('content-type') || '') ? (await res.text()).slice(0, 200000) : '';
    if (!body) res.body?.cancel().catch(() => {});
    return { status: res.status, final_url: res.url, body };
  } catch (e) {
    return { status: null, error: String(e?.message || e).slice(0, 160) };
  }
}

async function check() {
  const file = path.join(OUT, 'links.jsonl');
  const links = readJsonl(file);
  // --only=importable: check just the links an importer can take (the daily import pass, #1868).
  const only = argVal('only') ? argVal('only').split(',') : ['importable', 'blocked', 'adapter'];
  // --skip=e-rara: libraries not to ask at all (e-rara refuses our boxes: 403 and a latched stop on
  // 2026-12-05, v3#466; the daily pass does not probe it again every day).
  const skip = argVal('skip') ? argVal('skip').split(',') : [];
  let n = 0;
  for (const l of links) {
    // A link with an answer is not asked again; one with no answer (network error, a latched stop) is.
    if (!only.includes(l.class) || skip.includes(l.provider) || (l.link_status !== undefined && l.link_status !== null)) continue;
    const r = await politeGet(l.url);
    l.link_status = r.status; l.final_url = r.final_url || null; if (r.error) l.link_error = r.error; else delete l.link_error;
    l.link_ok = r.status != null && r.status < 400;
    // Objects whose id appears only after the redirect.
    if (l.needs_redirect && !l.manifest_url && r.final_url) {
      const f = r.final_url + ' ' + (r.body || '');
      if (l.provider === 'sbb') { const p = /PPN[0-9X]+/.exec(f); if (p) l.manifest_url = SBB_MANIFEST(p[0]); }
      if (l.provider === 'goettingen') { const p = /PPN[0-9X]+(?:_[0-9A-Za-z]+)?/.exec(r.final_url) || /PPN[0-9X]+(?:_[0-9A-Za-z]+)?/.exec(f); if (p) l.manifest_url = GOE_MANIFEST(p[0]); }
      if (l.provider === 'wlb-stuttgart') { const mets = wlbMetsUrl(f); if (mets) l.manifest_url = mets; }
      if (l.provider === 'slub') { const id = slubId(f); if (id) { l.source_id = id; l.manifest_url = slubMetsUrl(id); } }
      if (l.provider === 'hab') { const h = habLink(r.final_url); if (h) { l.source_id = h.source_id; l.manifest_url = h.manifest_url; } }
      if (l.provider === 'duesseldorf') { const id = duesseldorfId(r.final_url) || duesseldorfId(r.body); if (id) { l.source_id = id; l.manifest_url = DUS_MANIFEST(id); } }
      if (l.provider === 'e-rara') { const p = /titleinfo\/(\d+)/.exec(f) || /i3f\/v2\d\/(\d+)\//.exec(f); if (p) { l.source_id = p[1]; l.manifest_url = ERARA_MANIFEST(p[1]); } }
    }
    if (++n % 25 === 0) { writeJsonl(file, links); console.log(`${new Date().toISOString()} checked ${n}`); }
  }
  writeJsonl(file, links);
  const t = {};
  for (const l of links.filter(x => x.link_status !== undefined)) {
    const k = `${l.class}\t${l.provider}\t${l.link_ok ? 'ok' : 'fail'}`; t[k] = (t[k] || 0) + 1;
  }
  for (const [k, v] of Object.entries(t).sort()) console.log(`${v}\t${k}`);
  console.log('importable without a manifest after the redirect:', links.filter(l => l.class === 'importable' && !l.manifest_url).length);
}

// ── candidates ──────────────────────────────────────────────────────────────
async function candidates() {
  const file = path.join(OUT, 'links.jsonl');
  const links = readJsonl(file);
  const { client, db } = await mongo();
  const col = db.collection('import_candidates');
  const proj = { projection: { _id: 1, source: 1, source_id: 1, manifest_url: 1, status: 1, book_id: 1 } };
  for (const l of links) {
    if (!['importable', 'blocked', 'adapter'].includes(l.class)) continue;
    const ors = [];
    if (l.manifest_url) ors.push({ manifest_url: l.manifest_url });
    if (l.source && l.source_id) ors.push({ source: l.source, source_id: l.source_id });
    if (l.provider === 'e-rara' && l.source_id) ors.push({ manifest_url: l.manifest_url.replace('/v21/', '/v20/') });
    let hit = ors.length ? await col.findOne({ $or: ors }, proj) : null;
    // Sources whose rows carry the same viewer/resolver URL USTC links to (hab, slub, sbb): exact match on it.
    if (!hit && ['hab', 'slub', 'sbb'].includes(l.provider)) {
      const variants = [l.url, l.url.replace(/^https:/, 'http:'), l.url.replace(/^http:/, 'https:'), l.final_url].filter(Boolean);
      hit = await col.findOne({ source: l.provider, $or: [{ source_url: { $in: variants } }, { viewer_url: { $in: variants } }] }, proj);
    }
    l.candidate = hit ? { id: String(hit._id), source: hit.source, source_id: hit.source_id ?? null, status: hit.status, book_id: hit.book_id ?? null, manifest_url: hit.manifest_url ?? null } : null;
  }
  await client.close();
  writeJsonl(file, links);
  const t = {};
  for (const l of links.filter(x => ['importable', 'blocked', 'adapter'].includes(x.class))) {
    const k = `${l.class}\t${l.provider}\t${l.candidate ? `in_candidates:${l.candidate.status}` : 'new'}`; t[k] = (t[k] || 0) + 1;
  }
  for (const [k, v] of Object.entries(t).sort()) console.log(`${v}\t${k}`);
}

// ── daily ───────────────────────────────────────────────────────────────────
async function daily() {
  const run = argVal('run');
  if (!run) throw new Error('--run is required');
  const hours = Number(argVal('hours') || 24);
  const since = new Date(Date.now() - hours * 3.6e6);
  const { client, db } = await mongo();
  const rows = await db.collection('ustc_holdings').find({ run, asked_at: { $gte: since } },
    { projection: { status: 1, digitisations: 1 } }).toArray();
  const total = await db.collection('ustc_holdings').countDocuments({ run });
  await client.close();
  const st = {}, open = {};
  let withOpen = 0;
  for (const r of rows) {
    st[r.status] = (st[r.status] || 0) + 1;
    const provs = new Set((r.digitisations || []).map(d => foldLink(d.url)).filter(l => ['importable', 'blocked', 'adapter'].includes(l.class)).map(l => l.provider));
    if (provs.size) withOpen++;
    for (const p of provs) open[p] = (open[p] || 0) + 1;
  }
  const top = Object.entries(open).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ');
  const line = `${new Date().toISOString()} DAILY ${run} last ${hours} h: asked ${rows.length}, found with a link ${st.links || 0}, `
    + `with an open link ${withOpen} (by library: ${top || '-'}), no link ${st.no_link || 0}, not found ${st.not_found || 0}, `
    + `refused ${st.refused || 0}, error ${st.error || 0}, unparsed ${st.unparsed || 0}; run total ${total}`;
  console.log(line);
  if (argVal('log')) fs.appendFileSync(argVal('log'), line + '\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (STEP === 'daily') { daily().catch(e => { console.error(e); process.exit(1); }); }
  else {
  if (!OUT) { console.error('--out=DIR is required'); process.exit(2); }
  const steps = { sort, check, candidates };
  if (!steps[STEP]) { console.error(`step must be one of ${Object.keys(steps).join(', ')}`); process.exit(2); }
  steps[STEP]().catch(e => { console.error(e); process.exit(1); });
  }
}
