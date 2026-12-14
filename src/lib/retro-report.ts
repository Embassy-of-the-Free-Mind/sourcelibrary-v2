/**
 * Retrospective (/admin/retro): a private look back over a stretch of Derek's work, as one
 * self-contained HTML page (charts, week cards, quotes from his own prompts).
 *
 * PRIOR ART: src/lib/work-record.ts — the same ops_reports pattern, but it renders a typed record
 * with the site's components; this report is a finished page with its own layout and scripts, so
 * it is stored whole and shown in a sandboxed iframe instead.
 *
 * Renderer only. This repo is public and the page covers family, finance and other private work,
 * so its HTML is NOT in the repo: it lives in one ops_reports document, built and pushed from
 * outside (the builder is described in the ops repo handoff). An update needs no deploy.
 */
import { getDb } from '@/lib/mongodb';

export const RETRO_TYPE = 'retro';

export interface RetroDoc {
  _id: string;
  type: typeof RETRO_TYPE;
  title: string;
  /** Complete HTML document, scripts and data inline. */
  html: string;
  period: { from: string; to: string };
  updated: string;
}

export async function getRetro(slug: string): Promise<RetroDoc | null> {
  const db = await getDb();
  return db
    .collection<RetroDoc>('ops_reports')
    .findOne({ _id: `${RETRO_TYPE}:${slug}`, type: RETRO_TYPE });
}
