/**
 * PRIOR ART: scripts/lib/artwork-date.mjs (cleanArtworkDate / commonsCreationDate / wikidataTimeToDate — reused
 * here for every date, so the Commons `DateTime` file timestamp is never read); scripts/lib/artwork-sources.mjs
 * (fetches a provider's account of the IMAGE for integrity checks — no title/artist/date/holder mapping);
 * scripts/clean-artwork-metadata.mjs (rewrites display titles in place with no record of the input — the
 * thing this replaces for new writes). None maps a stored provider record to display fields by a versioned rule.
 *
 * artwork-derive — stage B of the artwork lane (#1362): title, artist, date, licence and holder, read from the
 * provider record stored by stage A (`artwork_source_records`), by versioned rules.
 *
 * Every derived value names the source field it was read from (`from`), so the `field_provenance` stamp written
 * with it says "objectDate", "extmetadata.ObjectName[label QS:Len]" or "wikidata:P195", not "import". A rule fix
 * is a new RULE_VERSION and a rerun over the stored records; nothing is refetched.
 *
 * The rules are deliberately conservative. A field the source does not clearly state comes back null, and a null
 * never overwrites a stored value: an empty answer is "this record does not say", not "the value is empty".
 * In particular:
 *   - a Commons title that is only the file name (Commons fills ObjectName with it when the page has no title) is
 *     not a title;
 *   - a Commons `Artist` on a photograph (Information / Art Photo template, camera-era date or a CC BY-SA
 *     own-work licence) is the photographer, not the artist;
 *   - a camera-era date (>= 1990) from Commons is the photograph's date, never the work's.
 * No categories and no quality score are derived here (Derek's rule, #1353/#1358).
 */
import { stripMarkupTags } from './strip-markup-tags.mjs';
import { cleanArtworkDate, wikidataTimeToDate, CAMERA_ERA_FROM } from './artwork-date.mjs';

export const RULE_VERSION = 'artwork-derive-v1';

/** The display fields stage B owns, in the order a diff reports them. */
export const DERIVED_FIELDS = ['title', 'author', 'published', 'license', 'holder', 'accession_number'];

// ── text helpers ────────────────────────────────────────────────────────────

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function stripHtml(s) {
  if (typeof s !== 'string') return '';
  const html = s
    // Hidden machine halves (QS statements) and edit-at-Wikidata icons are not text.
    .replace(/<div style="display: ?none;?">[\s\S]*?<\/div>/gi, ' ')
    .replace(/<span[^>]*class="[^"]*noprint[^"]*"[^>]*>[\s\S]*?<\/span>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ');
  return stripMarkupTags(html, '')
    .replace(/&(#?\w+);/g, (m, e) => (e in ENTITIES ? ENTITIES[e] : /^#\d+$/.test(e) ? String.fromCodePoint(Number(e.slice(1))) : m))
    .replace(/\s+/g, ' ')
    .trim();
}

function clean(s, max = 300) {
  if (typeof s !== 'string') return null;
  const t = s.replace(/\s+/g, ' ').trim();
  if (!t || t.length > max) return null;
  return t;
}

const GENERIC_PERSON = /^(unknown|anonymous|anon\.?|anonyme|anonimo|anónimo|unbekannt|onbekend|various|unidentified|not known|n\/a|none)/i;

function person(s) {
  const t = clean(s, 120);
  if (!t || GENERIC_PERSON.test(t)) return null;
  return t;
}

/** Commons filename stem: "File:Klinger - Singer, 182.jpg" -> "Klinger - Singer, 182". */
export function commonsFileStem(title) {
  return String(title || '').replace(/^File:/i, '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ').trim();
}

// ── wikitext: the template parameters of a Commons file page ───────────────

/**
 * Top-level `|name = value` parameters of the first template in `names` found in `wikitext`.
 * Brace-depth aware, so a nested `{{Institution:Louvre}}` stays inside its value.
 */
export function templateParams(wikitext, names = ['Artwork', 'Painting', 'Art Photo', 'Information', 'Book', 'Photograph', 'Map']) {
  if (typeof wikitext !== 'string') return null;
  const re = new RegExp(`\\{\\{\\s*(${names.map((n) => n.replace(/ /g, '[ _]')).join('|')})\\s*(?=[|}\\n])`, 'i');
  const m = wikitext.match(re);
  if (!m) return null;
  let i = m.index + 2;
  let depth = 1;
  let cur = '';
  const parts = [];
  while (i < wikitext.length && depth > 0) {
    const two = wikitext.slice(i, i + 2);
    if (two === '{{' || two === '[[') { depth++; cur += two; i += 2; continue; }
    if (two === '}}' || two === ']]') {
      depth--;
      if (depth === 0) break;
      cur += two; i += 2; continue;
    }
    if (wikitext[i] === '|' && depth === 1) { parts.push(cur); cur = ''; i++; continue; }
    cur += wikitext[i]; i++;
  }
  parts.push(cur);
  const params = { _template: m[1].replace(/_/g, ' ') };
  for (const p of parts.slice(1)) {
    const eq = p.indexOf('=');
    if (eq < 0) continue;
    const k = p.slice(0, eq).trim().toLowerCase();
    if (k) params[k] = p.slice(eq + 1).trim();
  }
  return params;
}

/** A wikitext value that is plain text, or a single [[link|Label]]. Anything with a template or markup is null. */
function plainWikitext(v, max = 150) {
  if (typeof v !== 'string') return null;
  let t = v.replace(/<!--[\s\S]*?-->/g, '').trim();
  const link = t.match(/^\[\[(?:[^|\]]*\|)?([^\]]+)\]\]$/);
  if (link) t = link[1];
  if (!t || /[{}[\]<>|=]/.test(t) || t.length > max) return null;
  return t.replace(/''+/g, '').trim() || null;
}

/** `{{Institution:Museo del Prado}}` -> "Museo del Prado"; `{{Institution|wikidata=Q160236}}` -> { qid }. */
export function parseInstitution(v) {
  if (typeof v !== 'string') return null;
  const t = v.replace(/<!--[\s\S]*?-->/g, '').trim();
  const named = t.match(/^\{\{\s*Institution\s*:\s*([^|}]+?)\s*(\|[^}]*)?\}\}$/i);
  if (named) return { name: named[1].replace(/_/g, ' '), from: 'wikitext:institution{{Institution:…}}' };
  const wd = t.match(/^\{\{\s*Institution\s*\|\s*wikidata\s*=\s*(Q\d+)\s*\}\}$/i);
  if (wd) return { qid: wd[1], from: 'wikitext:institution{{Institution|wikidata}}' };
  const plain = plainWikitext(t, 120);
  if (plain) return { name: plain, from: 'wikitext:institution' };
  return null;
}

// ── Commons extmetadata ─────────────────────────────────────────────────────

/**
 * The title the Artwork template states, as Commons renders it into `ObjectName`. English wins when the template
 * carries it (the `label QS:Len` statement, then an `lang="en"` block); otherwise the single-language title.
 * ObjectName without the template's `fn` wrapper is Commons' fallback to the file name: not a title.
 */
export function commonsTitle(objectNameHtml, fileTitle) {
  if (typeof objectNameHtml !== 'string' || !objectNameHtml.trim()) return null;
  const qs = objectNameHtml.match(/label QS:Len,"([^"]+)"/);
  // The QS label is machine text, but Commons sometimes leaves markup inside it: cut at the first tag.
  if (qs) return { value: clean(stripHtml(qs[1].split('<')[0])), from: 'extmetadata.ObjectName[label QS:Len]' };
  if (!/class="fn"/.test(objectNameHtml)) return null; // file-name fallback
  const en = objectNameHtml.match(/<div[^>]*lang="en"[^>]*>([\s\S]*?)<\/div>/);
  if (en) {
    const v = clean(stripHtml(en[1]));
    if (v) return { value: v, from: 'extmetadata.ObjectName[lang=en]' };
  }
  // Several language blocks and no English one: no single title to choose.
  const langBlocks = [...objectNameHtml.matchAll(/<div[^>]*lang="[a-z-]+"[^>]*>([\s\S]*?)<\/div>/g)];
  if (langBlocks.length > 1) return null;
  // One block in another language: its text, without the "French: " label the template puts before it.
  if (langBlocks.length === 1) {
    const one = clean(stripHtml(langBlocks[0][1]));
    return one ? { value: one, from: 'extmetadata.ObjectName[lang]' } : null;
  }
  const v = clean(stripHtml(objectNameHtml));
  if (!v || v === commonsFileStem(fileTitle)) return null;
  return { value: v, from: 'extmetadata.ObjectName' };
}

/** Is this Commons file a photograph whose `Artist` is the photographer? */
function isPhotoOfWork({ template, dateKind, dateYear, licence }) {
  if (template === 'Art Photo' || template === 'Photograph') return true;
  if (dateKind === 'camera' || (dateYear != null && dateYear >= CAMERA_ERA_FROM)) return true;
  if (template === 'Information' && licence && /\bBY\b|\bSA\b/i.test(licence)) return true;
  return false;
}

/** The artist as Commons states it: link text of a creator, minus life dates and boilerplate. */
export function commonsArtist(artistHtml) {
  if (typeof artistHtml !== 'string') return null;
  let t = stripHtml(artistHtml);
  if (/creator QS:|Link back to Creator infobox/i.test(t)) t = t.replace(/\s*(creator QS:.*|Link back to Creator infobox.*)$/i, '');
  t = t.replace(/\s*\([^()]*\d{3,4}[^()]*\)\s*$/, '').trim(); // trailing "(1558-1617)" / "(Holland, …, 1558-1617)"
  if (/:|\bown work\b|\bphotograph|\bscan\b|https?:|@/i.test(t)) return null; // "Sculptor: unknown. Photographer: …"
  return person(t);
}

// ── Wikidata ───────────────────────────────────────────────────────────────

function bestStatements(claims, pid) {
  const list = (claims?.[pid] || []).filter((c) => c.rank !== 'deprecated' && c.mainsnak?.snaktype === 'value');
  const preferred = list.filter((c) => c.rank === 'preferred');
  return preferred.length ? preferred : list;
}

const qidOf = (st) => st?.mainsnak?.datavalue?.value?.id || null;

/** P195 collection + P217 inventory number qualified by that collection. */
export function wikidataHolder(entity, labels = {}) {
  const claims = entity?.claims;
  if (!claims) return null;
  const coll = bestStatements(claims, 'P195')[0];
  const qid = qidOf(coll);
  if (!qid) return null;
  const name = labels[qid] || null;
  let accession = null;
  for (const st of bestStatements(claims, 'P217')) {
    const quals = (st.qualifiers?.P195 || []).map((q) => q.datavalue?.value?.id);
    if (quals.length === 0 || quals.includes(qid)) {
      accession = clean(st.mainsnak.datavalue?.value, 80);
      if (quals.includes(qid)) break;
    }
  }
  return { qid, name, accession };
}

export function wikidataCreator(entity, labels = {}) {
  const st = bestStatements(entity?.claims, 'P170')[0];
  const q = qidOf(st);
  // P170 = Q4233718 "anonymous" is a statement that the artist is unknown, not a name.
  if (!q || q === 'Q4233718') return null;
  return person(labels[q]);
}

export function wikidataInception(entity) {
  const st = bestStatements(entity?.claims, 'P571')[0];
  const v = st?.mainsnak?.datavalue?.value;
  return v ? wikidataTimeToDate(v.time, v.precision) : null;
}

export function wikidataTitle(entity) {
  const en = bestStatements(entity?.claims, 'P1476').find((s) => s.mainsnak.datavalue?.value?.language === 'en');
  if (en) return { value: clean(en.mainsnak.datavalue.value.text), from: 'wikidata:P1476@en' };
  const label = entity?.labels?.en?.value;
  if (label) return { value: clean(label), from: 'wikidata:label@en' };
  return null;
}

// ── per-provider rules ─────────────────────────────────────────────────────

const v = (value, from) => (value == null || value === '' ? null : { value, from });

function dateFrom(text, from, opts) {
  const d = cleanArtworkDate(text, opts);
  if (d.kind === 'camera' || !d.published) return null;
  if (opts?.fromCommons && d.year != null && d.year >= CAMERA_ERA_FROM) return null;
  // A date that says it is unknown is no date.
  if (/^(unknown( date)?|undated|n\.?\s?d\.?|date unknown|sans date|s\.\s?d\.)$/i.test(d.published.trim())) return null;
  // The date of the photograph, the scan or the binding is not the work's ("photographed 1932–33", "Binding: 18c").
  if (/^\s*(photographed|photo|photograph|binding|bound|scanned|digiti[sz]ed|uploaded)\b/i.test(d.published)) return null;
  // A date names a year, a century or a period; anything else ("WW2", "{Unknown}", "TBD", "11/03/08") is not one.
  if (d.year == null && !/centur|\b\d{1,2} ?c\b|\d{1,2}(st|nd|rd|th|e)\b|secolo|siècle|jahrhundert|jh\b|\bв\b|\b[XVI]{1,6}(e|-th)?\b|eeuw|period|dynasty|thought to have been/i.test(d.published)) return null;
  // "1636-01-01" is a year padded to a day (Wikidata/Commons year precision), not a known day.
  const padded = d.published.trim().match(/^(\d{3,4})-01-01$/);
  return { value: padded ? padded[1] : d.published, year: d.year, from };
}

function deriveCommons(rec) {
  const page = rec.page || {};
  const ext = page.imageinfo?.[0]?.extmetadata || {};
  const wikitext = page.revisions?.[0]?.slots?.main?.content || '';
  const tpl = templateParams(wikitext);
  const template = tpl?._template ? tpl._template.replace(/^\w/, (c) => c.toUpperCase()) : null;
  const licence = clean(stripHtml(ext.LicenseShortName?.value || ''), 80);
  const rawDate = stripHtml(ext.DateTimeOriginal?.value || '');
  const fileDate = cleanArtworkDate(rawDate, { fromCommons: true });

  const qid = rec.wikidata_qid || null;
  const entity = qid ? rec.wikidata?.[qid] : null;
  const labels = rec.labels || {};

  const out = {};
  out.title = commonsTitle(ext.ObjectName?.value, page.title) || (entity ? wikidataTitle(entity) : null);

  // `Artist` is the artist only on a template that describes an artwork. On Information it is whoever made the
  // FILE: a photographer, a scanning institution ("National Library of Ireland on The Commons"), an uploader.
  const photo = isPhotoOfWork({ template, dateKind: fileDate.kind, dateYear: fileDate.year, licence });
  const artworkTemplate = template === 'Artwork' || template === 'Painting' || template === 'Book';
  const wdCreator = entity ? wikidataCreator(entity, labels) : null;
  if (wdCreator) out.author = v(wdCreator, 'wikidata:P170');
  else if (artworkTemplate && !photo) out.author = v(commonsArtist(ext.Artist?.value), 'extmetadata.Artist');

  out.published = dateFrom(rawDate, 'extmetadata.DateTimeOriginal', { fromCommons: true });
  if (!out.published && entity) {
    const inc = wikidataInception(entity);
    if (inc) out.published = { value: inc.published, year: inc.year, from: 'wikidata:P571' };
  }

  out.license = v(licence, 'extmetadata.LicenseShortName');

  // Holder: the file page's own Artwork template first, then the linked Wikidata item.
  const inst = tpl ? parseInstitution(tpl.institution ?? tpl.gallery) : null;
  const wdh = entity ? wikidataHolder(entity, labels) : null;
  if (inst?.name) out.holder = v(inst.name, inst.from);
  else if (inst?.qid && labels[inst.qid]) out.holder = v(labels[inst.qid], inst.from);
  else if (wdh?.name) out.holder = v(wdh.name, 'wikidata:P195');
  const acc = tpl ? plainWikitext(tpl['accession number'] ?? tpl.id, 80) : null;
  if (acc && out.holder) out.accession_number = v(acc, 'wikitext:accession number');
  else if (wdh?.accession && out.holder) out.accession_number = v(wdh.accession, 'wikidata:P217');
  return out;
}

function deriveMet(rec) {
  // From MetObjects.csv (github.com/metmuseum/openaccess) the row carries the same fields under their CSV headers.
  if (rec.row) {
    const r = rec.row;
    const out = {};
    out.title = v(clean(r.Title), 'MetObjects.csv:Title');
    out.author = v(person(r['Artist Display Name']?.split('|')[0]), 'MetObjects.csv:Artist Display Name');
    out.published = dateFrom(r['Object Date'], 'MetObjects.csv:Object Date');
    out.license = r['Is Public Domain'] === 'True' ? v('CC0 1.0', 'MetObjects.csv:Is Public Domain') : null;
    out.holder = v(clean(r.Repository), 'MetObjects.csv:Repository');
    out.accession_number = v(clean(r['Object Number'], 80), 'MetObjects.csv:Object Number');
    return out;
  }
  const o = rec.json || {};
  const out = {};
  out.title = v(clean(o.title), 'title');
  out.author = v(person(o.artistDisplayName), 'artistDisplayName');
  out.published = dateFrom(o.objectDate, 'objectDate');
  out.license = o.isPublicDomain === true ? v('CC0 1.0', 'isPublicDomain') : null;
  out.holder = v(clean(o.repository), 'repository');
  out.accession_number = v(clean(o.accessionNumber, 80), 'accessionNumber');
  return out;
}

function deriveAic(rec) {
  const o = rec.json?.data || {};
  const out = {};
  out.title = v(clean(o.title), 'data.title');
  out.author = v(person(o.artist_title), 'data.artist_title');
  out.published = dateFrom(o.date_display, 'data.date_display');
  out.license = o.is_public_domain === true ? v('CC0 1.0', 'data.is_public_domain') : null;
  out.holder = v('Art Institute of Chicago', 'provider');
  out.accession_number = v(clean(o.main_reference_number, 80), 'data.main_reference_number');
  return out;
}

function deriveCleveland(rec) {
  const o = rec.json?.data || {};
  const out = {};
  out.title = v(clean(o.title), 'data.title');
  const c = (o.creators || [])[0];
  // "Rembrandt van Rijn (Dutch, 1606–1669)" -> the name before the parenthesis.
  out.author = v(person(String(c?.description || '').replace(/\s*\(.*$/, '')), 'data.creators[0].description');
  out.published = dateFrom(o.creation_date, 'data.creation_date');
  out.license = o.share_license_status === 'CC0' ? v('CC0 1.0', 'data.share_license_status') : null;
  out.holder = v('Cleveland Museum of Art', 'provider');
  out.accession_number = v(clean(o.accession_number, 80), 'data.accession_number');
  return out;
}

/** Linked Art (Rijksmuseum, Getty): Name / Identifier / production timespan by AAT classification. */
const AAT_PRIMARY_TITLE = /300404670/;
const AAT_ACCESSION = /300312355/;
const AAT_ENGLISH = /300388277/;

function laContent(list, test) {
  for (const n of list || []) {
    const cls = JSON.stringify(n.classified_as || []);
    if (test(cls, n)) return n.content;
  }
  return null;
}

function deriveLinkedArt(rec, holderName) {
  const o = rec.json || {};
  const names = (o.identified_by || []).filter((n) => n.type === 'Name');
  const ids = (o.identified_by || []).filter((n) => n.type === 'Identifier');
  const english = names.find((n) => AAT_ENGLISH.test(JSON.stringify(n.language || [])));
  const primary = names.find((n) => AAT_PRIMARY_TITLE.test(JSON.stringify(n.classified_as || [])));
  const out = {};
  if (english) out.title = v(clean(english.content), 'identified_by[Name@en]');
  else if (primary) out.title = v(clean(primary.content), 'identified_by[Name:primary]');
  const prod = o.produced_by || {};
  const statement = (prod.referred_to_by || []).find((r) => /artist|creator|maker|300435446/i.test(JSON.stringify(r.classified_as || [])));
  // Rijksmuseum splits production into parts ("after painting by" Holbein, then the printmaker): the first part
  // that names who CARRIED IT OUT is the maker; an `influenced_by` attribution is not.
  const actor = prod.carried_out_by?.[0] || (prod.part || []).find((p) => p.carried_out_by?.length)?.carried_out_by?.[0];
  // Linked Art gives `notation` as one object or an array of them.
  const notation = [actor?.notation || []].flat();
  const carried = actor?._label || notation.find((n) => n['@language'] === 'en')?.['@value'] || notation[0]?.['@value'];
  if (carried) out.author = v(person(carried), 'produced_by.carried_out_by[0]._label');
  else if (statement) out.author = v(person(statement.content), 'produced_by.referred_to_by[artist]');
  const ts = prod.timespan || prod.part?.[0]?.timespan;
  const dateText = ts?.identified_by?.[0]?.content || null;
  out.published = dateFrom(dateText, 'produced_by.timespan.identified_by[0].content');
  out.holder = v(holderName, 'provider');
  out.accession_number = v(clean(laContent(ids, (cls) => AAT_ACCESSION.test(cls)), 80), 'identified_by[Identifier:accession]');
  return out;
}

function deriveWellcome(rec) {
  const o = rec.json || {};
  const out = {};
  out.title = v(clean(o.title), 'title');
  out.author = v(person(o.contributors?.[0]?.agent?.label), 'contributors[0].agent.label');
  out.published = dateFrom(o.production?.[0]?.dates?.[0]?.label, 'production[0].dates[0].label');
  const lic = (o.items || []).flatMap((it) => it.locations || []).find((l) => l.license)?.license;
  out.license = v(clean(lic?.label, 80), 'items[].locations[].license.label');
  out.holder = v('Wellcome Collection', 'provider');
  const icon = (o.identifiers || []).find((i) => i.identifierType?.id === 'iconographic-number');
  out.accession_number = v(clean(icon?.value, 80), 'identifiers[iconographic-number]');
  return out;
}

function deriveNga(rec) {
  const o = rec.row || {};
  const out = {};
  out.title = v(clean(o.title), 'objects.csv:title');
  out.author = v(person(o.attribution), 'objects.csv:attribution');
  out.published = dateFrom(o.displaydate, 'objects.csv:displaydate');
  out.holder = v('National Gallery of Art, Washington DC', 'provider');
  out.accession_number = v(clean(o.accessionnum, 80), 'objects.csv:accessionnum');
  // objects.csv carries no licence; NGA's open-access images are CC0 per published_images.csv.
  if (rec.image_row?.openaccess === '1') out.license = v('CC0 1.0', 'published_images.csv:openaccess');
  return out;
}

function deriveYale(rec) {
  const m = rec.json || {};
  const meta = {};
  for (const e of m.metadata || []) {
    const label = Object.values(e.label || {})[0]?.[0];
    const value = Object.values(e.value || {})[0];
    if (label && value) meta[label.toLowerCase()] = value.join('; ');
  }
  const out = {};
  out.title = v(clean(stripHtml(meta.title || '')), 'manifest.metadata[Title]');
  // "Artist: Paul Cézanne (French, 1839–1906)" -> the name, without the role or the life dates.
  const creator = stripHtml(meta['creator(s)'] || meta.creator || '').split(';')[0].replace(/^[A-Za-z ]{2,30}:\s*/, '').replace(/\s*\(.*$/, '');
  out.author = v(person(creator), 'manifest.metadata[Creator(s)]');
  out.license = v(clean(stripHtml(meta['copyright statement'] || ''), 80), 'manifest.metadata[Copyright Statement]');
  out.published = dateFrom(stripHtml(meta.date || ''), 'manifest.metadata[Date]');
  out.holder = v('Yale University Art Gallery', 'provider');
  out.accession_number = v(clean(stripHtml(meta['object number'] || meta['accession number'] || ''), 80), 'manifest.metadata[Object Number]');
  return out;
}

const RULES = {
  commons: deriveCommons,
  met: deriveMet,
  aic: deriveAic,
  cleveland: deriveCleveland,
  rijksmuseum: (r) => deriveLinkedArt(r, 'Rijksmuseum'),
  getty: (r) => deriveLinkedArt(r, 'J. Paul Getty Museum (Los Angeles)'),
  wellcome: deriveWellcome,
  nga: deriveNga,
  yale: deriveYale,
};

export const DERIVABLE_PROVIDERS = Object.keys(RULES);

/**
 * Derive the display fields from one stored source record.
 * @param {{ provider: string, record: object }} sourceDoc a row of `artwork_source_records`
 * @returns {{ rule_version: string, fields: Record<string, { value: string, from: string, year?: number } | null> }}
 */
export function deriveArtwork(sourceDoc) {
  const rule = RULES[sourceDoc?.provider];
  if (!rule || !sourceDoc.record) return { rule_version: RULE_VERSION, fields: {} };
  const raw = rule(sourceDoc.record) || {};
  const fields = {};
  for (const f of DERIVED_FIELDS) fields[f] = raw[f] && raw[f].value ? raw[f] : null;
  return { rule_version: RULE_VERSION, fields };
}
