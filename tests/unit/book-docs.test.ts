/**
 * makeBookDoc / makePageDoc: the code-level schema guard for import inserts (#3969).
 *
 * What these pin: an unknown key THROWS at construction time (naming the
 * offending keys), so the 478th `books` field cannot ship silently; retired
 * fields (tenant_id and friends) are refused with the incident that retired
 * them; and timestamps are filled only when absent. Pure construction logic —
 * no DB involved.
 */
import { describe, it, expect } from 'vitest';

import {
  makeBookDoc,
  makePageDoc,
  BOOK_FIELDS,
  PAGE_FIELDS,
  RETIRED_FIELDS,
} from '../../scripts/lib/book-docs.mjs';

/** What artworkBirth() (scripts/lib/artwork-import.mjs) stamps on an artwork row (#1362). */
const STAMP = { source: 'met', method: 'artwork-derive', record_id: 'met:336228', rule_version: 'artwork-derive-v1', source_field: 'title', previous_value: null };
const ARTWORK_BIRTH = {
  source_ids: { met: '336228' },
  field_provenance: { title: STAMP },
  field_provenance_history: { title: [STAMP] },
};

describe('makeBookDoc artwork guard (#1362)', () => {
  it('refuses an artwork row with no provider record link', () => {
    expect(() => makeBookDoc({ title: 'Melencolia I', resource_type: 'print' })).toThrow(/artwork row refused: no source_ids/);
    expect(() => makeBookDoc({ title: 'X', content_type: 'artwork' })).toThrow(/artworkBirth/);
  });

  it('refuses a title stamp that names a different record, or none', () => {
    expect(() => makeBookDoc({ title: 'X', resource_type: 'print', source_ids: { met: '1' }, field_provenance: { title: STAMP }, field_provenance_history: { title: [STAMP] } }))
      .toThrow(/field_provenance.title stamp naming its source record/);
    expect(() => makeBookDoc({ title: 'X', resource_type: 'print', source_ids: { met: '336228' } })).toThrow(/field_provenance.title/);
  });

  it('refuses an unstamped author or date', () => {
    expect(() => makeBookDoc({ title: 'X', resource_type: 'print', author: 'Dürer', ...ARTWORK_BIRTH })).toThrow(/author has a value but no field_provenance/);
    expect(() => makeBookDoc({ title: 'X', resource_type: 'print', published: '1514', ...ARTWORK_BIRTH })).toThrow(/published has a value/);
  });

  it('leaves texts alone, including a text that carries a resource_type', () => {
    expect(makeBookDoc({ title: 'Babad', content_type: 'text', resource_type: 'text' }).title).toBe('Babad');
    expect(makeBookDoc({ title: 'X' }).content_type).toBe('book');
  });
});

describe('makeBookDoc', () => {
  it('passes through a valid import-shaped doc and fills timestamps', () => {
    const doc = makeBookDoc({
      id: '66f000000000000000000001',
      slug: 'de-occulta-philosophia-agrippa',
      title: 'De occulta philosophia',
      author: 'Heinrich Cornelius Agrippa',
      language: 'Latin',
      published: '1533',
      categories: ['occult'],
      pages_count: 362,
      pages_ocr: 0,
      pages_translated: 0,
      status: 'draft',
      hidden: true,
      visible: false,
      image_source: { provider: 'internet_archive' },
      source_fingerprint: 'ia:deoccultaphiloso00agri',
    });
    expect(doc.title).toBe('De occulta philosophia');
    expect(doc.created_at).toBeInstanceOf(Date);
    expect(doc.updated_at).toBeInstanceOf(Date);
  });

  it('preserves caller-supplied timestamps instead of overwriting them', () => {
    const then = new Date('2020-01-01T00:00:00Z');
    const doc = makeBookDoc({ title: 'X', created_at: then, updated_at: then });
    expect(doc.created_at).toBe(then);
    expect(doc.updated_at).toBe(then);
  });

  it('returns a copy — the input object is not mutated', () => {
    const input = { title: 'X' };
    const doc = makeBookDoc(input);
    expect(doc).not.toBe(input);
    expect('created_at' in input).toBe(false);
  });

  it('throws listing every unknown key', () => {
    expect(() =>
      makeBookDoc({ title: 'X', my_new_sweep_field: true, another_stray: 1 })
    ).toThrow(/unknown field\(s\): my_new_sweep_field, another_stray/);
  });

  it('refuses retired fields by name, citing the retirement', () => {
    expect(() => makeBookDoc({ title: 'X', tenant_id: 'default' })).toThrow(/retired.*tenant_id.*#3983/s);
    expect(() => makeBookDoc({ title: 'X', tenantId: 'default' })).toThrow(/retired.*tenantId/s);
    expect(() => makeBookDoc({ title: 'X', hide_reason: 'dup' })).toThrow(/retired.*hide_reason/s);
  });

  it("stamps content_type 'book' on a record with no resource_type (#5292c)", () => {
    expect(makeBookDoc({ title: 'X' }).content_type).toBe('book');
    expect(makeBookDoc({ title: 'X', content_type: null }).content_type).toBe('book');
  });

  it('leaves content_type alone for artwork records and explicit caller values', () => {
    const art = makeBookDoc({ title: 'Melencolia I', resource_type: 'print', ...ARTWORK_BIRTH });
    expect('content_type' in art).toBe(false);
    expect(makeBookDoc({ title: 'X', resource_type: 'print', content_type: 'artwork', ...ARTWORK_BIRTH }).content_type).toBe('artwork');
    expect(makeBookDoc({ title: 'X', content_type: 'text' }).content_type).toBe('text');
  });

  it('declares all six page counters from pages_count at birth (#5328)', () => {
    const doc = makeBookDoc({ title: 'X', pages_count: 362 });
    expect(doc).toMatchObject({
      pages_count: 362, pages_translatable: 362,
      pages_ocr: 0, pages_translated: 0, pages_blank: 0, pages_archived: 0,
    });
  });

  it('keeps an explicit counter and declares nothing without a numeric pages_count', () => {
    const doc = makeBookDoc({ title: 'X', pages_count: 10, pages_ocr: 10 });
    expect(doc.pages_ocr).toBe(10);
    expect(doc.pages_translatable).toBe(10);
    const bare = makeBookDoc({ title: 'X' });
    expect('pages_translatable' in bare).toBe(false);
    expect('pages_count' in bare).toBe(false);
  });

  it('spells out a bare language code at the write boundary (v2#8628)', () => {
    const doc = makeBookDoc({
      title: 'Rolandslied', language: 'de', original_language: 'GER', languages: ['de', 'la', 'German'],
    });
    expect(doc.language).toBe('German');
    expect(doc.original_language).toBe('German');
    expect(doc.languages).toEqual(['German', 'Latin']);
    expect(makeBookDoc({ title: 't', language: 'de-DE' }).language).toBe('German');
    // Historical stages keep their own name; they are not folded into the parent.
    expect(makeBookDoc({ title: 't', language: 'gmh' }).language).toBe('Middle High German');
  });

  it('leaves names, compounds, placeholders and unknown codes as given', () => {
    for (const v of ['German', 'Latin-German', 'Hebrew and Aramaic', 'Unknown', 'und', 'mul', 'zxx', 'nds', 'qhe', 'Mam', 'N/A']) {
      expect(makeBookDoc({ title: 't', language: v }).language, v).toBe(v);
    }
    expect('language' in makeBookDoc({ title: 't' })).toBe(false);
    expect(makeBookDoc({ title: 't', language: null }).language).toBeNull();
  });

  it('throws on a non-object input', () => {
    expect(() => makeBookDoc(null as never)).toThrow(/plain object/);
    expect(() => makeBookDoc(['title'] as never)).toThrow(/plain object/);
  });
});

describe('makePageDoc', () => {
  it('passes through a valid import-shaped page doc and fills timestamps', () => {
    const doc = makePageDoc({
      id: '66f000000000000000000002',
      book_id: '66f000000000000000000001',
      page_number: 1,
      photo: 'https://r2.example/pages/66f000000000000000000001/0001.jpg',
      photo_original: 'https://r2.example/pages/66f000000000000000000001/0001-full.jpg',
      thumbnail: 'https://r2.example/pages/66f000000000000000000001/0001-thumb.jpg',
    });
    expect(doc.page_number).toBe(1);
    expect(doc.created_at).toBeInstanceOf(Date);
    expect(doc.updated_at).toBeInstanceOf(Date);
  });

  it('throws on unknown keys — book fields are not page fields', () => {
    expect(() => makePageDoc({ book_id: 'b1', page_number: 1, pages_count: 5 })).toThrow(
      /unknown field\(s\): pages_count/
    );
  });

  it('refuses retired tenant_id on pages too', () => {
    expect(() => makePageDoc({ book_id: 'b1', page_number: 1, tenant_id: 'default' })).toThrow(/retired/);
  });
});

describe('whitelists', () => {
  it('never contain a retired field', () => {
    for (const retired of Object.keys(RETIRED_FIELDS)) {
      expect(BOOK_FIELDS).not.toContain(retired);
      expect(PAGE_FIELDS).not.toContain(retired);
    }
  });

  it('are frozen and duplicate-free', () => {
    expect(Object.isFrozen(BOOK_FIELDS)).toBe(true);
    expect(Object.isFrozen(PAGE_FIELDS)).toBe(true);
    expect(new Set(BOOK_FIELDS).size).toBe(BOOK_FIELDS.length);
    expect(new Set(PAGE_FIELDS).size).toBe(PAGE_FIELDS.length);
  });
});
