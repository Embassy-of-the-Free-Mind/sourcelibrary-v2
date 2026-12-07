/**
 * The continuous quality sample (/admin/quality/sample, v3#550): the share of books whose paired-fifths check found a
 * page to fix, design-weighted by language × print/manuscript cell, by language, hand and era, over time.
 *
 * PRIOR ART: src/lib/model-usage-report.ts — the same split (every figure in one `ops_reports` document, the page
 * renders it and computes nothing); its document and types are the models page's. This file keeps only the read and
 * the types of scripts/audit/quality-sample-snapshot.mjs's document.
 *
 * Written by scripts/audit/quality-sample-snapshot.mjs --apply (daily cron on l7a). Never a request-path aggregate of
 * book_checks (request-path-queries.md). Absent document → null, shown as "no snapshot yet".
 */
import { getReadDb } from '@/lib/mongodb';

export const QUALITY_SAMPLE_REPORT_ID = 'quality-sample';

/**
 * A proportion with its 95% interval; est, ci and se are 0–1. ci_method 'bootstrap': Wilson at n* from the rescaled
 * stratified bootstrap's variance (scripts/lib/quality-sample.mjs bootstrapDomains); 'wilson': Wilson at Kish's n.
 */
export interface Share { k: number; est: number | null; ci: [number, number] | null; se?: number | null; ci_method?: 'bootstrap' | 'wilson' }
export type Metric = 'fix' | 'serious' | 'ocr' | 'english' | 'break';
/** n books read; n_eff Kish's effective n (indicative when under the floor); deff the design effect from weighting (n / n_eff). */
export interface Domain extends Record<Metric, Share> { n: number; n_eff: number; deff: number | null; indicative: boolean }
export type Verdicts = Record<'show' | 'caveat' | 'fix', number | null>;
/** thin: the median cell holds fewer than 5 books, so the interval is rough (the page says so). */
export interface Headline extends Omit<Domain, 'indicative'> { cells_read: number; frame_books_covered: number; median_per_cell?: number; thin?: boolean; verdicts: Verdicts }
export type Controls = Record<string, { planted: number; caught: number }> | null;
export interface LanguageDomain extends Domain {
  language: string;
  by_form: (Domain & { form: string })[];
  by_era: (Domain & { era: string })[];
}
export interface BalanceDim { dim: string; rows: { cat: string; frame: number; sample: number; diff: number; z?: number | null }[]; max_diff: number }
/**
 * The page-level rate (v3#811 item 6): the share of pages carrying a counted finding, books as clusters, weighted by cell
 * and by page count; the interval from the same bootstrap over books. pages_hit / pages_read are unweighted counts.
 */
export interface PageShare { est: number | null; se: number | null; ci: [number, number] | null; pages_hit: number }
export interface PageLevel { books: number; pages_read: number; any: PageShare; transcription: PageShare; english: PageShare }
/** Two reads of one book on the same pages, fix against fix (v3#811 items 7 and 9). */
export interface RepeatAgreement {
  pairs: number; books: number; deliberate: number; agree: number; agreement: number | null; kappa: number | null;
  both_fix: number; fix_to_not: number; not_to_fix: number; neither: number;
}
export interface VersionPair {
  from: string; to: string; books: number; pairs: number; both_fix: number; fix_only_from: number; fix_only_to: number; neither: number;
  agreement: number | null; kappa: number | null; shift: number; se: number; ci: [number, number];
}
/** How much of the served transcribed text the frame reaches (v3#811 item 8). Pages are transcribed pages. */
export interface TextCoverage {
  served_text_pages: number; frame_text_pages: number; share: number | null;
  partial_books: number; partial_pages: number; no_text_books: number;
  left_frame: { cells: string[]; books: number; pages: number };
}
export interface SampleWindow {
  /** coverage: share of today's eligible books in the cells read (null when unknown). page_level: absent before v3#811. */
  headline: Headline & { coverage: number | null; page_level?: PageLevel };
  cells: (Domain & { cell: string; frame_books: number | null })[];
  languages: LanguageDomain[];
  hands: (Domain & { form: string })[];
  eras: (Domain & { era: string })[];
  hand_era: (Domain & { form: string; era: string })[];
  balance: BalanceDim[];
  /** By model, by processing date and other page factors (v3 #581); only on the all-time window. */
  factors?: Factors;
}

// ── v3 #581: page-level comparisons inside language × form cells (scripts/lib/quality-sample.mjs pageFactor) ──
export type Lane = 'ocr' | 'translation';
/** A level's share of judged pages with a serious error in one cell, with a 95% interval from resampling books. */
export interface FactorLevel { level: string; group: string; books: number; pages: number; k: number; est: number | null; se: number | null; ci: [number, number] | null; indicative: boolean }
/** a − b, in proportion points; beyond = the 95% interval leaves out 0; indicative = under the floor on either side. */
export interface Contrast { group: string; a: string; b: string; books_a: number; books_b: number; diff: number | null; se: number | null; ci: [number, number] | null; indicative: boolean; beyond: boolean }
export interface CellContrast extends Contrast { est_a: number | null; est_b: number | null }
export interface FactorCell { cell: string; frame_books: number; books: number; levels: FactorLevel[]; contrasts: CellContrast[] }
/** weight_at_floor: share of the pooled weight on cells at the floor on both sides (indicative under one half). */
export interface PooledContrast extends Contrast { cells: string[]; weight_at_floor?: number }
export interface Factor { cells: FactorCell[]; pooled: PooledContrast[] }
export type ByLane = Record<Lane, Factor>;
export interface ModelGapFlag extends CellContrast { lane: Lane; cell: string }
export interface Factors {
  coverage: { rows_without_provenance: number; known: Record<Lane, number>; unknown: Record<Lane, number>; excluded?: { wrong_page?: number } };
  /** engine id (src/data/public-models.ts) → its /about/models name and the raw model ids behind it, in judged pages. */
  engines: Record<string, { lane: Lane; name: string; models: Record<string, number> }>;
  by_model: ByLane;
  /** level = `${engine}|${period}`, group = engine; each period against the one before, within the model. */
  by_date: Record<'month' | 'quarter', ByLane>;
  /** `${by}:${engine}|${period}` → prompt versions and pipeline labels recorded on those pages, with page counts. */
  notes: Record<Lane, Record<string, { prompt_versions: Record<string, number>; pipelines: Record<string, number> }>>;
  other: Record<'correction' | 'provider' | 'script' | 'import_age', ByLane>;
  flags: ModelGapFlag[];
}
export type WindowKey = 'w8' | 'month' | 'all';
export interface FindingPage { page: number; kinds: ('transcription' | 'english' | 'break')[] }
export interface BookRow {
  book_id: string; title: string; language: string; cell: string; form: string; era: string;
  verdict: string; fix: boolean; serious: boolean; in_frame_now: boolean; checked_at: string; finding_pages: FindingPage[];
}

export interface SampleSeries {
  method_id: string;
  method_version: string;
  books: number;
  rows: number;
  first: string;
  last: string;
  windows: Record<WindowKey, SampleWindow | null>;
  previous_w8: Headline | null;
  /** The 8-week change test over the cells both windows read (null when there is nothing to compare). */
  change?: { metric: string; cells: number; n_cur: number; n_prev: number; cur: number; prev: number; diff: number; half: number; changed: boolean } | null;
  what_changed: string | null;
  months: (Headline & { month: string })[];
  rolling: (Headline & { window_start: string; window_end: string })[];
  cumulative: (Headline & { window_end: string })[];
  rounds: {
    round: string; box: string | null; first: string; last: string; books: number; fix: number; serious: number; controls: Controls;
    allocation: string | null; frame_def: string | null; excluded_recent: number | null; not_drawable: number | null; collapsed_cells: number | null;
  }[];
  book_rows: BookRow[];
  provenance: {
    era_from_draw: number; era_from_catalogue_now: number; population_from_draw: number; population_current: number;
    outside_frame_now: number; post_stratified: number;
  };
}

export interface QualitySampleReport {
  _id: string;
  generated_at: Date | string;
  generated_by: string;
  method_id: string;
  indicative_below: number;
  eras: string[];
  /** The paired-arm issue drafted for the flagged within-cell model gaps (#581), when there is one. */
  paired_arm_issue?: number | null;
  frame_def: string;
  population: { as_of: string; served_books: number; eligible_books: number; cells: Record<string, number> };
  method_changes: { method_version: string; first: string }[];
  /** v3#811: absent on a snapshot written before it. repeat_reads is keyed by method version. */
  text_coverage?: TextCoverage;
  repeat_reads?: Record<string, RepeatAgreement>;
  version_pairs?: (VersionPair & { uniform: VersionPair | null })[];
  /**
   * The print/manuscript label audit (scripts/audit/quality-sample-form-audit.mjs). weighted: rate and by_label are
   * weighted to today's frame by cell, with Wilson intervals at Kish's n; top_cells: where the misclassified weight sits.
   */
  form_audit: {
    generated_at: string | Date; method?: string | null; n: number; misclassified: number; unclear?: number; rate: number; weighted?: boolean;
    by_label: Record<string, { n: number; misclassified: number; rate?: number | null; ci?: [number, number] | null; frame_covered?: number | null }> | null;
    top_cells?: { cell: string; audited: number; misclassified: number; frame_books: number; est_books: number }[];
    approximate: boolean;
  } | null;
  series: SampleSeries[];
}

/** Throws on a database error; null only when the snapshot was never written. */
export async function getQualitySampleReport(): Promise<QualitySampleReport | null> {
  const db = await getReadDb();
  return db
    .collection<QualitySampleReport>('ops_reports')
    .findOne({ _id: QUALITY_SAMPLE_REPORT_ID }, { maxTimeMS: 10000 });
}
