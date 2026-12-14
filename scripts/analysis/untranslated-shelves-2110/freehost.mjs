// Free full scan? (#2110). For each work in <in.jsonl> ({key, oclcs[]}), read /bibs/<ocn> for up to MAX records
// (stopping at the first with a free host), keep every digital URI, the WorldCat work id and edition count, and
// classify hosts. Google Books links are checked for full view (googleapis volumes viewability = ALL_PAGES);
// HathiTrust links through the Hathi bib API (usRightsString "Full view"). Resumable: skips keys already in <out>.
// PRIOR ART: scripts/analysis/translation-gap-paper-954/worldcat-check.mjs reads /bibs for digitalAccessAndLocations
// but only to record that a copy exists; it has no host classification or viewability check.
// Usage: WC_COUNT_FILE=... node freehost.mjs <in.jsonl> <out.jsonl>
import fs from 'node:fs';
import { get } from './wc.mjs';

const MAX = Number(process.env.MAX_BIBS || 4);
// Brief's list first, then other public-domain full-view hosts met in the data.
export const FREE = [
  ['archive.org', /(^|\.)archive\.org$/], ['hathitrust', /hathitrust\.org$|hdl\.handle\.net/], ['google books', /books\.google\./],
  ['gallica', /gallica\.bnf\.fr$|(^|\.)bnf\.fr$/], ['mdz/bsb', /digitale-sammlungen\.de$|mdz-nbn-resolving\.de$|(^|\.)bsb-muenchen\.de$|opacplus\.bsb-muenchen\.de$/],
  ['e-rara', /e-rara\.ch$/], ['slub', /slub-dresden\.de$/], ['onb', /onb\.ac\.at$|obvsg\.at$/], ['wellcome', /wellcomecollection\.org$|wellcomelibrary\.org$/],
  ['kb/delpher', /delpher\.nl$|(^|\.)kb\.nl$/],
  ['nlm', /nlm\.nih\.gov$/], ['science history inst.', /sciencehistory\.org$/], ['heidelberg', /uni-heidelberg\.de$/], ['gdz', /sub\.uni-goettingen\.de$/], ['bhl', /biodiversitylibrary\.org$/],
  ['ddb', /deutsche-digitale-bibliothek\.de$/], ['bne', /bdh\.bne\.es$|bdh-rd\.bne\.es$/], ['internetculturale', /internetculturale\.it$/],
  ['e-manuscripta/e-codices', /e-manuscripta\.ch$|e-codices\.ch$/], ['wolfenbuettel', /hab\.de$/], ['ulb halle', /uni-halle\.de$/],
  ['nbn resolver', /nbn-resolving\.(de|org)$/], ['dfg viewer', /dfg-viewer\.de$/], ['polona', /polona\.pl$/], ['bvpb', /bvpb\.mcu\.es$/],
];
const PAID = /ezproxy|proquest|eebo|gale|galegroup|ecco|chadwyck|jstor|ebscohost|brill|degruyter|oclc\.org|worldcat\.org/;
export function hostOf(uri) {
  let h = '';
  try { h = new URL(uri).hostname.toLowerCase(); } catch { return { host: null, free: false }; }
  if (PAID.test(h) || PAID.test(uri)) return { host: h, free: false, paid: true };
  for (const [name, re] of FREE) if (re.test(h)) return { host: h, name, free: true };
  return { host: h, free: false };
}
const sleep = (ms) => new Promise((s) => setTimeout(s, ms));
async function googleFull(uri) {
  const id = (uri.match(/[?&]id=([\w-]{8,})/) || [])[1];
  if (!id) return null;
  await sleep(300);
  const r = await fetch(`https://www.googleapis.com/books/v1/volumes/${id}`).catch(() => null);
  if (!r || !r.ok) return null;
  const j = await r.json().catch(() => ({}));
  return j.accessInfo?.viewability === 'ALL_PAGES';
}
async function hathiFull(ocn) {
  await sleep(300);
  const r = await fetch(`https://catalog.hathitrust.org/api/volumes/brief/oclc/${ocn}.json`).catch(() => null);
  if (!r || !r.ok) return null;
  const j = await r.json().catch(() => ({}));
  const items = Object.values(j.records ? j.items || [] : []);
  return items.length ? items.some((i) => /full view/i.test(i.usRightsString || '')) : null;
}

const [inF, outF] = process.argv.slice(2);
const rows = fs.readFileSync(inF, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const done = new Set(fs.existsSync(outF) ? fs.readFileSync(outF, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).key) : []);
let n = 0;
for (const w of rows) {
  if (done.has(w.key)) continue;
  const out = { key: w.key, bibs: [], free: [], other: [], work_id: null, work_count: 0, open_access: false };
  for (const ocn of w.oclcs.slice(0, MAX)) {
    const b = await get(`/bibs/${ocn}`);
    if (b.status !== 200) { out.bibs.push({ ocn, status: b.status }); continue; }
    out.bibs.push({ ocn, status: 200 });
    if (b.work?.count > out.work_count) { out.work_count = b.work.count; out.work_id = b.work.id; }
    out.open_access ||= !!b.isOpenAccess;
    for (const d of b.digitalAccessAndLocations || []) {
      const h = hostOf(d.uri);
      if (h.free) {
        let ok = true;
        if (h.name === 'google books') ok = await googleFull(d.uri);
        if (h.name === 'hathitrust') { const f = await hathiFull(ocn); ok = f === null ? 'unchecked' : f; }
        out.free.push({ uri: d.uri, host: h.name, ocn, full_view: ok });
      } else out.other.push({ uri: d.uri, host: h.host, paid: !!h.paid });
    }
    if (out.free.some((f) => f.full_view === true)) break;
  }
  fs.appendFileSync(outF, JSON.stringify(out) + '\n');
  if (++n % 100 === 0) console.log(n);
}
console.log('done', n);
