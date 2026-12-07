// PRIOR ART: scripts/analytics/feedback-reconcile-issues.mjs — extractFeedbackIds() and the
// two-repo `gh issue list` lived inline there. They move here unchanged so the untriaged check
// (scripts/audit/feedback-untriaged.mjs) and the morning digest read the SAME links the reconciler
// acts on; a second copy of the regex is how the check and the reconciler would drift apart.
//
// An issue links feedback rows with one line anywhere in its body:
//   Feedback-ID: <mongo _id>[, <id> ...]        or   <!-- feedback-id: <id> -->

import { ObjectId } from 'mongodb';
import { execFileSync } from 'node:child_process';

// Work moved from sourcelibrary-v2 to the private v3 on 2026-11-12, and the issues opened
// before then (most Feedback-ID links) stayed on v2. Scanning v3 alone read "0 closed issues"
// while v2 held dozens, so both are scanned.
export const DEFAULT_REPOS = ['Embassy-of-the-Free-Mind/sourcelibrary-v3', 'Embassy-of-the-Free-Mind/sourcelibrary-v2'];

const ID_LINE_RE = /(?:feedback[-\s]?id)\s*[:=]\s*([0-9a-f, \n]+?)(?:-->|$)/gim;

/** The feedback ids an issue body links. */
export function extractFeedbackIds(body) {
  const ids = new Set();
  for (const m of String(body || '').matchAll(ID_LINE_RE)) {
    for (const tok of m[1].split(/[,\s]+/)) {
      const t = tok.trim();
      if (ObjectId.isValid(t) && /^[0-9a-f]{24}$/.test(t)) ids.add(t);
    }
  }
  return [...ids];
}

/** "v2#3895" for the old repo, "#406" for v3 (the bare-#N convention in CLAUDE.md). */
const refOf = (repo, n) => `${repo.endsWith('-v2') ? 'v2' : ''}#${n}`;

/**
 * Issues that can carry a Feedback-ID line, from each repo: every `user-feedback` issue, plus
 * any issue whose body says "Feedback-ID" without that label (16 on 2026-11-28). A repo that
 * cannot be read goes in `errors` and the others are still returned, so a token that sees only
 * one repo degrades to that repo instead of to nothing.
 *
 * @param {{ repos?: string[], state?: 'open'|'closed'|'all' }} [opts]
 * @returns {{ issues: Array<{number:number,title:string,body:string,state:string,url:string,closedAt:string|null,repo:string,ref:string}>, errors: Array<{repo:string,error:string}> }}
 */
export function listFeedbackIssues({ repos = DEFAULT_REPOS, state = 'closed' } = {}) {
  const issues = [];
  const errors = [];
  const fields = 'number,title,body,state,url,closedAt';
  for (const repo of repos) {
    try {
      const seen = new Set();
      const queries = [
        ['--label', 'user-feedback'],
        ['--search', '"Feedback-ID" in:body -label:user-feedback'],
      ];
      for (const q of queries) {
        const raw = execFileSync('gh', ['issue', 'list', '--repo', repo, '--state', state, '--limit', '1000', ...q, '--json', fields],
          { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
        for (const i of JSON.parse(raw)) {
          if (seen.has(i.number)) continue;
          seen.add(i.number);
          issues.push({ ...i, repo, ref: refOf(repo, i.number) });
        }
      }
    } catch (e) {
      errors.push({ repo, error: String(e.stderr || e.message || e).trim().split('\n')[0].slice(0, 200) });
    }
  }
  return { issues, errors };
}

/** Feedback id → the issues that link it. */
export function linksByFeedbackId(issues) {
  const map = new Map();
  for (const iss of issues) {
    for (const fid of extractFeedbackIds(iss.body)) {
      if (!map.has(fid)) map.set(fid, []);
      map.get(fid).push(iss);
    }
  }
  return map;
}
