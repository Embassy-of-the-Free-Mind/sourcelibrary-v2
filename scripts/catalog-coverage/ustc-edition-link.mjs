#!/usr/bin/env node
/**
 * Link live early-printed books to their USTC EDITION (books.ustc_id = USTC sn),
 * judged against our own title-page text. Three stages, each a separate run:
 *
 *   propose  loads our copy of USTC (Supabase ustc_editions, 1449–1701) over a
 *            DIRECT Postgres connection (SUPABASE_DB_URL), then for each book takes
 *            the editions printed within ±1 year of it that share its author's
 *            surname or rare title words. Top candidates → JSONL. No writes.
 *   judge    claude -p --model <--judge-model, default sonnet> (subscription, stripped call) reads our record + the OCR of
 *            the first leaves and the last three (title page and colophon) beside
 *            each candidate's imprint, printer, place, format and pagination. It
 *            returns same_edition / other_edition / different_work / unsure, and
 *            for the chosen candidate copies the place and printer words off OUR
 *            page and says whether each agrees with the record. JSONL. No writes.
 *   apply    writes ustc_id + ustc_match (with imprint_check) +
 *            field_provenance.ustc_id and one sweep_log row per book, ONLY for
 *            same_edition verdicts whose sn is a proposed candidate and whose USTC
 *            year is within ±1. Then it stamps edition_external_ids through
 *            materialize-edition-keys.ts --ids-file, which is where the scope rule
 *            lives (ustcEditionLink): `edition` only when the year is equal AND the
 *            printer was read on our page, found in the page text, and agrees,
 *            with the place not differing (#1796; place alone stopped promoting
 *            in #1804, and a quote off a modern cover sheet does not count).
 *            Everything else is stored
 *            `unverified`, which no reader surface prints. Dry run unless --apply.
 *            Backup of every before-state.
 *   undo     puts back the before-state of every book in a backup file that still
 *            carries this run's match. Dry run unless --apply.
 *
 * Why not backfill-ustc-matches.mjs / matchToUstc(): they query ustc_editions over
 * the REST API, whose statement timeout fires under load and is caught as "no
 * match" (half of a 200-book pilot came back empty), and they accept a record
 * anywhere in ±20 years on 50% title overlap — the right WORK, often another
 * EDITION — written unjudged.
 *
 * PRIOR ART: scripts/catalog-coverage/backfill-ustc-matches.mjs — REST timeouts read as no-match, ±20-year window, unjudged writes; scripts/translation-layer/lib.mjs titleFit — work-level, not edition-level.
 *
 * Usage (on a box with SUPABASE_DB_URL; the main box has it):
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-edition-link.mjs propose --sample 200 --out p.jsonl
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-edition-link.mjs propose --all --out p.jsonl
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-edition-link.mjs judge --in p.jsonl --out j.jsonl [--conc 4]
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-edition-link.mjs apply --in j.jsonl [--apply] [--no-stamp]
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-edition-link.mjs undo --in scripts/maintenance/backups/<run>-<ts>.json [--apply]
 *   --judge-model haiku|sonnet (judge, default sonnet): Haiku passed the #1804 gate's by-eye bar, 40/40 (v3 #1859).
 *            The model is stored on each row and stamped into imprint_check.by and ustc_match.model.
 *   --run <id> names the sweep (default ustc-edition-link-1796); --seed <text> makes `propose --sample` a repeatable draw.
 *   --stored (propose and apply): books that already carry a ustc_id with no imprint_check. The stored number's own
 *   row joins the candidates unmarked; apply confirms it (adds the check), replaces it (another record is the same
 *   edition; the old number kept in ustc_match.previous), or keeps it with the verdict in ustc_match.recheck.
 *   --hidden (propose): hidden books with page text (pages_ocr > 0) instead of visible ones.
 *   Add --edition-scope-only to propose to take just the books stamped `edition` under the year-only rule (#1804 step 4).
 *   --wide (propose): the wider candidate search of v3 #1829 (ustc-wide-search.mjs): stems of the author's name in any
 *            order, the years USTC gives in brackets, and, with --facts, the page's own title words, year, place and
 *            printer. Off by default; without it propose is unchanged.
 *   --facts <f.jsonl> (propose --wide): page facts by book, from the `facts` stage.
 *   --ids <file> (propose): only these books (one id per line, or JSONL with book_id), still inside the scope.
 *   facts --in <jsonl with book_id> --out f.jsonl [--reuse a.jsonl,b.jsonl.gz] [--no-call] [--judge-model haiku]
 *            The page facts for --wide, from STORED OCR of the leaves pickLeaves chooses (never images, #1842). A book
 *            with a judge row in --reuse takes the place, printer and year that judge quoted off its page, and its title
 *            words from the title leaf, with no call; any other book gets one model read of its OCR leaves (--no-call:
 *            the title words only). A book with no OCR on those leaves gets no facts.
 *
 * Verdicts judged before 2026-12-04 (the November run, /root/ustc-7761 on main) carry no
 * place or printer reading: apply stores them `unverified`. Judge them again to verify them.
 *
 * Issue: #7761 (edition identity for the USTC coverage count, #7751); the imprint rule: v3 #1796.
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { imprintCheck, expectedScope, storedOutcome, pageYear, headAndFoot, pickLeaves, FRONT_LEAVES, BACK_LEAVES, twinOf } from './ustc-imprint-check.mjs';
import { recordSweepAction } from '../lib/sweep-log.mjs';
import { newPgClient } from '../lib/pg-client.mjs';
import { claudeCall } from '../lib/claude-cli.mjs';
import zlib from 'node:zlib';
import { buildWideIndex, proposeWide, factsFromCheck, FACTS_PROMPT, parseFacts, titleLeaf, leafWords } from './ustc-wide-search.mjs';

const [, , STAGE, ...rest] = process.argv;
const arg = (k, d = null) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : d; };
const flag = (k) => rest.includes(`--${k}`);
const OUT = arg('out'), IN = arg('in'), CONC = +arg('conc', 4);
// 7761 is the November pilot (124 books, year-only rule). Runs under the imprint rule take a new id so an undo can name them.
const RUN = arg('run', 'ustc-edition-link-1796');
// v3: same prompt as v2; the leaves shown are chosen by pickLeaves() (a tagged title page is always among them).
// v4: the same prompt and leaves on the STRIPPED call (no tools, no settings, empty folder, short system prompt), with
// the judge model as a flag (v3 #1859: on the 452-row gate Haiku's edition rows were 40/40 right by eye).
const JUDGE_VERSION = 'v4-stripped';
const JUDGE_MODELS = { sonnet: 'claude-sonnet (cli)', haiku: 'claude-haiku (cli)' };
const JUDGE_MODEL = arg('judge-model', 'sonnet');
if (!JUDGE_MODELS[JUDGE_MODEL]) { console.error(`--judge-model must be one of ${Object.keys(JUDGE_MODELS).join(', ')}`); process.exit(1); }
// Rows judged before v4 carry no model: every one of them was judged by Sonnet.
const judgedBy = (r) => r.model ?? JUDGE_MODELS.sonnet;
// The short name ('sonnet', 'haiku') for the field_provenance method text, so a Haiku-judged row never reads "sonnet".
const judgeName = (r) => judgedBy(r).replace(/^claude-| \(cli\)$/g, '');
if (!process.env.MONGODB_URI) { console.error('MONGODB_URI required'); process.exit(1); }

// USTC is European print: these are the languages it catalogues; manuscripts are out.
const LANGS = ['Latin', 'German', 'de', 'French', 'Italian', 'Greek', 'Hebrew', 'English', 'Dutch', 'Spanish', 'Portuguese',
  'Polish', 'Czech', 'Danish', 'Swedish', 'Hungarian', 'Icelandic', 'Catalan', 'Croatian', 'Slovenian', 'Ancient Greek', 'Welsh'];
// --hidden: the third slice of the full pass (#1804 step 5): hidden books with page TEXT, instead of visible ones.
// pages_count counts page images: 68,441 of 75,266 hidden books in frame have images and no OCR (0 of 60 sampled
// had an OCR page), so the judge would read nothing. pages_ocr > 0 keeps the 6,825 there is a page to verify against.
const HIDDEN = rest.includes('--hidden');
const VISIBLE = HIDDEN ? { $ne: true } : true;
const WITH_TEXT = HIDDEN ? { pages_ocr: { $gt: 0 } } : {};
const SCOPE = {
  visible: VISIBLE, pages_count: { $gt: 0 }, ...WITH_TEXT, language: { $in: LANGS },
  'image_source.provider': { $nin: ['heidelberg', 'vatican'] },
  $and: [
    { $or: [{ year: { $gte: 1450, $lte: 1700 } }, { published: { $gte: 1450, $lte: 1700 } }] },
    { $or: [{ ustc_id: { $exists: false } }, { ustc_id: null }] },
  ],
};
// --stored (#1804 step 4): books that already carry a number nobody has checked against the page.
// The stored number is judged again beside the usual candidates, never trusted.
const STORED = flag('stored');
const SCOPE_STORED = {
  visible: VISIBLE, pages_count: { $gt: 0 }, ...WITH_TEXT, language: { $in: LANGS },
  'image_source.provider': { $nin: ['heidelberg', 'vatican'] },
  ustc_id: { $exists: true, $nin: [null, ''] }, 'ustc_match.imprint_check': { $exists: false },
  $or: [{ year: { $gte: 1450, $lte: 1700 } }, { published: { $gte: 1450, $lte: 1700 } }],
  ...(flag('edition-scope-only') ? { 'edition_external_ids.ustc_scope': 'edition' } : {}),
};
const yearOf = (b) => { for (const v of [b.year, b.published]) { const m = String(v ?? '').match(/\b(1[4-7]\d\d)\b/); if (m) return +m[1]; } return null; };
const readJsonl = (f) => (f.endsWith('.gz') ? zlib.gunzipSync(fs.readFileSync(f)).toString('utf8') : fs.readFileSync(f, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
// --ids: a list of book ids, one per line, or JSONL rows carrying book_id.
const readIds = (f) => fs.readFileSync(f, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => (l.startsWith('{') ? JSON.parse(l).book_id : l));
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } })); }

// Early-modern spelling folds: diacritics off, u/v and i/j merged, letters only.
const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/v/g, 'u').replace(/j/g, 'i').replace(/[^a-z\s]/g, ' ');
const STOP = new Set('cum quae quod qui quibus atque etiam sive item nunc primum nova noua nouum libri liber libro tomus tome pars partes und oder der die das des dem den von vnd auff durch sampt ganz gantz eines einer einem neue neuw newe dans avec pour sont leur leurs plus della delle degli nella sopra libro libri como para nuevamente with from that this which their unto'.split(' ').map(fold));
const toks = (s) => [...new Set(fold(s).split(/\s+/).filter((w) => w.length >= 4 && !STOP.has(w)))];
const surname = (a) => { const s = fold(String(a ?? '').split(/[,(]/)[0]).trim().split(/\s+/); return s.length ? s[s.length - 1] : ''; };
const surnameOfBook = (a) => { if (!a) return ''; const raw = String(a); return raw.includes(',') ? surname(raw) : (fold(raw).trim().split(/\s+/).filter((w) => w.length > 2).pop() || ''); };

const client = new MongoClient(process.env.MONGODB_URI); await client.connect();
const db = client.db('bookstore'); const books = db.collection('books');

if (STAGE === 'propose') {
  if (!process.env.SUPABASE_DB_URL) { console.error('SUPABASE_DB_URL required (direct Postgres; the REST API times out on ustc_editions)'); process.exit(1); }
  const proj = { id: 1, title: 1, original_title: 1, display_title: 1, author: 1, year: 1, published: 1, language: 1, published_place: 1, published_location: 1, publisher: 1, pages_count: 1, 'image_source.provider': 1, ustc_id: 1, 'ustc_match.match_method': 1 };
  // --seed: order every book in scope by sha256(seed:id) and take the first N, so a draw can be repeated and audited.
  const SEED = arg('seed');
  const rank = (b) => crypto.createHash('sha256').update(`${SEED}:${b.id}`).digest('hex');
  const IDS = arg('ids') ? readIds(arg('ids')) : null;
  const Q = { ...(STORED ? SCOPE_STORED : SCOPE), ...(IDS ? { id: { $in: IDS } } : {}) };
  const rows = flag('all') || IDS
    ? await books.find(Q, { projection: proj }).toArray()
    : SEED
      ? (await books.find(Q, { projection: proj }).toArray()).map((b) => [rank(b), b]).sort((a, b2) => (a[0] < b2[0] ? -1 : 1)).slice(0, +arg('sample', 200)).map(([, b]) => b)
      : await books.aggregate([{ $match: Q }, { $sample: { size: +arg('sample', 200) } }, { $project: proj }]).toArray();
  const pc = newPgClient(); await pc.connect();
  await pc.query('SET statement_timeout = 0');
  const t0 = Date.now();
  const COLS = 'sn, author_1, title, imprint, place, printer_1, year, format, pagination, language_1, work_cluster_id';
  const { rows: E } = await pc.query(`SELECT ${COLS} FROM ustc_editions WHERE year BETWEEN 1449 AND 1701 AND sn IS NOT NULL`);
  // The stored number's own row, fetched by number even when its year is outside the window.
  const storedRow = new Map();
  if (STORED) {
    const sns = [...new Set(rows.map((b) => parseInt(String(b.ustc_id), 10)).filter(Number.isFinite))];
    const { rows: S } = await pc.query(`SELECT DISTINCT ON (sn) ${COLS} FROM ustc_editions WHERE sn = ANY($1::bigint[])`, [sns]);
    for (const e of S) storedRow.set(Number(e.sn), e);
    console.log(`stored numbers ${sns.length} · found in ustc_editions ${storedRow.size}`);
  }
  await pc.end();
  console.log(`ustc editions 1449–1701: ${E.length} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  if (IDS) console.log(`--ids ${IDS.length} · in scope ${rows.length}`);
  // --wide (v3 #1829): its own index and scoring; the narrow search below is untouched.
  const WIDE = flag('wide');
  const W = WIDE ? buildWideIndex(E) : null;
  const FACTS = WIDE && arg('facts') ? new Map(readJsonl(arg('facts')).map((r) => [r.book_id, r.facts])) : new Map();
  if (WIDE) console.log(`--wide · page facts for ${rows.filter((b) => FACTS.get(b.id)).length} of ${rows.length} books`);
  // Per-year indexes: surname → rows, title token → rows; document frequency for rarity.
  const byYear = new Map(), df = new Map();
  for (let i = 0; i < E.length; i++) {
    const e = E[i]; e._t = toks(e.title); e._s = surname(e.author_1);
    let Y = byYear.get(e.year); if (!Y) byYear.set(e.year, Y = { sur: new Map(), tok: new Map() });
    if (e._s) (Y.sur.get(e._s) || Y.sur.set(e._s, []).get(e._s)).push(i);
    for (const w of e._t) { (Y.tok.get(w) || Y.tok.set(w, []).get(w)).push(i); df.set(w, (df.get(w) || 0) + 1); }
  }
  const idf = (w) => Math.log(E.length / (1 + (df.get(w) || 0)));
  const out = fs.createWriteStream(OUT);
  let withC = 0;
  for (const b of rows) {
    const y = yearOf(b), sur = surnameOfBook(b.author);
    const bt = toks([b.original_title, b.title].filter(Boolean).join(' ')).filter((w) => idf(w) > 4); // ~ < 25K editions
    const wsum = bt.reduce((a, w) => a + idf(w), 0) || 1;
    const score = new Map();
    for (let yy = (y ?? 0) - 1; y != null && yy <= y + 1; yy++) {
      const Y = byYear.get(yy); if (!Y) continue;
      const hit = new Set(sur ? Y.sur.get(sur) || [] : []);
      for (const w of bt) for (const i of Y.tok.get(w) || []) hit.add(i);
      for (const i of hit) {
        const e = E[i]; const shared = e._t.filter((w) => bt.includes(w));
        const t = shared.reduce((a, w) => a + idf(w), 0) / wsum;
        const s = t + (sur && e._s === sur ? 0.35 : 0) - (yy === y ? 0 : 0.05);
        if (s >= 0.4) score.set(i, s);
      }
    }
    let candidates = WIDE
      ? proposeWide(W, { title: b.title, original_title: b.original_title, author: b.author, year: y }, FACTS.get(b.id) ?? null).map(({ _t, _s, ...e }) => e)
      : [...score.entries()].sort((a, b2) => b2[1] - a[1]).slice(0, 5)
        .map(([i, s]) => { const { _t, _s, ...e } = E[i]; return { ...e, score: +s.toFixed(3) }; });
    const stored_sn = STORED ? parseInt(String(b.ustc_id), 10) : null;
    if (STORED) {
      // The stored row joins the candidates wherever it scored; nothing tells the judge which one it is, and the
      // order is by a hash of the number so its position says nothing either.
      const own = storedRow.get(stored_sn);
      if (own && !candidates.some((c) => Number(c.sn) === stored_sn)) { const { _t, _s, ...e } = own; candidates.push({ ...e, score: null }); }
      candidates = candidates.sort((a, b2) => (crypto.createHash('sha256').update(`c:${a.sn}`).digest('hex') < crypto.createHash('sha256').update(`c:${b2.sn}`).digest('hex') ? -1 : 1));
    }
    if (candidates.length) withC++;
    out.write(JSON.stringify({ book_id: b.id, title: b.title, original_title: b.original_title ?? null, author: b.author ?? null, year: y,
      place: b.published_place || b.published_location || null, publisher: b.publisher ?? null, pages_count: b.pages_count,
      provider: b.image_source?.provider ?? null, language: b.language, candidates,
      ...(WIDE ? { search: 'wide-1829', facts_source: FACTS.get(b.id)?.source ?? null } : {}),
      ...(STORED ? { stored_sn, stored_match_method: b.ustc_match?.match_method ?? null } : {}) }) + '\n');
  }
  out.end();
  console.log(`books ${rows.length} · with candidates ${withC}`);
}

async function pageText(id) {
  // The first leaves and the last ones, by page ORDER (a few books number their leaves from
  // below zero, so "page_number <= 12" is not "the first twelve"). pickLeaves() chooses among
  // them: the title page OCR tagged, the first leaves with printed words, the colophon. A long
  // leaf keeps its head and its foot, because the imprint stands at the foot of a title page.
  const proj = { projection: { page_number: 1, 'ocr.data': 1 } };
  const pages = db.collection('pages');
  const front = await pages.find({ book_id: id }, proj).sort({ page_number: 1 }).limit(FRONT_LEAVES).toArray();
  const back = (await pages.find({ book_id: id }, proj).sort({ page_number: -1 }).limit(BACK_LEAVES).toArray()).reverse();
  // Leaves as the judge sees them: the imprint check looks for each quote on the leaf the judge names.
  return pickLeaves(front, back).map((l) => ({ n: l.n, text: headAndFoot(l.text) }));
}
const showLeaves = (leaves) => (leaves.length ? leaves.map((l) => `--- leaf ${l.n} ---\n${l.text}`).join('\n') : `(no OCR text on the first ${FRONT_LEAVES} leaves or the last ${BACK_LEAVES})`);
// The clean call (scripts/lib/claude-cli.mjs): no tools, no MCP, no settings or CLAUDE.md, run from an empty folder,
// subscription only. Resolves to { text, usage, costUsd }; a failed call has text ''.
const claude = (prompt) => claudeCall(prompt, { model: JUDGE_MODEL, system: 'You are a careful bibliographer. Answer exactly as asked.', timeoutMs: 180000, label: RUN });
// What one judged book cost, written on the book (#1869). Subscription calls bill $0, so dollars hide the spend: the
// tokens are the measure (an account's weekly limit is spent in them), and list_usd is the CLI's API-price figure for
// comparison, never a charge. tokens null = not recorded (judged before 2026-12-05, or read by eye).
const callCost = (r) => ({ billed_usd: 0, basis: 'subscription', tokens: r.usage ?? null, list_usd: r.list_usd ?? null });

const JUDGE = `You decide whether a scanned book is a SPECIFIC printed edition recorded in the USTC catalogue.
An edition = one printing: same text, same printer/publisher, same place, same year (allow ±1 for dating conventions).
A reprint by another printer, another year, or another city is a DIFFERENT edition even if the title is identical.
Evidence: our catalogue record and the OCR text of the first leaves (usually the title page with its imprint: place, printer, year) and of the last leaves (the colophon, when there is one).
Weigh the title-page or colophon imprint above our catalogue record.
If the OCR shows no imprint, decide from our record: USTC aims to list every edition, so when exactly ONE candidate is the same work by the same author within the year, answer same_edition (imprint_seen false). When two or more same-work candidates remain and nothing separates them (place, printer, volume, impression), answer unsure.
A volume can bind several works: if our title page names a different work than the candidate, answer different_work.
imprint_seen = true only if the OCR itself shows place, printer or year on a title page or colophon.
Then, for the candidate you chose (or the closest one), read the place and the printer off OUR PAGES ONLY, never from our catalogue record:
page_place / page_printer / page_year = the words exactly as the OCR prints them (for example "Venetiis", "apud Aldi filios", "M.D.XXXIII"), or null when the OCR does not show them. Copy, do not normalise or translate.
For "place" answer "agrees" when page_place names the candidate's place in any language or Latin form (Venetiis = Venezia, Lugduni = Lyon, Lugduni Batavorum = Leiden, Coloniae Agrippinae = Köln); "differs" when it names another place; "not_on_page" when page_place is null.
For "printer" answer "agrees" when page_printer names the candidate's printer or a publisher named in its imprint, in any spelling or language (Frobeniana = Froben, apud haeredes Aldi = Manuzio heirs); "differs" when it names someone else; "not_on_page" when page_printer is null or the candidate gives no printer (s.n.).
leaf = the leaf number those words stand on, or null.
Answer with ONE line of JSON and nothing else:
{"verdict":"same_edition|other_edition|different_work|unsure","sn":<candidate sn or null>,"imprint_seen":true|false,"page_place":<string or null>,"page_printer":<string or null>,"page_year":<string or null>,"place":"agrees|differs|not_on_page","printer":"agrees|differs|not_on_page","leaf":<number or null>,"reason":"<= 25 words citing the imprint evidence"}`;

if (STAGE === 'facts') {
  // Page facts for propose --wide (v3 #1829). Resumable: books already in --out are skipped.
  const reuse = new Map();
  for (const f of (arg('reuse') ?? '').split(',').filter(Boolean)) {
    for (const r of readJsonl(f)) if (r.imprint_check && r.verdict !== 'unparsed') reuse.set(r.book_id, r); // the later file wins
  }
  const ids = [...new Set(readJsonl(IN).map((r) => r.book_id))];
  const done = OUT && fs.existsSync(OUT) ? new Set(readJsonl(OUT).map((r) => r.book_id)) : new Set();
  const todo = ids.filter((id) => !done.has(id));
  const NOCALL = flag('no-call');
  console.log(`books ${ids.length} · done ${done.size} · to do ${todo.length} · judge rows to reuse ${todo.filter((id) => reuse.has(id)).length}${NOCALL ? ' · no model calls' : ''}`);
  let k = 0, empties = 0; const tally = {};
  await pool(todo, CONC, async (id) => {
    const leaves = await pageText(id);
    let facts = null, usage = null, list_usd = null;
    if (!leaves.length) facts = null;
    else if (reuse.has(id)) facts = factsFromCheck(reuse.get(id), leaves);
    else if (NOCALL) { const tl = titleLeaf(leaves); facts = tl ? { source: 'ocr-title', title: leafWords(tl.text), title_leaf: tl.n } : null; }
    else {
      const call = await claude(FACTS_PROMPT(showLeaves(leaves)));
      if (!call.text.trim()) { if (++empties >= 12) { console.error(`STOPPED: ${empties} empty replies in a row. ${k} read this run; re-run to continue.`); process.exit(3); } return; }
      empties = 0; usage = call.usage; list_usd = call.costUsd;
      facts = parseFacts(call.text);
      if (facts) facts.model = JUDGE_MODELS[JUDGE_MODEL];
    }
    const src = facts?.source ?? (leaves.length ? 'none' : 'no-ocr'); tally[src] = (tally[src] || 0) + 1;
    fs.appendFileSync(OUT, JSON.stringify({ book_id: id, facts, leaves: leaves.map((l) => l.n), usage, list_usd, at: new Date().toISOString() }) + '\n');
    if (++k % 25 === 0) console.log(`  ${k}/${todo.length}`, JSON.stringify(tally));
  });
  console.log(`facts written ${k}`, JSON.stringify(tally));
}

if (STAGE === 'judge') {
  const rows = readJsonl(IN).filter((r) => r.candidates?.length);
  const done = OUT && fs.existsSync(OUT) ? new Set(readJsonl(OUT).map((r) => r.book_id)) : new Set();
  const todo = rows.filter((r) => !done.has(r.book_id));
  console.log(`with candidates ${rows.length} · judged ${done.size} · to do ${todo.length}`);
  let k = 0, empties = 0;
  await pool(todo, CONC, async (r) => {
    const cands = r.candidates.map((c) => `sn ${c.sn} | ${c.author_1 ?? ''} | ${c.title} | imprint: ${c.imprint ?? ''} | place: ${c.place ?? ''} | printer: ${c.printer_1 ?? ''} | year: ${c.year} | ${c.format ?? ''} | ${c.pagination ?? ''}`).join('\n');
    const leaves = await pageText(r.book_id);
    const text = showLeaves(leaves);
    const prompt = `${JUDGE}\n\nOUR BOOK\ntitle: ${r.title}\nauthor: ${r.author ?? ''}\nyear: ${r.year ?? ''}\nplace: ${r.place ?? ''}\npublisher: ${r.publisher ?? ''}\nleaves scanned: ${r.pages_count}\n\nFIRST AND LAST LEAVES (OCR)\n${text}\n\nUSTC CANDIDATES\n${cands}`;
    const call = await claude(prompt);
    const raw = call.text;
    // An empty reply is a failed call (limit, timeout), not a verdict: leave the book out so a re-run judges it.
    if (!raw.trim()) { if (++empties >= 12) { console.error(`STOPPED: ${empties} empty replies in a row (a spent limit or a logged-out CLI). ${k} judged this run; re-run to continue.`); process.exit(3); } return; }
    empties = 0;
    let v = null; try { v = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? 'null'); } catch { /* unparsed */ }
    // The imprint check is made here, against the very leaves the judge saw: a quoted place or printer that is not on the leaf it named does not count.
    fs.appendFileSync(OUT, JSON.stringify({ book_id: r.book_id, verdict: v?.verdict ?? 'unparsed', sn: v?.sn ?? null, imprint_seen: v?.imprint_seen ?? null,
      imprint_check: v ? imprintCheck(v, leaves) : null, judge: JUDGE_VERSION, model: JUDGE_MODELS[JUDGE_MODEL], judged_at: new Date().toISOString(), usage: call.usage, list_usd: call.costUsd,
      reason: v?.reason ?? raw.slice(0, 200), candidates: r.candidates, year: r.year, title: r.title,
      ...(r.stored_sn != null ? { stored_sn: r.stored_sn, stored_match_method: r.stored_match_method ?? null } : {}) }) + '\n');
    if (++k % 10 === 0) console.log(`  ${k}/${todo.length}`);
  });
}

if (STAGE === 'apply' && STORED) {
  // Outcomes for a book whose number was stored before anyone read its page (#1804 step 4):
  //   confirm  same_edition and the stored number → the check is added to the existing match, then restamped
  //   replace  same_edition and ANOTHER number    → the number is replaced (old one in ustc_match.previous and the sweep log)
  //   keep     anything else                      → the number stays; the verdict goes to ustc_match.recheck
  // Never promote on trust: the stamp reads only the check made here.
  const APPLY = flag('apply');
  const rows = readJsonl(IN).filter((r) => r.stored_sn != null && r.verdict !== 'unparsed');
  const plan = [], tally = {};
  for (const r of rows) {
    let { outcome, c, check, scope } = storedOutcome(r);
    // A number a person chose is never overwritten by a model: the disagreement is recorded for a person to read.
    if (outcome === 'replace' && /^hand/.test(r.stored_match_method ?? '')) { outcome = 'keep'; c = null; check = null; scope = 'unverified'; }
    const k = `${outcome} · ${scope} · ${r.stored_match_method ?? 'no method'}`; tally[k] = (tally[k] || 0) + 1;
    plan.push({ r, c, check, outcome, scope });
  }
  console.log(`stored rows ${rows.length} · ${APPLY ? 'APPLY' : 'dry run'}`);
  for (const [k, n] of Object.entries(tally).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(6)}  ${k}`);
  if (APPLY) {
    const ts = Date.now();
    fs.mkdirSync('scripts/maintenance/backups', { recursive: true });
    const bf = `scripts/maintenance/backups/${RUN}-${ts}.json`, idsFile = `scripts/maintenance/backups/${RUN}-${ts}.ids.txt`, partial = `${bf}.partial.jsonl`;
    const backup = [], written = []; let stale = 0;
    for (const { r, c, check, outcome, scope } of plan) {
      const sameNum = { $in: [r.stored_sn, String(r.stored_sn)] };
      const before = await books.findOne({ id: r.book_id, ustc_id: sameNum }, { projection: { id: 1, ustc_id: 1, ustc_match: 1, 'field_provenance.ustc_id': 1, edition_external_ids: 1, 'locations.source': 1 } });
      if (!before) { stale++; continue; }
      before.had_ustc_location = (before.locations ?? []).some((l) => l?.source === 'ustc'); delete before.locations;
      fs.appendFileSync(partial, JSON.stringify(before) + '\n');
      const now = new Date();
      const recheck = { run: RUN, outcome, verdict: r.verdict, sn: r.sn ?? null, reason: r.reason, judge: r.judge ?? null, judged_at: r.judged_at ?? null,
        ...(check ? { imprint_check: check } : {}), previous_confidence: before.ustc_match?.confidence ?? null };
      // A row read by eye with the page image open carries `by: 'eye'` and `read_by` naming the reader (a model with the
      // image open is not a person: 'hand' stays for a human's own reading); every other row is the judge's.
      const stamped = check ? { ...check, by: ['eye', 'hand'].includes(r.by) ? r.by : judgedBy(r), ...(r.read_by ? { read_by: r.read_by } : {}), judge: r.judge ?? null, judged_at: r.judged_at ?? null } : null;
      let set;
      if (outcome === 'confirm') {
        set = { ...(stamped ? { 'ustc_match.imprint_check': stamped } : {}), 'ustc_match.recheck': recheck, 'ustc_match.ustc_year': c.year,
          'ustc_match.confidence': scope === 'edition' ? 'high' : (before.ustc_match?.confidence === 'low' ? 'low' : 'medium') };
      } else if (outcome === 'replace') {
        set = { ustc_id: c.sn, ustc_match: { ustc_sn: c.sn, ustc_title: c.title, ustc_author: c.author_1, ustc_year: c.year, ustc_language: c.language_1, ustc_place: c.place, ustc_printer: c.printer_1,
          confidence: scope === 'edition' ? 'high' : 'medium', imprint_seen: !!r.imprint_seen, ...(stamped ? { imprint_check: stamped } : {}),
          reasoning: r.reason, match_method: 'edition-judged', model: judgedBy(r), matched_at: now, run: RUN, cost: callCost(r), recheck,
          previous: { ustc_id: before.ustc_id, match_method: before.ustc_match?.match_method ?? null, confidence: before.ustc_match?.confidence ?? null } },
        'field_provenance.ustc_id': { source: RUN, method: `stored number judged again beside ustc_editions candidates (${judgeName(r)}, title page and colophon OCR); another record chosen`, confidence: scope === 'edition' ? 'high' : 'medium', date: now } };
      } else {
        set = { 'ustc_match.recheck': recheck };
      }
      // A number stored with no match record at all (ustc_match null) cannot take dotted keys: write the object whole.
      if (before.ustc_match == null && outcome !== 'replace') {
        set = { ustc_match: Object.fromEntries(Object.entries(set).map(([k, v]) => [k.replace(/^ustc_match\./, ''), v])) };
      }
      const res = await books.updateOne({ id: r.book_id, ustc_id: sameNum }, { $set: set });
      if (res.modifiedCount === 1) {
        backup.push(before); written.push(r.book_id);
        await recordSweepAction(db, { sweep: RUN, book_id: r.book_id, action: `ustc-stored-${outcome}`, detail: { old_ustc: before.ustc_id, new_ustc: outcome === 'replace' ? c.sn : before.ustc_id, verdict: r.verdict, expected_scope: scope, method: before.ustc_match?.match_method ?? null } });
      }
    }
    fs.writeFileSync(bf, JSON.stringify(backup)); fs.writeFileSync(idsFile, written.join('\n') + '\n');
    console.log(`written ${written.length} · stale ${stale} · backup ${bf}`);
    if (written.length && !flag('no-stamp')) {
      const st = spawnSync('npx', ['tsx', 'scripts/maintenance/materialize-edition-keys.ts', `--ids-file=${idsFile}`, '--apply'], { stdio: 'inherit' });
      if (st.status !== 0) console.error(`STAMP FAILED (exit ${st.status}). Re-run: npx tsx scripts/maintenance/materialize-edition-keys.ts --ids-file=${idsFile} --apply`);
    }
    const exp = plan.filter((x) => x.scope === 'edition' && written.includes(x.r.book_id)).length;
    console.log(`read back: ${await books.countDocuments({ id: { $in: written }, 'ustc_match.recheck.run': RUN })} of ${written.length} carry this run · ${await books.countDocuments({ id: { $in: written }, 'edition_external_ids.ustc_scope': 'edition' })} at edition scope (expected ${exp})`);
    console.log(`undo: node --env-file=.env.production.local scripts/catalog-coverage/ustc-edition-link.mjs undo --run ${RUN} --in ${bf} --apply`);
  }
}

if (STAGE === 'apply' && !STORED) {
  const APPLY = flag('apply');
  const rows = readJsonl(IN).filter((r) => r.verdict === 'same_edition');
  const plan = [];
  const tally = { edition: 0, unverified: 0 }, why = {};
  for (const r of rows) {
    const c = r.candidates.find((x) => x.sn === r.sn);
    if (!c) { console.log(`  skip ${r.book_id}: sn ${r.sn} not among candidates`); continue; }
    if (r.year && Math.abs(c.year - r.year) > 1) { console.log(`  skip ${r.book_id}: USTC year ${c.year} vs ${r.year}`); continue; }
    // A row judged before the imprint rule has no imprint_check: it is stored unverified.
    // A pick between two records the imprint cannot tell apart is marked, and the stamp keeps it unverified (#1804).
    const twin = twinOf(c, r.candidates);
    const check = r.imprint_check ? { ...r.imprint_check, ...(twin != null ? { twin_sn: twin } : {}) } : null;
    const scope = expectedScope({ bookYear: r.year ?? null, ustcYear: c.year, check });
    tally[scope]++;
    const k = !check ? 'no imprint reading (judged before #1796)' : r.year == null ? 'our record has no year' : r.year !== c.year ? 'year off by one' : check.twin_sn != null ? 'a twin record the imprint cannot tell apart'
      : pageYear(check.year_on_page) != null && pageYear(check.year_on_page) !== c.year ? `the page prints ${pageYear(check.year_on_page)}, not ${c.year}`
      : `place ${check.place}, printer ${check.printer}${check.place !== 'agrees' && check.printer === 'agrees' && pageYear(check.year_on_page) == null ? ', no year read' : ''}`;
    why[k] = (why[k] || 0) + 1;
    plan.push({ r, c, check, scope });
  }
  console.log(`same_edition ${rows.length} · planned ${plan.length} · expected scope: edition ${tally.edition}, unverified ${tally.unverified} · ${APPLY ? 'APPLY' : 'dry run'}`);
  for (const [k, n] of Object.entries(why).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(6)}  ${k}`);
  if (APPLY) {
    const backup = [], written = [];
    let stale = 0;
    // Each before-state is appended to <backup>.partial.jsonl BEFORE its write, so a run that dies mid-loop
    // still leaves an undo file (undo reads .jsonl as well as the final .json).
    const ts = Date.now();
    fs.mkdirSync('scripts/maintenance/backups', { recursive: true });
    const bf = `scripts/maintenance/backups/${RUN}-${ts}.json`, idsFile = `scripts/maintenance/backups/${RUN}-${ts}.ids.txt`;
    const partial = `${bf}.partial.jsonl`;
    for (const { r, c, check, scope } of plan) {
      const before = await books.findOne({ id: r.book_id }, { projection: { id: 1, ustc_id: 1, ustc_match: 1, 'field_provenance.ustc_id': 1, edition_external_ids: 1, 'locations.source': 1 } });
      if (!before || before.ustc_id) { stale++; continue; }
      // Whether a USTC-sourced map dot was already there: undo removes such a dot only when this run made it.
      before.had_ustc_location = (before.locations ?? []).some((l) => l?.source === 'ustc'); delete before.locations;
      fs.appendFileSync(partial, JSON.stringify(before) + '\n');
      const now = new Date();
      const verified = scope === 'edition';
      const match = { ustc_sn: c.sn, ustc_title: c.title, ustc_author: c.author_1, ustc_year: c.year, ustc_language: c.language_1, ustc_place: c.place, ustc_printer: c.printer_1,
        // high only when the printer was read on our page and agrees (#1804); title + author + year alone is medium.
        confidence: verified ? 'high' : 'medium', imprint_seen: !!r.imprint_seen,
        ...(check ? { imprint_check: { ...check, by: judgedBy(r), judge: r.judge ?? null, judged_at: r.judged_at ?? null } } : {}),
        reasoning: r.reason, match_method: 'edition-judged', model: judgedBy(r), matched_at: now, run: RUN, cost: callCost(r) };
      const res = await books.updateOne({ id: r.book_id, $or: [{ ustc_id: { $exists: false } }, { ustc_id: null }] }, { $set: {
        ustc_id: c.sn, ustc_match: match,
        'field_provenance.ustc_id': { source: RUN, method: `ustc_editions candidates (author|title, year ±1), ${judgeName(r)}-judged on title-page and colophon OCR vs USTC imprint; place/printer quoted from the page`, confidence: match.confidence, date: now },
      } });
      if (res.modifiedCount === 1) {
        backup.push(before); written.push(r.book_id);
        await recordSweepAction(db, { sweep: RUN, book_id: r.book_id, action: 'ustc-edition-linked', detail: { ustc_sn: c.sn, year: c.year, place: c.place, printer: c.printer_1, expected_scope: scope, imprint_check: check ? { place: check.place, printer: check.printer } : null } });
      }
    }
    fs.writeFileSync(bf, JSON.stringify(backup));
    fs.writeFileSync(idsFile, written.join('\n') + '\n');
    console.log(`written ${written.length} · stale ${stale} · backup ${bf}`);
    // The scope readers trust is stamped by the one script that owns it, from the one rule (ustcEditionLink).
    if (written.length && !flag('no-stamp')) {
      const st = spawnSync('npx', ['tsx', 'scripts/maintenance/materialize-edition-keys.ts', `--ids-file=${idsFile}`, '--apply'], { stdio: 'inherit' });
      if (st.status !== 0) console.error(`STAMP FAILED (exit ${st.status}): numbers are stored but edition_external_ids is not set. Re-run: npx tsx scripts/maintenance/materialize-edition-keys.ts --ids-file=${idsFile} --apply`);
    }
    const stamped = await books.countDocuments({ id: { $in: written }, 'edition_external_ids.ustc_scope': 'edition' });
    console.log(`read back: ${await books.countDocuments({ id: { $in: written }, 'ustc_match.run': RUN })} of ${written.length} carry this run · ${stamped} at edition scope (expected ${plan.filter((x) => x.scope === 'edition' && written.includes(x.r.book_id)).length})`);
    console.log(`undo: node --env-file=.env.production.local scripts/catalog-coverage/ustc-edition-link.mjs undo --run ${RUN} --in ${bf} --apply`);
  }
}

if (STAGE === 'undo') {
  // Puts each book back to the before-state in the backup, but only where it still carries THIS run's match:
  // a number corrected by hand since is left alone.
  const APPLY = flag('apply');
  const raw = fs.readFileSync(IN, 'utf8');
  const backup = IN.endsWith('.jsonl') ? raw.split('\n').filter(Boolean).map((l) => JSON.parse(l)) : JSON.parse(raw);
  let n = 0, moved = 0;
  for (const b of backup) {
    const filter = { id: b.id, $or: [{ 'ustc_match.run': RUN }, { 'ustc_match.recheck.run': RUN }] };
    if (!APPLY) { if (await books.countDocuments(filter)) n++; else moved++; continue; }
    const set = {}, unset = {};
    const ext = b.edition_external_ids ?? {};
    for (const [k, v] of [['ustc_id', b.ustc_id], ['ustc_match', b.ustc_match], ['field_provenance.ustc_id', b.field_provenance?.ustc_id],
      ['edition_external_ids.ustc', ext.ustc], ['edition_external_ids.ustc_scope', ext.ustc_scope], ['edition_external_ids.ustc_reason', ext.ustc_reason]]) { if (v == null) unset[k] = ''; else set[k] = v; }
    const update = { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) };
    // The daily geocoder (--ustc lane) places a book from its USTC record. A book that had no number and no USTC dot
    // before this run got any such dot from this run's number, so it goes too; a backup without the flag (older runs) pulls nothing.
    if (b.ustc_id == null && b.had_ustc_location === false) update.$pull = { locations: { source: 'ustc' } };
    const res = await books.updateOne(filter, update);
    if (res.modifiedCount === 1) { n++; await recordSweepAction(db, { sweep: RUN, book_id: b.id, action: 'ustc-edition-link-undone', detail: { backup: IN } }); } else moved++;
  }
  console.log(`${APPLY ? 'restored' : 'would restore'} ${n} of ${backup.length} · ${moved} no longer carry run ${RUN} (left alone)`);
}
await client.close();
