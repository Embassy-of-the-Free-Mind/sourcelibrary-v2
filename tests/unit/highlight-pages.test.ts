/**
 * The highlight-page list (#1158): src/generated/highlight-pages.json, built by
 * scripts/seo/build-highlight-page-list.mjs from `book_highlights`.
 *
 * Two things can rot without a sound. The builder's evidence rule (a plain-JS copy,
 * scripts/seo/highlight-evidence.mjs) can drift from usableEvidence() in
 * src/lib/book-highlights.ts, and the committed list can grow old: nothing rebuilds
 * it, so a page that gains evidence never opens to crawlers and one that loses it
 * stays open. The second check fails the suite once the list is more than 45 days
 * old, and says how to rebuild it.
 */
import { describe, it, expect } from 'vitest';
import { usable, HIGHLIGHT_TYPES } from '../../scripts/seo/highlight-evidence.mjs';
import { usableEvidence, EVIDENCE_ORDER, MODEL_PICK_TYPE } from '@/lib/book-highlights';
import list from '@/generated/highlight-pages.json';
import { highlightPageEntries, HIGHLIGHT_LIST_DATE } from '@/lib/highlight-pages';

const MAX_AGE_DAYS = 45;

describe('the builder\'s usable() is usableEvidence()', () => {
  it('knows the same evidence types', () => {
    expect([...HIGHLIGHT_TYPES].sort()).toEqual([...EVIDENCE_ORDER].sort());
  });

  const cases: Array<[string, unknown]> = [
    ['null', null],
    ['undefined', undefined],
    ['no type', { source: 'x', date: '2026-12-01' }],
    ['unknown type', { type: 'reddit', source: 'x', date: '2026-12-01' }],
    ['model pick', { type: MODEL_PICK_TYPE, source: 'x', date: '2026-12-01', model: 'm', rank: 1, block: 0, hash: 'h', candidates: 3, shown: 1 }],
    ...EVIDENCE_ORDER.filter((t) => t !== 'wikiquote').map((t): [string, unknown] => [t, { type: t, source: 'x', date: '2026-12-01', visitors: 3 }]),
    ['wikiquote, not seen', { type: 'wikiquote', source: 'wq', date: '2026-12-01', confirmed: null }],
    ['wikiquote, no confirmed field', { type: 'wikiquote', source: 'wq', date: '2026-12-01' }],
    ['wikiquote, seen by eye', { type: 'wikiquote', source: 'wq', date: '2026-12-01', confirmed: { by: 'derek', at: '2026-12-01', method: 'by eye' } }],
    ['wikiquote, by eye with no name', { type: 'wikiquote', source: 'wq', date: '2026-12-01', confirmed: { by: '', at: '2026-12-01', method: 'by eye' } }],
    ['wikiquote, matched by a model', { type: 'wikiquote', source: 'wq', date: '2026-12-01', confirmed: { by: 'gemini', at: '2026-12-01', method: 'model' } }],
  ];

  for (const [name, e] of cases) {
    it(`agrees on ${name}`, () => {
      expect(usable(e)).toBe(usableEvidence(e as Parameters<typeof usableEvidence>[0]));
    });
  }

  it('the cases cover both answers', () => {
    const answers = new Set(cases.map(([, e]) => usable(e)));
    expect(answers).toEqual(new Set([true, false]));
  });
});

describe('the committed list', () => {
  it(`was built in the last ${MAX_AGE_DAYS} days`, () => {
    const built = Date.parse(`${list.generated_at}T00:00:00Z`);
    expect(Number.isNaN(built), `generated_at "${list.generated_at}" is not a date`).toBe(false);
    const ageDays = Math.floor((Date.now() - built) / 86_400_000);
    expect(
      ageDays,
      `src/generated/highlight-pages.json was built ${ageDays} days ago (${list.generated_at}); the limit is ${MAX_AGE_DAYS}. `
      + 'Rebuild the evidence, then the list, and commit the file:\n'
      + '  node --env-file=.env.production.local scripts/maintenance/build-book-highlights.mjs --apply\n'
      + '  node --env-file=.env.production.local scripts/seo/build-highlight-page-list.mjs',
    ).toBeLessThanOrEqual(MAX_AGE_DAYS);
  });

  it('is what the module serves, and its counts match its entries', () => {
    expect(HIGHLIGHT_LIST_DATE).toBe(list.generated_at);
    expect(list.count).toBe(list.pages.length);
    expect(highlightPageEntries()).toEqual(list.pages);
    expect(new Set(list.pages.map(([id]) => id)).size).toBe(list.pages.length);
  });
});
