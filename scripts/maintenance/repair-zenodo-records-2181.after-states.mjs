#!/usr/bin/env node
/**
 * The table of after-states a person reads before any wave of the Zenodo repair (v3#2181, v3#2273):
 * one row per record the dry run of `repair-zenodo-records-2181.ts` would change, with the flags
 * that need a person's eye. It writes `repair-zenodo-records-2181.after-states.md` beside it.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local \
 *     scripts/maintenance/repair-zenodo-records-2181.after-states.mjs --report r.json [--out file.md]
 *
 * Reads: the report (its sha256 is printed in the header), the title-page verdicts of v3#2264 D
 * (`repair-zenodo-records-2181.title-page-verdicts.json`), and `books.language` of the report's
 * books (Mongo, read only), for MARKER TO CHECK. Writes only the table. The table is void the
 * moment the builder changes (a new title, a new sentence): make a new dry run, then this.
 *
 * PRIOR ART: none — the first table (job repair-ready-2273, 2026-12-11) was made by a scratch
 * script that was never committed; this rebuilds it from that table's header and rows, and the
 * rebuild was checked against the committed table column by column (v3#2273).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { MongoClient } from 'mongodb';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERDICTS = path.join(HERE, 'repair-zenodo-records-2181.title-page-verdicts.json');
const OUT = path.join(HERE, 'repair-zenodo-records-2181.after-states.md');

/** Earlier reports, void for --apply: their after-states have the title without the marker (#2297). */
export const VOID_REPORTS = ['63347717', '23fa0b44', '39e62a07'];

const cell = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim();
const text = html => String(html ?? '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const paragraphs = html => [...String(html ?? '').matchAll(/<p>([\s\S]*?)<\/p>/g)].map(m => text(m[1]).replace(/\s+/g, ' ').trim());

/** "Name (role)" as the live and built records carry each creator. */
const person = c => `${c.person_or_org?.name ?? ''}${c.role?.id ? ` (${c.role.id})` : ''}`;
const people = list => (list ?? []).map(person).join('; ');

/** The description's sentence on the edition: "Translated from …" / "Transcribed from …". */
export const imprintSentence = desc => paragraphs(desc).find(p => /^(Translated|Transcribed) from /.test(p)) ?? '';
/** The description's sentence on how the text was made, without the closing link. */
export const modelsSentence = desc => (paragraphs(desc).find(p => /^Source Library /.test(p)) ?? '').replace(/\s*Read the text beside[\s\S]*$/, '');

const fold = s => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const words = s => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const tokens = s => words(s).sort().join(' ');

/** "the language string starts with english" — `isEnglishBook` in src/lib/translation-pane-state.ts, which picks the marker. */
export const isEnglishBook = language => (language || '').trim().toLowerCase().startsWith('english');

/**
 * A row whose marker rests on a language string that may not say what the book is (the fifth read,
 * v3#2273): empty, more than one language, or a kind of English other than plain English.
 */
export function markerToCheck(language) {
  const l = String(language ?? '').trim();
  if (!l) return 'language empty';
  if (/[\/,;&+]|\band\b/i.test(l)) return 'more than one language';
  if (/english/i.test(l) && !/^english$/i.test(l)) return 'a kind of English';
  return null;
}
const markerOf = title => String(title ?? '').match(/\[(English translation by Source Library|Transcription by Source Library)\]\s*$/)?.[1] ?? '(none)';
const bare = title => String(title ?? '').replace(/\s*\[(English translation|Transcription) by Source Library\]\s*$/, '');

const STOCK_FILE_WORDS = new Set(['scholarly', 'translation', 'english', 'edition']);
/** A placeholder typed as a person: "Various authors", "Anonymous (pseudo-Solomonic)". */
const NOT_A_PERSON = /^(various|unknown|anonymous|anon)\b/i;

/** The flags for a person, in the order the first table printed them. */
export function flagsFor(e, { verdict, language }) {
  const out = [];
  const after = e.after ?? {};
  const before = e.before ?? {};
  const sentence = imprintSentence(after.description);
  if (verdict && /other (edition|work)/.test(verdict)) out.push(`TITLE PAGE ≠ USTC (${verdict})`);
  if (/\[|\bn\.\s?p\b|\bs\.\s?n\b/i.test(sentence.replace(/Copy scanned:.*$/, ''))) out.push('PLACEHOLDER IMPRINT');
  const creators = after.creators ?? [];
  if (creators.some(c => /^pseudo-/i.test(c.person_or_org?.name ?? ''))) out.push('PSEUDO- CREATOR');
  // No word of 4+ letters of the deposited file's name stands in the new title or its alternative titles.
  // Words every deposit's file name carries ("…-scholarly-v1.0.0.pdf", "<book id>-translation-v1.0.0.txt")
  // say nothing about the title; the title is read without its marker, which says "translation".
  const fileWords = new Set((e.files ?? []).flatMap(f => words(f.replace(/\.[a-z0-9]+$/i, '')))
    .filter(w => w.length >= 4 && !/\d/.test(w) && !STOCK_FILE_WORDS.has(w)));
  const shares = titles => titles.some(t => words(t).some(w => fileWords.has(w)));
  const titlesAfter = [bare(after.title), ...(after.additional_titles ?? []).map(t => t.title)];
  const titlesBefore = [before.title, ...(before.additional_titles ?? []).map(t => t.title)];
  if (fileWords.size && !shares(titlesAfter)) out.push(`TITLE ≠ FILE NAME${shares(titlesBefore) ? ' (before matched)' : ''}`);
  const personal = creators.filter(c => c.person_or_org?.type === 'personal');
  const placeholders = personal.filter(c => NOT_A_PERSON.test((c.person_or_org.name ?? '').trim())).map(c => c.person_or_org.name);
  if (placeholders.length) out.push(`NOT A PERSON, TYPED personal: ${placeholders.join(', ')}`);
  const notInverted = personal.map(c => c.person_or_org)
    .filter(p => !p.given_name && /\s/.test(p.name ?? '') && !(p.name ?? '').includes(',') && !NOT_A_PERSON.test((p.name ?? '').trim()));
  if (notInverted.length) out.push(`NAME NOT INVERTED: ${notInverted.map(p => p.name).join(', ')}`);
  const wasInverted = (before.creators ?? []).map(c => c.person_or_org?.name ?? '').filter(n => /^[^,]+,\s*[^,]+$/.test(n));
  const lost = notInverted.filter(p => wasInverted.some(n => tokens(n) === tokens(p.name)));
  if (lost.length) out.push(`INVERSION LOST (was Family, Given): ${lost.map(p => p.name).join(', ')}`);
  if (e.page_facts?.by_person) out.push(`PAGES BY A PERSON: ${e.page_facts.by_person}`);
  if (e.page_facts?.unrecorded) out.push(`PAGES WITH NO MODEL ON RECORD: ${e.page_facts.unrecorded}`);
  const check = markerToCheck(language);
  if (check) out.push(`MARKER TO CHECK (${check}: "${language ?? ''}" → [${markerOf(after.title)}])`);
  return out;
}

const RULE_NAMES = [['credits_kept', 'partner credit'], ['ustc_dropped', 'USTC dropped'], ['imprint_kept', 'live imprint']];
const ruleOf = e => RULE_NAMES.filter(([k]) => (Array.isArray(e[k]) ? e[k].length : e[k])).map(([, n]) => n).join(', ') || '—';

export function rowsFor(report, { verdicts, languages }) {
  return report.entries
    .filter(e => !e.held && e.after && !isDeepStrictEqual(e.before, e.after))
    .map(e => {
      const verdict = verdicts[e.id]?.verdict;
      const flags = flagsFor(e, { verdict, language: languages.get(e.book) });
      return { e, verdict, flags, language: languages.get(e.book) };
    })
    .sort((a, b) => (b.flags.length > 0) - (a.flags.length > 0) || Number(a.e.id) - Number(b.e.id));
}

function rowLine({ e, verdict, flags }) {
  return `| ${[
    `[${e.id}](https://zenodo.org/records/${e.id})`,
    `\`${e.book}\``,
    `${cell(e.before.title)} → **${cell(e.after.title)}**`,
    `${cell(people(e.before.creators))} → **${cell(people(e.after.creators))}**`,
    cell(imprintSentence(e.after.description)),
    cell((e.files ?? []).join(', ')),
    verdict ?? 'not read',
    cell(modelsSentence(e.after.description)),
    ruleOf(e),
    cell(flags.join('; ') || '—'),
  ].join(' | ')} |`;
}

export function table(report, sha256, { verdicts, languages }) {
  const rows = rowsFor(report, { verdicts, languages });
  const held = report.entries.filter(e => e.held).length;
  const ruled = rows.filter(r => ruleOf(r.e) !== '—').length;
  const count = new Map();
  for (const r of rows) for (const f of r.flags) { const k = f.replace(/ \(.*$|:.*$/, ''); count.set(k, (count.get(k) ?? 0) + 1); }
  const flagList = [...count].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');
  const markers = rows.reduce((m, r) => m.set(markerOf(r.e.after.title), (m.get(markerOf(r.e.after.title)) ?? 0) + 1), new Map());
  return [
    '# Zenodo repair (#2181, #2273): every after-state the dry run would write',
    '',
    'PRIOR ART: none — generated from the dry-run report of `repair-zenodo-records-2181.ts` by `repair-zenodo-records-2181.after-states.mjs`; no earlier table of after-states exists (#2264 section D gave one record in full).',
    '',
    `- Report: head \`${(report.commit ?? '').slice(0, 9)}\`, made ${report.made_at}, sha256 \`${sha256}\`. GET only; nothing was written.`,
    `- **The reports before #2297 are void for \`--apply\`**: ${VOID_REPORTS.map(h => `\`${h}…\``).join(', ')}. Their after-states carry the title without its marker. Only this table's report may be applied, and only until the builder changes again.`,
    `- ${rows.length} records would change. Held records (${held}) are not here: they are never written. Of these ${rows.length}, ${ruled} fall in a class **left out by rule** (column *rule*): they are written only when a run names that class's flag.`,
    `- Every new title ends with its marker (#2297): ${[...markers].map(([m, n]) => `[${m}] ${n}`).join(', ')}.`,
    '- *title page*: the verdict of #2264\'s read of the title page against the catalogue\'s USTC record (match / other edition / other work / cannot tell; `repair-zenodo-records-2181.title-page-verdicts.json`); *not read* where the record carries no USTC number to check.',
    `- Rows with a flag for a person come first. Flags: ${flagList}.`,
    '- *MARKER TO CHECK*: the marker comes from one test, "the language string starts with english" (`isEnglishBook`): "[Transcription by Source Library]" if it does, "[English translation by Source Library]" if not. Flagged where `books.language` is empty, names more than one language, or is a kind of English other than plain "English" (Middle English, Early Modern English, "English/Latin", "Latin/English"); the flag gives the language and the marker it gets.',
    '- *TITLE ≠ FILE NAME*: no word of 4+ letters in the deposited file\'s name appears in the new title or its alternative titles. *(before matched)*: the old title shared one.',
    '- *INVERSION LOST*: the live record had this person as "Family, Given"; the after-state writes "Given Family".',
    '- *NAME NOT INVERTED*: a personal creator kept as "Given Family" with no `given_name`, because names are turned round only on evidence (3cfaecffb).',
    '',
    '| record | book | title before → after | creators before → after | imprint sentence | deposited file | title page | language-models sentence | rule | flags for a person |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map(rowLine),
    '',
  ].join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const opt = n => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const file = opt('--report');
  if (!file) throw new Error('--report <dry-run report.json> is required');
  const bytes = fs.readFileSync(file);
  const report = JSON.parse(bytes.toString('utf8'));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const { verdicts } = JSON.parse(fs.readFileSync(VERDICTS, 'utf8'));
  const client = await new MongoClient(process.env.MONGODB_URI).connect();
  const ids = [...new Set(report.entries.map(e => e.book))];
  const books = await client.db('bookstore').collection('books').find({ id: { $in: ids } }, { projection: { _id: 0, id: 1, language: 1 } }).toArray();
  await client.close();
  const languages = new Map(books.map(b => [b.id, b.language ?? '']));
  const out = opt('--out') ?? OUT;
  fs.writeFileSync(out, table(report, sha256, { verdicts, languages }));
  console.log(`wrote ${out} from report sha256 ${sha256}`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  main().catch(err => { console.error(`STOPPED: ${err.message}`); process.exit(1); });
}
