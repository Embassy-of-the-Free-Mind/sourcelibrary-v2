/* eslint-disable @typescript-eslint/no-explicit-any -- the plain-JS modules under test are untyped */
/**
 * #1256: no translation lane writes a stored English for a leaf of a facing-page edition
 * (`books.facing_translation`, #8321). A Loeb prints the English on the leaf beside the original,
 * and an English leaf serves its own transcription, so an original leaf needs none. The rule is the
 * one the split swap admits these books by (split-stage.mjs swapTranslatable), now in
 * translate-core's sameLanguageReason, which every reader and lane asks.
 *
 * Fixtures: real production leaves (tests/fixtures/facing-translation-8321.json, Herodotus L118,
 * scans 321 Greek / 322 Godley's English). Negative controls: the same Greek leaf on a book without
 * the flag still goes to the translator, and a short leaf (a colophon) of a flagged book still does.
 */
import { describe, it, expect } from 'vitest';
import fixtures from '../fixtures/facing-translation-8321.json';
import {
  sameLanguageReason, facingEditionLeaf, FACING_EDITION_REASON,
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore — plain-JS module, no declarations
} from '../../scripts/lib/translate-core.mjs';
import {
  swapTranslatable,
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore — plain-JS module, no declarations
} from '../../scripts/lib/split-stage.mjs';
import {
  isTranslatablePage,
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore — plain-JS module, no declarations
} from '../../scripts/lib/translate-core.mjs';
import {
  selectPages,
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore — plain-JS module, no declarations
} from '../../scripts/lib/translate-batch-seam.mjs';
import {
  dropFacingLeaves,
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore — plain-JS module, no declarations
} from '../../scripts/batch/cli-translate-lane.mjs';

const BOOK = fixtures.l118.book as any;
const [GREEK, ENGLISH] = (fixtures.l118.pages as any[]).map((p) => ({ id: p.id, book_id: p.book_id, page_number: p.page_number, page_type: 'text', ocr: { data: p.ocr.data } }));
const UNFLAGGED = { ...BOOK, facing_translation: undefined };
const COLOPHON = { id: 'colophon', book_id: BOOK.id, page_number: 447, page_type: 'text', ocr: { data: 'Printed in Great Britain by R. & R. Clark, Ltd., Edinburgh.' } };

function dbWith({ book, pages }: { book: any; pages: any[] }) {
  return {
    collection(name: string) {
      if (name === 'books') return { findOne: async () => book };
      if (name === 'pages') {
        return {
          find: (q: any) => {
            const ids = q?.id?.$in as string[] | undefined;
            const hit = ids ? pages.filter((p) => ids.includes(p.id)) : pages;
            return { sort: () => ({ toArray: async () => hit }), toArray: async () => hit };
          },
        };
      }
      return { findOne: async () => null };
    },
  };
}

describe('the fixture is what it claims', () => {
  it('a flagged Loeb, catalogued Greek, its Greek leaf not English', () => {
    expect(BOOK.facing_translation?.source).toBe('published');
    expect(BOOK.language).toBe('Greek');
    expect(sameLanguageReason({ book: UNFLAGGED, page: GREEK })).toBeNull();
  });
});

describe('sameLanguageReason on a facing-page edition', () => {
  it('skips the original leaf of a flagged book', () => {
    expect(facingEditionLeaf(BOOK, GREEK)).toBe(true);
    expect(sameLanguageReason({ book: BOOK, page: GREEK })).toBe(FACING_EDITION_REASON);
  });
  it('the English leaf is skipped too (it serves its own transcription)', () => {
    expect(sameLanguageReason({ book: BOOK, page: ENGLISH })).not.toBeNull();
  });
  it('NEGATIVE CONTROL: the same Greek leaf on an unflagged book goes to the translator', () => {
    expect(facingEditionLeaf(UNFLAGGED, GREEK)).toBe(false);
  });
  it('NEGATIVE CONTROL: a leaf too short to say (a colophon) of a flagged book still gets English', () => {
    expect(facingEditionLeaf(BOOK, COLOPHON)).toBe(false);
    expect(sameLanguageReason({ book: BOOK, page: COLOPHON })).toBeNull();
  });
  it('a caller with no book (or no flag in its projection) gets the old answer', () => {
    expect(sameLanguageReason({ page: GREEK })).toBeNull();
    expect(sameLanguageReason({ book: { id: BOOK.id, language: 'Greek' }, page: GREEK })).toBeNull();
  });
  it('agrees with the split swap rule on a flagged book', () => {
    const t = swapTranslatable({ book: BOOK, isTranslatablePage, sameLanguageReason });
    expect(t(GREEK)).toEqual({ ok: false, reason: FACING_EDITION_REASON });
  });
});

describe('the lanes leave the leaves out at selection', () => {
  it('cli-translate-lane dropFacingLeaves: flagged book, only the colophon stays', async () => {
    const pages = [GREEK, ENGLISH, COLOPHON];
    const kept = await dropFacingLeaves(dbWith({ book: BOOK, pages }), BOOK, pages.map((p) => ({ id: p.id, page_number: p.page_number })));
    expect(kept.map((p: any) => p.id)).toEqual(['colophon']);
  });
  it('NEGATIVE CONTROL: dropFacingLeaves keeps every page of an unflagged book, without a query', async () => {
    const pages = [{ id: GREEK.id, page_number: GREEK.page_number }];
    const db = { collection: () => { throw new Error('no query expected'); } };
    expect(await dropFacingLeaves(db, UNFLAGGED, pages)).toEqual(pages);
  });
  it('batch seam selectPages counts the facing leaves apart and keeps the colophon', async () => {
    const r = await selectPages(dbWith({ book: { facing_translation: BOOK.facing_translation }, pages: [GREEK, COLOPHON] }), BOOK.id);
    expect(r.pages.map((p: any) => p.id)).toEqual(['colophon']);
    expect(r.excluded.facing_edition).toBe(1);
  });
  it('NEGATIVE CONTROL: selectPages on an unflagged book sends the Greek leaf', async () => {
    const r = await selectPages(dbWith({ book: {}, pages: [GREEK] }), BOOK.id);
    expect(r.pages.map((p: any) => p.id)).toEqual([GREEK.id]);
  });
});
