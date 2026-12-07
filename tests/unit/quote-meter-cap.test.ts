import { describe, it, expect } from 'vitest';
import { capQuoteForMeter, excerptAtWord, QUOTE_EXCERPT_CHARS, type GateInfo } from '@/lib/free-preview';

/**
 * /api/books/[id]/quote past the free sample (#4357 follow-up 1): a signed-out
 * caller gets ~300 characters and the citation, not the page. The route calls
 * capQuoteForMeter when pageGateForRequest says the page is gated; the gate
 * ladder itself is covered in metered-leak-doors.test.ts.
 */
const gate: GateInfo = { free_pages: 20, pages_count: 100, sign_in_url: '/auth/signin' };
const long = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');

describe('excerptAtWord', () => {
  it('cuts at a word boundary within the cap and marks the cut', () => {
    const out = excerptAtWord(long);
    expect(out.length).toBeLessThanOrEqual(QUOTE_EXCERPT_CHARS + 1);
    expect(out.endsWith('…')).toBe(true);
    expect(long.startsWith(out.slice(0, -1))).toBe(true);
    expect(/\sword\d*$/.test(long.slice(out.length - 1, out.length + 1)) || long[out.length - 1] === ' ').toBe(true);
  });
  it('leaves short text alone', () => {
    expect(excerptAtWord('A short page.')).toBe('A short page.');
  });
});

describe('capQuoteForMeter', () => {
  const build = () => ({
    quote: {
      translation: long, original: 'Latin original text', text_source: 'translation', romanized: 'x',
      page_marks: [{ kind: 'margin', text: 'm' }], editorial_notes: [{ x: 1 }], embedded_extract: { a: 1 },
      page: 40, book_id: 'b1',
    },
    citation: { short_url: 'https://sourcelibrary.org/q/abc', inline: '(A 1600, p. 40)' },
    context: { previous_page: long, next_page: long },
  });

  it('caps the translation, drops every other text field, keeps the citation, flags truncation', () => {
    const out = capQuoteForMeter(build(), gate);
    expect(out.truncated).toBe(true);
    expect(out.gate).toEqual(gate);
    expect((out.quote.translation as string).length).toBeLessThanOrEqual(QUOTE_EXCERPT_CHARS + 1);
    for (const k of ['original', 'romanized', 'page_marks', 'editorial_notes', 'embedded_extract']) {
      expect(out.quote[k]).toBeUndefined();
    }
    expect((out as Record<string, unknown>).context).toBeUndefined();
    expect(out.citation.short_url).toBe('https://sourcelibrary.org/q/abc');
    expect(out.quote.page).toBe(40);
  });

  it('caps the transcription where it is the quotable text (English-original leaf)', () => {
    const b = build();
    delete (b.quote as Record<string, unknown>).translation;
    Object.assign(b.quote, { text_source: 'ocr_original', original: long });
    const out = capQuoteForMeter(b, gate);
    expect((out.quote.original as string).length).toBeLessThanOrEqual(QUOTE_EXCERPT_CHARS + 1);
  });
});
