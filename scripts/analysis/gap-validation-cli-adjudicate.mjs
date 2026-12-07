#!/usr/bin/env node
/**
 * PRIOR ART: scripts/analysis/gap-validation-claude-workflow.mjs — the same adjudication as a
 * Workflow-DSL script (Sonnet-era general-purpose agents, Workflow tool only). This is the plain
 * `claude -p` version so it runs on a job box under the subscription, resumable, with Opus as the
 * instrument. The prompt text and verdict schema are kept identical so the verdicts compare.
 *
 * Replicates the #2684 translation-gap validation with a lean Sonnet call per work, the instrument of the first-translation search (#7598, #7691).
 * Input: scripts/analysis/eval-data/gap-validation-n250-blind.json (1000 works, seed 2684).
 * The frame's keys start with T/G and so name the stratum; each work is re-keyed with a seeded
 * random id (O0001…) and the prompt never sees either key. The map back is in the output rows.
 *
 * Output: scripts/analysis/eval-data/gap-validation-opus-verdicts.jsonl — one row per work, kept
 * as each call returns (resumable: keys already present are skipped). Each row carries the
 * verdict, queries, sources, the model's own reply, wall time and token usage.
 *
 * Usage:
 *   node scripts/analysis/gap-validation-cli-adjudicate.mjs --limit 30 --concurrency 3
 *   node scripts/analysis/gap-validation-cli-adjudicate.mjs --model sonnet  # all 1000
 * Flags: --limit N (first N in the shuffled order) · --concurrency N (default 3) ·
 *        --model opus|sonnet · --out FILE · --account EMAIL --week-cap PCT (stop at that weekly %)
 *
 * Per-language runs (#7751) — any blind file from scripts/analysis/translation-share-sample.mjs:
 *   --in FILE --lang german   the frame and the language named in the prompt; three rules are added (a substantial
 *                             translation counts; a summary or encyclopaedia entry does not; Source Library's own
 *                             translations never count) and the reply carries translator/publisher/year/quoted line.
 *                             Without --lang the prompt is the June one, byte for byte.
 *   --engine agy              Gemini 3.8 Flash (low) through `agy -p` with grounded search (search_web only; tool gate
 *                             task 'search'), on the account in AGY_HOME. Default engine: claude.
 *   --subset N                a seeded random N of the input (seed 7751), e.g. the Sonnet second opinion.
 *   --tiebreak A.jsonl,B.jsonl  third read of the works where A and B disagree: told both verdicts and evidence,
 *                             it must open the URLs (claude only).
 *
 * Chinese (#784) — the blind cards of scripts/analysis/siku-census-sample.mjs (Siku Zongmu frame):
 *   --lang chinese            the card is Chinese title, pinyin, author, dynasty and Siku category (no print year);
 *                             the reply adds origin (composed in Chinese, or a Chinese translation of another
 *                             language's work: the V tag) and the year of the FIRST English translation.
 *   --verify A.jsonl,B.jsonl  Opus read of every work that A or B calls translated or partial, or where they
 *                             disagree: told both verdicts, it must open the sources (claude only; pass --model opus).
 *   --reparse                 re-parse the saved replies of FAIL rows in --out (no model call).
 *   --shard k/K               only the k-th of K slices of the shuffled order (one agy pool per slice via AGY_HOME).
 *   --verify (European languages, #783) the check of every work either read calls translated, disputes or is unsure
 *                             about: told both verdicts, it must open the URLs, and it adds the origin tag (N/V/E/X)
 *                             and the year of the first English translation with its source. Run with --model opus.
 *   --recall                  (#783) the recall test: the --lang prompt on an ENRICHED card (every edition title, USTC
 *                             subject class, places of printing, built by translation-share-recall-cards.mjs) with an
 *                             instruction to search the uniform title, Latin and vernacular name forms and the Latin
 *                             (or vernacular) title before answering. Run on works both instruments called untranslated.
 *   --type VERIFY.jsonl       (#783) for every work the verify read confirmed (translated, origin not X): the TYPE of
 *                             the fullest English version and whether the earliest English is contemporary (pre-1800).
 *
 * Japanese (#1326) — the blind cards of scripts/analysis/japanese-census-1326/cards.py (NIJL Kokusho frame):
 *   --lang japanese           the card is the title in kanji/kana with its Hepburn form, other titles (別書名), author in
 *                             kanji and Hepburn, the NIJL genre with a gloss, first printed year and printed editions.
 *   --verify A.jsonl,B.jsonl  as for the European languages (every flag or dispute; N/V/E/X; first English year), but
 *                             the two reads are shown in a seeded random order per work, so the verifier cannot tell
 *                             which instrument said what.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execSync } from 'node:child_process';
import { agyCall, installToolGate, gateCalls, CLI_SAFE_ARGS } from '../lib/agy-cli.mjs';
import { fileURLToPath } from 'node:url';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const EVAL = path.join(__dir, 'eval-data');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const LIMIT = Number(arg('limit', 1e9));
const CONC = Number(arg('concurrency', 3));
const MODEL = arg('model', 'sonnet');
const IN = arg('in', path.join(EVAL, 'gap-validation-n250-blind.json'));
const LANG = arg('lang', '');
const ENGINE = arg('engine', 'claude');
const AGY_MODEL = arg('agy-model', 'gemini-3.8-flash-low');
const SUBSET = Number(arg('subset', 0));
const TIEBREAK = arg('tiebreak', '');
const VERIFY = arg('verify', '');
const SHARD = arg('shard', '');
const ZH = LANG === 'chinese';
const JA = LANG === 'japanese';
const OUT = arg('out', path.join(EVAL, `gap-validation-${MODEL}-verdicts.jsonl`));
// Quota guard, as scripts/ft-search/meter-guard.sh: stop when the account's weekly meter passes
// --week-cap, or when it cannot be read three checks running (a blank reading must not mean "fine").
const ACCOUNT = arg('account', '');
const WEEK_CAP = Number(arg('week-cap', 0));
let blind = 0;
function weekly() {
  try {
    const d = JSON.parse(execSync('climits json', { encoding: 'utf8', timeout: 60000 })).find((a) => a.email === ACCOUNT && a.ok);
    return d.limits.find((x) => x.key === 'weekly_all:all').percent;
  } catch { return null; }
}

function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rnd = mulberry32(7691);
let works = JSON.parse(fs.readFileSync(IN, 'utf8')).works
  .map((w) => ({ w, r: rnd() })).sort((a, b) => a.r - b.r).map(({ w }, i) => ({ ...w, okey: `O${String(i + 1).padStart(4, '0')}` }));
if (SUBSET) { const r2 = mulberry32(7751); works = works.map((w) => ({ w, r: r2() })).sort((a, b) => a.r - b.r).slice(0, SUBSET).map(({ w }) => w); }
const readVerdicts = (f) => new Map(fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.translation_verdict !== 'FAIL').map((r) => [r.key, r]));
const binary = (v) => v.translation_verdict === 'translated' ? 'translated' : v.translation_verdict === 'untranslated' ? 'not_found' : 'unsure';
let disputes = null;
if (TIEBREAK) {
  const [A, B] = TIEBREAK.split(',').map(readVerdicts);
  disputes = new Map([...A].filter(([k, a]) => B.has(k) && binary(a) !== binary(B.get(k))).map(([k, a]) => [k, [a, B.get(k)]]));
  works = works.filter((w) => disputes.has(w.key));
}
if (VERIFY && ZH) { // every positive or partial on either read, and every dispute; both reads are shown (#784)
  const [A, B] = VERIFY.split(',').map(readVerdicts);
  const pos = (v) => v && (v.translation_verdict === 'translated' || v.relationship === 'partial');
  disputes = new Map(works.filter((w) => A.has(w.key) || B.has(w.key)).map((w) => [w.key, [A.get(w.key), B.get(w.key)]])
    .filter(([, [a, b]]) => pos(a) || pos(b) || (a && b && (binary(a) !== binary(b)
      || (a.relationship === 'container') !== (b.relationship === 'container')))));  // container status is a dispute too
  works = works.filter((w) => disputes.has(w.key));
}
// --verify A.jsonl,B.jsonl (#783): the Opus check of every work that EITHER read calls translated, where the two
// disagree, or where either is unsure. It is told both verdicts, must open the cited pages, and also tags the origin
// (N/V/E/X) and dates the first English translation with its source. Run it with --model opus.
if (VERIFY && !ZH) {
  const [A, B] = VERIFY.split(',').map(readVerdicts);
  // A work only A read (a newspaper issue outside the second-read subsample, #783; or a B read that failed) is checked when A flags it.
  // Japanese (#1326) also checks every excerpt ("partial") claim: its "any extent" share needs them confirmed.
  const flags = (v) => binary(v) !== 'not_found' || v.relationship === 'container' || (JA && v.relationship === 'partial');
  disputes = new Map([...A].filter(([k, a]) => B.has(k) ? flags(a) || flags(B.get(k)) : flags(a))
    .map(([k, a]) => [k, [a, B.get(k)]]));
  // Japanese (#1326): blind to which instrument said what — a seeded coin per work decides the order shown.
  if (JA) { const coin = mulberry32(1326); for (const [k, [a, b]] of [...disputes].sort(([x], [y]) => (x < y ? -1 : 1))) if (coin() < 0.5) disputes.set(k, [b, a]); }
  works = works.filter((w) => disputes.has(w.key));
}

const RECALL = process.argv.includes('--recall');
const TYPE = arg('type', '');
let typed = null;
if (TYPE) {
  typed = new Map([...readVerdicts(TYPE)].filter(([, v]) => v.translation_verdict === 'translated' && v.origin && v.origin !== 'X' && v.relationship !== 'container'));
  works = works.filter((w) => typed.has(w.key));
}

if (SHARD) { const [k, K] = SHARD.split('/').map(Number); works = works.filter((_, i) => i % K === k - 1); }
// --reparse: re-read the saved replies of rows that failed to parse (no model call); fixed rows are appended (#784).
if (process.argv.includes('--reparse')) {
  let fixed = 0, still = 0;
  const rows = fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const ok = new Set(rows.filter((r) => r.translation_verdict !== 'FAIL').map((r) => r.key));
  for (const r of rows) if (r.translation_verdict === 'FAIL' && r.raw && !ok.has(r.key)) {
    const v = parseVerdict(String(r.raw)); if (!v) { still++; continue; }
    const { fail, translation_verdict, ...rest } = r; fs.appendFileSync(OUT, JSON.stringify({ ...rest, ...v, reparsed: true }) + '\n'); ok.add(r.key); fixed++;
  }
  console.log(`reparse ${OUT}: ${fixed} fixed, ${still} still unparsed`); process.exit(0);
}
const done = new Set();
if (fs.existsSync(OUT)) for (const l of fs.readFileSync(OUT, 'utf8').split('\n')) if (l.trim()) { try { const r = JSON.parse(l); if (r.translation_verdict !== 'FAIL') done.add(r.key); } catch {} }
const todo = works.slice(0, LIMIT).filter((w) => !done.has(w.key));
console.log(`${works.length} works; ${done.size} done; ${todo.length} to run; model ${MODEL}; concurrency ${CONC}`);

// Per-language prompt (#7751): the June text with the language and the edition titles swapped in, and three rules added.
const LANG_WORD = LANG ? LANG[0].toUpperCase() + LANG.slice(1) : 'Latin';
const workLines = (w) => `WORK: "${(w.titles && w.titles[0]) || w.title}"${w.titles && w.titles.length > 1 ? `\nOTHER EDITION TITLES OF THE SAME WORK: ${w.titles.slice(1).map((t) => `"${t}"`).join('; ')}` : ''}
AUTHOR: ${w.author || 'unknown (anonymous in the catalogue)'}
FIRST PRINTED: ${w.print_year}${w.n_editions > 1 ? ` (${w.n_editions} editions known)` : ' (one edition known)'}`;
const LANG_RULES = `
 - A SUBSTANTIAL English translation (most of the work, e.g. a continuous abridged version) counts as "translated" with relationship "same_work"; excerpts or an anthology selection are "partial".
 - An English summary, a description, a catalogue or encyclopaedia entry, or a study that only paraphrases does NOT count.
 - An English translation published by Source Library (sourcelibrary.org) NEVER counts: ignore it.
 - Many of these works are short pamphlets, ordinances, occasional verse or news sheets; if nothing turns up after a real search, the answer is "untranslated", not "uncertain". Use "uncertain" only when a search result suggests a translation you could not confirm.`;
const LANG_FIELDS = `, "translator": "<string>", "publisher": "<string>", "translation_year": "<string>", "quote": "<the line from the source that shows the English translation, verbatim>"`;
const langPrompt = (w) => `You are a bibliographic adjudicator for a translation-history study. Investigate ONE early-modern ${LANG_WORD}-language work using REAL web search. Search Google Books, archive.org, HathiTrust, WorldCat, scholarly bibliographies, and tradition-appropriate catalogues. Do NOT answer from memory alone — actually search.

${workLines(w)}

Answer TWO questions.

(1) COMPOSITION ERA — when was the TEXT composed (not printed)? An early-modern PRINT of an ancient or medieval text is "antiquity" or "medieval"; a work written by a contemporary 15th–17th-century author is "renaissance_early_modern". Give your best composition-year estimate.

(2) PRIOR ENGLISH TRANSLATION — has THIS specific work EVER been published in an English translation, by anyone, at any date? STRICT RULES:
 - A ${LANG_WORD} reprint, a modern critical edition WITHOUT a translation, or a facsimile does NOT count.
 - A translation of a DIFFERENT work by the same author does NOT count (relationship "different_source_language" only if it is the same work via another source language).
 - A partial / excerpt-only English rendering → relationship "partial" (still report it; verdict stays "untranslated" unless a complete or substantial one exists).
 - If this is a multi-work container / Opera / anthology where "a translation" is ill-defined → relationship "container".${LANG_RULES}
 - Be skeptical of your own knowledge: only assert a translation exists if a search result actually shows it. Never invent translators/years.

Keep reasoning to <=2 sentences, prior to <=1 sentence. Cap queries and sources to the 5 most informative each (full URLs for sources).

Reply with ONE JSON object and nothing else, with these fields:
{"composition_era": "antiquity|medieval|renaissance_early_modern|unknown", "composition_year_est": <integer>, "translation_verdict": "translated|untranslated|uncertain", "relationship": "same_work|different_source_language|partial|container|none", "prior": "<string>"${LANG_FIELDS}, "evidence_url": "<string>", "evidence_strength": "strong|moderate|weak", "queries": ["..."], "sources": ["..."], "reasoning": "<string>"}`;

// Third read (#7751, after gap-validation-tiebreak-workflow.mjs): both verdicts and their evidence, URLs to be opened.
const show = (v) => !v ? '(no second read: a newspaper issue outside the seeded second-read subsample)' : JSON.stringify({ verdict: v.translation_verdict, relationship: v.relationship, prior: v.prior, translator: v.translator, publisher: v.publisher, translation_year: v.translation_year, quote: v.quote, evidence_url: v.evidence_url, sources: v.sources, reasoning: v.reasoning });
const tiebreakPrompt = (w) => { const [a, b] = disputes.get(w.key); return `You are the deciding third adjudicator for a translation-history study; two prior adjudicators DISAGREED on this work. Settle it with REAL web search and by OPENING the URLs they cite (WebFetch): a claim whose URL does not show an English translation of THIS work does not stand.

${workLines(w)}

ADJUDICATOR A: ${show(a)}
ADJUDICATOR B: ${show(b)}

QUESTION: Has THIS specific work ever been published in English translation (complete or substantial), by anyone, at any date? Rules: a ${LANG_WORD} reprint, a facsimile, an English summary or encyclopaedia entry, or a translation of a different work does NOT count; excerpts are "partial" (verdict "untranslated"); a translation published by Source Library never counts. Only assert a translation that a page you opened actually shows.

Reply with ONE JSON object and nothing else, with these fields:
{"composition_era": "antiquity|medieval|renaissance_early_modern|unknown", "composition_year_est": <integer>, "translation_verdict": "translated|untranslated|uncertain", "relationship": "same_work|different_source_language|partial|container|none", "prior": "<string>"${LANG_FIELDS}, "evidence_url": "<string>", "evidence_strength": "strong|moderate|weak", "urls_opened": [{"url": "...", "shows": "<one line: what the page actually shows>"}], "queries": ["..."], "sources": ["..."], "reasoning": "<string>"}`; };

const verifyPrompt = (w) => { const [a, b] = disputes.get(w.key); return `You are the verifying adjudicator for a translation-history study. Two earlier adjudicators read this early-modern ${LANG_WORD}-language work; at least one of them claimed an English translation, or they disagreed, or one was unsure. Decide with REAL web search and by OPENING the pages they cite (WebFetch). A claim whose page does not show an English translation of THIS work does not stand, however plausible it sounds.

${workLines(w)}

ADJUDICATOR A: ${show(a)}
ADJUDICATOR B: ${show(b)}

QUESTION 1: Has THIS specific work (the text behind these ${LANG_WORD} editions) ever been published in English, complete or substantial, by anyone, at any date? A ${LANG_WORD} reprint, a facsimile, an English summary or encyclopaedia entry, or a translation of a different work does NOT count; excerpts are "partial" (verdict "untranslated"); a translation published by Source Library never counts. Only assert a translation that a page you opened actually shows. If it is a multi-work container where "a translation" is ill-defined, relationship "container".

QUESTION 2 (only if translated): ORIGIN of the ${LANG_WORD} text, one letter:
 - "N": composed in ${LANG_WORD} (the English is a translation of a ${LANG_WORD} original);
 - "V": the ${LANG_WORD} edition is itself a translation of a work composed in a third language (Latin, Greek, Italian, Spanish, French, German …), and that work exists in English;
 - "E": the ${LANG_WORD} edition is a translation FROM English, or prints the English text itself (an English original);
 - "X": the evidence does not support an English translation of this work (use with verdict "untranslated").
QUESTION 3 (only if translated): the YEAR the FIRST English translation of the work was published (the earliest you can document, not the edition you happened to find), and the page that documents that year.

Reply with ONE JSON object and nothing else, with these fields:
{"composition_era": "antiquity|medieval|renaissance_early_modern|unknown", "composition_year_est": <integer>, "composition_language": "<string>", "translation_verdict": "translated|untranslated|uncertain", "relationship": "same_work|different_source_language|partial|container|none", "origin": "N|V|E|X|null", "origin_evidence": "<one sentence>", "prior": "<string>"${LANG_FIELDS}, "first_english_year": <integer or null>, "first_english": "<translator, title, place, year of the FIRST English translation>", "first_english_source": "<URL documenting it>", "evidence_url": "<string>", "evidence_strength": "strong|moderate|weak", "urls_opened": [{"url": "...", "shows": "<one line: what the page actually shows>"}], "queries": ["..."], "sources": ["..."], "reasoning": "<string>"}`; };

const junePrompt = (w) => `You are a bibliographic adjudicator for a translation-history study. Investigate ONE early-modern Latin work using REAL web search (WebSearch / WebFetch). Search Google Books, archive.org, HathiTrust, WorldCat, scholarly bibliographies, and tradition-appropriate catalogues. Do NOT answer from memory alone — actually search.

WORK: "${w.title}"
AUTHOR: ${w.author || 'unknown'}
PRINTED: ${w.print_year}${w.n_editions > 1 ? ` (${w.n_editions} editions known)` : ''}

Answer TWO questions.

(1) COMPOSITION ERA — when was the TEXT composed (not printed)? An early-modern PRINT of an ancient or medieval author (a 1540 Cicero, a 1566 Aquinas, a 1549 Galen) is "antiquity" or "medieval"; a work written by a contemporary 15th–17th-century author is "renaissance_early_modern". Give your best composition-year estimate.

(2) PRIOR ENGLISH TRANSLATION — has THIS specific work EVER been published in an English translation, by anyone, at any date? STRICT RULES:
 - A Latin reprint, a modern critical edition WITHOUT a translation, or a facsimile does NOT count.
 - A translation of a DIFFERENT work by the same author does NOT count (relationship "different_source_language" only if it is the same work via another source language).
 - A partial / excerpt-only English rendering → relationship "partial" (still report it; verdict stays "untranslated" unless a complete one exists).
 - If this is a multi-work container / Opera / anthology where "a translation" is ill-defined → relationship "container".
 - Be skeptical of your own knowledge: only assert a translation exists if a search result actually shows it. Never invent translators/years.

Return the structured verdict. Keep reasoning to <=2 sentences, prior to <=1 sentence. Cap queries and sources to the 5 most informative each (full URLs for sources).

Reply with ONE JSON object and nothing else, with these fields:
{"composition_era": "antiquity|medieval|renaissance_early_modern|unknown", "composition_year_est": <integer>, "translation_verdict": "translated|untranslated|uncertain", "relationship": "same_work|different_source_language|partial|container|none", "prior": "<string>", "evidence_url": "<string>", "evidence_strength": "strong|moderate|weak", "queries": ["..."], "sources": ["..."], "reasoning": "<string>"}`;

// Chinese (#784): the Siku Zongmu card. Same questions, schema and rules as langPrompt; the work is identified by its
// Chinese title, and the reply adds origin and the year of the first English translation.
const zhLines = (w) => `WORK: 《${w.title_zh}》 (pinyin: ${w.title_pinyin})
AUTHOR: ${w.author_zh ? `${w.author_zh} (${w.author_pinyin})${w.attributed ? ' — traditional attribution' : ''}` : 'unknown (anonymous in the catalogue)'}
DYNASTY: ${w.dynasty || 'not stated in the catalogue'}
CATEGORY IN THE SIKU QUANSHU ZONGMU (1782): ${w.category}${zhEnriched(w)}`;
// Enriched card (#784 recall test, siku-recall-enrich.py): only cards that carry these fields get the lines, so the
// main-pass prompt is unchanged byte for byte.
const zhEnriched = (w) => [
  w.title_wade_giles && `TITLE IN WADE–GILES: ${w.title_wade_giles}`,
  w.author_wade_giles && `AUTHOR IN WADE–GILES: ${w.author_wade_giles}`,
  w.author_style_names?.length && `AUTHOR'S OTHER NAMES (字/號, from the Zongmu notice): ${w.author_style_names.join('; ')}`,
  w.alt_titles?.length && `OTHER TITLES OF THE WORK (from the Zongmu notice): ${w.alt_titles.join('; ')}`,
  w.category_en && `CATEGORY IN ENGLISH: ${w.category_en}`,
  w.title_wade_giles && 'Older English translations (Legge, Giles, Beal, Hirth, the Chinese Repository) use Wade–Giles or their own romanisation, and English titles are often descriptive (家禮 = "Family Rituals"): search those forms and a descriptive English title too.',
].filter(Boolean).map((l) => '\n' + l).join('');
const ZH_RULES = `
 - A SUBSTANTIAL English translation (most of the work, e.g. a continuous abridged version) counts as "translated" with relationship "same_work"; single chapters, excerpts or a selection in an anthology or sourcebook (e.g. Sources of Chinese Tradition) are "partial".
 - An English summary, a description, a catalogue or encyclopaedia entry, or a study that only paraphrases does NOT count. A Chinese reprint, a modern punctuated edition, or a translation into Japanese, French, German or another language does NOT count.
 - An English translation published by Source Library (sourcelibrary.org) NEVER counts: ignore it.
 - Chinese works are usually published in English under an English title: search the Chinese title, its pinyin and Wade–Giles forms, and the author's name.
 - If the work is itself a Chinese translation of a work first written in another language (a Buddhist sutra from Sanskrit, a Jesuit translation of Euclid), set origin "translated_into_chinese" and name the source work; an English translation of that work (from the Chinese or from its original) then counts as relationship "different_source_language".
 - Most of these works are obscure commentaries, local histories, collected poems and essays; if nothing turns up after a real search, the answer is "untranslated", not "uncertain". Use "uncertain" only when a search result suggests a translation you could not confirm.`;
const ZH_FIELDS = `${LANG_FIELDS}, "first_english_year": <integer year of the FIRST published English translation, or null>, "origin": "composed_in_chinese|translated_into_chinese|unknown", "origin_source": "<the work it translates, if any>"`;
const zhPrompt = (w) => `You are a bibliographic adjudicator for a translation-history study. Investigate ONE pre-modern Chinese work listed in the Siku Quanshu Zongmu, using REAL web search. Search Google Books, archive.org, HathiTrust, WorldCat, scholarly bibliographies, and tradition-appropriate catalogues (e.g. Wilkinson's Chinese History manual, the Ctext and Wikisource notes, university press lists). Do NOT answer from memory alone — actually search.

${zhLines(w)}

Answer TWO questions.

(1) COMPOSITION — when was the TEXT composed? Give your best composition-year estimate (an integer, negative for BCE). composition_era: "antiquity" before 600 CE, "medieval" 600–1367, "renaissance_early_modern" 1368–1800.

(2) PRIOR ENGLISH TRANSLATION — has THIS specific work EVER been published in an English translation, by anyone, at any date? STRICT RULES:
 - A translation of a DIFFERENT work by the same author does NOT count (a famous author's other books are the commonest false positive).
 - A partial / excerpt-only English rendering → relationship "partial" (still report it; verdict stays "untranslated" unless a complete or substantial one exists).
 - If this is a multi-work collection / congshu / anthology where "a translation" is ill-defined → relationship "container".${ZH_RULES}
 - Be skeptical of your own knowledge: only assert a translation exists if a search result actually shows it. Never invent translators/years.

Keep reasoning to <=2 sentences, prior to <=1 sentence. Cap queries and sources to the 5 most informative each (full URLs for sources).

Reply with ONE JSON object and nothing else, with these fields:
{"composition_era": "antiquity|medieval|renaissance_early_modern|unknown", "composition_year_est": <integer>, "translation_verdict": "translated|untranslated|uncertain", "relationship": "same_work|different_source_language|partial|container|none", "prior": "<string>"${ZH_FIELDS}, "evidence_url": "<string>", "evidence_strength": "strong|moderate|weak", "queries": ["..."], "sources": ["..."], "reasoning": "<string>"}`;
const showZh = (v) => v ? show(v).replace(/}$/, `,"first_english_year":${JSON.stringify(v.first_english_year ?? null)},"origin":${JSON.stringify(v.origin ?? null)}}`) : '(no read)';
const zhVerifyPrompt = (w) => { const [a, b] = disputes.get(w.key); return `You are the verifying adjudicator for a translation-history study. Two independent adjudicators read this pre-modern Chinese work (listed in the Siku Quanshu Zongmu); at least one claims an English translation or excerpt, or they disagree. Settle it with REAL web search and by OPENING the sources (WebFetch): a claim whose page does not show an English translation of THIS work does not stand.

${zhLines(w)}

ADJUDICATOR A: ${showZh(a)}
ADJUDICATOR B: ${showZh(b)}

QUESTION: Has THIS specific work ever been published in English translation (complete or substantial), by anyone, at any date? Rules: a Chinese reprint, a translation into another language, an English summary, study or encyclopaedia entry, or a translation of a different work by the same author does NOT count; single chapters, excerpts or an anthology selection are "partial" (verdict "untranslated"); a translation published by Source Library never counts. If the work is itself a Chinese translation of a work written in another language (origin "translated_into_chinese"), an English translation of that work counts with relationship "different_source_language". Only assert a translation that a page you opened actually shows. Give the year of the FIRST published English translation (complete or substantial; for a partial, of the first excerpt), and the page that shows it.

Reply with ONE JSON object and nothing else, with these fields:
{"composition_era": "antiquity|medieval|renaissance_early_modern|unknown", "composition_year_est": <integer>, "translation_verdict": "translated|untranslated|uncertain", "relationship": "same_work|different_source_language|partial|container|none", "prior": "<string>"${ZH_FIELDS}, "first_english_source": "<URL that shows the first English translation>", "evidence_url": "<string>", "evidence_strength": "strong|moderate|weak", "urls_opened": [{"url": "...", "shows": "<one line: what the page actually shows>"}], "queries": ["..."], "sources": ["..."], "reasoning": "<string>"}`; };

// Japanese (#1326): the NIJL Kokusho card. Same questions, schema and rules as the Chinese prompt; the work is identified
// by its Japanese title and Hepburn form; the verify read tags N/V/E/X as the European verify does.
const jaLines = (w) => `WORK: 「${w.title_ja}」 (Hepburn: ${w.title_hepburn})${w.other_titles?.length ? `\nOTHER TITLES OF THE SAME WORK (別書名): ${w.other_titles.join('; ')}` : ''}
AUTHOR: ${w.author_ja ? `${w.author_ja} (${w.author_hepburn})` : 'unknown (anonymous in the catalogue)'}
GENRE IN THE NIJL KOKUSHO DATABASE: ${w.genre_ja || 'not given'}${w.genre_en ? ` (${w.genre_en})` : ''}
FIRST PRINTED: ${w.print_year}${w.n_editions > 1 ? ` (${w.n_editions} printed editions known)` : ' (one printed edition known)'}`;
const JA_RULES = `
 - A SUBSTANTIAL English translation (most of the work, e.g. a continuous abridged version) counts as "translated" with relationship "same_work"; single chapters, excerpts, or a selection in an anthology or sourcebook (e.g. Keene's Anthology of Japanese Literature, Sources of Japanese Tradition) are "partial".
 - An English summary, a description, a catalogue or encyclopaedia entry, or a study that only paraphrases does NOT count. A Japanese reprint, a modern Japanese rendering (現代語訳), a facsimile, or a translation into French, German, Chinese or another language does NOT count.
 - An English translation published by Source Library (sourcelibrary.org) NEVER counts: ignore it.
 - Japanese works are usually published in English under an English title: search the title in kanji, its Hepburn form with and without macrons, older romanisations (e.g. "Kokinshiu", "Tsure-zure gusa"), the author's other names (art names, 号) and a descriptive English title.
 - If the work is itself a Japanese translation or adaptation of a work first written in another language, or a Japanese printing of a Chinese text (和刻本, with or without reading marks), say so in "origin"; an English translation of that underlying work then counts as relationship "different_source_language". A Japanese commentary on a Chinese classic is its own work: an English translation of the classic alone is a DIFFERENT work.
 - Many of these works are obscure: commentaries, haikai and kyōka collections, primers (往来物), local guides, single-sheet prints, sermons and medical manuals. If nothing turns up after a real search, the answer is "untranslated", not "uncertain". Use "uncertain" only when a search result suggests a translation you could not confirm.`;
const JA_FIELDS = `${LANG_FIELDS}, "first_english_year": <integer year of the FIRST published English translation, or null>, "origin": "composed_in_japan|translated_into_japanese|foreign_text_printed_in_japan|unknown", "origin_source": "<the work it translates or reprints, if any>"`;
const jaPrompt = (w) => `You are a bibliographic adjudicator for a translation-history study. Investigate ONE Japanese work printed before 1700 and listed in the NIJL Kokusho Database (国書データベース), using REAL web search. Search Google Books, archive.org, HathiTrust, WorldCat, scholarly bibliographies, and tradition-appropriate sources (e.g. university press lists, Monumenta Nipponica, the Japanese Wikipedia article's notes on translations). Do NOT answer from memory alone — actually search.

${jaLines(w)}

Answer TWO questions.

(1) COMPOSITION — when was the TEXT composed (not printed)? An early-modern print of a Heian or medieval text is "medieval" (or "antiquity" before 600 CE); a work by a 15th–17th-century author is "renaissance_early_modern". Give your best composition-year estimate.

(2) PRIOR ENGLISH TRANSLATION — has THIS specific work EVER been published in an English translation, by anyone, at any date? STRICT RULES:
 - A translation of a DIFFERENT work by the same author does NOT count (a famous author's other books are the commonest false positive).
 - A partial / excerpt-only English rendering → relationship "partial" (still report it; verdict stays "untranslated" unless a complete or substantial one exists).
 - If this is a multi-work collection or anthology where "a translation" is ill-defined → relationship "container".${JA_RULES}
 - Be skeptical of your own knowledge: only assert a translation exists if a search result actually shows it. Never invent translators/years.

Keep reasoning to <=2 sentences, prior to <=1 sentence. Cap queries and sources to the 5 most informative each (full URLs for sources).

Reply with ONE JSON object and nothing else, with these fields:
{"composition_era": "antiquity|medieval|renaissance_early_modern|unknown", "composition_year_est": <integer>, "translation_verdict": "translated|untranslated|uncertain", "relationship": "same_work|different_source_language|partial|container|none", "prior": "<string>"${JA_FIELDS}, "evidence_url": "<string>", "evidence_strength": "strong|moderate|weak", "queries": ["..."], "sources": ["..."], "reasoning": "<string>"}`;
const showJa = (v) => v ? show(v).replace(/}$/, `,"first_english_year":${JSON.stringify(v.first_english_year ?? null)},"origin":${JSON.stringify(v.origin ?? null)}}`) : '(no read)';
const jaVerifyPrompt = (w) => { const [a, b] = disputes.get(w.key); return `You are the verifying adjudicator for a translation-history study. Two independent adjudicators read this Japanese work, printed before 1700 and listed in the NIJL Kokusho Database; at least one claims an English translation or excerpt, or they disagree, or one was unsure. Settle it with REAL web search and by OPENING the pages they cite (WebFetch): a claim whose page does not show an English translation of THIS work does not stand, however plausible it sounds.

${jaLines(w)}

ADJUDICATOR A: ${showJa(a)}
ADJUDICATOR B: ${showJa(b)}

QUESTION 1: Has THIS specific work ever been published in English, complete or substantial, by anyone, at any date? A Japanese reprint, a modern Japanese rendering, a facsimile, a translation into another language, an English summary, study or encyclopaedia entry, or a translation of a different work (including the Chinese classic a Japanese commentary explains) does NOT count; single chapters, excerpts or an anthology selection are "partial" (verdict "untranslated"); a translation published by Source Library never counts. Only assert a translation that a page you opened actually shows. If it is a multi-work collection where "a translation" is ill-defined, relationship "container".

QUESTION 2 (only if translated or partial): ORIGIN of the text, one letter:
 - "N": composed in Japan, in Japanese or in kanbun by a Japanese author (the English translates that original);
 - "V": the Japanese edition is a translation or adaptation of a work composed in another language (Chinese, Sanskrit, Dutch, Portuguese …), or a Japanese printing of a Chinese text, and that underlying work exists in English;
 - "E": the Japanese edition translates an English work, or prints English text;
 - "X": the evidence does not support an English translation of this work (use with verdict "untranslated" and relationship "none").
QUESTION 3 (only if translated or partial): the YEAR the FIRST English translation (for a partial, the first English excerpt) was published — the earliest you can document, not the edition you happened to find — and the page that documents that year.

Reply with ONE JSON object and nothing else, with these fields:
{"composition_era": "antiquity|medieval|renaissance_early_modern|unknown", "composition_year_est": <integer>, "composition_language": "<string>", "translation_verdict": "translated|untranslated|uncertain", "relationship": "same_work|different_source_language|partial|container|none", "origin": "N|V|E|X|null", "origin_evidence": "<one sentence>", "prior": "<string>"${LANG_FIELDS}, "first_english_year": <integer or null>, "first_english": "<translator, title, place, year of the FIRST English translation>", "first_english_source": "<URL documenting it>", "evidence_url": "<string>", "evidence_strength": "strong|moderate|weak", "urls_opened": [{"url": "...", "shows": "<one line: what the page actually shows>"}], "queries": ["..."], "sources": ["..."], "reasoning": "<string>"}`; };

// --recall (#783): the same question on an enriched card, with the variant searches spelled out.
const enrich = (w) => [w.classification?.length ? `USTC SUBJECT: ${w.classification.join('; ')}` : '', w.places?.length ? `PRINTED AT: ${w.places.join('; ')}` : '']
  .filter(Boolean).join('\n');
const RECALL_STEPS = `
BEFORE YOU ANSWER, search under every name the work may carry in English catalogues, not only the edition title above:
 - the UNIFORM or SHORT title (the title scholars use, without the printer's blurb, dedication and date);
 - the author's name in its Latin and its vernacular forms (e.g. Jean Calvin / Ioannes Calvinus, Ambroise Paré / Ambrosius Pareus) and any known pseudonym;
 - the LATIN title if this ${LANG_WORD} work also circulated in Latin (and the vernacular title if it is a ${LANG_WORD} version of a Latin work);
 - the subject or genre with the author's name (e.g. "<author> treatise on surgery English translation").
An English translation may be catalogued under the uniform title, under the Latin version, or under the English title it was given; search for each. List these forms in "queries".`;
const recallPrompt = (w) => langPrompt(w).replace(workLines(w), `${workLines(w)}\n${enrich(w)}`).replace('Answer TWO questions.', `${RECALL_STEPS}\n\nAnswer TWO questions.`);

// --type (#783): what KIND of English version a confirmed positive has.
const typePrompt = (w) => { const v = typed.get(w.key); return `You are a bibliographic adjudicator for a translation-history study. An earlier adjudicator, after opening the sources, CONFIRMED that this early-modern ${LANG_WORD}-language work exists in English. Classify that English with REAL web search, opening the pages (WebFetch). Report only what a page you opened shows.

${workLines(w)}

CONFIRMED: ${JSON.stringify({ prior: v.prior, translator: v.translator, translation_year: v.translation_year, first_english_year: v.first_english_year, first_english: v.first_english, first_english_source: v.first_english_source, evidence_url: v.evidence_url, origin: v.origin })}

QUESTION 1: The TYPE of the FULLEST English version that exists, one of:
 - "complete_modern": a complete translation published 1900 or later (say in "scholarly" whether it is a scholarly edition: introduction, notes, apparatus, academic press or series);
 - "complete_pre1900": a complete translation, the fullest of which was published before 1900;
 - "abridged": an abridgement, paraphrase or adaptation (no complete one exists);
 - "partial": only an excerpt or a part (say where in "partial_where": anthology, article, appendix, thesis, other).
QUESTION 2: the EARLIEST English version: its year, its type (same four values), and whether it is CONTEMPORARY, i.e. published before 1800.
If the pages you open do not show an English version of THIS work at all, set "translation_verdict" to "untranslated".

Reply with ONE JSON object and nothing else, with these fields:
{"translation_verdict": "translated|untranslated", "translation_type": "complete_modern|complete_pre1900|abridged|partial", "scholarly": <true|false|null>, "partial_where": "anthology|article|appendix|thesis|other|null", "fullest_english": "<translator, title, place, year>", "earliest_english_year": <integer or null>, "earliest_english_type": "complete_modern|complete_pre1900|abridged|partial", "earliest_contemporary": <true|false>, "earliest_english": "<translator, title, place, year>", "type_source": "<URL>", "urls_opened": [{"url": "...", "shows": "<one line>"}], "reasoning": "<<=2 sentences>"}`; };

const prompt = (w) => JA ? (VERIFY ? jaVerifyPrompt(w) : jaPrompt(w)) : ZH ?(VERIFY ? zhVerifyPrompt(w) : zhPrompt(w)) : TYPE ? typePrompt(w) : RECALL ? recallPrompt(w) : VERIFY ? verifyPrompt(w) : disputes ? tiebreakPrompt(w) : LANG ? langPrompt(w) : junePrompt(w);

// --engine agy: one grounded Gemini call in a fresh workspace whose gate allows web search only (#7751).
async function runAgy(w) {
  const t0 = Date.now();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-search-'));
  const log = installToolGate(ws, { task: 'search' });
  const r = await agyCall(['-p', prompt(w), '--model', AGY_MODEL, ...CLI_SAFE_ARGS], ws);
  const tools = gateCalls(log);
  fs.rmSync(ws, { recursive: true, force: true });
  const row = { key: w.key, okey: w.okey, model: `agy-${AGY_MODEL}`, date: new Date().toISOString(), wall_s: Math.round((Date.now() - t0) / 1000),
    usage: r.usage, tool_calls: tools, raw: r.text };
  if (r.cls) Object.assign(row, { translation_verdict: 'FAIL', fail: `${r.cls}: ${(r.err || r.text || '').slice(0, 300)}` });
  else Object.assign(row, parseVerdict(r.text) ?? { translation_verdict: 'FAIL', fail: 'no JSON in reply' });
  if (!row.fail && !tools.some((t) => t === 'search_web')) row.no_search = true; // answered from memory: flagged, kept
  fs.appendFileSync(OUT, JSON.stringify(row) + '\n');
  return row;
}

function runOne(w) {
  if (ENGINE === 'agy') return runAgy(w);
  return new Promise((resolve) => {
    const t0 = Date.now();
    // Lean call, same flags as the first-translation search (scripts/ft-search/search-one.sh).
    const p = spawn('claude', ['-p', prompt(w), '--model', MODEL, '--strict-mcp-config', '--setting-sources', 'local',
      '--disable-slash-commands', '--no-session-persistence', '--tools', 'WebSearch', 'WebFetch', '--allowedTools', 'WebSearch', 'WebFetch',
      '--system-prompt', 'You are a careful bibliographic researcher. Use the tools to search and verify, then answer exactly in the requested JSON.',
      '--output-format', 'json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    const kill = setTimeout(() => p.kill('SIGTERM'), 15 * 60 * 1000);
    p.on('close', (code) => {
      clearTimeout(kill);
      const row = { key: w.key, okey: w.okey, model: `claude-${MODEL}`, date: new Date().toISOString(), wall_s: Math.round((Date.now() - t0) / 1000) };
      try {
        const env = JSON.parse(out);
        row.usage = env.usage; row.num_turns = env.num_turns; row.raw = env.result;
        Object.assign(row, parseVerdict(String(env.result || '')) ?? { translation_verdict: 'FAIL', fail: 'no JSON in reply' });
      } catch (e) {
        Object.assign(row, { translation_verdict: 'FAIL', fail: `exit ${code}: ${(err || out).slice(0, 300)}` });
      }
      fs.appendFileSync(OUT, JSON.stringify(row) + '\n');
      resolve(row);
    });
  });
}

// Sonnet's reply is JSON, but it often drops the closing quote of the last string
// ("...is weak.}"): 106 of 1,000 replies on 2026-10-29. Parse strictly, then close it.
export function parseVerdict(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0) return null;
  // and, in the Chinese runs (#784), a stray `,"` before the brace, or no brace at all: 47 of the first 1,000.
  const tail = text.slice(a).replace(/[\s,"]*}?\s*$/, '');
  for (const t of [text.slice(a, b + 1), text.slice(a, b) + '"}', text.slice(a, b) + '"]}', tail + '}', tail + '"}', tail + '"]}', text.slice(a, b).replace(/,\s*"?\s*$/, '') + '}']) {
    try { const o = JSON.parse(t); if (o.translation_verdict) return o; } catch { /* next */ }
  }
  return null;
}

let i = 0, n = 0;
async function worker() {
  while (i < todo.length) {
    const w = todo[i++];
    const r = await runOne(w);
    n++;
    console.log(`${new Date().toISOString().slice(11, 19)} ${n}/${todo.length} ${r.okey} ${r.translation_verdict} ${r.composition_era ?? ''} ${r.wall_s}s${r.fail ? ' ' + r.fail.slice(0, 120) : ''}`);
    if (WEEK_CAP && n % 20 === 0) {
      const wk = weekly();
      if (wk == null) { // the meter 429s in bursts: wait it out, stop only after ~30 min unreadable
        if (++blind >= 10) { console.log('meter unreadable ten times running; stopping'); process.exit(4); }
        console.log(`meter unreadable (${blind}); waiting 3 min`); await new Promise(r => setTimeout(r, 180_000)); }
      else { blind = 0; console.log(`meter ${ACCOUNT} weekly ${wk}%`); if (wk >= WEEK_CAP) { console.log(`weekly ${wk}% >= cap ${WEEK_CAP}; stopping`); process.exit(3); } }
    }
    if (r.fail && /limit|quota|rate|hit your/i.test(r.fail)) { console.log('usage limit reached; stopping (resume later, done rows are kept)'); process.exit(3); }
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
