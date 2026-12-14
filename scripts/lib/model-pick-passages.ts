/**
 * model-pick-passages.ts — a book's candidate passages, the front-page card as it stands, and one agy call that
 * names the best three candidates BY NUMBER (#1196). Used by the blind test (scripts/eval/goodquotes-1196/run.mts); a
 * rollout, if a test ever passes, must call this same code so the test measured what ships. The 2026-11-26 test did
 * not pass (scripts/eval/experiments/2026-11-26-model-picked-passages-1196.md); the card wiring that would read stored
 * picks is parked on branch wip/goodquotes-1196-card-picks.
 *
 * PRIOR ART: src/lib/book-opening-passage.ts holds every rule of what the card may show; this file adds none and
 * calls bookCandidatePassages / pickBookPassages / loadOpeningPassageCandidates from it. scripts/lib/agy-cli.mjs
 * gatedTextCall is the clean agy call (plan mode, tool gate, narrow agent) used unchanged.
 * scripts/maintenance/curate-collection-highlights.mjs rates gallery images, not passages of a book.
 * scripts/lib/transcript-error-classes.mjs is #1188's detector, used here to leave flagged pages out.
 *
 * The model writes no text: it returns three numbers, and a passage is the stored text at that place.
 * #1949 added prompt v3 (a search criterion) and the Claude backend; scripts/lib/claude-cli.mjs claudeCall is the call.
 */
import type { Db } from 'mongodb';
import type { Page } from '@/lib/types';
import {
  bookCandidatePassages, pickBookPassages, loadOpeningPassageCandidates, authorTextChapterPage,
  OPENING_PASSAGE_PAGE_PROJECTION, quotableTextFilter, type BookPassage, type OpeningPassageBook, type PassageChapter,
} from '@/lib/book-opening-passage';
import { loadBookHighlights, rankHighlights } from '@/lib/book-highlights';
import { getQualityWarnings } from '@/lib/book-warnings';
import { readerPageListFilter } from '@/lib/reader-pages';
import { openingRangeMaxPage } from '@/lib/free-preview';
import { isEnglishOriginalBook } from '@/lib/english-original-text';
// @ts-expect-error untyped .mjs
import { transcriptErrorClasses } from './transcript-error-classes.mjs';
// @ts-expect-error untyped .mjs
import { inLongsEra } from './english-longs.mjs';
// @ts-expect-error untyped .mjs
import { gatedTextCall, firstJson } from './agy-cli.mjs';
import { AGY_BULK_MODEL } from './agy-bulk-model.mjs';
// @ts-expect-error untyped .mjs
import { claudeCall } from './claude-cli.mjs';
// @ts-expect-error untyped .mjs
import { claudeSubscriptionEnv } from './claude-cli-env.mjs';

/**
 * Where the pick call goes. Claude (Sonnet, subscription, clean `claude -p` via claudeCall) since #1949: bulk agy is
 * off (#182, Google accounts suspended 3-5 Dec). agy stays as an option; the #1196 and #1228 tests ran on it.
 */
export type PickBackend = 'claude' | 'agy';
export const PICK_BACKEND: PickBackend = 'claude';
export const PICK_MODELS: Record<PickBackend, string> = { claude: 'claude-sonnet-5-5', agy: AGY_BULK_MODEL };
/** The model the picks are made with by default; the #1949 test ran v2 and v3 on this one, so the rollout must too. */
export const PICK_MODEL = PICK_MODELS[PICK_BACKEND];
const PICK_SYSTEM = 'You choose passages for a library. Answer with the JSON asked for and nothing else.';
/** A Claude reply that means the login's allowance is spent: stop, do not retry. */
export const CLAUDE_LIMIT_RE = /usage limit|rate limit|hit your limit|limit reached|resets at/i;
/** Candidates one call reads, at most (#1196: "up to ~40"). */
export const MAX_SHOWN = 40;
export const PICKS = 3;

export const BOOK_PROJECTION = {
  _id: 0, id: 1, title: 1, display_title: 1, author: 1, translator: 1, editor: 1, contributors: 1, language: 1,
  original_language: 1, pages_count: 1, pages_translated: 1, needs_splitting: 1, split_completed: 1,
  members_only_until: 1, facing_translation: 1, translation_state: 1, chapters: 1, published: 1, year: 1,
  'index.bookSummary.brief': 1, 'reading_summary.overview': 1, summary: 1, 'ai_metadata.description': 1,
  'pipeline_auto.hold': 1, visible: 1,
} as const;

export type PickBook = OpeningPassageBook & {
  chapters?: PassageChapter[];
  published?: unknown; year?: unknown;
  index?: { bookSummary?: { brief?: string } };
  reading_summary?: { overview?: string };
  summary?: { data?: string } | string;
  ai_metadata?: { description?: string };
  pipeline_auto?: { hold?: unknown };
};

/** The summary a reader sees about the book, as the front page reads it (page.tsx summaryText order). */
export function bookSummaryText(b: PickBook): string {
  const s = b.index?.bookSummary?.brief || b.reading_summary?.overview
    || (typeof b.summary === 'string' ? b.summary : b.summary?.data) || b.ai_metadata?.description || '';
  return String(s).replace(/\s+/g, ' ').trim().slice(0, 1500);
}

export const passageText = (p: Pick<BookPassage, 'paragraphs'>) => p.paragraphs.map(x => x.en).join('\n\n');

/** A page #1188's detectors flag in an English book: a long s read as f (in the long-s era), a lost initial, a clipped column. */
export function transcriptFlagged(page: Pick<Page, 'ocr'>, book: PickBook): boolean {
  const d = page.ocr?.data;
  if (typeof d !== 'string' || d.length < 40) return false;
  const c = transcriptErrorClasses(d);
  return (inLongsEra(book) && c.longs.det.length > 0) || c.dropcap.length > 0 || !!c.clipped;
}

export interface BookPickState {
  book: PickBook;
  held: boolean;
  bookWarned: boolean;
  /** The card as it stands (evidence first, then position), before any pick. */
  card: BookPassage[];
  /** Every candidate in the free sample, page order, flagged pages left out. */
  candidates: BookPassage[];
  /** Pages left out by #1188's detectors (English books only: their passage is the transcription). */
  flaggedPages: number[];
}

/**
 * Everything the test and the rollout need for one book. Reads: the hold marker, the stored checks, the highlights,
 * the card's own candidate pages (loadOpeningPassageCandidates), and every reader page of the free sample with text.
 */
export async function loadBookPickState(db: Db, book: PickBook): Promise<BookPickState> {
  const id = book.id;
  const chapters = (book.chapters ?? []) as PassageChapter[];
  const chapterPages = chapters.map(c => c?.pageNumber).filter((n): n is number => typeof n === 'number');
  const translated = quotableTextFilter(book);
  const [held, warnings, highlightDocs, sample] = await Promise.all([
    db.collection('books').findOne({ id, 'pipeline_auto.hold': { $exists: true } }, { projection: { _id: 1 } }),
    getQualityWarnings(db, [id]),
    loadBookHighlights(db, id),
    db.collection('pages')
      .find({ ...readerPageListFilter(id), page_number: { $gte: 1, $lte: openingRangeMaxPage(book.pages_count || 0) }, ...translated },
        { projection: OPENING_PASSAGE_PAGE_PROJECTION })
      .maxTimeMS(60000)
      .toArray() as unknown as Promise<Page[]>,
  ]);
  const highlights = rankHighlights(highlightDocs);
  const bookWarned = !!warnings.book;
  const cardPages = await loadOpeningPassageCandidates(db, book, chapterPages, {
    startChapterPage: authorTextChapterPage(book, chapters),
    highlightPages: highlights.map(h => h.pageNumber),
  });
  const card = pickBookPassages(cardPages, book, { bookWarned, warnedPages: warnings.pages, chapterPages, chapters, highlights });
  if (held) return { book, held: true, bookWarned, card, candidates: [], flaggedPages: [] };
  const english = isEnglishOriginalBook(book);
  const flagged = english ? sample.filter(p => transcriptFlagged(p, book)).map(p => p.page_number) : [];
  const flaggedSet = new Set(flagged);
  // A flagged page stays loaded (it can still say whether the page after it ends a sentence) but gives no candidate.
  const candidates = bookCandidatePassages(sample, book, { bookWarned, warnedPages: warnings.pages, chapters })
    .filter(c => !flaggedSet.has(c.pageNumber));
  return { book, held: false, bookWarned, card, candidates, flaggedPages: flagged };
}

/** At most MAX_SHOWN candidates spread evenly through the book, first and last among them; in page order. */
export function shownCandidates<T>(cands: readonly T[], max = MAX_SHOWN): T[] {
  if (cands.length <= max) return [...cands];
  const idx = new Set<number>();
  for (let i = 0; i < max; i++) idx.add(Math.round((i * (cands.length - 1)) / (max - 1)));
  return [...idx].sort((a, b) => a - b).map(i => cands[i]);
}

/**
 * The criterion bullet that changed between the two tests. v1 (#1196, 2026-11-26) asked for a passage that "shows
 * what the book is about", and on English-printed books it drew statements of purpose ("…is the purpose of the
 * present work") and editors' prefaces. v2 (#1228) asks for a taste of the substance instead.
 */
export const PICK_CRITERION = {
  v1: ['- shows what the book is about;'],
  v2: [
    "- gives a taste of the book's substance: an argument made, a scene, a story, a claim or an observation, in concrete terms;",
    "- is NOT a statement of what the book will do (its purpose, plan, subject or method), an apology to the reader, or a preface about the book's making;",
  ],
  // v3 (#1949): v2's two bullets kept, plus a search criterion, so the front-page quote carries the words a searcher types.
  v3: [
    "- gives a taste of the book's substance: an argument made, a scene, a story, a claim or an observation, in concrete terms;",
    "- is NOT a statement of what the book will do (its purpose, plan, subject or method), an apology to the reader, or a preface about the book's making;",
    "- names the book's subject, its people, places or key terms in the words a reader would type into a search engine to find a book like this (for example \"the archeus\", \"the philosopher's stone\", \"Hermes Trismegistus\"), while it still makes sense on its own and is worth reading;",
  ],
} as const;
export type PickPromptVersion = keyof typeof PICK_CRITERION;
/** The version the rollout uses: the one the passing test measured (v3 on Claude Sonnet, #1949, scripts/eval/experiments/2026-12-08-model-pick-prompt-v3-search-1949.md). */
export const PICK_PROMPT_VERSION: PickPromptVersion = 'v3';

/** The pick prompt. Exported so the experiment note can print it and a test can pin it. */
export function pickPrompt(book: PickBook, shown: readonly BookPassage[], version: PickPromptVersion = PICK_PROMPT_VERSION): string {
  const title = String(book.title || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const author = typeof book.author === 'string' ? book.author : '';
  const english = isEnglishOriginalBook(book);
  const lines = [
    'You are choosing passages to set on the front page of a book in a library of historical primary sources. A reader who lands on that page should want to open the book.',
    '',
    `Book: ${title}`,
    ...(author ? [`Author: ${author}`] : []),
    ...(bookSummaryText(book) ? [`About the book: ${bookSummaryText(book)}`] : []),
    '',
    `Below are ${shown.length} numbered passages from the book's own text${english ? ', as printed (old spellings kept)' : ', in an English translation'}. Choose the ${PICKS} best, best first. A good passage:`,
    '- makes sense on its own, without the paragraphs around it;',
    '- is striking or memorable;',
    ...PICK_CRITERION[version],
    "- is the author's own voice, not apparatus (not a list, a table, a dedication, an editor's or printer's note, a catalogue or a fragment).",
    '',
    ...shown.flatMap((c, i) => [`[${i + 1}] ${passageText(c).replace(/\s*\n+\s*/g, ' ')}`, '']),
    `Answer with the numbers of the ${PICKS} passages only, best first, as one line of JSON: {"picks": [a, b, c]}`,
    'Do not open, read or write any file and do not use any tool: the passages are above.',
  ];
  return lines.join('\n');
}

/** Three distinct valid candidate numbers (1-based), or null. */
export function parsePick(text: string, n: number): number[] | null {
  const j = firstJson(text) as { picks?: unknown } | null;
  const arr = Array.isArray(j?.picks) ? j!.picks as unknown[] : null;
  if (!arr || arr.length !== PICKS) return null;
  const nums = arr.map(x => (typeof x === 'number' ? x : typeof x === 'string' && /^\d+$/.test(x.trim()) ? Number(x) : NaN));
  if (nums.some(x => !Number.isInteger(x) || x < 1 || x > n) || new Set(nums).size !== PICKS) return null;
  return nums;
}

export interface PickResult {
  picks: number[] | null; calls: number; problem: string | null; quota: boolean; raw: string[];
  /** The model that answered (Claude resolves it per call), for the entry's provenance. */
  model: string;
  /** Claude only: summed token usage of the calls. */
  usage?: { input: number; cache_read: number; cache_create: number; output: number };
}

interface OneCall { text: string; cls: string | null; calls: number; model?: string | null; usage?: PickResult['usage'] | null }

async function claudePickCall(prompt: string, label: string): Promise<OneCall> {
  const r = await claudeCall(prompt, { model: PICK_MODELS.claude, system: PICK_SYSTEM, env: claudeSubscriptionEnv(), label, timeoutMs: 180_000 });
  if (r.ok) return { text: r.text, cls: null, calls: 1, model: r.model, usage: r.usage };
  return { text: '', cls: CLAUDE_LIMIT_RE.test(String(r.error || '')) ? 'quota' : `claude: ${String(r.error || '').slice(0, 120)}`, calls: 1, usage: r.usage };
}

/** One book's pick: one call, and one retry when the answer is not three valid numbers. */
export async function pickForBook(book: PickBook, shown: readonly BookPassage[], { tmp, version, backend = PICK_BACKEND }: { tmp?: string; version?: PickPromptVersion; backend?: PickBackend } = {}): Promise<PickResult> {
  const prompt = pickPrompt(book, shown, version);
  const raw: string[] = [];
  let calls = 0;
  let problem: string | null = null;
  let model = PICK_MODELS[backend];
  const usage = { input: 0, cache_read: 0, cache_create: 0, output: 0 };
  const done = (picks: number[] | null, quota = false) => ({ picks, calls, problem: picks ? null : problem, quota, raw, model, ...(backend === 'claude' ? { usage } : {}) });
  for (let attempt = 0; attempt < 2; attempt++) {
    const r: OneCall = backend === 'claude'
      ? await claudePickCall(prompt, `model-pick ${version ?? PICK_PROMPT_VERSION} ${book.id}`)
      : await gatedTextCall(prompt, { model: PICK_MODELS.agy, task: 'translate', attempts: 2, ...(tmp ? { tmp } : {}) });
    calls += r.calls;
    if (r.model) model = r.model;
    if (r.usage) for (const k of Object.keys(usage) as (keyof typeof usage)[]) usage[k] += r.usage[k] || 0;
    raw.push(String(r.text || '').slice(0, 500));
    if (r.cls === 'quota') { problem = 'quota'; return done(null, true); }
    if (r.cls) { problem = r.cls; continue; }
    const picks = parsePick(r.text, shown.length);
    if (picks) return done(picks);
    problem = 'not three valid numbers';
  }
  return done(null);
}
