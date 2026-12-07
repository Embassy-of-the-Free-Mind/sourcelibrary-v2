// PRIOR ART: src/lib/ntfy.ts (the Vercel sender for the alarm topic, #444) and
// src/app/api/cron/scheduler-liveness/route.ts (its other caller). Before this file
// nothing told anyone a reader had written: rows sat in /admin/feedback until someone
// opened it ("Do we monitor this page?", Derek, 2026-11-19).
//
// One push per new feedback row, sent after the response so a slow ntfy never delays
// the reader. A report that sign-in failed rings loudest (high priority, #1722). A
// human's own words ring the phone (default priority); the machine-shaped
// rows (translation and guide requests, page-report flags, MCP agent reports) arrive
// silently (low priority) so ~7 a day do not become noise. Test probes send nothing.
// The submitter's email is never put in the push: only whether one was left.

import { ntfyFetch } from '@/lib/ntfy';
import { isSignInProblem } from '@/lib/signin-problem';
import { isTestProbe } from '../../scripts/lib/feedback-test-probe.mjs';

const ADMIN_URL = 'https://sourcelibrary.org/admin/feedback';
const SITE = 'https://sourcelibrary.org';
const PREVIEW_CHARS = 300;

export interface FeedbackAlertInput {
  message: string;
  page: string | null;
  name: string | null;
  email: string | null;
  channel: string; // 'web' | 'mcp'
  page_report?: unknown;
  tenant_slug?: string | null;
  site?: string;
}

export type FeedbackKind = 'reader' | 'signin-problem' | 'translation-request' | 'guide-request' | 'page-report' | 'agent';

export function feedbackKind(doc: FeedbackAlertInput): FeedbackKind {
  if (doc.channel === 'mcp') return 'agent';
  if (doc.page_report) return 'page-report';
  // After the two above on purpose: an MCP agent or a page report that carries the prefix
  // must not be able to ring the high-priority push.
  if (isSignInProblem(doc.message)) return 'signin-problem';
  if (/^Translation requested for /.test(doc.message)) return 'translation-request';
  if (/^(Reading guide requested for |I'd like a summary generated for)/.test(doc.message)) return 'guide-request';
  return 'reader';
}

/** The push for one row, or null when it should not be sent. Pure, for tests. */
export function buildFeedbackAlert(doc: FeedbackAlertInput): { headers: Record<string, string>; body: string } | null {
  if (isTestProbe(doc)) return null;
  const kind = feedbackKind(doc);
  const who = doc.name || (doc.email ? 'a reader (left an email)' : 'an anonymous reader');
  const where = doc.page ? (doc.page.startsWith('/') ? `${SITE}${doc.page}` : doc.page) : 'no page';
  const text = doc.message.length > PREVIEW_CHARS ? `${doc.message.slice(0, PREVIEW_CHARS)}…` : doc.message;
  const label: Record<FeedbackKind, string> = {
    reader: 'Feedback',
    'signin-problem': 'Sign-in problem reported',
    'translation-request': 'Translation request',
    'guide-request': 'Guide request',
    'page-report': 'Page report',
    agent: 'Agent feedback (MCP)',
  };
  const scope = doc.site || doc.tenant_slug;
  return {
    headers: {
      // ntfy headers must be latin-1; the title carries no reader text for that reason.
      Title: `${label[kind]}${scope ? ` (${scope})` : ''}`,
      // A reader who cannot sign in is locked out now and may not come back: that one rings
      // loudest. A person's own words ring normally; machine-shaped rows arrive silently.
      Priority: kind === 'signin-problem' ? 'high' : kind === 'reader' ? 'default' : 'low',
      Tags: kind === 'signin-problem' ? 'warning' : 'speech_balloon',
      Click: ADMIN_URL,
    },
    body: `${who} on ${where}:\n${text}\n\nInbox: ${ADMIN_URL}`,
  };
}

/** Fire-and-forget: never throws, never delays the caller beyond the fetch. */
export async function sendFeedbackAlert(doc: FeedbackAlertInput): Promise<void> {
  const alert = buildFeedbackAlert(doc);
  if (!alert) return;
  try {
    const res = await ntfyFetch({ ...alert, signal: AbortSignal.timeout(5000) });
    if (!res.ok) console.error('[feedback-alert] ntfy', res.status);
  } catch (e) {
    console.error('[feedback-alert] ntfy failed:', e);
  }
}
