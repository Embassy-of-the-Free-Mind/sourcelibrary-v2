#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/import-atlas-maps.mjs — the same "copy a private repo's artifacts in, recheck every
//   book link read-only against `books`" shape, and its `lookup()` (id, then _id) is reused here verbatim in spirit.
//   It copies finished HTML/JSON; the histories are claims + markdown that need filtering (status, copyright, private
//   asides), so it does not fit as-is. Looked in scripts/maintenance, scripts/audit, scripts/lib for a concept/claims
//   importer: none.
//
// Copy the conceptual histories (private repo JDerekLomas/conceptual-histories) into sourcelibrary (#7623):
//   src/app/explore/histories/content/index.json            every concept: question, essay list, keep-terms, counts, audit
//   src/app/explore/histories/content/<concept>-essays.json  the essays (ideas/*.md minus README), markdown, refs linked
//   src/app/explore/histories/content/<concept>-claims.json  the claims shown, one page per domain
//
// Rules (#7623, not negotiable):
//   - Claims: `verified` and `partial` only (partial is marked on the page). Unverified and disputed are dropped.
//   - Quote text is kept ONLY for a Source Library source (a sourcelibrary.org /q/ or /book/ url) whose book is public
//     (`visible && pages_count > 0`, looked up by `id`, then `_id`). Any other source keeps its author, title, locator
//     and link and loses its quote text: in-copyright scholarship is cited, never reproduced. A Source Library book
//     that is not public loses its link and its quote.
//   - Essays: [[id]], `id`, <concept>-kb:id, <concept>:id refs become numbered links to
//     /explore/histories/<c>/claims/<domain>#id (one claims page per domain keeps each page a readable size);
//     a ref to a claim that was not kept renders as plain text, never as a dead link.
//   - Private asides: generic rules below ("For Derek" sections, "How we got here" paragraphs), then the per-file
//     redaction lists (--redactions DIR of JSON arrays {file, find, replace, why}); each `find` must match exactly once
//     or the run fails, so a stale list cannot silently publish what it was meant to remove.
//   - The same lists reach the claims pages: an entry with `claim: <id>` edits that claim's statement (or, with
//     `field: "loc"`, its sources' locators, or with `field: "q"` and an empty replace, withholds a library quote), `source: <id>` edits that source's printed label, and `term: <term>`
//     edits a kept word's gloss (or, with `field: "avoid"`, drops or rewrites one of its "avoid" renderings). Each must
//     match exactly once in its target and every entry for an imported concept must be used (#2324: quoted
//     in-copyright scholarship paraphrased in a statement, process notes left in a label).
//   - Concepts with no essays are skipped, and so is any concept in SKIP; an essay in SKIP_ESSAYS is left out whole.
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/import-concept-histories.mjs \
//     --repo /root/conceptual-histories --redactions <dir> [--only <concept,...>] [--dry-run] [--report <file.json>]
// --only imports the named concepts and leaves every other concept's files and index entry as they are, so a new
// history can be published without re-syncing the rest (#2029). Their claims are read alone: a ref into another concept
// renders as plain text, never a dead link.
// The redaction lists live in the PRIVATE repo Embassy-of-the-Free-Mind/sourcelibrary-ops (branch
// histories-redactions-7623, concept-histories/redactions/): each `find` quotes the private text it removes, so they
// must never be committed here.
// Read-only against Mongo. Writes only the data files above.
// Then run scripts/maintenance/concept-history-figures.mjs: it rebuilds content/figures.json (the quotes and printed
// pages the pages show) from these files and the by-eye choices in content/picks.json, and fails if a pick went stale.
import fs from 'node:fs';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { withMongo } from '../lib/mongo.mjs';
import { linkHistorySources } from './link-history-sources.mjs';

const argv = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const SRC = argv('--repo');
const RED_DIR = argv('--redactions');
const REPORT = argv('--report');
const DRY = process.argv.includes('--dry-run');
const ONLY = argv('--only') ? new Set(argv('--only').split(',').map((c) => c.trim()).filter(Boolean)) : null;
if (!SRC || !RED_DIR) { console.error('usage: import-concept-histories.mjs --repo <conceptual-histories checkout> --redactions <dir> [--only <concept,...>] [--dry-run] [--report f.json]'); process.exit(1); }
const REPO = path.resolve(new URL('../..', import.meta.url).pathname);
const OUT = path.join(REPO, 'src/app/explore/histories/content'); // not data/: .gitignore drops every data/ dir
// a concept still being built, or not yet asked for, goes here (consciousness waited for its wave 1, conceptual-histories#4)
const SKIP = new Set(['enlightenment', 'humanity', 'marriage', 'steganography', 'wisdom']);
// One essay of a published concept that is not published, with why. An essay written for one private reader (a
// project, a builder, a decision) belongs to that reader: it is left out whole rather than redacted line by line.
// A link to it from another essay loses its link, like any unpublished essay.
const SKIP_ESSAYS = new Map([
  ['bath/ideas/02-what-this-says-to-a-bath-builder.md', 'written for one private reader deciding what a public bath is for; not for the public site (Derek, 2026-11-13)'],
  ['magic/ideas/21-demons-in-the-machine.md', 'still a working draft: answer sketch, job and issue notes, private asides inline; publish once rewritten for readers (2026-11-14)'],
  ['play/ideas/03-article-outline.md', 'an outline for a later job to write an article from, with notes on what the article must not say; not itself a reader’s essay (2026-12-12, #2324)'],
]);
const BASE = '/explore/histories';

// One reader-facing sentence per concept. PURPOSE.md is addressed to the project and is not shown.
const QUESTION = {
  bath: 'What did people seek in the bath, and what did they fear in it? The sweat house as a person, the spring with an owner, the physicians’ waters, purity measured by law, the city bath and its moralists, the inner bath, and the bath of rebirth, from the temazcalli and the mikveh to the hammam, the tirtha, the hot springs of China and Japan, and the alchemists’ balneum.',
  consciousness: 'Where did each tradition put experience: in the soul, the body, their union, a lower vehicle, a faculty, an act of attention, the One? From aisthēsis, synaisthēsis and cit to Cudworth’s and Locke’s “consciousness”, Bewusstsein and the hard problem.',
  aliveness: 'What did people take life to be? Each era’s definition of being alive, the words that carried it in each language, and what people did to make, keep or prolong life.',
  harmony: 'What did people take harmony and resonance to be, from Philolaus and the Chinese classics to Kepler, Helmholtz and the free-energy principle? Ratio and consonance, unlike things joined in one whole, and strings that answer each other.',
  magic: 'What counted as magic, how was it said to work, and who drew the line? Hidden virtues and sympathy, stars and images, spirits, words and names, divination, the witch and her trial, and the power of mind.',
  markets: 'How did the market come to be thought of as a self-ordering, wealth-creating process rather than a place, a moral hazard, a royal privilege or a zero-sum game, from the agora, the Guanzi and the Arthashastra to Smith, Babbage and Marx?',
  nous: 'What was a mind taken to be: a faculty, a cosmic principle, a divine attribute, a skill? And how did the word “intelligence” travel from the celestial Intelligences to superintelligence?',
  soul: 'What is a soul made of, where does it sit, how many does a person have, who has one, does it survive death, and could a machine have one? What each tradition meant by the word we translate “soul”.',
  invention: 'How did writers from Pliny and the Chinese classics to Condorcet explain where new things come from: gods and first finders, the sages’ making, wit, chance, method, institutions or the press? When did novelty become a good, and what did it cost?',
  play: 'When a tradition says that God, or the world, plays, what problem is the word solving, and is it the same problem each time? A motive for making a world, a measure of how little we weigh, a role acted out, delight in company, or a model for human life: from Heraclitus’s child at his game and Wisdom playing before God to līlā in the Brahma Sūtra, the Qur’an’s denial, Böhme and Schiller.',
  sympathy: 'Did sympathy move from the cosmos into things, then into the body, the feelings, the brain and society, as the usual story says? And what separates sympathy and resonance (like answering like) from harmony (unlikes joined)?',
};
const TITLE = { aliveness: 'Aliveness', bath: 'The bath', consciousness: 'Consciousness', harmony: 'Harmony', invention: 'Invention and progress', magic: 'Magic', markets: 'Markets', nous: 'Intelligence (nous)', play: 'Divine play', soul: 'Soul', sympathy: 'Sympathy' };
// a concept with a map: the map is the history's sources view (#7646); its slug is the concept's
const MAP = { consciousness: `${BASE}/consciousness/sources`, harmony: `${BASE}/harmony/sources`, invention: `${BASE}/invention/sources`, magic: `${BASE}/magic/sources` };

const readJsonl = (f) => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('//')).map((l) => JSON.parse(l)) : [];
const listJsonl = (d) => fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.jsonl')).sort().map((f) => path.join(d, f)) : [];

// ---- shortlinks (src/lib/shortlinks.ts decodeShortlink, ObjectId and UUID schemes) ----------------------------
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function b62bytes(s, n) { let x = 0n; for (const ch of s) { const i = B62.indexOf(ch); if (i < 0) throw new Error(`bad base62 ${s}`); x = x * 62n + BigInt(i); } const out = new Array(n).fill(0); for (let i = n - 1; i >= 0; i--) { out[i] = Number(x & 255n); x >>= 8n; } return out; }
const hex = (b, n) => b.slice(0, n).map((x) => x.toString(16).padStart(2, '0')).join('');
function decodeQ(code) {
  if (code.length === 26 && code.startsWith('u')) { const h = hex(b62bytes(code.slice(1), 18), 16); return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-'); }
  return hex(b62bytes(code, 14), 12);
}

/** The book a Source Library url points at, or null when the url is not a /q/ or /book/ link. */
function slTarget(url) {
  const m = String(url || '').match(/^https?:\/\/(?:www\.)?sourcelibrary\.org\/(q|book)\/([^/?#]+)/);
  if (!m) return null;
  try { return { kind: m[1], ref: m[1] === 'q' ? decodeQ(m[2]) : decodeURIComponent(m[2]), path: new URL(url).pathname }; } catch { return { kind: m[1], ref: null, path: null }; }
}

async function lookup(db, refs) {
  const proj = { _id: 1, id: 1, slug: 1, visible: 1, pages_count: 1 };
  const books = db.collection('books');
  const rows = await books.find({ id: { $in: refs } }, { projection: proj }).toArray();
  const by = new Map(rows.map((b) => [b.id, b]));
  // books.id first; a re-minted book is reachable by its _id only (book-deletion-and-identity.md); /book/<slug> too
  let rest = refs.filter((r) => !by.has(r));
  const oids = rest.filter((r) => /^[0-9a-f]{24}$/.test(r)).map((r) => new ObjectId(r));
  if (oids.length) for (const b of await books.find({ _id: { $in: oids } }, { projection: proj }).toArray()) by.set(String(b._id), b);
  rest = rest.filter((r) => !by.has(r));
  if (rest.length) for (const b of await books.find({ slug: { $in: rest } }, { projection: proj }).toArray()) by.set(b.slug, b);
  return by;
}
const isPublic = (b) => !!b && b.visible === true && (b.pages_count || 0) > 0;

// ---- audit figures from CONCEPTS.md ---------------------------------------------------------------------------
function audits() {
  const txt = fs.readFileSync(path.join(SRC, 'CONCEPTS.md'), 'utf8');
  const out = {};
  for (const m of txt.matchAll(/^(\w+)\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+n=(\d+), (\d+) rejected \((\d+)%\), (\d+)–(\d+)%, (\d{4}-\d{2}-\d{2})$/gm)) {
    out[m[1]] = { n: +m[2], rejected: +m[3], pct: +m[4], lo: +m[5], hi: +m[6], date: m[7] };
  }
  if (!out.ALL) throw new Error('CONCEPTS.md: no ALL audit row — the table format changed');
  const judge = txt.match(/caught (\d+) of (\d+) planted mutants \((\d+)%, (\d+)–(\d+)%\)/);
  if (!judge) throw new Error('CONCEPTS.md: no planted-mutant sentence');
  out.judge = { caught: +judge[1], planted: +judge[2], pct: +judge[3], lo: +judge[4], hi: +judge[5] };
  // "Rejected claims were corrected or set `disputed` (not in markets)"
  const nc = txt.match(/corrected or set `disputed` \(not in ([a-z, ]+)\)/);
  out.uncorrected = nc ? nc[1].split(/,\s*|\s+and\s+/).map((s) => s.trim()).filter(Boolean) : [];
  // what the rejections were, from the audit's own report (quality-statements.md: name the kinds, as counts)
  const reportFile = path.join(SRC, 'audits', out.ALL.date, 'report.md');
  const report = fs.readFileSync(reportFile, 'utf8');
  const kinds = report.match(/^\| ALL \|.*\| misattributed (\d+), not-on-page (\d+), overstates (\d+) \|$/m);
  if (!kinds) throw new Error(`${reportFile}: no ALL row with kinds — the table format changed`);
  out.kinds = { overstates: +kinds[3], misattributed: +kinds[1], notOnPage: +kinds[2], noneContradicted: /No sampled claim was flatly contradicted by its page/.test(report) };
  return out;
}

// ---- essays -----------------------------------------------------------------------------------------------------
const REDACTIONS = fs.readdirSync(RED_DIR).filter((f) => f.endsWith('.json')).sort()
  .flatMap((f) => JSON.parse(fs.readFileSync(path.join(RED_DIR, f), 'utf8')).map((r) => ({ ...r, list: f })));
const redLog = [];
/** Apply a redaction list's `claim` / `source` / `term` entries (kind) for one id and field to one string. */
function redactField(concept, kind, id, field, text) {
  if (typeof text !== 'string') return text;
  for (const r of REDACTIONS.filter((x) => x[kind] === id && x.file.split('/')[0] === concept && (x.field || null) === field)) {
    const n = text.split(r.find).length - 1;
    if (n === 0 && (kind !== 'claim' || field)) continue; // a label, locator or avoid list: applies where it matches
    if (n !== 1) throw new Error(`${r.list}: ${concept} ${kind} ${id}${field ? ` (${field})` : ''}: expected 1 match, found ${n}: ${r.find.slice(0, 80)}`);
    text = text.replace(r.find, () => r.replace); r.used = true;
    redLog.push({ file: `${concept} ${kind} ${id}`, rule: r.why, text: r.find.slice(0, 160), to: r.replace.slice(0, 160) });
  }
  return text;
}

/** Remove "For Derek" sections and "How we got here" paragraphs; return [text, count]. */
function genericRedactions(md, file) {
  const lines = md.split('\n'); const out = []; let skipLevel = 0; let n = 0;
  for (const line of lines) {
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h && skipLevel && h[1].length <= skipLevel) skipLevel = 0;
    if (h && /^For Derek\b/i.test(h[2].trim())) { skipLevel = h[1].length; n++; redLog.push({ file, rule: 'section "For Derek" removed', text: h[2].trim() }); continue; }
    if (!skipLevel) out.push(line);
  }
  let text = out.join('\n');
  text = text.replace(/(^|\n\n)\*\*How we got here\.\*\*[\s\S]*?(?=\n\n|$)/g, (m, lead) => { n++; redLog.push({ file, rule: '"How we got here" paragraph removed', text: m.trim().slice(0, 120) }); return lead; });
  // Table rows whose status cell is ○ (unverified) or ✗ (disputed) are claims that are not shown (the timelines are
  // generated one row per claim). A dropped row that opens a group (when | author | work) hands those cells to the
  // next kept row of its group, so a claim never slides under the previous work.
  const rows = text.split('\n'); const kept = []; let head = null;
  for (const line of rows) {
    const cells = line.startsWith('|') ? line.split('|').slice(1, -1).map((x) => x.trim()) : null;
    if (!cells || cells.length < 2 || /^:?-+:?$/.test(cells[0])) { head = null; kept.push(line); continue; }
    const hasHead = cells[0] !== '';
    if (/^[○✗]$/.test(cells.at(-1))) {
      n++; redLog.push({ file, rule: `table row with status ${cells.at(-1)} removed (claim not shown)`, text: cells.join(' | ').slice(0, 120) });
      head = hasHead ? cells.slice(0, 3) : head;
      continue;
    }
    if (!hasHead && head) { cells.splice(0, head.length, ...head); kept.push(`| ${cells.join(' | ')} |`); }
    else kept.push(line);
    head = null;
  }
  return [kept.join('\n'), n];
}

function cleanTitle(t) {
  let s = t.replace(/^#\s+/, '').trim();
  if (/^U[a-z]/.test(s)) s = s.slice(1); // magic's generated titles carry a stray leading "U"
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function buildEssay(concept, file, raw, claimIndex, essaySlugs, stats) {
  const rel = `${concept}/ideas/${file}`;
  let md = raw;
  // per-file lists first (they were written against the original text), then the generic rules
  for (const r of REDACTIONS.filter((x) => x.file === rel)) {
    const n = md.split(r.find).length - 1;
    if (n !== 1) throw new Error(`${r.list}: ${rel}: expected 1 match, found ${n}: ${r.find.slice(0, 80)}`);
    md = md.replace(r.find, () => r.replace); r.used = true;
    redLog.push({ file: rel, rule: r.why, text: r.find.replace(/\s+/g, ' ').slice(0, 160), to: r.replace.replace(/\s+/g, ' ').slice(0, 160) });
  }
  let g; [md, g] = genericRedactions(md, rel); stats.generic += g;

  const h1 = md.match(/^#\s+.*$/m);
  const title = h1 ? cleanTitle(h1[0]) : file.replace(/\.md$/, '');
  if (h1) md = md.replace(h1[0], '').replace(/^\s+/, '');

  // claim refs → numbered links; numbering per essay, first-seen order. Each ref becomes a placeholder first, so a
  // later pattern can never re-read a marker an earlier one wrote ([[1]] looks like a [[claim-id]]).
  const num = new Map(); const marks = [];
  const mark = (s) => { marks.push(s); return `\u0001${marks.length - 1}\u0002`; };
  const ref = (c, id) => {
    const hit = claimIndex.get(c)?.get(id);
    if (!hit) {
      // not shown on the site: say why in plain text, never a dead link
      const status = STATUS.get(`${c}:${id}`);
      stats.refsPlain++; (stats.plain ||= []).push(`${c}:${id} (${status || 'unknown'})`);
      return mark(status === 'unverified' || status === 'disputed' ? `[${status}]` : SKIP.has(c) ? '[not yet published]' : '[not in the record]');
    }
    const key = `${c}:${id}`;
    if (!num.has(key)) num.set(key, num.size + 1);
    stats.refsLinked++;
    return mark(`[[${num.get(key)}]](${BASE}/${c}/claims/${hit.d}#${id})`);
  };
  const known = (c) => claimIndex.has(c) || SKIP.has(c);
  // `concept-kb:id` / `concept:id`, then concept-kb `id`, then [[id]] / [[concept:id]], then bare concept-kb:id, then `id`
  md = md.replace(/`([a-z]+)(?:-kb)?:([a-z0-9][a-z0-9-]*[a-z0-9])`/g, (m, c, id) => known(c) ? ref(c, id) : m);
  md = md.replace(/\b([a-z]+)-kb\s+`([a-z0-9][a-z0-9-]*[a-z0-9])`/g, (m, c, id) => known(c) ? `${c === concept ? '' : TITLE[c] || c} ${ref(c, id)}`.trim() : m);
  md = md.replace(/\[\[(?:([a-z]+)(?:-kb)?:)?([^\]\s|]+)\]\]/g, (m, c, id) => ref(c && known(c) ? c : concept, id));
  // single-bracket refs, [id] or [id, interpretive] (bath): only an id this concept knows, never a markdown link
  md = md.replace(/\[([a-z0-9][a-z0-9-]*[a-z0-9])(?:,\s*[a-z ]+)?\](?!\()/g, (m, id) => (claimIndex.get(concept)?.has(id) || STATUS.has(`${concept}:${id}`) ? ref(concept, id) : m));
  md = md.replace(/(?<![a-z-])([a-z]+)-kb:([a-z0-9][a-z0-9-]*[a-z0-9])/g, (m, c, id) => known(c) ? ref(c, id) : m);
  md = md.replace(/`([a-z0-9][a-z0-9-]*[a-z0-9])`/g, (m, id) => (claimIndex.get(concept)?.has(id) || STATUS.has(`${concept}:${id}`) ? ref(concept, id) : m));
  md = md.replace(/\u0001(\d+)\u0002/g, (_, i) => marks[+i]);
  // relative .md links: an essay of a published concept becomes a site link, anything else loses its link
  md = md.replace(/\[([^\]]+)\]\(((?!https?:|\/|#)[^)\s]+)\)/g, (m, text, href) => {
    const clean = href.split('#')[0];
    const parts = clean.split('/').filter((p) => p && p !== '.' && p !== '..');
    const base = parts.at(-1)?.replace(/\.md$/, '');
    const c = parts.length >= 3 && parts.at(-2) === 'ideas' ? parts.at(-3) : (parts.length === 2 && parts[0] === 'ideas' ? concept : (parts.length === 1 ? concept : null));
    if (c && base && essaySlugs.get(c)?.has(base)) { stats.essayLinks++; return `[${text}](${BASE}/${c}/${base})`; }
    stats.linksDropped++; return text;
  });
  // links into the private repo or the local machine go too
  md = md.replace(/\[([^\]]+)\]\((?:file:|https?:\/\/github\.com\/JDerekLomas\/)[^)]*\)/g, (m, text) => { stats.linksDropped++; return text; });
  const refs = [...num.keys()];
  return { slug: file.replace(/\.md$/, ''), title, md: md.trim() + '\n', refs: refs.length };
}

// ---- main -------------------------------------------------------------------------------------------------------
const AUD = audits();
const concepts = fs.readdirSync(path.join(SRC, 'concepts')).filter((c) => fs.existsSync(path.join(SRC, 'concepts', c, 'claims'))).sort();
const report = { generated: new Date().toISOString().slice(0, 10), concepts: {}, skipped: [] };

// pass 1: claims and sources, every concept (so cross-concept refs resolve)
const raw = {};
for (const c of concepts) {
  const dir = path.join(SRC, 'concepts', c);
  const ideas = fs.existsSync(path.join(dir, 'ideas')) ? fs.readdirSync(path.join(dir, 'ideas')).filter((f) => f.endsWith('.md') && f !== 'README.md' && !SKIP_ESSAYS.has(`${c}/ideas/${f}`)).sort() : [];
  if (ONLY && !ONLY.has(c)) continue;
  if (SKIP.has(c)) { report.skipped.push({ concept: c, why: 'in SKIP' }); continue; }
  if (!ideas.length) { report.skipped.push({ concept: c, why: 'no essays yet' }); continue; }
  if (!TITLE[c] || !QUESTION[c]) throw new Error(`${c}: no TITLE/QUESTION entry — write the reader-facing question before publishing it`);
  const reg = new Map();
  for (const f of [path.join(dir, 'sources.jsonl'), ...listJsonl(path.join(dir, 'sources.d'))]) for (const s of readJsonl(f)) reg.set(s.id, s);
  const claims = listJsonl(path.join(dir, 'claims')).flatMap(readJsonl);
  raw[c] = { dir, ideas, reg, claims };
}

for (const f of SKIP_ESSAYS.keys()) if (!fs.existsSync(path.join(SRC, 'concepts', f))) throw new Error(`SKIP_ESSAYS: ${f} not found — the essay moved or was renamed, so it would publish`);
const STATUS = new Map(Object.entries(raw).flatMap(([c, v]) => v.claims.map((cl) => [`${c}:${cl.id}`, cl.verification?.status])));
const refs = new Set();
for (const { reg, claims } of Object.values(raw)) for (const cl of claims) for (const s of cl.sources || []) {
  const r = reg.get(s.id) || {};
  const t = slTarget(s.url || r.sl?.url || r.url) || (r.sl?.book_id ? { ref: r.sl.book_id } : null);
  if (t?.ref) refs.add(t.ref);
}

let by; await withMongo(async (db) => { by = await lookup(db, [...refs]); }); // withMongo returns nothing
console.log(`books: ${refs.size} referenced, ${by.size} resolved, ${[...refs].filter((r) => isPublic(by.get(r))).length} public`);

const claimIndex = new Map();
const kept = {};
for (const [c, { reg, claims }] of Object.entries(raw)) {
  const st = { claims: claims.length, verified: 0, partial: 0, dropped: { unverified: 0, disputed: 0, other: 0 },
    sources: 0, quotesKept: 0, quotesDroppedCopyright: 0, quotesDroppedNotPublic: 0, slLinksDropped: 0 };
  const out = [];
  for (const cl of claims) {
    const status = cl.verification?.status;
    if (status !== 'verified' && status !== 'partial') { st.dropped[status in st.dropped ? status : 'other']++; continue; }
    st[status]++;
    const src = (cl.sources || []).map((s) => {
      st.sources++;
      const r = reg.get(s.id) || {};
      const url = s.url || r.sl?.url || r.url || null;
      const t = slTarget(url) || (!url && r.sl?.book_id ? { kind: 'book', ref: r.sl.book_id, path: `/book/${r.sl.book_id}` } : null);
      const authors = (r.authors || []).join(', ');
      const label = redactField(c, 'source', s.id, null, [authors, typeof r.year === 'number' && r.year < 0 ? `${-r.year} BCE` : r.year, r.title].filter(Boolean).join(', ') || s.id);
      const o = { l: label };
      if (s.locator) o.loc = redactField(c, 'claim', cl.id, 'loc', s.locator);
      if (t) {
        const b = t.ref ? by.get(t.ref) : null;
        if (isPublic(b)) {
          o.u = t.kind === 'book' ? `/book/${b.id || String(b._id)}` : t.path;
          // `field: "q"` with an empty replace withholds one library quote (an in-copyright translation, #2324)
          const q = s.quote ? redactField(c, 'claim', cl.id, 'q', s.quote) : null;
          if (q) { o.q = q; st.quotesKept++; } else if (s.quote) st.quotesWithheld = (st.quotesWithheld || 0) + 1;
          if (s.quote_original) o.qo = s.quote_original;
        } else {
          st.slLinksDropped++;
          if (s.quote) st.quotesDroppedNotPublic++;
          o.np = 1; // held, not public: named without a link
        }
      } else {
        if (s.quote) st.quotesDroppedCopyright++;
        if (url && /^https?:\/\//.test(url) && !/github\.com\/JDerekLomas\//.test(url)) o.u = url;
      }
      return o;
    });
    out.push({ id: cl.id, s: redactField(c, 'claim', cl.id, null, cl.statement), d: cl.domain, k: cl.kind, p: status === 'partial' ? 1 : undefined, src });
  }
  claimIndex.set(c, new Map(out.map((x) => [x.id, x])));
  kept[c] = { claims: out, st };
}

const essaySlugs = new Map(Object.entries(raw).map(([c, v]) => [c, new Set(v.ideas.map((f) => f.replace(/\.md$/, '')))]));
const index = { generated: report.generated, audit: { all: AUD.ALL, kinds: AUD.kinds, judge: AUD.judge }, concepts: [] };
if (ONLY) {
  for (const c of ONLY) if (!raw[c]) throw new Error(`--only ${c}: not found, in SKIP, or no essays`);
  // the other concepts, the shared audit figures and the date stay as the last full import wrote them
  const prev = JSON.parse(fs.readFileSync(path.join(OUT, 'index.json'), 'utf8'));
  Object.assign(index, { generated: prev.generated, audit: prev.audit, concepts: prev.concepts.filter((x) => !ONLY.has(x.slug)) });
}
if (!DRY) fs.mkdirSync(OUT, { recursive: true });
let total = 0;
for (const [c, { dir, ideas }] of Object.entries(raw)) {
  const est = { generic: 0, refsLinked: 0, refsPlain: 0, essayLinks: 0, linksDropped: 0 };
  const essays = ideas.map((f) => buildEssay(c, f, fs.readFileSync(path.join(dir, 'ideas', f), 'utf8'), claimIndex, essaySlugs, est));
  const keep = readJsonl(path.join(dir, 'keep-terms.jsonl')).map((k) => {
    // the first of the term's claims that is shown is its evidence link
    const id = (k.claims || []).find((x) => claimIndex.get(c).has(x));
    const avoid = (k.avoid || []).map((a) => redactField(c, 'term', k.term, 'avoid', a)).filter(Boolean);
    return { term: k.term, translit: k.translit, lang: k.lang, gloss: redactField(c, 'term', k.term, null, k.gloss), avoid,
      ...(id ? { evidence: `${BASE}/${c}/claims/${claimIndex.get(c).get(id).d}#${id}` } : {}) };
  });
  const { claims, st } = kept[c];
  const domains = [...new Set(claims.map((x) => x.d))];
  const a = AUD[c] || null;
  index.concepts.push({
    slug: c, title: TITLE[c], question: QUESTION[c], map: MAP[c] || null,
    essays: essays.map((e) => ({ slug: e.slug, title: e.title })),
    keepTerms: keep, domains,
    counts: { verified: st.verified, partial: st.partial, dropped: st.dropped.unverified + st.dropped.disputed + st.dropped.other, essays: essays.length },
    audit: a ? { ...a, corrected: !AUD.uncorrected.includes(c) } : null,
  });
  report.concepts[c] = { ...st, essays: essays.length, ...est };
  if (!DRY) {
    for (const [name, data] of [[`${c}-essays.json`, essays.map(({ slug, title, md }) => ({ slug, title, md }))], [`${c}-claims.json`, claims]]) {
      const f = path.join(OUT, name); fs.writeFileSync(f, JSON.stringify(data)); total += fs.statSync(f).size;
    }
  }
}
const unused = REDACTIONS.filter((r) => !r.used && ((r.claim || r.source || r.term) ? !!raw[r.file.split('/')[0]] : essaySlugs.get(r.file.split('/')[0])?.has(path.basename(r.file, '.md'))));
if (unused.length) throw new Error(`redactions never applied: ${unused.map((r) => r.file).join(', ')}`);
index.concepts.sort((a, b) => a.slug.localeCompare(b.slug));
if (!DRY) { const f = path.join(OUT, 'index.json'); fs.writeFileSync(f, JSON.stringify(index, null, 1) + '\n'); total += fs.statSync(f).size; }
report.redactions = redLog;
report.essaysSkipped = [...SKIP_ESSAYS].map(([file, why]) => ({ file, why }));
console.table(Object.fromEntries(Object.entries(report.concepts).map(([c, s]) => [c, { shown: s.verified + s.partial, partial: s.partial, dropped: s.dropped.unverified + s.dropped.disputed + s.dropped.other, essays: s.essays, quotesKept: s.quotesKept, quotesCopyright: s.quotesDroppedCopyright, quotesNotPublic: s.quotesDroppedNotPublic, refsLinked: s.refsLinked, refsPlain: s.refsPlain }])));
console.log('skipped', report.skipped, '\nredactions', redLog.length, DRY ? '(dry run, nothing written)' : `\nwrote ${OUT} ${(total / 1e6).toFixed(2)} MB`);
if (REPORT) fs.writeFileSync(REPORT, JSON.stringify(report, null, 1));
// new claims move which works each history cites on its map, the sources view (#7646)
if (!DRY) linkHistorySources();
