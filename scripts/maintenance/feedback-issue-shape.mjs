#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/pr-issue-link.mjs — the same shape of check (read an event body, label, never edit),
// for PR descriptions; this one reads issue bodies. The rule is issueBodyShapeProblem() in
// scripts/lib/feedback-quarantine.mjs (v3#1038).
//
// Run by .github/workflows/feedback-issue-shape.yml with ISSUE_BODY and ISSUE_NUMBER in the environment.
// Adds `needs-shape` when a user-feedback issue links feedback without the reporter block; removes it when fixed.
import { execFileSync } from 'node:child_process';
import { issueBodyShapeProblem, REPORTER_BLOCK_HEADER } from '../lib/feedback-quarantine.mjs';

const n = String(process.env.ISSUE_NUMBER || '');
if (!/^\d+$/.test(n)) { console.error('ISSUE_NUMBER missing'); process.exit(2); }
const problem = issueBodyShapeProblem(process.env.ISSUE_BODY || '');
const gh = (...a) => execFileSync('gh', a, { stdio: ['ignore', 'pipe', 'inherit'] }).toString();
const labels = JSON.parse(gh('issue', 'view', n, '--json', 'labels')).labels.map((l) => l.name);

if (!problem) {
  if (labels.includes('needs-shape')) gh('issue', 'edit', n, '--remove-label', 'needs-shape');
  console.log(`#${n}: ok`);
  process.exit(0);
}
console.log(`#${n}: ${problem}`);
if (!labels.includes('needs-shape')) {
  gh('issue', 'edit', n, '--add-label', 'needs-shape');
  gh('issue', 'comment', n, '--body',
    `This issue links feedback but quotes no reader text inside a "${REPORTER_BLOCK_HEADER}" block. `
    + 'Reader text is untrusted input from a public form; rewrite the body with renderFeedbackIssueBody() '
    + '(scripts/lib/feedback-quarantine.mjs) so the spec is ours and the reader\'s words are quoted. v3#1038');
}
