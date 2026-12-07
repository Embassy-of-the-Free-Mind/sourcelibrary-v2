/**
 * Harvest screen: decide, before a bulk import fetches anything, which harvested
 * candidates we already hold (#1348).
 *
 * PRIOR ART: src/lib/holdings-check.ts `checkHoldings()` (the matcher, used unchanged);
 * scripts/import/check-holdings.ts (its one-item door); scripts/audit/candidate-gate-check.ts
 * (samples a survey's survivors to MEASURE gate disagreement, decides nothing);
 * scripts/audit/pre-ocr-duplicate-screen.ts (after import, by page image, before paid OCR);
 * scripts/lib/acquire-book.mjs `acquisitionGate()` (at insert, exact keys only).
 * None of them turns a harvest file into an import list, so a harvester's own
 * id check stood in for it: on 2026-11-30 one called 316 books new and 78 were.
 *
 * Three layers, each with its own job:
 *   1. this screen    before import, metadata, the whole list: what not to fetch at all
 *   2. the insert gate at insert, exact fingerprints and edition keys, safe under concurrency
 *   3. pre-OCR screen nightly, page images: holds a same-printing copy out of paid OCR
 *
 * Decisions come from the strongest holdings match (`checkHoldings` sorts candidates by
 * reason rank). Metadata never DISCARDS an uncertain match: those go to `review`, which is
 * listed with the match's URL and is not imported until someone accepts it.
 *
 * An entry `checkHoldings` would import then meets one more, author-blind test: a held book
 * of the same year whose title, folded for Renaissance spelling (u/v, i/j, accents, `&amp;`),
 * carries the entry's leading title words. Both tiers of `checkHoldings` key on the author,
 * and harvested authors are often the dedicatee, engraver or praeses; the edition key keeps
 * "Aegyptiorvm" and "Aegyptiorum" apart. Two waves of #1348 imported 60 held editions that
 * way (Kircher's Musurgia, catalogued under its dedicatee and its engraver, among them).
 */
import type { Db } from 'mongodb';
import { checkHoldings, type HoldingReason, type HoldingsResult } from './holdings-check';
import { buildEditionKey } from './edition-key';
import { SCREEN_RULES_VERSION, SCREEN_MAX_AGE_DAYS, importPermission } from '../../scripts/lib/harvest-screen-stamp.mjs';

export { SCREEN_RULES_VERSION, SCREEN_MAX_AGE_DAYS, importPermission };

export type ScreenDecision = 'import' | 'review' | 'skip';

/** Harvest entry, in the format `scripts/import/iiif-direct-import.mjs` reads. */
export interface HarvestEntry {
  title?: string | null;
  author?: string | null;
  year?: number | string | null;
  published?: string | null;
  source_url?: string | null;
  manifest_url?: string | null;
  source_id?: string | null;
  holdings_screen?: HoldingsScreenStamp;
  [k: string]: unknown;
}

export interface HoldingsScreenStamp {
  decision: ScreenDecision;
  /** The holdings reason that decided, or `batch_repeat` / `no_match` / `folded_title_same_year`. */
  reason: HoldingReason | 'batch_repeat' | 'no_match' | 'folded_title_same_year';
  verdict: HoldingsResult['verdict'] | null;
  match: { book_id: string; url: string; title: string; year: number | null } | null;
  /** For `batch_repeat`: the source_id of the entry kept in its place. */
  repeat_of?: string | null;
  screened_at: string;
  rules_version: number;
}

/** Held: the insert gate would refuse these too (exact keys), so fetching them is waste. */
const SKIP: ReadonlySet<HoldingReason> = new Set<HoldingReason>([
  'same_book', 'same_source_object', 'same_iiif_manifest', 'same_edition',
]);

/** Probably held, but only metadata says so: a person or a model looks before import. */
const REVIEW: ReadonlySet<HoldingReason> = new Set<HoldingReason>([
  'same_edition_year_unknown',    // year missing on one side
  'same_edition_volume_unknown',  // one side names no volume: may be a different volume (#7624)
  'same_work_same_year',
  'title_author_near_same_year',
  'related_copy',
]);

const yearOf = (v: unknown): number | null => {
  const m = String(v ?? '').match(/\d{4}/);
  return m ? Number(m[0]) : null;
};

/**
 * The decision for one entry from its holdings result. Pure: the rules live here
 * and nowhere else.
 */
export function screenDecision(entry: HarvestEntry, res: HoldingsResult): Pick<HoldingsScreenStamp, 'decision' | 'reason' | 'verdict' | 'match'> {
  const top = res.candidates[0];
  if (!top) return { decision: 'import', reason: 'no_match', verdict: res.verdict, match: null };
  const match = { book_id: top.book_id, url: top.url, title: top.title, year: top.year };
  let decision: ScreenDecision = 'import';
  if (SKIP.has(top.reason)) decision = 'skip';
  else if (REVIEW.has(top.reason)) decision = 'review';
  else if (top.reason === 'near_title') {
    // A near title in the SAME year is how a translated catalogue title of the same
    // edition looks ("Astrologia sacra" 1615 vs "Sacred Astrology" 1615). Another year
    // is another edition, which we want.
    const y = yearOf(entry.year ?? entry.published);
    decision = y !== null && top.year !== null && y === top.year ? 'review' : 'import';
  }
  // other_edition, same_work, title_author_near, bound_with: another edition → import.
  return { decision, reason: top.reason, verdict: res.verdict, match };
}

/** Words too common in early-modern titles to say which book a title names. */
const TITLE_STOP = new Set([
  'de', 'et', 'in', 'ad', 'seu', 'sive', 'siue', 'cum', 'ex', 'qui', 'quae', 'quo', 'qua', 'atque',
  'liber', 'libri', 'tomus', 'pars', 'opus', 'soc', 'iesu', 'presbyteri',
  'das', 'ist', 'der', 'die', 'und', 'von', 'oder', 'le', 'la', 'les', 'des', 'du', 'the', 'of', 'and',
]);

/**
 * A title's significant words, folded so one printing catalogued two ways compares equal:
 * accents dropped, `&amp;` unescaped, v→u and j→i (Renaissance spelling: "Mvsvrgia
 * Vniversalis" is "Musurgia universalis").
 */
export function foldedTitleWords(title?: string | null): string[] {
  return String(title || '')
    .replace(/&amp;/g, '&')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/v/g, 'u').replace(/j/g, 'i')
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !TITLE_STOP.has(w));
}

/** Leading words of the entry's title compared: enough to name a book, short of the long tails catalogues truncate differently. */
const FOLD_LEAD_WORDS = 12;
/** Share of the shorter title's words the other must carry. On #1348 the held repeats scored 0.92–1; other books of the same year at most 0.75. */
export const FOLD_MATCH_MIN = 0.9;

/** How much of the shorter folded title the other carries, 0–1. */
export function foldedTitleScore(entryTitle?: string | null, heldTitle?: string | null): number {
  const mine = new Set(foldedTitleWords(entryTitle).slice(0, FOLD_LEAD_WORDS));
  const theirs = new Set(foldedTitleWords(heldTitle));
  if (mine.size < 2 || theirs.size === 0) return 0;
  const hits = [...mine].filter((w) => theirs.has(w)).length;
  return hits / Math.min(mine.size, theirs.size);
}

export interface YearBook { id: string; title: string; year: number }

/** Held books of the years the list names, keyed by year (`year` or `published`). One query per list. */
async function heldBooksByYear(db: Db, entries: HarvestEntry[]): Promise<Map<number, YearBook[]>> {
  const years = [...new Set(entries.map((e) => yearOf(e.year ?? e.published)).filter((y): y is number => y !== null))];
  const byYear = new Map<number, YearBook[]>();
  if (!years.length) return byYear;
  const strs = years.map(String);
  const rows = await db.collection('books').find(
    { $or: [{ year: { $in: years } }, { year: { $in: strs } }, { published: { $in: strs } }], pages_count: { $gt: 0 } },
    { projection: { _id: 1, id: 1, title: 1, year: 1, published: 1 } },
  ).toArray();
  for (const r of rows) {
    const y = yearOf(r.year ?? r.published);
    if (y === null || !r.title) continue;
    const list = byYear.get(y) ?? [];
    list.push({ id: String(r.id ?? r._id), title: String(r.title), year: y });
    byYear.set(y, list);
  }
  return byYear;
}

/** The held book of the same year whose folded title best carries the entry's, if it clears FOLD_MATCH_MIN. */
export function foldedTitleMatch(entry: HarvestEntry, sameYear: YearBook[]): YearBook | null {
  let best: YearBook | null = null, bestScore = 0;
  for (const b of sameYear) {
    const sc = foldedTitleScore(entry.title, b.title);
    if (sc > bestScore) { best = b; bestScore = sc; }
  }
  return bestScore >= FOLD_MATCH_MIN ? best : null;
}

/** The canonical edition key, or null when the title is too thin to key. */
export function entryEditionKey(entry: HarvestEntry): string | null {
  return buildEditionKey({
    title: entry.title ?? null,
    // The author exactly as the importer will store it, 'Unknown' included: the insert gate
    // keys on that string, and a screen that keyed differently missed two held books (#1348).
    author: entry.author ?? null,
    year: yearOf(entry.year),
    published: entry.published ?? null,
  }).key;
}

export interface ScreenResult {
  import: HarvestEntry[];
  review: HarvestEntry[];
  skip: HarvestEntry[];
  counts: Record<string, number>;
}

/**
 * Screen a harvest list. Repeats inside the list (several scans of one edition) are
 * collapsed first, on the same edition key the insert gate uses, so volumes stay apart;
 * then every survivor goes through `checkHoldings`. Read-only.
 */
export async function screenEntries(
  db: Db,
  entries: HarvestEntry[],
  opts: { now?: Date; onProgress?: (done: number, total: number) => void } = {},
): Promise<ScreenResult> {
  const screened_at = (opts.now ?? new Date()).toISOString();
  const out: ScreenResult = { import: [], review: [], skip: [], counts: {} };
  const bump = (k: string) => { out.counts[k] = (out.counts[k] || 0) + 1; };
  const firstByKey = new Map<string, HarvestEntry>();
  const byYear = await heldBooksByYear(db, entries);

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const key = entryEditionKey(entry);
    const kept = key ? firstByKey.get(key) : undefined;
    if (kept) {
      entry.holdings_screen = {
        decision: 'skip', reason: 'batch_repeat', verdict: null, match: null,
        repeat_of: kept.source_id ?? kept.manifest_url ?? null, screened_at, rules_version: SCREEN_RULES_VERSION,
      };
      out.skip.push(entry); bump('skip:batch_repeat');
      opts.onProgress?.(i + 1, entries.length);
      continue;
    }
    if (key) firstByKey.set(key, entry);

    const res = await checkHoldings(db, {
      url: entry.source_url ?? entry.manifest_url ?? null,
      title: entry.title ?? null,
      author: entry.author ?? null,  // as stored, like entryEditionKey above
      year: yearOf(entry.year),
      published: entry.published ?? null,
    });
    let d = screenDecision(entry, res);
    if (d.decision === 'import') {
      const y = yearOf(entry.year ?? entry.published);
      const hit = y !== null ? foldedTitleMatch(entry, byYear.get(y) ?? []) : null;
      if (hit) {
        d = {
          decision: 'review', reason: 'folded_title_same_year', verdict: res.verdict,
          match: { book_id: hit.id, url: `https://sourcelibrary.org/book/${encodeURIComponent(hit.id)}`, title: hit.title, year: hit.year },
        };
      }
    }
    entry.holdings_screen = { ...d, screened_at, rules_version: SCREEN_RULES_VERSION };
    out[d.decision].push(entry); bump(`${d.decision}:${d.reason}`);
    opts.onProgress?.(i + 1, entries.length);
  }
  return out;
}
