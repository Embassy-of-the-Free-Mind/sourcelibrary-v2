#!/usr/bin/env node
// PRIOR ART: scripts/workers/priority-queue.mjs --dry-run — computes ONE order and prints its head; it cannot set two
// variants side by side, count reader visits in the first 1,000, or time the wait of other languages, which #1684
// step 4 asks for. This script builds the queue with buildQueue (the one rule, no second copy) under each variant.
// The #1600 dry-run table (PR #1606) was made by a scratch script never committed; this is the committed one.
/**
 * latin-first-dry-run — #1684 steps 3–5, read only (no write anywhere).
 *
 *   node --env-file=.env.production.local scripts/audit/latin-first-dry-run.mjs [--list-dir=<#1659 list dir>] [--out=<file.json>]
 *
 * For the #1600 order (off) and the two Latin-first variants (strict, weighted), over tier 2 of the priority queue:
 *   lead books (one per work_id) and their pages of work; Latin share of the first 1,000 and 5,000; reader visits
 *   (human_read_count) carried by the first 1,000; how long first reads in other languages wait, at the agy pace of the
 *   last seven `priority-queue:<day>` reports (their `first` bucket: page writes on tier-2 books).
 * Step 3: lead books that share an author and a near-identical title with another lead book (work_id splits, #740).
 * Step 5 (with --list-dir, the #1659 archive cold/gex45/latin-priority-1659-2026-12-03.tar.zst unpacked): how many lead
 * books are catalogue works (a USTC join: direct, title or anon_title) and how many works have an English translation
 * catalogued elsewhere (the work graph's `ext`).
 * #1764 (always): the scheduled variant before and after the ledger's English-elsewhere evidence (english-elsewhere.mjs):
 * lead books and pages of work, lead books in the first 1,000 and 5,000 of tier 2, reader visits carried by the first
 * 1,000, how many lead books had any ledger row, and the 30 highest-ranked books that lose the lead with the prior.
 */
import fs from 'node:fs';
import readline from 'node:readline';
import { MongoClient } from 'mongodb';
import { buildQueue, queueScoreContext, requestSummary, isLatinEdition, latinLeadEligibility, LATIN_LEAD_DEFAULT, QUEUE_BOOK_PROJECTION } from '../lib/priority-queue.mjs';
import { readEnglishElsewhere } from '../lib/english-elsewhere.mjs';
import { judgeRequests } from '../batch/reader-request-lane.mjs';

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const LIST_DIR = arg('list-dir');
const OUT = arg('out');
const WEIGHT = arg('weight') ? Number(arg('weight')) : undefined;
const n0 = (v) => Math.round(v).toLocaleString('en-US');
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

/** Folded title key: lower case, no diacritics, letters only, the first six words of three letters or more. */
const fold = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\s]/gu, ' ');
const titleKey = (t) => fold(t).split(/\s+/).filter((w) => w.length >= 3).slice(0, 6).join(' ');
const authorKey = (b) => b.author_id || fold(b.author).split(/\s+/).filter((w) => w.length >= 3).sort((a, z) => z.length - a.length)[0] || null;

async function readJsonl(file, fn) {
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) if (line.trim()) fn(JSON.parse(line));
}

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'bookstore');
  const { books: requests } = requestSummary(await judgeRequests(db));
  const books = await db.collection('books').find({ visible: true, pages_count: { $gt: 0 } }, { projection: { ...QUEUE_BOOK_PROJECTION, author: 1 } }).batchSize(5000).toArray();
  const days = await db.collection('ops_reports').find({ _id: /^priority-queue:\d{4}-\d{2}-\d{2}$/ }, { projection: { 'share.buckets.first.total': 1, window: 1 } }).sort({ _id: -1 }).limit(7).toArray();
  const byId = new Map(books.map((b) => [b.id, b]));
  const ctx = queueScoreContext(books);
  const evidence = await readEnglishElsewhere(db, books.filter((b) => latinLeadEligibility(b, ctx) === 'eligible'));
  await client.close();
  const pace = days.reduce((s, d) => s + (d.share?.buckets?.first?.total ?? 0), 0) / Math.max(1, days.length);
  const paceDays = days.map((d) => ({ day: d._id.slice(-10), first: d.share?.buckets?.first?.total ?? 0 }));

  const out = { generated_at: new Date().toISOString(), visible_books: books.length, pace: { per_day: Math.round(pace), days: paceDays }, variants: {} };
  const orders = {};
  for (const mode of ['off', 'strict', 'weighted']) {
    const q = buildQueue(books, { requests, ctx, latinLead: mode, ...(WEIGHT && { latinWeight: WEIGHT }) });
    const t2 = q.ranked.filter((r) => r.tier === 2);
    orders[mode] = t2;
    const work = (r) => r.owed + r.unread;
    const latinIn = (n) => t2.slice(0, n).filter((r) => isLatinEdition(r.language)).length;
    const leadIn = (n) => t2.slice(0, n).filter((r) => r.lead).length;
    const visits = (n) => t2.slice(0, n).reduce((s, r) => s + (byId.get(r.id)?.human_read_count || 0), 0);
    // Pages of work ahead of each non-Latin book in tier 2 (the tier's own head; tiers 0 and 1 are paid from the rest).
    let cum = 0;
    const ahead = new Map();
    for (const r of t2) { if (!isLatinEdition(r.language)) ahead.set(r.id, cum); cum += work(r); }
    out.variants[mode] = {
      tier2_books: t2.length, tier2_pages: cum,
      latin: q.latin,
      first_1000: { latin: latinIn(1000), lead: leadIn(1000), visits: visits(1000), pages: t2.slice(0, 1000).reduce((s, r) => s + work(r), 0) },
      first_5000: { latin: latinIn(5000), lead: leadIn(5000), visits: visits(5000) },
      head: t2.slice(0, 15).map((r) => ({ id: r.id, title: String(r.title ?? '').slice(0, 70), language: r.language, lead: r.lead ?? null, value: r.value, work: work(r), visits: byId.get(r.id)?.human_read_count || 0 })),
      ahead,
    };
  }
  // Wait of first reads in other languages: days of tier-2 work ahead at the pace, against the #1600 order.
  const base = out.variants.off.ahead;
  const nonLatinBase = orders.off.filter((r) => !isLatinEdition(r.language)).map((r) => r.id);
  for (const mode of ['off', 'strict', 'weighted']) {
    const v = out.variants[mode];
    const firstNon = orders[mode].find((r) => !isLatinEdition(r.language));
    const extra = (ids) => ids.map((id) => (v.ahead.get(id) - base.get(id)) / pace);
    const top1000 = extra(nonLatinBase.slice(0, 1000));
    const all = extra(nonLatinBase);
    v.other_languages = {
      books: nonLatinBase.length,
      first_starts_after_days: Math.round(v.ahead.get(firstNon?.id) / pace * 10) / 10,
      wait_days_1000th: Math.round(v.ahead.get(nonLatinBase[999]) / pace * 10) / 10,
      added_days_median_first_1000: Math.round(median(top1000) * 10) / 10,
      added_days_max_first_1000: Math.round(Math.max(...top1000) * 10) / 10,
      added_days_median_all: Math.round(median(all) * 10) / 10,
      added_days_max_all: Math.round(Math.max(...all) * 10) / 10,
    };
    delete v.ahead;
  }

  // Step 3: lead books sharing author and near-identical title with another lead book (strict and weighted pick the same leads).
  const leads = orders.strict.filter((r) => r.lead);
  const groups = new Map();
  for (const r of leads) {
    const b = byId.get(r.id);
    const a = authorKey(b), t = titleKey(b.title);
    if (!a || t.split(' ').length < 2) continue;
    const k = `${a}|${t}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(b);
  }
  const dupGroups = [...groups.values()].filter((g) => g.length > 1);
  // Of those, the books whose WHOLE folded title equals another's in the group (a second scan rather than a numbered part).
  const fullKey = (b) => fold(b.title).split(/\s+/).filter(Boolean).join(' ');
  const PART = /\b(pars|tomus|tomi|tom|vol|volumen|liber|libri|disputatio|pentecostys|[ivxlc]+|\d+|prima|secunda|tertia|quarta|quinta|sexta|septima|octava|nona|decima)\b/;
  const sameTitle = dupGroups.flatMap((g) => g.filter((b) => g.some((o) => o !== b && fullKey(o) === fullKey(b))));
  out.near_duplicates = {
    rule: 'same author_id (else longest author word) and the same first six title words of 3+ letters, folded',
    lead_books: leads.length, groups: dupGroups.length, books_in_groups: dupGroups.reduce((s, g) => s + g.length, 0),
    surplus_books: dupGroups.reduce((s, g) => s + g.length - 1, 0),
    same_full_title_books: sameTitle.length,
    groups_with_part_words: dupGroups.filter((g) => g.some((b) => PART.test(fold(b.title).slice(titleKey(b.title).length)))).length,
    surplus_pages: dupGroups.reduce((s, g) => { const w = g.map((b) => { const r = leads.find((x) => x.id === b.id); return r.owed + r.unread; }).sort((x, y) => y - x); return s + w.slice(1).reduce((p, x) => p + x, 0); }, 0),
    examples: dupGroups.sort((a, b) => (sameTitle.some((x) => b.includes(x)) - sameTitle.some((x) => a.includes(x))) || b.length - a.length).slice(0, 10).map((g) => g.map((b) => ({ id: b.id, work_id: b.work_id, author: b.author, title: String(b.title ?? '').slice(0, 80), pages: b.pages_count }))),
  };

  // Step 5: the #1659 list, offline.
  if (LIST_DIR) {
    const leadIds = new Set(leads.map((r) => r.id));
    const link = new Map();
    await readJsonl(`${LIST_DIR}/work-graph-sl-links.jsonl`, (l) => { if (leadIds.has(l.book_id)) link.set(l.book_id, l); });
    const works = new Set([...link.values()].filter((l) => ['direct', 'title', 'anon_title'].includes(l.method)).map((l) => l.work));
    const ext = new Set();
    await readJsonl(`${LIST_DIR}/work-graph.jsonl`, (w) => { if (works.has(w.work) && w.ext) ext.add(w.work); });
    const byMethod = {};
    for (const id of leadIds) { const m = link.get(id)?.method ?? 'not in the #1659 links'; byMethod[m] = (byMethod[m] ?? 0) + 1; }
    const matched = [...link.values()].filter((l) => works.has(l.work));
    out.catalogue = {
      lead_books: leadIds.size, by_method: byMethod, catalogue_books: matched.length, catalogue_works: works.size,
      english_elsewhere_works: ext.size, english_elsewhere_books: matched.filter((l) => ext.has(l.work)).length,
      lead_books_sharing_a_catalogue_work: matched.length - works.size,
    };
  }

  // #1764: the scheduled variant without and with the ledger's English-elsewhere evidence.
  const ee = {};
  for (const [k, ev] of [['before', null], ['after', evidence]]) {
    const q = buildQueue(books, { requests, ctx, latinLead: LATIN_LEAD_DEFAULT, ...(WEIGHT && { latinWeight: WEIGHT }), latinEvidence: ev });
    const t2 = q.ranked.filter((r) => r.tier === 2);
    ee[k] = { t2, latin: q.latin, rank: new Map(t2.map((r, i) => [r.id, i + 1])) };
  }
  const leadIn = (v, n) => v.t2.slice(0, n).filter((r) => r.lead).length;
  const visitsIn = (v, n) => v.t2.slice(0, n).reduce((s, r) => s + (byId.get(r.id)?.human_read_count || 0), 0);
  const afterById = new Map(ee.after.t2.map((r) => [r.id, r]));
  const losers = ee.before.t2.filter((r) => r.lead && !afterById.get(r.id)?.lead);
  out.english_elsewhere = {
    variant: LATIN_LEAD_DEFAULT,
    evidence: { books_with_ledger_rows: evidence.searched.size, books_with_complete_prior: evidence.elsewhere.size },
    ...Object.fromEntries(['before', 'after'].map((k) => [k, {
      lead_books: ee[k].latin.lead_books, lead_pages: ee[k].latin.lead_pages, lead_first_1000: leadIn(ee[k], 1000), lead_first_5000: leadIn(ee[k], 5000),
      visits_first_1000: visitsIn(ee[k], 1000), by_reason: ee[k].latin.by_reason, evidence: ee[k].latin.english_elsewhere_evidence }])),
    losers: losers.length,
    losers_pages: losers.reduce((s, r) => s + r.owed + r.unread, 0),
    top30: losers.slice(0, 30).map((r) => {
      const b = byId.get(r.id), a = afterById.get(r.id);
      return { rank_before: ee.before.rank.get(r.id), rank_after: ee.after.rank.get(r.id), id: r.id, author: b?.author ?? null, title: String(b?.title ?? '').slice(0, 90), year: b?.year ?? null, pages: r.owed + r.unread, prior: a?.english_elsewhere ?? null };
    }),
  };

  if (OUT) fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  const V = out.variants;
  console.log(`agy pace on tier 2, last ${days.length} day reports: ${n0(pace)} page writes/day (${paceDays.map((d) => `${d.day} ${n0(d.first)}`).join(', ')})`);
  console.log('| | #1600 order (today) | strict | weighted |\n|---|---:|---:|---:|');
  const row = (label, f) => console.log(`| ${label} | ${['off', 'strict', 'weighted'].map((m) => f(V[m])).join(' | ')} |`);
  row('lead books (= works, one scan each)', (v) => n0(v.latin.lead_books));
  row('pages of work in the lead set', (v) => n0(v.latin.lead_pages));
  row('Latin books in the first 1,000 / 5,000', (v) => `${n0(v.first_1000.latin)} / ${n0(v.first_5000.latin)}`);
  row('lead books in the first 1,000 / 5,000', (v) => `${n0(v.first_1000.lead)} / ${n0(v.first_5000.lead)}`);
  row('reader visits carried by the first 1,000', (v) => n0(v.first_1000.visits));
  row('pages of work in the first 1,000', (v) => n0(v.first_1000.pages));
  row('first non-Latin first read starts after (days)', (v) => v.other_languages.first_starts_after_days);
  row('1,000th non-Latin book (today\'s order) waits (days)', (v) => v.other_languages.wait_days_1000th);
  row('added wait, first 1,000 non-Latin: median / max (days)', (v) => `${v.other_languages.added_days_median_first_1000} / ${v.other_languages.added_days_max_first_1000}`);
  row('added wait, all non-Latin: median / max (days)', (v) => `${v.other_languages.added_days_median_all} / ${v.other_languages.added_days_max_all}`);
  console.log(`\nLatin books in tier 2 not leading (strict): ${Object.entries(V.strict.latin.by_reason).map(([k, v]) => `${k} ${n0(v)}`).join(', ')}`);
  console.log(`\nnear-duplicate leads: ${JSON.stringify({ ...out.near_duplicates, examples: undefined })}`);
  for (const g of out.near_duplicates.examples) console.log(`  - ${g.map((b) => `${b.id} [${b.work_id}] ${b.author ?? '?'}: ${b.title} (${b.pages} pp)`).join('\n    ')}`);
  if (out.catalogue) console.log(`\ncatalogue (#1659 list): ${JSON.stringify(out.catalogue)}`);
  const E = out.english_elsewhere;
  console.log(`\nEnglish elsewhere (#1764), ${E.variant} variant: ledger rows for ${n0(E.evidence.books_with_ledger_rows)} of the candidate books, a complete English prior for ${n0(E.evidence.books_with_complete_prior)}`);
  console.log('| | before | after |\n|---|---:|---:|');
  const erow = (label, f) => console.log(`| ${label} | ${f(E.before)} | ${f(E.after)} |`);
  erow('lead books (= works)', (v) => n0(v.lead_books));
  erow('pages of work in the lead set', (v) => n0(v.lead_pages));
  erow('lead books in the first 1,000 / 5,000 of tier 2', (v) => `${n0(v.lead_first_1000)} / ${n0(v.lead_first_5000)}`);
  erow('reader visits carried by the first 1,000', (v) => n0(v.visits_first_1000));
  erow('lead books with any ledger row / none', (v) => (v.evidence?.read ? `${n0(v.evidence.lead_books_with_ledger_rows)} / ${n0(v.evidence.lead_books_without_rows)}` : 'not read'));
  console.log(`\n${n0(E.losers)} books lose the lead (${n0(E.losers_pages)} pages of work); the 30 highest-ranked:`);
  for (const t of E.top30) console.log(`  #${t.rank_before} -> #${t.rank_after} ${t.id} ${t.author ?? '?'}: ${t.title} (${t.year ?? '?'}, ${t.pages} pp) — prior: ${t.prior ? `${t.prior.translator ?? '?'}, ${t.prior.pub_year ?? '?'}, "${String(t.prior.english_title ?? '').slice(0, 70)}" [${t.prior.method} ${String(t.prior.date ?? '').slice(0, 10)}]` : '(another scan of the work)'}`);
  for (const m of ['strict', 'weighted']) {
    console.log(`\nhead of tier 2, ${m}:`);
    for (const h of V[m].head) console.log(`  ${h.lead ? 'LEAD' : '    '} ${h.value} ${h.language} ${h.title} (${h.work} pp, ${h.visits} visits)`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
