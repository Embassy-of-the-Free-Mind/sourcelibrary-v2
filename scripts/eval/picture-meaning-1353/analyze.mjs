#!/usr/bin/env node
// Picture meaning #1353, the derived layer: no model call. Reads the C records the runner wrote and measures what a
// later pass can take from their text.
//   1. the named things C typed, mapped onto the issue's axes (subject|motif|person|place|scene|object|work);
//   2. how many of them do NOT appear in C's own text (meaning, words in the picture, quotes and their English);
//   3. how many match an `entities` name or alias, or a symbol/figure string on 100+ pictures;
//   4. topic terms (the 127 in src/data/image-subjects.json) derived by the existing subject map from A's text vs C's;
//   5. the real search_images queries of the last 30 days (mcp_tool_calls): how many find one of the 80 sampled
//      pictures with A's text alone, and with C's text added. Query TEXT never leaves this process: COUNTS only.
// Reads Mongo, writes nothing to it.
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/picture-meaning-1353/analyze.mjs --out=DIR
// PRIOR ART: scripts/eval/picture-meaning-1353/run.mjs search stage (BM25 over the written queries; this reuses its
// tokenizer rules for the real-query set rather than adding a stage that would need the runner's model imports);
// src/data/image-subject-map.json is the raw-string -> term map, used as is.
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { foldForQuote } from '../../lib/picture-context.mjs';

const OUT = process.argv.find((a) => a.startsWith('--out='))?.slice(6);
if (!OUT) { console.error('--out=DIR'); process.exit(2); }
const F = (f) => path.join(OUT, f);
const readJsonl = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

const sample = readJsonl(F('sample.jsonl'));
const byId = new Map(sample.map((r) => [r.id, r]));
const recC = new Map(readJsonl(F('records-c.jsonl')).filter((x) => x.out && !x.id.startsWith('ctl:')).map((x) => [x.id, x.out]));
const check = new Map(readJsonl(F('check.jsonl')).filter((x) => x.arm === 'c' && !x.control).map((x) => [x.id, x]));

// The writer typed with its own list; the issue's axes are a later, re-runnable mapping. This one is mine.
const AXIS = { person: 'person', place: 'place', object: 'object', substance: 'object', animal: 'motif', plant: 'motif', idea: 'subject', other: 'unmapped' };
const fold = (s) => foldForQuote(String(s ?? '')).toLowerCase();
const tokens = (s) => fold(s).match(/[\p{L}\p{N}]+/gu) ?? [];
// A name such as "Pelicanum (pelican vessel)" carries two forms; it counts as present if either form is.
const forms = (name) => [name.replace(/\s*\(.*?\)\s*/g, ' ').trim(), ...[...name.matchAll(/\((.*?)\)/g)].map((m) => m[1])].filter(Boolean);
const ownText = (o, withEnglish) => [o.meaning, ...(o.text_in_picture ?? []), ...(o.evidence ?? []).flatMap((e) => [e.quote, withEnglish ? e.english : null, withEnglish ? e.supports : null]), o.title_original, withEnglish ? o.title_english : null].filter(Boolean).join(' \n ');
const phraseIn = (form, text) => { const t = ` ${tokens(text).join(' ')} `; return t.includes(` ${tokens(form).join(' ')} `); };
const allTokensIn = (form, text) => { const set = new Set(tokens(text)); const ft = tokens(form).filter((w) => w.length > 2); return ft.length > 0 && ft.every((w) => set.has(w)); };
// Latin, German and Russian inflect: "Roma" is in the text as "Romae". Same first 3-5 letters counts as present.
const pre = (w) => w.slice(0, Math.max(3, Math.min(5, w.length - 1)));
const prefixIn = (form, text) => { const ps = new Set(tokens(text).map(pre)); const ft = tokens(form).filter((w) => w.length > 2); return ft.length > 0 && ft.every((w) => ps.has(pre(w))); };

const named = [];
for (const [id, o] of recC) for (const n of o.named ?? []) {
  const strict = ownText(o, false), wide = ownText(o, true);
  named.push({ id, name: n.name, type: n.type, axis: AXIS[n.type] ?? 'unmapped', forms: forms(n.name),
    phrase_original: forms(n.name).some((f) => phraseIn(f, strict)),
    phrase_any: forms(n.name).some((f) => phraseIn(f, wide)),
    tokens_any: forms(n.name).some((f) => allTokensIn(f, wide)),
    prefix_any: forms(n.name).some((f) => prefixIn(f, wide)) });
}
const count = (xs, k) => xs.reduce((m, x) => (m[x[k]] = (m[x[k]] ?? 0) + 1, m), {});

const c = await new MongoClient(process.env.MONGODB_URI).connect();
const db = c.db('bookstore');

// 3. entities: every name and alias, folded, in memory (projection only; no write).
const ent = new Set();
for await (const e of db.collection('entities').find({}, { projection: { name: 1, aliases: 1 } }).batchSize(1000)) for (const s of [e.name, ...(e.aliases ?? [])]) if (s) ent.add(tokens(s).join(' '));
const common = new Set();
for (const field of ['metadata.symbols', 'metadata.figures']) {
  const rows = await db.collection('gallery_images').aggregate([
    { $match: { gallery_quality: { $gte: 0.5 }, [field]: { $exists: true, $ne: [] } } },
    { $project: { v: `$${field}` } }, { $unwind: '$v' }, { $group: { _id: { $toLower: '$v' }, n: { $sum: 1 } } }, { $match: { n: { $gte: 100 } } },
  ], { allowDiskUse: true }).toArray();
  for (const r of rows) if (typeof r._id === 'string') common.add(tokens(r._id).join(' '));
}
for (const n of named) {
  n.entity = n.forms.some((f) => ent.has(tokens(f).join(' ')));
  n.common_tag = n.forms.some((f) => common.has(tokens(f).join(' ')));
}

// 4. topic terms through the existing raw-string map, on A's text and on A + C's text.
const smap = JSON.parse(fs.readFileSync('src/data/image-subject-map.json', 'utf8')).map;
const keys = Object.entries(smap).map(([k, v]) => [` ${tokens(k).join(' ')} `, v]).filter(([k]) => k.trim());
const termsOf = (text) => { const t = ` ${tokens(text).join(' ')} `; const out = new Set(); for (const [k, v] of keys) if (t.includes(k)) for (const x of v) out.add(x); return out; };
const cText = (id) => { const o = recC.get(id); return o ? `${ownText(o, true)} ${(o.named ?? []).map((n) => n.name).join(' ')}` : ''; };
const topics = { pictures: 0, a_any: 0, ac_any: 0, a_terms: 0, ac_terms: 0, added_by_c: 0 };
for (const r of sample) {
  topics.pictures++;
  const a = termsOf(r.row.description), ac = termsOf(`${r.row.description} ${cText(r.id)}`);
  topics.a_any += a.size > 0; topics.ac_any += ac.size > 0; topics.a_terms += a.size; topics.ac_terms += ac.size;
  topics.added_by_c += [...ac].filter((x) => !a.has(x)).length;
}

// 5. real queries (30 days). Counted, never written out.
const since = new Date(Date.now() - 30 * 864e5);
const qrows = await db.collection('mcp_tool_calls').find({ tool: 'search_images', ts: { $gte: since } }, { projection: { 'args.query': 1 } }).toArray();
await c.close();
const qcount = new Map();
for (const r of qrows) { const q = String(r.args?.query ?? '').trim().toLowerCase(); if (q) qcount.set(q, (qcount.get(q) ?? 0) + 1); }
const STOP = new Set('the a an of and or in on to with for by from is are at as this that its it his her their be which what who how why where do does picture pictures image images old book books show shows showing page illustration illustrations engraving woodcut'.split(' '));
const stem = (w) => w.replace(/(?:ies)$/, 'y').replace(/(?:es|s)$/, '').replace(/(?:ing|ed)$/, '');
const qtok = (s) => tokens(s).filter((w) => w.length > 1 && !STOP.has(w)).map(stem);
const docA = sample.map((r) => new Set(qtok(r.row.description)));
const docAC = sample.map((r) => new Set(qtok(`${r.row.description} ${cText(r.id)}`)));
// A query "finds" a sampled picture when every content word of the query is in that picture's text (AND match).
const finds = (qt, docs) => docs.filter((d) => qt.every((w) => d.has(w))).length;
const real = { calls: qrows.length, distinct: qcount.size };
for (const [label, list] of [['top90', [...qcount].sort((a, b) => b[1] - a[1]).slice(0, 90)], ['all', [...qcount]]]) {
  let a = 0, ac = 0, onlyC = 0, onlyA = 0, hitsA = 0, hitsAC = 0, usable = 0;
  for (const [q] of list) {
    const qt = [...new Set(qtok(q))]; if (!qt.length) continue; usable++;
    const fa = finds(qt, docA), fc = finds(qt, docAC);
    a += fa > 0; ac += fc > 0; onlyC += fc > 0 && !fa; onlyA += fa > 0 && !fc; hitsA += fa; hitsAC += fc;
  }
  real[label] = { queries: list.length, usable, find_any_A: a, find_any_AC: ac, only_with_C: onlyC, only_with_A: onlyA, picture_hits_A: hitsA, picture_hits_AC: hitsAC };
}

const inOwn = { n: named.length, phrase_in_original_text: named.filter((n) => n.phrase_original).length, phrase_in_any_own_text: named.filter((n) => n.phrase_any).length, all_words_in_own_text: named.filter((n) => n.tokens_any).length };
inOwn.not_in_own_text = named.filter((n) => !n.phrase_any && !n.tokens_any).length;
inOwn.not_in_own_text_allowing_inflection = named.filter((n) => !n.phrase_any && !n.tokens_any && !n.prefix_any).length;
const res = {
  at: new Date().toISOString(), records: recC.size,
  named_by_writer_type: count(named, 'type'), named_by_axis: count(named, 'axis'),
  in_own_text: inOwn,
  not_in_own_text_by_axis: count(named.filter((n) => !n.phrase_any && !n.tokens_any), 'axis'),
  match: { entity: named.filter((n) => n.entity).length, common_tag: named.filter((n) => n.common_tag).length, either: named.filter((n) => n.entity || n.common_tag).length, entity_names_loaded: ent.size, common_tag_strings: common.size },
  match_by_axis: Object.fromEntries(Object.keys(count(named, 'axis')).map((ax) => { const xs = named.filter((n) => n.axis === ax); return [ax, { n: xs.length, entity: xs.filter((n) => n.entity).length, common_tag: xs.filter((n) => n.common_tag).length }]; })),
  topics, real_queries: real,
  meaning_kept: [...check.values()].filter((x) => x.meaning_kept).length,
};
fs.writeFileSync(F('derived.json'), JSON.stringify(res, null, 1));
// Names are the model's words about public-domain pictures, not readers' data; kept in scratch for the by-eye pass.
fs.writeFileSync(F('derived-named.jsonl'), named.map((n) => JSON.stringify(n)).join('\n') + '\n');
console.log(JSON.stringify(res, null, 1));
