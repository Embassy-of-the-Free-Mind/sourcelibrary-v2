/**
 * The line a search row shows under its title, saying what the reader will get
 * (#1777). Pins the state for every stored rung, with and without
 * `english_original`, and for an unstamped book; then the exact words the row
 * renders in English and Spanish.
 */
import { describe, it, expect } from 'vitest';
import { readsAs, type ReadsAs } from '@/lib/translation-completeness';
import { TRANSLATION_RUNGS } from '@/lib/page-counts';
import { SEARCH_STRINGS, bookRowMetaLine, readsAsLabel } from '@/lib/search-i18n';

const en = SEARCH_STRINGS.en;
const es = SEARCH_STRINGS.es;

describe('readsAs', () => {
  const expected: Record<string, { plain: ReadsAs | null; english: ReadsAs | null }> = {
    no_pages: { plain: null, english: null },
    no_text: { plain: 'scans', english: 'scans' },
    transcribing: { plain: 'original', english: 'english_transcribing' },
    transcribed: { plain: 'original', english: 'in_english' },
    translating: { plain: 'original', english: 'in_english' },
    readable: { plain: 'translated', english: 'in_english' },
    complete: { plain: 'complete', english: 'in_english' },
  };

  it('covers every rung', () => {
    expect(Object.keys(expected).sort()).toEqual([...TRANSLATION_RUNGS].sort());
  });

  for (const rung of TRANSLATION_RUNGS) {
    it(`${rung}, not an English original`, () => {
      expect(readsAs({ translation_state: { rung, english_original: false } })).toBe(expected[rung].plain);
    });
    it(`${rung}, English original`, () => {
      expect(readsAs({ translation_state: { rung, english_original: true } })).toBe(expected[rung].english);
    });
  }

  it('unstamped or unknown rung says nothing', () => {
    expect(readsAs({})).toBeNull();
    expect(readsAs(null)).toBeNull();
    expect(readsAs({ translation_state: null })).toBeNull();
    expect(readsAs({ translation_state: { rung: 'bogus' } })).toBeNull();
  });
});

describe('bookRowMetaLine (the row on /search)', () => {
  const row = (reads_as: ReadsAs | undefined, extra: Record<string, unknown> = {}) =>
    ({ reads_as, language: 'Latin', page_count: 483, translated_count: 0, ...extra });

  it('keeps today\'s line for translated, complete and unstamped books', () => {
    expect(bookRowMetaLine(row('translated', { translated_count: 470 }), en, 'en')).toBe('483 pages · 470 translated');
    expect(bookRowMetaLine(row('complete', { translated_count: 483 }), en, 'en')).toBe('483 pages · 483 translated');
    expect(bookRowMetaLine(row(undefined), en, 'en')).toBe('483 pages');
    expect(bookRowMetaLine(row(undefined, { translated_count: 12 }), en, 'en')).toBe('483 pages · 12 translated');
  });

  it('says what the reader gets otherwise', () => {
    expect(bookRowMetaLine(row('original'), en, 'en')).toBe('483 pages · Latin text · no English yet');
    expect(bookRowMetaLine(row('original', { translated_count: 40 }), en, 'en')).toBe('Latin text · 40 of 483 pages in English');
    expect(bookRowMetaLine(row('scans'), en, 'en')).toBe('483 pages · Scans only, not transcribed yet');
    // An English original's "translation" is a copy of its text: never "N translated".
    expect(bookRowMetaLine(row('in_english', { language: 'English', translated_count: 483 }), en, 'en')).toBe('483 pages · In English');
    expect(bookRowMetaLine(row('english_transcribing', { language: 'English' }), en, 'en')).toBe('483 pages · In English · partly transcribed');
  });

  it('names no language it does not know', () => {
    expect(bookRowMetaLine(row('original', { language: 'Unknown' }), en, 'en')).toBe('483 pages · Original text · no English yet');
    expect(bookRowMetaLine(row('original', { language: '' }), en, 'en')).toBe('483 pages · Original text · no English yet');
    for (const language of ['unknown', 'und', 'auto-detect', 'Multiple', 'nds']) {
      expect(bookRowMetaLine(row('original', { language }), en, 'en')).toBe('483 pages · Original text · no English yet');
    }
    expect(bookRowMetaLine(row('original', { language: 'Classical Chinese' }), en, 'en')).toBe('483 pages · Classical Chinese text · no English yet');
  });

  it('formats large counts per locale', () => {
    expect(bookRowMetaLine(row('original', { page_count: 12000, translated_count: 1500 }), en, 'en'))
      .toBe('Latin text · 1,500 of 12,000 pages in English');
  });

  it('Spanish', () => {
    expect(bookRowMetaLine(row('original'), es, 'es')).toBe('483 páginas · Texto en latín · aún sin inglés');
    expect(bookRowMetaLine(row('original', { translated_count: 40 }), es, 'es')).toBe('Texto en latín · 40 de 483 páginas en inglés');
    expect(bookRowMetaLine(row('scans'), es, 'es')).toBe('483 páginas · Solo escaneos, todavía sin transcribir');
    expect(bookRowMetaLine(row('in_english'), es, 'es')).toBe('483 páginas · En inglés');
  });
});

describe('readsAsLabel (the compact related-result row)', () => {
  it('is null where the row keeps its wording', () => {
    expect(readsAsLabel({ reads_as: 'translated' }, en, 'en')).toBeNull();
    expect(readsAsLabel({ reads_as: 'complete' }, en, 'en')).toBeNull();
    expect(readsAsLabel({}, en, 'en')).toBeNull();
  });
  it('carries the page count when some pages are in English', () => {
    expect(readsAsLabel({ reads_as: 'original', language: 'Greek', page_count: 200, translated_count: 30 }, en, 'en'))
      .toBe('Greek text · 30 of 200 pages in English');
  });
});
