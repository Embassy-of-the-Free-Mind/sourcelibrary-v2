import { describe, it, expect } from 'vitest';
import { buildFeedbackAlert, feedbackKind } from '@/lib/feedback-alert';
import { isSignInProblem, signInProblemMessage } from '@/lib/signin-problem';

const base = { message: 'Do we monitor this page?', page: '/for-researchers', name: 'A Reader', email: 'a@example.org', channel: 'web' as const };

describe('feedback alert', () => {
  it('rings for a human message, links the page and inbox, omits the email', () => {
    const a = buildFeedbackAlert(base)!;
    expect(a.headers.Priority).toBe('default');
    expect(a.headers.Title).toBe('Feedback');
    expect(a.body).toContain('https://sourcelibrary.org/for-researchers');
    expect(a.body).toContain('https://sourcelibrary.org/admin/feedback');
    expect(a.body).not.toContain('a@example.org');
  });
  it('sends machine-shaped rows silently', () => {
    expect(feedbackKind({ ...base, message: 'Translation requested for "X" (Latin), page 3' })).toBe('translation-request');
    expect(buildFeedbackAlert({ ...base, channel: 'mcp' })!.headers.Priority).toBe('low');
    expect(buildFeedbackAlert({ ...base, page_report: { class: 'missing_text' } })!.headers.Priority).toBe('low');
  });
  it('sends nothing for a test probe', () => {
    expect(buildFeedbackAlert({ ...base, message: 'probe-ab12cd' })).toBeNull();
  });
  it('rings loudest for a report that sign-in failed, with or without words (#1722)', () => {
    const bare = signInProblemMessage('Configuration', '   ');
    expect(bare).toBe('Sign-in problem (Configuration): no details left');
    expect(isSignInProblem(bare)).toBe(true);
    const a = buildFeedbackAlert({ ...base, page: '/auth/error', message: signInProblemMessage('link-not-arrived', ' no email came ') })!;
    expect(a.headers.Priority).toBe('high');
    expect(a.headers.Title).toBe('Sign-in problem reported');
    expect(a.body).toContain('Sign-in problem (link-not-arrived): no email came');
  });
  it('cuts the sign-in context to plain characters, since /auth/error takes it from the URL', () => {
    expect(signInProblemMessage('Conf<script>"', 'x')).toBe('Sign-in problem (Confscript): x');
    expect(signInProblemMessage('', 'x')).toBe('Sign-in problem (unknown): x');
  });
  it('an agent or a page report carrying the sign-in prefix cannot ring the high push', () => {
    const forged = signInProblemMessage('Configuration', 'x');
    expect(buildFeedbackAlert({ ...base, channel: 'mcp', message: forged })!.headers.Priority).toBe('low');
    expect(buildFeedbackAlert({ ...base, page_report: { class: 'missing_text' }, message: forged })!.headers.Priority).toBe('low');
  });
  it('a repeated ?error= arrives as an array and still makes a message', () => {
    expect(signInProblemMessage(['a', 'b'], 'x')).toBe('Sign-in problem (ab): x');
    expect(signInProblemMessage(undefined, 'x')).toBe('Sign-in problem (unknown): x');
  });
  it('a reader who only mentions a sign-in problem is ordinary feedback', () => {
    expect(feedbackKind({ ...base, message: 'I had a Sign-in problem (Configuration) yesterday' })).toBe('reader');
  });
  it('keeps a full sister-site URL as given and truncates long text', () => {
    const a = buildFeedbackAlert({ ...base, page: 'https://kloss.sourcelibrary.org/book/x', message: 'y'.repeat(500), site: 'kloss' })!;
    expect(a.body).toContain('https://kloss.sourcelibrary.org/book/x');
    expect(a.body).toContain('…');
    expect(a.headers.Title).toBe('Feedback (kloss)');
  });
});
