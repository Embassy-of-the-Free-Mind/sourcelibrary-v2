/**
 * The filters of scripts/audit/in-book-search-outcomes.mjs. Each one is here because a hand
 * reading of the search log was wrong without it (#990, #1034, #1117).
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error — plain .mjs script, no types
import { settle, isProbe, foldAccents, printsWholeWord, accentLoosePattern, wilson } from '../../scripts/audit/in-book-search-outcomes.mjs';

describe('in-book search outcomes: the filters', () => {
  it('counts one search per pause: the last row before 3 s of quiet, per browser', () => {
    const rows = [
      { browser: 'a', t: 0, q: 'atl' }, { browser: 'a', t: 400, q: 'atlan' }, { browser: 'a', t: 900, q: 'atlantis' },
      { browser: 'a', t: 9000, q: 'solomon' },
      { browser: 'b', t: 500, q: 'gold' },
    ];
    expect(settle(rows).map((r: { q: string }) => r.q)).toEqual(['atlantis', 'solomon', 'gold']);
  });

  it('knows a scanner test string from a search', () => {
    // Fails if the strings logged on 26 November 2026 are counted as people again.
    expect(isProbe('|| echo clx3ba5ba8e83$((41*41)) > /tmp/clx3ba5ba8e83')).toBe(true);
    expect(isProbe('|echo${IFS}clxe5a10eed06$((41*41))')).toBe(true);
    expect(isProbe('"; echo clxbccbd4d48b$((41*41)) #')).toBe(true);
    expect(isProbe('echo and narcissus')).toBe(false);
    expect(isProbe('natural selection')).toBe(false);
  });

  it('finds a word only as a whole word', () => {
    expect(printsWholeWord('the island of Atlantis, as we call it', 'atlantis')).toBe(true);
    expect(printsWholeWord('a transatlantic voyage', 'atlantic')).toBe(false);
    expect(printsWholeWord('of natural selection in man', 'natural selection')).toBe(true);
  });

  it('sees that a book prints a word only with accents', () => {
    // "Pranayama" in Raja Yoga: the book prints Prânâyâma on 30 pages and the search found nothing.
    const page = 'the exercise called Prânâyâma, or controlling the vital forces';
    expect(printsWholeWord(page, 'Pranayama')).toBe(false);
    expect(printsWholeWord(foldAccents(page), foldAccents('Pranayama'))).toBe(true);
    // The pattern sent to Mongo matches both the precomposed and the combining spelling.
    const rx = new RegExp(accentLoosePattern('Pranayama'), 'i');
    expect(rx.test(page)).toBe(true);
    expect(rx.test(page.normalize('NFD'))).toBe(true);
    expect(rx.test('the practice of asana')).toBe(false);
    // And it holds no "\u" escape, which Mongo's regex engine rejects.
    expect(accentLoosePattern('Pranayama')).not.toContain('\\u');
  });

  it('gives a wide interval for a small sample', () => {
    const [lo, hi] = wilson(10, 63);
    expect(lo).toBeGreaterThan(8);
    expect(lo).toBeLessThan(10);
    expect(hi).toBeGreaterThan(26);
    expect(hi).toBeLessThan(28);
  });
});
