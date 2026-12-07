import { describe, it, expect } from 'vitest';
// @ts-expect-error untyped .mjs
import { completenessOf, PARTS, CORE_PARTS } from '../../scripts/lib/book-completeness.mjs';

const full = (extra: Record<string, unknown> = {}) => ({
  id: 'b', pages_count: 100, pages_archived: 100, author: 'Fludd, Robert', author_id: 'robert-fludd',
  translation_state: { rung: 'complete' },
  ai_metadata: { enriched_at: new Date() }, summary: 'A summary.', chapters: [{ title: 'I' }], categories: ['alchemy'],
  image_display: 'https://images.sourcelibrary.org/cropped/b/p.jpg',
  pipeline_auto: { images_done_at: new Date() },
  ...extra,
});

describe('completenessOf', () => {
  it('a finished book misses nothing', () => {
    const r = completenessOf(full());
    expect(r.missing).toEqual([]);
    expect(Object.keys(r.parts)).toEqual(PARTS);
    expect(r.cover_external).toBe(false);
  });
  it('reports every gap at once, not the first', () => {
    const r = completenessOf(full({ summary: '', image_display: null, categories: [], translation_state: { rung: 'translating' } }));
    expect(r.core_missing).toEqual(['english', 'summary', 'cover', 'subjects']);
  });
  it('a recorded skip satisfies summary, chapters, catalogue and pictures', () => {
    const r = completenessOf(full({
      summary: '', chapters: [], ai_metadata: {},
      pipeline_auto: { summary_skipped_reason: 'x', chapters_skipped_reason: 'x', catalogue_skipped_reason: 'x', images_skipped_reason: 'no_candidates' },
    }));
    expect(r.missing).toEqual([]);
    expect(r.parts.summary).toBe('skipped');
  });
  it('no text means text and english missing; scans missing only when the text is not in hand', () => {
    expect(completenessOf(full({ translation_state: { rung: 'no_text' }, pages_archived: 10 })).core_missing.slice(0, 3)).toEqual(['scans', 'text', 'english']);
    expect(completenessOf(full({ pages_archived: 0 })).parts.scans).toBe('have');
  });
  it('english is na for an English original; author_link na when no author is named', () => {
    const r = completenessOf(full({ translation_state: { rung: 'transcribed', english_original: true }, author: '', author_id: null }));
    expect(r.parts.english).toBe('na');
    expect(r.parts.author_link).toBe('na');
    expect(completenessOf(full({ author_id: null })).parts.author_link).toBe('missing');
    expect(completenessOf(full({ author_id: null, author: 'Various (Sendivogius, Philalethes, etc.)' })).parts.author_link).toBe('na');
    expect(completenessOf(full({ author_id: null, author: 'Anonymous' })).parts.author_link).toBe('na');
  });
  it('pictures is not a core part; an off-R2 cover is flagged, not missing', () => {
    expect(CORE_PARTS).not.toContain('pictures');
    const r = completenessOf(full({ pipeline_auto: {}, image_display: 'https://archive.org/services/img/x' }));
    expect(r.missing).toEqual(['pictures']);
    expect(r.core_missing).toEqual([]);
    expect(r.cover_external).toBe(true);
  });
  it('a book under the 10-page chapter minimum needs no chapter list', () => {
    expect(completenessOf(full({ chapters: [], pages_count: 2, pages_archived: 2 })).parts.chapters).toBe('skipped');
    expect(completenessOf(full({ chapters: [], pages_count: 10, pages_archived: 10 })).parts.chapters).toBe('missing');
  });
  it('a text-only edition needs no cover; an imaged book with none is missing one', () => {
    expect(completenessOf(full({ image_display: null, pages_archived: 0, image_source: { provider: 'etcsl' } })).parts.cover).toBe('na');
    expect(completenessOf(full({ image_display: null, image_source: { provider: 'bdrc' } })).parts.cover).toBe('missing');
  });
  it('reads the projection booleans when present', () => {
    const r = completenessOf({ ...full({ summary: undefined, chapters: undefined, categories: undefined, image_display: undefined }), _has_summary: true, _chapters_n: 3, _subjects_n: 1, _catalogued: true, _cover: 'https://images.sourcelibrary.org/x.jpg' });
    expect(r.core_missing).toEqual([]);
  });
});
