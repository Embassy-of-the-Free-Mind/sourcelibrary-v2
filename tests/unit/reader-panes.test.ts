import { describe, expect, it } from 'vitest';
import { isBlankLeaf, pageHasNoTextToShow, pageNoTextReason, readableTranscription } from '@/lib/reader-panes';
import type { Page } from '@/lib/types';

const page = (fields: Record<string, unknown>) => ({ id: 'p', book_id: 'b', page_number: 1, ...fields }) as unknown as Page;

describe('pageHasNoTextToShow', () => {
  it('is true for a page nobody has transcribed', () => {
    expect(pageHasNoTextToShow(page({}))).toBe(true);
    expect(pageHasNoTextToShow(page({ ocr: { data: '' }, translation: { data: '   \n' } }))).toBe(true);
  });

  it('is false as soon as either pane has text', () => {
    expect(pageHasNoTextToShow(page({ ocr: { data: 'Tabula smaragdina' } }))).toBe(false);
    expect(pageHasNoTextToShow(page({ translation: { data: 'The Emerald Table' } }))).toBe(false);
    expect(pageHasNoTextToShow(page({ modernized_spelling: { data: 'A light spelling edit' } }))).toBe(false);
  });

  it('keeps the panes open where the empty pane explains something', () => {
    // The metered wall: a gated page IS empty, and reading it as untranscribed would be untrue.
    expect(pageHasNoTextToShow(page({ gated: true }))).toBe(false);
    expect(pageHasNoTextToShow(page({ ocr: { unreadable: true } }))).toBe(false);
    expect(pageHasNoTextToShow(page({ translation_withheld: { reason: 'blank_source' } }))).toBe(false);
  });
});

describe('pageNoTextReason (#1056)', () => {
  const envelope = '<scan-quality>good</scan-quality>\n<language>None</language>\n<page-type>blank</page-type>\n';

  it('names a scan nobody has transcribed', () => {
    expect(pageNoTextReason(page({}))).toBe('not-transcribed');
    expect(pageNoTextReason(page({ ocr: { data: '  ' } }))).toBe('not-transcribed');
  });

  it('calls a blank leaf blank, whether its OCR is empty or only the metadata envelope', () => {
    expect(pageNoTextReason(page({ page_type: 'blank' }))).toBe('blank');
    expect(pageNoTextReason(page({ page_type: 'blank', ocr: { data: envelope } }))).toBe('blank');
    expect(pageNoTextReason(page({
      page_type: 'blank', ocr: { data: envelope }, translation: { data: '[Blank page — no translatable content]' },
    }))).toBe('blank');
    expect(pageHasNoTextToShow(page({ page_type: 'blank', ocr: { data: envelope } }))).toBe(true);
    // A manuscript leaf whose OCR kept only its folio number (6991c5413074a1745a410a1f).
    expect(pageNoTextReason(page({ page_type: 'blank', ocr: { data: '<language>None</language>\n<page-num>43</page-num>\n<meta>Blank except for the page number.</meta>' } }))).toBe('blank');
  });

  it('keeps the panes for a "blank" leaf that has words on it', () => {
    expect(pageNoTextReason(page({ page_type: 'blank', ocr: { data: envelope + 'FINIS' } }))).toBeNull();
    expect(pageNoTextReason(page({ page_type: 'blank', ocr: { data: envelope }, translation: { data: 'The end' } }))).toBeNull();
  });

  it('a metadata-only OCR on a page not typed blank is not called blank or untranscribed', () => {
    expect(pageNoTextReason(page({ page_type: 'illustration', ocr: { data: envelope } }))).toBeNull();
  });

  it('leaves withheld, gated and illegible pages to their own wording', () => {
    expect(pageNoTextReason(page({ page_type: 'blank', translation_withheld: { reason: 'blank_source' } }))).toBeNull();
    // ...while its transcription pane still says it is blank.
    expect(isBlankLeaf(page({ page_type: 'blank', ocr: { data: envelope }, translation_withheld: { reason: 'blank_source' } }))).toBe(true);
    expect(pageNoTextReason(page({ gated: true }))).toBeNull();
    expect(pageNoTextReason(page({ ocr: { unreadable: true } }))).toBeNull();
  });

  it('readableTranscription drops the envelope and keeps the words', () => {
    expect(readableTranscription(page({ ocr: { data: envelope } }))).toBe('');
    expect(readableTranscription(page({ ocr: { data: envelope + 'Tabula' } }))).toBe('Tabula');
  });
});
