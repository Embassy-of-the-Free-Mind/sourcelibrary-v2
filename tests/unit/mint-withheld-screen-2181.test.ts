import { describe, expect, it } from 'vitest';
import { screenWithheldPages, withheldForCause } from '../../scripts/lib/withheld-screen.mjs';

/**
 * The mint's third screen (v3#2181, plan item 11): a DOI deposit is permanent, and the
 * edition and EPUB builders read `translation` only, so a page withheld for cause would
 * go out silently missing. Every reason counts except a leftover `stale_after_reocr`
 * marker on a page translated again since.
 */
const at = (d: string) => new Date(`${d}T00:00:00Z`);
const withheld = (reason: string, when = '2026-10-01') => ({ reason, withheld_at: at(when), chars: 900 });

describe('withheldForCause', () => {
  it.each(['invented_by_eye', 'wrong_leaf_by_check', 'ocr_unreadable', 'source_loop', 'unverified_script_ocr', 'illegible_source', 'blank_source'])(
    '%s is a cause', reason => {
      expect(withheldForCause({ page_number: 1, translation_withheld: withheld(reason) })).toBe(reason);
    });

  it('a stale_after_reocr marker with no English since is a cause', () => {
    expect(withheldForCause({ page_number: 2, translation_withheld: withheld('stale_after_reocr') })).toBe('stale_after_reocr');
  });

  it('a stale_after_reocr marker on a page translated again since is a leftover', () => {
    const page = { page_number: 3, translation_withheld: withheld('stale_after_reocr'), translation: { data: 'The second book.', updated_at: at('2026-10-20') }, ocr: { updated_at: at('2026-10-15') } };
    expect(withheldForCause(page)).toBeNull();
  });

  it.each([
    ['older than the withdrawal', { data: 'Old English.', updated_at: at('2026-09-01') }],
    ['a placeholder', { data: '[Blank page — no translatable content]', source: 'system', updated_at: at('2026-10-20') }],
    ['undated', { data: 'Some English.' }],
  ])('a stale_after_reocr marker whose English is %s still counts', (_what, translation) => {
    expect(withheldForCause({ page_number: 4, translation_withheld: withheld('stale_after_reocr'), translation })).toBe('stale_after_reocr');
  });

  it('only stale_after_reocr can be a leftover: newer English does not clear invented_by_eye', () => {
    const page = { page_number: 5, translation_withheld: withheld('invented_by_eye'), translation: { data: 'New.', updated_at: at('2026-12-01') } };
    expect(withheldForCause(page)).toBe('invented_by_eye');
  });

  it('a page with no marker is not withheld', () => {
    expect(withheldForCause({ page_number: 6, translation: { data: 'x' } })).toBeNull();
    expect(withheldForCause(null)).toBeNull();
  });
});

describe('screenWithheldPages', () => {
  it('lists the pages withheld for cause, in page order', () => {
    expect(screenWithheldPages([
      { page_number: 40, translation_withheld: withheld('wrong_leaf_by_check') },
      { page_number: 3, translation_withheld: withheld('stale_after_reocr'), translation: { data: 'Again.', updated_at: at('2026-11-01') }, ocr: { updated_at: at('2026-10-15') } },
      { page_number: 12, translation_withheld: withheld('invented_by_eye') },
    ])).toEqual([{ page_number: 12, reason: 'invented_by_eye' }, { page_number: 40, reason: 'wrong_leaf_by_check' }]);
  });
});

describe('withheld-screen.mjs stays a pure module', () => {
  it('its stale_after_reocr is the withhold reason stale-translation writes', async () => {
    const { WITHHOLD_REASONS, withheldForCause: reexported } = await import('../../scripts/lib/stale-translation.mjs');
    const { STALE_AFTER_REOCR } = await import('../../scripts/lib/withheld-screen.mjs');
    expect(STALE_AFTER_REOCR).toBe(WITHHOLD_REASONS.STALE_AFTER_REOCR);
    expect(reexported).toBe(withheldForCause);
  });
});
