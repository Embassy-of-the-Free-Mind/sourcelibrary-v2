/**
 * english-elsewhere (#1764): which ledger rows mean "a complete English translation exists elsewhere" for the
 * priority queue's Latin-first lead. Both directions: what removes a lead, and every look-alike that must not.
 */
import { describe, it, expect } from 'vitest';
import { completeEnglishElsewhere, priorDefeatsClaim } from '../../scripts/lib/english-elsewhere.mjs';

const book = { title: 'De rerum natura libri sex', author: 'Anon.', language: 'Latin' };
const prior = (extra: Record<string, unknown> = {}) => ({ translator: 'A. Translator', pub_year: '1990', english_title: 'On the Nature of Things', completeness: 'complete', source_url: 'https://example.org/x', ...extra });
const found = (extra: Record<string, unknown> = {}, p = prior()) =>
  ({ attempt_id: 'a1', book_id: 'b', method: 'claude_subagent_verify', result: 'found', evidence_strength: 'strong', date: '2026-10-01T00:00:00Z', priors: [p], ...extra });

describe('completeEnglishElsewhere', () => {
  it('a found, non-weak, complete prior of the same text: English elsewhere', () => {
    expect(completeEnglishElsewhere([found()], book)).toMatchObject({ translator: 'A. Translator', pub_year: '1990', method: 'claude_subagent_verify' });
  });
  it('a pre-1900 complete prior counts too', () => {
    expect(completeEnglishElsewhere([found({}, prior({ pub_year: '1682' }))], book)).toMatchObject({ pub_year: '1682' });
  });
  it('found with only a partial prior is not (the "Genuine first" trap)', () => {
    expect(completeEnglishElsewhere([found({ notes: 'Genuine first' }, prior({ completeness: 'partial' }))], book)).toBeNull();
    expect(completeEnglishElsewhere([found({}, prior({ completeness: 'excerpt' }))], book)).toBeNull();
  });
  it('unknown or missing completeness is not', () => {
    expect(completeEnglishElsewhere([found({}, prior({ completeness: 'unknown' }))], book)).toBeNull();
    expect(completeEnglishElsewhere([found({}, prior({ completeness: undefined }))], book)).toBeNull();
  });
  it('a weak row (the legacy Gemini-knowledge backfill) is not', () => {
    expect(completeEnglishElsewhere([found({ method: 'gemini_verifier', evidence_strength: 'weak', notes: '[legacy_tc] classification=previously_translated' })], book)).toBeNull();
  });
  it('a prior of another witness or a related work is not', () => {
    expect(completeEnglishElsewhere([found({}, prior({ relationship: 'different_source_language' }))], book)).toBeNull();
    expect(completeEnglishElsewhere([found({}, prior({ relationship: 'related_distinct_work' }))], book)).toBeNull();
    expect(completeEnglishElsewhere([found({}, prior({ relationship: 'same_work_diff_edition' }))], book)).not.toBeNull();
  });
  it('a prior the evidence guard rejects (one volume of a set against the whole) is not', () => {
    expect(completeEnglishElsewhere([found({}, prior({ english_title: 'The Works' }))], { ...book, title: 'Opera omnia, tomus III' })).toBeNull();
  });
  it('a later agent search that came back empty contests it; an earlier one does not', () => {
    const later = { method: 'claude_subagent_verify', result: 'not_found', evidence_strength: 'moderate', date: '2026-11-15T00:00:00Z' };
    expect(completeEnglishElsewhere([found(), later], book)).toBeNull();
    expect(completeEnglishElsewhere([found(), { ...later, date: '2026-09-01T00:00:00Z' }], book)).not.toBeNull();
    // A later empty catalogue search (not agent or human) does not contest it.
    expect(completeEnglishElsewhere([found(), { ...later, method: 'gemini_verifier', result: 'none' }], book)).not.toBeNull();
  });
  it('no rows, or rows with no prior: null', () => {
    expect(completeEnglishElsewhere([], book)).toBeNull();
    expect(completeEnglishElsewhere([{ method: 'gemini_verifier', result: 'none', evidence_strength: 'moderate', date: '2026-10-01' }], book)).toBeNull();
  });
});

describe('priorDefeatsClaim (#3753)', () => {
  it('complete and same text (or no relationship recorded)', () => {
    expect(priorDefeatsClaim({ completeness: 'complete' })).toBe(true);
    expect(priorDefeatsClaim({ completeness: 'Complete', relationship: 'same_text' })).toBe(true);
    expect(priorDefeatsClaim({ completeness: 'partial', relationship: 'same_text' })).toBe(false);
    expect(priorDefeatsClaim({ completeness: 'complete', relationship: 'adaptation' })).toBe(false);
  });
});
