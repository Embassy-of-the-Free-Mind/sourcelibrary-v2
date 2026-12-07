import { describe, it, expect } from 'vitest';
// @ts-expect-error — .mjs module without types
import { needsEnglishTitle, sameWords, buildCatalogueUpdates, bookSummaryText, buildBatchPrompt, parseBatchReply } from '../../scripts/lib/catalogue-classify.mjs';

describe('tier 2: batches from title + summary', () => {
  it('reads either summary shape', () => {
    expect(bookSummaryText({ reading_summary: { overview: 'A.' } })).toBe('A.');
    expect(bookSummaryText({ summary: { data: 'B.' } })).toBe('B.');
    expect(bookSummaryText({ summary: 'C.' })).toBe('C.');
    expect(bookSummaryText({})).toBe('');
  });
  it('the prompt carries every id', () => {
    const p = buildBatchPrompt([{ id: 'a1', title: 'T', summary: 'S' }, { id: 'b2', title: 'U' }]);
    expect(p).toContain('"a1"');
    expect(p).toContain('"b2"');
  });
  it('keeps only answers for ids that were sent, first one wins', () => {
    const reply = JSON.stringify({ books: [{ id: 'a1', confidence: 'high' }, { id: 'zz', confidence: 'high' }, { id: 'a1', confidence: 'low' }] });
    const m = parseBatchReply(reply, ['a1', 'b2']);
    expect([...m.keys()]).toEqual(['a1']);
    expect(m.get('a1').confidence).toBe('high');
  });
});

const LATIN = 'Fasciculus Dissertationum De Novis Quibusdam Machinis';
const EN = 'Collection of Dissertations on New Machines';
const NOW = new Date('2026-11-18T12:00:00Z');
const build = (book: object, parsed: object) => buildCatalogueUpdates(book, { confidence: 'high', ...parsed }, { model: 'agy:test', pagesChecked: 25, now: NOW });

describe('needsEnglishTitle', () => {
  it('a Latin book whose display_title is a copy of its title needs one', () => {
    expect(needsEnglishTitle({ language: 'Latin', title: LATIN, display_title: LATIN })).toBe(true);
  });
  it('a missing display_title needs one', () => {
    expect(needsEnglishTitle({ language: 'Latin', title: LATIN })).toBe(true);
  });
  it('an English book never does', () => {
    expect(needsEnglishTitle({ language: 'English', title: 'A Book', display_title: 'A Book' })).toBe(false);
  });
  it('a display_title a person set is kept, even when it equals the title', () => {
    expect(needsEnglishTitle({ language: 'Latin', title: LATIN, display_title: LATIN, field_provenance: { display_title: { source: 'editor' } } })).toBe(false);
  });
  it('a different display_title already reads as English', () => {
    expect(needsEnglishTitle({ language: 'Latin', title: LATIN, display_title: EN })).toBe(false);
  });
});

describe('sameWords', () => {
  it('a near-copy of an English title is the same words', () => {
    expect(sameWords('The Tale of Sinuhe', 'Tale of Sinuhe')).toBe(true);
  });
  it('a translation of a Latin title is not', () => {
    expect(sameWords(EN, LATIN)).toBe(false);
  });
});

describe('buildCatalogueUpdates — the English title', () => {
  it('replaces an importer-copied original title, with provenance naming the previous value', () => {
    const { updates } = build({ language: 'Latin', title: LATIN, display_title: LATIN }, { display_title: EN });
    expect(updates.display_title).toBe(EN);
    expect(updates.field_provenance.display_title).toMatchObject({ source: 'ai_enrichment', model: 'agy:test', previous_value: LATIN });
  });
  it('keeps a title that is already English', () => {
    const { updates } = build({ language: 'Egyptian', title: 'Hymns to Amun-Re', display_title: 'Hymns to Amun-Re' }, { display_title: 'Hymns to Amun-Ra' });
    expect(updates.display_title).toBeUndefined();
  });
  it('writes nothing but ai_metadata at low confidence', () => {
    const { updates } = build({ language: 'Latin', title: LATIN, display_title: LATIN }, { confidence: 'low', display_title: EN, description: 'x' });
    expect(Object.keys(updates).sort()).toEqual(['ai_metadata', 'updated_at']);
    expect(updates.ai_metadata.enriched_at).toEqual(NOW);
  });
  it('never touches an English book\'s title', () => {
    const { updates } = build({ language: 'English', title: 'A Treatise', display_title: 'A Treatise' }, { display_title: 'Treatise' });
    expect(updates.display_title).toBeUndefined();
  });
});
