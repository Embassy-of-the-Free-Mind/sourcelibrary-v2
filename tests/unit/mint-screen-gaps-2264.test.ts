import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { screenWithheldPages, untranslatedPages, withheldForCause } from '../../scripts/lib/withheld-screen.mjs';

/**
 * The mint screen's two gaps (v3#2264 C). A DOI deposit is permanent: the file must not carry
 * English made from a transcription the page no longer holds, nor leave a transcribed page out
 * without a word.
 */
const at = (d: string) => new Date(`${d}T00:00:00Z`);
const stale = { reason: 'stale_after_reocr', withheld_at: at('2026-10-01'), chars: 900 };

describe('a leftover stale_after_reocr marker is judged against the OCR clock', () => {
  it('English newer than the withdrawal but older than a later re-read is still a cause', () => {
    // Live shape: Weber 69aea85d…, p. 503: English 2026-09-30, withheld before, OCR again 2026-10-28.
    const page = {
      page_number: 503, translation_withheld: { ...stale, withheld_at: at('2026-09-20') },
      translation: { data: 'English from the old reading.', updated_at: at('2026-09-30') },
      ocr: { updated_at: at('2026-10-28') },
    };
    expect(withheldForCause(page)).toBe('stale_after_reocr');
  });

  it('a bulk touch of translation.updated_at alone does not clear it when the OCR date is missing', () => {
    const page = { page_number: 7, translation_withheld: stale, translation: { data: 'x', updated_at: at('2026-12-01') } };
    expect(withheldForCause(page)).toBe('stale_after_reocr');
  });

  it('English written from the current reading clears it (same-run ordering within the margin too)', () => {
    const tr = { data: 'Fresh.', updated_at: at('2026-11-01') };
    expect(withheldForCause({ page_number: 8, translation_withheld: stale, translation: tr, ocr: { updated_at: at('2026-10-31') } })).toBeNull();
    const ocrAt = new Date(at('2026-11-01').getTime() + 30_000);
    expect(withheldForCause({ page_number: 9, translation_withheld: stale, translation: tr, ocr: { updated_at: ocrAt } })).toBeNull();
  });

  it('its margin is the stale-translation margin', async () => {
    const { STALE_MARGIN_MS } = await import('../../scripts/lib/withheld-screen.mjs');
    const lib = await import('../../scripts/lib/stale-translation.mjs');
    expect(STALE_MARGIN_MS).toBe(lib.STALE_MARGIN_MS);
  });
});

describe('untranslatedPages: a transcribed page with no English and no marker', () => {
  const ocr = { data: 'Caput primum. De lapide.' };
  it('names the pages, in order', () => {
    expect(untranslatedPages([
      { page_number: 12, ocr },
      { page_number: 3, ocr, translation: { model: 'x' } },
      { page_number: 4, ocr, translation: { data: 'Chapter one.' } },
    ])).toEqual([3, 12]);
  });
  it('leaves out blank transcriptions, placeholders, withheld pages and legacy string English', () => {
    expect(untranslatedPages([
      { page_number: 1 },
      { page_number: 2, ocr: { data: '  ' } },
      { page_number: 3, ocr: { data: '[Blank page]' } },
      { page_number: 4, ocr, translation: { data: '[Illustration page — no translatable content]', source: 'system' } },
      { page_number: 5, ocr, translation_withheld: { reason: 'blank_source' } },
      { page_number: 6, ocr, translation: 'Legacy English.' },
    ])).toEqual([]);
  });
  it('the withheld screen and this one never name the same page', () => {
    const pages = [{ page_number: 5, ocr, translation_withheld: { reason: 'invented_by_eye', withheld_at: at('2026-10-01') } }];
    expect(screenWithheldPages(pages)).toHaveLength(1);
    expect(untranslatedPages(pages)).toEqual([]);
  });
});

describe('both mint routes refuse on the screen', () => {
  it.each(['src/app/api/books/[id]/editions/mint-doi/route.ts', 'src/app/api/[tenant]/books/[id]/editions/mint-doi/route.ts'])('%s', path => {
    const src = readFileSync(path, 'utf8');
    expect(src).toMatch(/untranslatedPages\(await db\.collection\('pages'\)/);
    expect(src).toMatch(/UNTRANSLATED_SCREEN_FILTER/);
  });
});
