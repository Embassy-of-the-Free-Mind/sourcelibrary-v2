#!/usr/bin/env node
/**
 * Translation network (#889), step 1: candidate translation relations over the WHOLE USTC frame, every print language.
 *
 * PRIOR ART: scripts/translation-layer/11-work-graph.mjs (phase-11 work graph, #7751/#7769): one language at a time, no
 * English, and it lives on main; its leader clustering idea (first-K distinctive tokens, IDF containment, a leader per
 * cluster so omnibus titles cannot chain) is reused here within each author×language. scripts/analysis/work-split-audit.mjs
 * (#786): nameKeys() is copied below and the Mongo `authors` thesaurus (variants + Wikidata aliases) is read the same
 * way. scripts/translation-layer/lib.mjs: surnameStems, distinctiveTokens, STOP. None pairs works ACROSS languages.
 *
 * Unit. An author group (USTC author_1 strings joined by surname-stem + first initial, and by a shared `authors`
 * thesaurus record) × a language → works (leader clusters of edition titles). Works of one author in two languages are
 * matched on cognate title stems (u/v, i/j, ph/f folded, 5-letter stems, plus a small table of title words across
 * languages), IDF-weighted containment. A pair scoring ≥ HI is a match, [LO, HI) is borderline (agy decides, step 2).
 * Matched works form a MULTILINGUAL WORK (connected component, each edge kept only if it is the best match of one of
 * its ends, so an omnibus title cannot chain an oeuvre). Each language version other than the original is one
 * TRANSLATION; its source is the language its title page names, else the original.
 *
 * Direction rules, in order (recorded per relation as `rule`):
 *   statement      a title-page statement names the source ("ex Belgico in Latinum translatus") or marks a version as
 *                  a translation ("nunc primum Latine"): the language no statement marks, named as source, is original.
 *   earliest       otherwise the language of the earliest dated edition (provisional).
 * Sent to agy (step 2) — `review` says why: the two rules disagree; an author dead before 1450 (print order says nothing
 * about composition); Greek/Hebrew/Arabic present; the earliest two languages within 1 year; the earliest language is
 * neither Latin nor the author's native vernacular (from the thesaurus birthplace) while that vernacular is present.
 *
 * Statement-only relations: an edition whose title names its source language, in a work with no matched version in that
 * language (anonymous works included): the translation is dated, the original is not.
 *
 * Reads:  $JOB_SCRATCH/ustc-all.jsonl.gz (pull-ustc.mjs), Mongo bookstore.authors (read-only; cached to authors.jsonl)
 * Writes: <out>/works.jsonl.gz, components.jsonl, borderline.jsonl, review.jsonl, statement-only.jsonl, build-report.json
 * Usage:  node --env-file=.env.production.local scripts/analysis/translation-network-889/build-network.mjs --out $JOB_SCRATCH
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import readline from 'node:readline';
import { MongoClient } from 'mongodb';
import { surnameStems, deaccent, STOP } from '../../translation-layer/lib.mjs';
import { translationStatement, fold } from './statements.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const OUT = arg('out', process.env.JOB_SCRATCH || '.');
const Y0 = Number(arg('from', 1450)), Y1 = Number(arg('to', 1700));
const HI = Number(arg('hi', 0.5)), LO = Number(arg('lo', 0.25));
const SINGLE_IDF = Number(arg('single-idf', 4)); // one shared stem is enough only when this rare
const K = 8; // title tokens compared (early-modern titles put the work first, dedicatees and epithets late)

// ---------- author keys ----------
// copied from scripts/analysis/work-split-audit.mjs (#786): importing it would run that script
const nk = (s) => deaccent(String(s || '')).toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/\b\d{3,4}\b.*$/, ' ')
  .replace(/[^a-z\s,]/g, ' ').replace(/\s+/g, ' ').trim();
function nameKeys(s) {
  const p = nk(s).split(',').map((x) => x.trim()).filter(Boolean);
  const out = new Set([p.join(' ')]);
  if (p.length >= 2) out.add(`${p[1]} ${p[0]}`);
  return [...out].filter((k) => k.length >= 4);
}
function fallbackKey(a) {
  const stems = surnameStems(a);
  if (!stems.length) return null;
  const n = nk(a), given = n.includes(',') ? n.split(',')[1].trim() : '';
  return `${stems.sort().join('+')}|${given ? given[0] : ''}`;
}
const COUNTRY_LANG = { Netherlands: 'Dutch', Germany: 'German', Austria: 'German', France: 'French', Italy: 'Italian', Spain: 'Spanish',
  'United Kingdom': 'English', England: 'English', Portugal: 'Portuguese', Poland: 'Polish', 'Czech Republic': 'Czech', Czechia: 'Czech',
  Denmark: 'Danish', Sweden: 'Swedish', Hungary: 'Hungarian' };

async function loadThesaurus() {
  const f = path.join(OUT, 'authors.jsonl');
  if (!fs.existsSync(f)) {
    const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
    const docs = await c.db('bookstore').collection('authors').find({}, { projection: { variants: 1, aliases: 1, wikidata_id: 1,
      wikidata_birth_year: 1, wikidata_death_year: 1, 'birth_place.country': 1, canonical_name: 1 } }).toArray();
    await c.close();
    fs.writeFileSync(f, docs.map((d) => JSON.stringify(d)).join('\n') + '\n');
  }
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

// ---------- cognate title stems ----------
// title words that are the same concept across languages (folded, 5-letter stems): a translated title rarely shares
// its words, but it shares these
const CONCEPTS = [
  ['histo', 'gesch', 'stori', 'hisdo', 'histr'], ['libro', 'libri', 'liure', 'buchs', 'boeck', 'boecx', 'bueck', 'boeke', 'booke'],
  ['tract', 'trait', 'trata', 'tratt', 'tracta'], ['natur', 'natuu', 'natue'], ['eleme'], ['medic', 'artze', 'arzne', 'genee', 'phisi', 'physi'],
  ['chiru', 'cirug', 'wundt', 'wunda', 'heelk', 'surge'], ['dialo', 'gespr', 'samen', 'tsame'], ['commen', 'comme'], ['epist', 'lettr', 'lette', 'sendb', 'brief', 'briev'],
  ['speci', 'spieg', 'spieh', 'mirou', 'mirro', 'espej', 'specc'], ['uitae', 'leben', 'leuen', 'uitas', 'uida ', 'uita ', 'lifee'], ['regim', 'regem', 'regie', 'gouue', 'gouer', 'gobie', 'gouve', 'regir'],
  ['arith', 'reche', 'rekenk', 'cijff'], ['geome', 'meetk'], ['astro', 'sterr', 'sternk'], ['cosmo', 'welte', 'werel', 'mundi', 'monde', 'mondo', 'mundo', 'world'],
  ['cronic', 'chron', 'croni', 'kroni'], ['prince', 'princ', 'fursten', 'fuers', 'furst', 'princi', 'vorst'], ['guerr', 'kriege', 'krieg', 'oorlo', 'belli', 'bello', 'warre'],
  ['consol', 'trost', 'troos', 'comfo'], ['meditat', 'medit', 'betra', 'overd'], ['orati', 'orais', 'oraci', 'rede ', 'gebet', 'prier', 'prayer', 'gebed'],
  ['imita', 'nauol', 'nachf', 'nauo'], ['psalm', 'psalt', 'psaut', 'salmi', 'salte'], ['catec', 'kinde', 'katec'], ['sermo', 'predi', 'sermo', 'preek', 'predig'],
  ['metal', 'bergw', 'mineral', 'miner', 'mijnw'], ['plant', 'kraut', 'kruid', 'herba', 'herbe', 'erbar', 'cruyd', 'krauter'], ['anima', 'thier', 'diere', 'beste'],
  ['agric', 'ackerb', 'akker', 'landb', 'feldb', 'husba', 'maiso', 'rustic'], ['archi', 'bauku', 'bouwk'], ['militar', 'kriegs', 'krijgs'],
  ['poeti', 'poesi', 'dicht'], ['moral', 'sitte', 'zeden'], ['phil', 'philo', 'filos', 'wijsb', 'weish', 'wijsh', 'sapie', 'sages', 'wisdo', 'sapi'],
  ['relig', 'godsd'], ['theol', 'gotts', 'godge', 'diuin', 'godli', 'godde'], ['pesti', 'pestil', 'peste', 'plague', 'pest '], ['secret', 'geheim', 'secre', 'heimli'],
  ['dioscor'], ['euclid'], ['emble', 'sinnb', 'zinneb'], ['ordin', 'ordon', 'ordnu', 'ordre'], ['bello', 'guerr'], ['gallic', 'franc', 'frank'],
  ['mund', 'monde', 'mondo', 'world', 'welt', 'werel'], ['princ', 'prinz', 'prins'],
];
const CONCEPT = new Map(); CONCEPTS.forEach((g, i) => g.forEach((s) => CONCEPT.set(s.trim().slice(0, 5), `#${i}`)));
const MULTI_STOP = new Set([...STOP, ...['eines', 'einer', 'einem', 'einen', 'durch', 'auch', 'welche', 'welcher', 'wider', 'sampt', 'samt', 'nach',
  'vnnd', 'unnd', 'oder', 'gantz', 'kurtz', 'kurtzer', 'kurtze', 'newe', 'neue', 'neuw', 'nouue', 'nouuelle', 'nouueau', 'nuouo', 'nuoua', 'nueuo', 'nieuw', 'nieuwe',
  'with', 'which', 'that', 'this', 'from', 'into', 'their', 'there', 'concerning', 'touching', 'wherein', 'whereunto', 'very', 'most', 'also', 'together', 'other',
  'avec', 'auec', 'dans', 'pour', 'leurs', 'plusieurs', 'contenant', 'touchant', 'selon', 'sopra', 'della', 'delle', 'nella', 'nelle', 'degli', 'alcuni', 'tutte', 'tutti',
  'como', 'para', 'sobre', 'todas', 'todos', 'segun', 'ende', 'ofte', 'eenen', 'eene', 'welcke', 'hare', 'haer', 'zijn', 'sijn', 'deses', 'desen', 'door', 'naer',
  'tractat', 'tractaet', 'traicte', 'traitte', 'tratado', 'trattato', 'tractatus', 'libro', 'livre', 'liure', 'buch', 'boeck', 'boek', 'opere', 'oeuures', 'obras', 'werke', 'wercken',
  'item', 'auctore', 'autore', 'authore', 'gedruckt', 'imprime', 'stampato', 'impresso', 'gedrukt', 'printed', 'anno', 'tomus', 'tome', 'theil', 'deel', 'parte', 'partie',
  'primus', 'prima', 'primo', 'premier', 'erster', 'eerste', 'secundus', 'nunc', 'primum', 'latine', 'latin', 'germanice', 'gallice', 'translatus', 'translata', 'translated',
  'uberseczt', 'ubersetzt', 'traduit', 'traduitte', 'tradotto', 'traduzido', 'traducido', 'vertaelt', 'ouergeset', 'teutsch', 'deutsch', 'francois', 'english', 'italiano', 'espanol',
  'nederduytsch', 'hochteutsch', 'sermone', 'lingua', 'idiomate', 'ausgangen', 'jetzt', 'ietzt', 'itzt', 'erst', 'erstmals', 'newlich', 'neulich'].map((w) => fold(w))]);
const stem5 = (w) => { const f = w.replace(/ph/g, 'f').replace(/th/g, 't').replace(/ch/g, 'c').replace(/k/g, 'c').replace(/y/g, 'i').replace(/w/g, 'u').replace(/ae|oe/g, 'e').replace(/(.)\1/g, '$1');
  const s = f.slice(0, 5); return CONCEPT.get(w.slice(0, 5)) || CONCEPT.get(s) || s; };
function titleStems(title, authorTokens) {
  const toks = fold(title).split(' ').filter((w) => w.length >= 4 && !/\d/.test(w) && !MULTI_STOP.has(w) && !authorTokens.has(w));
  // author-name stems too: "Horatii", "Birgitte", "Chrysostome" are the author, not the work
  const out = []; for (const w of toks) { const s = stem5(w); if (authorTokens.has('~' + s) || authorTokens.has('~' + w.slice(0, 4))) continue; if (!out.includes(s)) out.push(s); if (out.length >= K) break; }
  return out;
}

// ---------- load ----------
async function* editions() {
  const rl = readline.createInterface({ input: fs.createReadStream(path.join(OUT, 'ustc-all.jsonl.gz')).pipe(zlib.createGunzip()), crlfDelay: Infinity });
  for await (const l of rl) if (l) yield JSON.parse(l);
}
// periodicals out, as #831 decided (b): newspaper issues and periodicals; news BOOKS (pamphlets) stay
// A title that reads as Latin under a vernacular label (USTC language errors, Latin dissertations printed in Åbo or
// Leipzig): kept out of cross-language matching, counted.
const LATIN_FN = new Set(['cum', 'quae', 'quod', 'siue', 'seu', 'atque', 'eius', 'eiusdem', 'quibus', 'nunc', 'est', 'sunt', 'ubi', 'hoc', 'inter', 'libri', 'liber', 'libros', 'quam', 'qua', 'quem', 'necnon', 'nec', 'uel', 'ac', 'ab', 'ex', 'ad', 'ipsius', 'editio', 'denuo', 'auctore', 'authore', 'opera', 'studio', 'publice', 'praeside']);
const VERN_FN = new Set(['der', 'die', 'das', 'und', 'von', 'des', 'les', 'du', 'des', 'la', 'le', 'et', 'il', 'della', 'delle', 'di', 'el', 'los', 'las', 'y', 'en', 'het', 'een', 'ende', 'van', 'the', 'and', 'of', 'to', 'with', 'och', 'oc', 'og', 'och', 'ein', 'eine', 'auff', 'vnd', 'unnd', 'vnnd', 'mit', 'dem', 'den', 'avec', 'par', 'pour', 'per', 'con', 'nel', 'nella', 'por', 'con', 'que', 'qui']);
const looksLatin = (t) => { const w = fold(t).split(' ').slice(0, 30); const l = w.filter((x) => LATIN_FN.has(x) || /(orum|arum|ibus)$/.test(x)).length; const v = w.filter((x) => VERN_FN.has(x)).length; return l >= 2 && l > 2 * v; };
const isNews = (e) => /^(Newspapers|Periodicals)$/.test(e.classification_1 || '') || /^(issue|newspaper)$/i.test(e.type || '');

async function main() {
  const report = { generated: new Date().toISOString(), frame: { from: Y0, to: Y1 }, thresholds: { HI, LO, K } };
  const thes = await loadThesaurus();
  const byName = new Map();
  for (const d of thes) for (const v of [...(d.variants || []), ...(d.aliases || [])]) {
    if (/[;(]/.test(v)) continue; // "Cicero (ed. …)", "A; B": unsafe match surface (author-identity.md)
    for (const k of nameKeys(v)) { if (!byName.has(k)) byName.set(k, new Set()); byName.get(k).add(d._id); }
  }
  const thesById = new Map(thes.map((d) => [d._id, d]));

  // editions in the frame
  const eds = [];
  const cnt = { all: 0, in_years: 0, news: 0, no_lang: 0, no_title: 0, anonymous: 0 };
  for await (const e of editions()) {
    cnt.all++;
    if (!(e.year >= Y0 && e.year <= Y1)) continue; cnt.in_years++;
    if (isNews(e)) { cnt.news++; continue; }
    e.language_1 = (e.language_1 || '').trim();
    if (!e.language_1 || e.language_1 === 'Multilingual') { cnt.no_lang++; continue; }
    if (!e.title) { cnt.no_title++; continue; }
    if (!e.author_1) cnt.anonymous++;
    if (e.classification_1 === 'University Publications') { cnt.dissertations = (cnt.dissertations || 0) + 1; continue; }
    const latinLook = e.language_1 !== 'Latin' && looksLatin(e.title); if (latinLook) cnt.latin_title_vernacular_label = (cnt.latin_title_vernacular_label || 0) + 1;
    eds.push({ latinLook, sn: e.sn, id: e.id, a: e.author_1 || null, t: e.title, y: e.year, L: e.language_1, L2: e.language_2 || null, place: e.place || null });
  }
  report.editions = cnt;
  console.log('editions', JSON.stringify(cnt));

  // author groups: union-find over author strings
  const authStr = [...new Set(eds.filter((e) => e.a).map((e) => e.a))];
  const par = new Map(authStr.map((a) => [a, a]));
  const find = (x) => { while (par.get(x) !== x) { par.set(x, par.get(par.get(x))); x = par.get(x); } return x; };
  const uni = (a, b) => { a = find(a); b = find(b); if (a !== b) par.set(a, b); };
  const firstBy = new Map(), thesOf = new Map();
  for (const a of authStr) {
    const fk = fallbackKey(a);
    if (fk) { if (firstBy.has('f:' + fk)) uni(a, firstBy.get('f:' + fk)); else firstBy.set('f:' + fk, a); }
    const ids = new Set(); for (const k of nameKeys(a)) for (const id of byName.get(k) || []) ids.add(id);
    if (ids.size === 1) { const id = [...ids][0]; thesOf.set(a, id); if (firstBy.has('t:' + id)) uni(a, firstBy.get('t:' + id)); else firstBy.set('t:' + id, a); }
  }
  const groupOf = (a) => (a ? find(a) : null);
  const groupThes = new Map(); // group -> thesaurus doc (death year, birth country)
  for (const [a, id] of thesOf) groupThes.set(groupOf(a), thesById.get(id));

  // stems: author-name tokens are stripped from titles
  const groupNameToks = new Map();
  for (const a of authStr) { const g = groupOf(a); if (!groupNameToks.has(g)) groupNameToks.set(g, new Set()); for (const w of fold(a).split(' ')) if (w.length >= 4) { const T = groupNameToks.get(g); T.add(w); T.add('~' + stem5(w)); T.add('~' + w.slice(0, 4)); } }
  for (const e of eds) {
    e.g = groupOf(e.a);
    e.st = titleStems(e.t, e.g ? groupNameToks.get(e.g) : new Set());
    const s = translationStatement(e.t, e.L);
    if (s) e.stmt = s;
  }
  // IDF over stems
  const df = new Map(); for (const e of eds) for (const s of e.st) df.set(s, (df.get(s) || 0) + 1);
  const N = eds.length, idf = (s) => Math.log(N / (1 + (df.get(s) || 0)));

  // works: leader clusters within (group, language); anonymous editions cluster on identical first-4 stems within language
  const works = [];
  const buckets = new Map();
  for (const e of eds) { if (e.latinLook) { e.Lm = e.L; } const k = e.g ? `${e.g}\u0001${e.L}${e.latinLook ? '\u0003' : ''}` : `\u0002${e.L}\u0001${e.st.slice(0, 4).join(' ')}`; if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push(e); }
  for (const [k, list] of buckets) {
    list.sort((a, b) => a.st.length - b.st.length || a.y - b.y);
    const leaders = [];
    for (const e of list) {
      const we = e.st.reduce((s, x) => s + idf(x), 0);
      let best = null, bs = 0;
      if (k[0] === '\u0002') best = leaders[0] || null;
      else for (const w of leaders) {
        const sh = e.st.filter((x) => w.stset.has(x)).reduce((s, x) => s + idf(x), 0);
        const c = sh / Math.max(1e-9, Math.min(we, w.weight));
        if (c >= 0.6 && c > bs) { bs = c; best = w; }
      }
      if (!best) { best = { i: works.length, g: e.g, L: e.L, latinLook: !!e.latinLook, stset: new Set(e.st), st: e.st, weight: we, eds: [], anon: !e.g }; leaders.push(best); works.push(best); }
      best.eds.push(e); e.w = best.i;
    }
  }
  for (const w of works) {
    w.y = Math.min(...w.eds.map((e) => e.y));
    w.n = w.eds.length;
    const ss = w.eds.filter((e) => e.stmt);
    if (ss.length) { const named = ss.map((e) => e.stmt.from).filter(Boolean); const tally = {}; for (const f of named) tally[f] = (tally[f] || 0) + 1;
      w.stmt = { from: Object.entries(tally).sort((a, b) => b[1] - a[1])[0]?.[0] || null, n: ss.length, sns: ss.slice(0, 3).map((e) => e.sn), phrase: ss[0].stmt.phrase }; }
  }
  report.works = { total: works.length, anonymous: works.filter((w) => w.anon).length, with_statement: works.filter((w) => w.stmt).length,
    with_named_source: works.filter((w) => w.stmt?.from).length };
  console.log('works', JSON.stringify(report.works));

  // ---------- cross-language matching per author group ----------
  const byGroup = new Map();
  for (const w of works) if (w.g && !w.latinLook) { if (!byGroup.has(w.g)) byGroup.set(w.g, []); byGroup.get(w.g).push(w); }
  const edges = [], borderline = [];
  let multiLangGroups = 0, comparisons = 0;
  for (const [g, ws] of byGroup) {
    const langs = new Set(ws.map((w) => w.L)); if (langs.size < 2) continue; multiLangGroups++;
    const cand = [];
    for (let i = 0; i < ws.length; i++) for (let j = i + 1; j < ws.length; j++) {
      const a = ws[i], b = ws[j]; if (a.L === b.L) continue; comparisons++;
      const sh = a.st.filter((x) => b.stset.has(x));
      if (!sh.length) continue;
      const shw = sh.reduce((s, x) => s + idf(x), 0);
      const sc = shw / Math.max(1e-9, Math.min(a.weight, b.weight));
      // specificity: one shared stem with IDF ≥ 6 (rarer than ~1 title in 400) or two shared stems
      if (!(sh.length >= 2 || idf(sh[0]) >= SINGLE_IDF)) continue;
      // one shared stem that is not very rare never matches on score alone: agy reads it
      if (sc >= LO) cand.push({ a: a.i, b: b.i, sc: Math.round(sc * 1000) / 1000, sh, single: sh.length === 1 && idf(sh[0]) < 6 });
    }
    // keep an edge only if it is the best (by score) for one of its ends towards that end's partner language
    const best = new Map();
    for (const c of cand) for (const [x, y] of [[c.a, c.b], [c.b, c.a]]) { const k = `${x}>${works[y].L}`; if (!best.has(k) || best.get(k).sc < c.sc) best.set(k, c); }
    for (const c of cand) {
      if (best.get(`${c.a}>${works[c.b].L}`) !== c && best.get(`${c.b}>${works[c.a].L}`) !== c) continue;
      (c.sc >= HI && !c.single ? edges : borderline).push(c);
    }
  }
  report.matching = { multi_language_author_groups: multiLangGroups, comparisons, edges_hi: edges.length, borderline: borderline.length };
  console.log('matching', JSON.stringify(report.matching));

  // write
  const wz = zlib.createGzip(); const wsOut = fs.createWriteStream(path.join(OUT, 'works.jsonl.gz')); wz.pipe(wsOut);
  for (const w of works) wz.write(JSON.stringify({ i: w.i, g: w.g, L: w.L, y: w.y, n: w.n, st: w.st, stmt: w.stmt || null, ...(w.latinLook && { ll: true }),
    eds: w.eds.map((e) => ({ sn: e.sn, y: e.y, t: e.t.slice(0, 240), a: e.a, place: e.place, L2: e.L2, stmt: e.stmt?.from ?? (e.stmt ? '?' : undefined) })) }) + '\n');
  wz.end(); await new Promise((r) => wsOut.on('finish', r));
  fs.writeFileSync(path.join(OUT, 'edges-hi.jsonl'), edges.map((c) => JSON.stringify(c)).join('\n') + '\n');
  fs.writeFileSync(path.join(OUT, 'borderline.jsonl'), borderline.map((c) => JSON.stringify(c)).join('\n') + '\n');
  const gmeta = {}; for (const [g, d] of groupThes) gmeta[g] = { id: d._id, death: d.wikidata_death_year ?? null, birth: d.wikidata_birth_year ?? null, country: d.birth_place?.country ?? null, native: COUNTRY_LANG[d.birth_place?.country] || null };
  fs.writeFileSync(path.join(OUT, 'group-meta.json'), JSON.stringify(gmeta));
  fs.writeFileSync(path.join(OUT, 'build-report.json'), JSON.stringify(report, null, 1));
}
main().catch((e) => { console.error(e); process.exit(1); });
