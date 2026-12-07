import { describe, it, expect } from 'vitest';
import { preprocessTerms } from '@/lib/notes-off';
import { splitAnnotations } from '../../scripts/lib/annotation-layer.mjs';

/**
 * The glossary-line test (a line of nothing but <term>+<note> pairs) is written as ONE pair, not a
 * repeated group (#5942). The repeated form backtracked exponentially on a long line of inline pairs
 * that does not end in </note>: a 13,787-character page with 198 pairs hung the notes-layer backfill
 * for 9 days. These tests pin (1) that the one-pair form accepts exactly the lines the repeated form
 * did, and (2) that the bad shape now returns at once.
 */

// The forms as they stood before the fix, kept here only to compare against.
const OLD_LAYER = /^[\s*>#-]*(?:\d+[.)][\s*]*)?(?:<term>[^\n]*?<\/term>\s*<note>[^\n]*?<\/note>[\s.,;:]*)+[\s*]*$/i;
const OLD_NOTES_OFF = /^[\s*\->#\d.]*(?:<term>[^\n]*?<\/term>\s*<note>[^\n]*?<\/note>[\s.,;:]*)+[\s*]*$/i;
const NEW_LAYER = /^[\s*>#-]*(?:\d+[.)][\s*]*)?<term>[^\n]*?<\/term>\s*<note>[^\n]*<\/note>[\s.,;:]*[\s*]*$/i;
const NEW_NOTES_OFF = /^[\s*\->#\d.]*<term>[^\n]*?<\/term>\s*<note>[^\n]*<\/note>[\s.,;:]*[\s*]*$/i;

// Small seeded PRNG so a failure reproduces.
function rng(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
}

const TOKENS = ['<term>', '</term>', '<note>', '</note>', '<TERM>', '</Note>', ' ', '  ', '.', ',', ';', ':', '*', '-', '>', '#', '1', '2.', '3)', 'a', 'word', '<gloss>', '</gloss>', '\t'];

function randomLine(r: () => number, maxTokens: number) {
  const n = 1 + Math.floor(r() * maxTokens);
  let s = '';
  for (let i = 0; i < n; i++) s += TOKENS[Math.floor(r() * TOKENS.length)];
  return s;
}

// Lines shaped like real glossary lines and real prose, so the comparison is not all misses.
function shapedLine(r: () => number) {
  const pairs = 1 + Math.floor(r() * 4);
  const lead = ['', '- ', '* ', '1. ', '12) ', '> ', '164 ', '## '][Math.floor(r() * 8)];
  let s = lead;
  for (let i = 0; i < pairs; i++) {
    s += `<term>t${i}</term>${r() < 0.8 ? ' ' : ''}<note>n${i}</note>`;
    s += ['', ' ', ', ', '; ', '. ', ' and ', ' word '][Math.floor(r() * 7)];
  }
  s += ['', ' ', '*', ' .', 'tail', ' </note>'][Math.floor(r() * 6)];
  return s;
}

describe('glossary-line pattern: one pair accepts what the repeated form accepted', () => {
  it('agrees with the old form on 40,000 random and shaped lines', () => {
    const r = rng(5942);
    let positives = 0;
    for (let i = 0; i < 40000; i++) {
      const line = i % 2 ? randomLine(r, 14) : shapedLine(r);
      const oldL = OLD_LAYER.test(line);
      expect(NEW_LAYER.test(line), `layer: ${JSON.stringify(line)}`).toBe(oldL);
      expect(NEW_NOTES_OFF.test(line), `notes-off: ${JSON.stringify(line)}`).toBe(OLD_NOTES_OFF.test(line));
      if (oldL) positives++;
    }
    // The comparison means something only if both outcomes occur often.
    expect(positives).toBeGreaterThan(5000);
    expect(positives).toBeLessThan(35000);
  });
});

describe('glossary-line pattern: a long line of inline pairs returns at once', () => {
  // The hanging shape: many inline pairs on one line, ending in prose.
  const line = Array.from({ length: 200 }, (_, i) => `word <term>t${i}</term> <note>n${i}</note>,`).join(' ') + ' and the sentence ends.';

  it('splitAnnotations (the backfill parser)', () => {
    const t0 = Date.now();
    const out = splitAnnotations(line);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(out.text).toContain('the sentence ends');
  });

  it('preprocessTerms (the reader\'s notes-off)', () => {
    const t0 = Date.now();
    const out = preprocessTerms(line);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(out).toContain('the sentence ends');
  });
});
