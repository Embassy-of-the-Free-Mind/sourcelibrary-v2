/**
 * robots and canonical on reader pages (#1158 review, A8): a highlight page, any
 * other page and a localized twin, in both states of SEARCH_ENGINES_KEPT_ON_PAGES.
 *
 * The constant is empty as shipped (2026-12-03, Derek's word on #1681 decision 1):
 * only the English highlight page is indexable and names itself; every other page,
 * and every localized twin, is `noindex` and names its book's front page. While the
 * constant names Googlebot and bingbot (the state before, and the way back), every
 * page is `index, follow` and names its book's front page, as since #8536, and a
 * localized twin is its own canonical with hreflang (#4082). The shipped state is
 * pinned through the layouts' real generateMetadata; the named state through
 * readerPageSeo's `kept` parameter, which is the function those layouts call.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const state: { ctx: unknown; page: Record<string, unknown> } = { ctx: null, page: {} };

vi.mock('@/lib/tenant-context', () => ({ getTenantContext: async () => state.ctx }));
vi.mock('@/app/book/[id]/page/[pageId]/page-data', () => ({
  getPageData: async () => ({
    book: { id: 'bk1', slug: 'de-alchimia', title: 'De alchimia', author: 'Anon.', language: 'Latin', pages_count: 100, pages_translated_es: 100 },
    page: state.page,
  }),
  getTrimmedPageId: async () => null,
}));
vi.mock('@/lib/shortlinks', () => ({ getShortUrl: () => 'https://srclib.org/x' }));

import { generateMetadata as enMetadata } from '@/app/book/[id]/page/[pageId]/layout';
import { generateMetadata as esMetadata } from '@/app/es/book/[id]/page/[pageId]/layout';
import { readerPageIndexable, readerPageSeo, SEARCH_ENGINES_KEPT_ON_PAGES } from '@/lib/single-page-crawlers';
import { highlightPageEntries } from '@/lib/highlight-pages';

const [HL_ID] = highlightPageEntries()[0];
const OTHER_ID = '6a58f512a1b2c3d4e5f60718';
// The list as it was before 2026-12-03, and what reopening every single page would put back.
const NAMED: readonly string[] = ['googlebot', 'bingbot'];

function pageWith(id: string) {
  return { id, book_id: 'bk1', page_number: 5, seo_indexable: true, translation: { data: 'Some words.' } };
}
const props = (pageId: string) => ({ children: null, params: Promise.resolve({ id: 'de-alchimia', pageId }) });

beforeEach(() => { state.ctx = null; });

describe('shipped state: no search engine keeps every single page', () => {
  it('the constant is empty', () => {
    expect([...SEARCH_ENGINES_KEPT_ON_PAGES]).toEqual([]);
  });

  it('a highlight page is indexable and its own canonical', async () => {
    state.page = pageWith(HL_ID);
    const m = await enMetadata(props(HL_ID));
    expect(m.robots).toEqual({ index: true, follow: true });
    expect(m.alternates?.canonical).toBe(`/book/de-alchimia/page/${HL_ID}`);
  });

  it('any other page is `noindex, follow` and names the book', async () => {
    state.page = pageWith(OTHER_ID);
    const m = await enMetadata(props(OTHER_ID));
    expect(m.robots).toEqual({ index: false, follow: true });
    expect(m.alternates?.canonical).toBe('/book/de-alchimia');
  });

  it('a localized twin is `noindex, follow` and names its book in that language, highlight page or not', async () => {
    for (const id of [HL_ID, OTHER_ID]) {
      state.page = pageWith(id);
      const m = await esMetadata(props(id));
      expect(m.robots, id).toEqual({ index: false, follow: true });
      expect(m.alternates?.canonical, id).toBe('/es/book/de-alchimia');
      expect(m.alternates?.languages, id).toBeUndefined();
    }
  });

  it('a reading room keeps indexable pages naming the book, even when its id lookup failed (#620)', async () => {
    for (const ctx of [{ id: 't1', slug: 'bph', isEmbedded: false, source: 'subdomain' }, { id: null, slug: 'bph', isEmbedded: false, source: 'subdomain' }]) {
      state.ctx = ctx;
      state.page = pageWith(HL_ID);
      const m = await enMetadata(props(HL_ID));
      expect(m.robots, String(ctx.id)).toEqual({ index: true, follow: true });
      expect(m.alternates?.canonical, String(ctx.id)).toBe('/book/de-alchimia');
    }
  });
});

describe('both states, through readerPageSeo (what the layouts call)', () => {
  const base = { bookPath: 'de-alchimia', urlId: 'de-alchimia', tenant: false };
  const at = (lang: string, id: string, kept?: readonly string[]) =>
    readerPageSeo({ ...base, lang, ownId: id, urlPageId: id, ...(kept ? { kept } : {}) });

  it('shipped (empty): only the English highlight page is indexable; the others name the book and are noindex', () => {
    for (const kept of [undefined, []]) {
      expect(at('en', HL_ID, kept)).toEqual({ index: true, canonical: `/book/de-alchimia/page/${HL_ID}` });
      expect(at('en', OTHER_ID, kept)).toEqual({ index: false, canonical: '/book/de-alchimia' });
      for (const lang of ['es', 'la', 'nl', 'zh']) {
        expect(at(lang, HL_ID, kept), lang).toEqual({ index: false, canonical: `/${lang}/book/de-alchimia` });
        expect(at(lang, OTHER_ID, kept), lang).toEqual({ index: false, canonical: `/${lang}/book/de-alchimia` });
      }
    }
  });

  it('with Googlebot and bingbot named again: every page indexable, a twin its own canonical with hreflang', () => {
    expect(at('en', HL_ID, NAMED)).toEqual({ index: true, canonical: `/book/de-alchimia/page/${HL_ID}` });
    expect(at('en', OTHER_ID, NAMED)).toEqual({ index: true, canonical: '/book/de-alchimia' });
    for (const id of [HL_ID, OTHER_ID]) {
      const path = `/book/de-alchimia/page/${id}`;
      expect(at('es', id, NAMED), id).toEqual({ index: true, canonical: `/es${path}`, languages: { en: path, es: `/es${path}`, 'x-default': path } });
    }
  });

  it('a reading room is unaffected by the list in either state', () => {
    for (const kept of [NAMED, []]) {
      expect(readerPageSeo({ ...base, tenant: true, lang: 'en', ownId: HL_ID, urlPageId: HL_ID, kept }))
        .toEqual({ index: true, canonical: '/book/de-alchimia' });
      expect(readerPageIndexable({ lang: 'es', tenant: true, pageId: OTHER_ID, kept })).toBe(true);
    }
  });

  it('JSON-LD follows robots: readerPageIndexable is the same answer', () => {
    for (const kept of [NAMED, []]) {
      for (const lang of ['en', 'es']) {
        for (const id of [HL_ID, OTHER_ID]) {
          expect(readerPageIndexable({ lang, tenant: false, pageId: id, kept }), `${lang} ${id} ${kept.length}`)
            .toBe(at(lang, id, kept).index);
        }
      }
    }
  });
});
