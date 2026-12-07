/**
 * Opus QA by stream (v3#604): the read and the types of ops_reports/qa-streams, for the panel on
 * /admin/quality/sample.
 *
 * PRIOR ART: src/lib/quality-sample-report.ts — the same split (every figure in one ops_reports document, the page
 * renders it and computes nothing). It is not extended here because its document is the sample's; this one is a
 * second document with its own writer (scripts/lib/qa-streams.mjs qaStreamsWeek, run daily by
 * scripts/audit/quality-sample-snapshot.mjs --apply on l7a). Never a request-path aggregate (request-path-queries.md).
 * Absent document → null, shown as "no report yet".
 */
import { getReadDb } from '@/lib/mongodb';

export const QA_STREAMS_REPORT_ID = 'qa-streams';

export interface QaStream {
  id: string; name: string; shape: 'pair' | 'single page'; draw: string; issue: number | null; cron: string[];
  feeds: string[]; reads_nothing: string | null;
  /** The retired doctrine pattern the stream's shape falls under (scripts/lib/lanes.mjs RETIRED_PATTERNS), if any. */
  retired_pattern: { id: string; why: string } | null;
  /** calls = recorded + estimated; estimated = pairs judged on rows written before reader.calls existed. */
  calls: number; calls_recorded: number; calls_estimated: number; control_calls?: number;
  books: number; pages: number; verdicts?: Record<'show' | 'caveat' | 'fix', number>;
  flagged_pages: number; flagged_ocr: number; flagged_english: number;
  /** Flagged pages written again after the check, by any lane: an upper bound on repairs. */
  changed_after: number;
  /** The lane judge only: calls by what they are (router evidence, check-flagged, controls, drafts). */
  by_kind?: Partial<Record<'evidence' | 'flagged' | 'control' | 'draft', number>>;
}
export interface QaStreamsReport {
  _id: string; generated_at: string | Date; days: number; since: string | Date; until: string | Date;
  streams: QaStream[];
  unregistered: { key: string; store: string; rows: number; pages: number }[];
  notes: Record<string, string>;
}

export async function getQaStreamsReport(): Promise<QaStreamsReport | null> {
  const db = await getReadDb();
  return db.collection<QaStreamsReport>('ops_reports').findOne({ _id: QA_STREAMS_REPORT_ID }, { maxTimeMS: 10000 });
}
