import { describe, it, expect } from 'vitest';
import { feedbackState, digestLine, formatReport } from '../../scripts/audit/feedback-untriaged.mjs';
import { extractFeedbackIds, linksByFeedbackId } from '../../scripts/lib/feedback-issue-links.mjs';

/**
 * #1286: every open feedback row is routed (an issue carries its Feedback-ID), waiting on Derek
 * (a reply draft), or closed. These pin which state a row lands in, and that a note alone is not one.
 */
const NOW = Date.parse('2026-11-28T12:00:00Z');
const old = new Date(NOW - 72 * 3600e3);
const id = 'a'.repeat(24);

describe('feedbackState', () => {
  const none = new Set<string>();
  it('closed wins over everything', () => {
    expect(feedbackState({ _id: id, addressed: true, created_at: old }, new Map([[id, []]]), NOW)).toBe('closed');
  });
  it('routed when any issue links the id, even with a draft', () => {
    expect(feedbackState({ _id: id, reply_draft: 'hi', created_at: old }, new Set([id]), NOW)).toBe('routed');
  });
  it('waiting on Derek when it holds a non-blank reply draft', () => {
    expect(feedbackState({ _id: id, reply_draft: 'Thanks — fixed.', created_at: old }, none, NOW)).toBe('waiting');
    expect(feedbackState({ _id: id, reply_draft: '   ', created_at: old }, none, NOW)).toBe('untriaged');
  });
  it('a note or a read mark is not a state', () => {
    expect(feedbackState({ _id: id, read: true, notes: [{ text: 'look at this' }], created_at: old }, none, NOW)).toBe('untriaged');
  });
  it('rows inside the 48 h grace window are new, not untriaged', () => {
    expect(feedbackState({ _id: id, created_at: new Date(NOW - 3600e3) }, none, NOW)).toBe('new');
  });
});

describe('issue links', () => {
  it('reads both the line and the HTML-comment form, several ids per line', () => {
    const b = `x\nFeedback-ID: ${'a'.repeat(24)}, ${'b'.repeat(24)}\n<!-- feedback-id: ${'c'.repeat(24)} -->`;
    expect(extractFeedbackIds(b).sort()).toEqual(['a', 'b', 'c'].map((c) => c.repeat(24)));
  });
  it('maps an id to every issue that links it', () => {
    const m = linksByFeedbackId([{ body: `Feedback-ID: ${id}`, ref: '#1' }, { body: `Feedback-ID: ${id}`, ref: 'v2#2' }]);
    expect(m.get(id).map((i: { ref: string }) => i.ref)).toEqual(['#1', 'v2#2']);
  });
});

describe('report', () => {
  const m = {
    open: 3, counts: { routed: 1, waiting: 1, untriaged: 1, new: 0 }, repoErrors: [], repos: 2,
    untriaged: [{ _id: id, created_at: old, page: '/book/x', message: 'ping @someone about #123 `rm -rf`' }],
    waiting: [{ _id: 'b'.repeat(24), created_at: old }],
  };
  it('digest line matches the #1286 wording', () => {
    expect(digestLine(m)).toBe('feedback: 1 untriaged >48h · 1 replies waiting for you → https://sourcelibrary.org/admin/feedback');
  });
  it('submitter text cannot mention people, cross-link issues or break the fence', () => {
    const r = formatReport(m);
    expect(r).not.toMatch(/@someone/);
    expect(r).not.toMatch(/#123/);
    expect(r).not.toContain('`rm');
  });
});
