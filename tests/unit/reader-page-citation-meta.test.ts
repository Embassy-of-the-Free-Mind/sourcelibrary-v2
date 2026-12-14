import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Reader pages carry citation_* tags so a reference manager can save one page
 * with its book, author and page (#8161), and they say what the Cite panel on the
 * page says (#2181). Each case here is a claim we must not make: a holder as
 * author, a scan index as a printed page, our translation under the original's
 * year, our links in a partner's reading room.
 */
const state = vi.hoisted(() => ({
  ctx: null as null | { id?: string; slug?: string; source?: string },
  book: {} as Record<string, unknown>,
  page: {} as Record<string, unknown>,
}));

vi.mock('@/lib/tenant-context', () => ({ getTenantContext: async () => state.ctx }));
vi.mock('@/app/book/[id]/page/[pageId]/page-data', () => ({
  getPageData: async () => ({ book: state.book, page: state.page }),
  getTrimmedPageId: async () => null,
}));

import { generateMetadata } from '@/app/book/[id]/page/[pageId]/layout';

const PAGE_ID = '69b4d647853c26e0d1560695';
const tags = async () => {
  const meta = await generateMetadata({
    params: Promise.resolve({ id: 'de-secretis', pageId: PAGE_ID }),
    children: null,
  });
  return (meta.other ?? {}) as Record<string, string>;
};

beforeEach(() => {
  state.ctx = null;
  state.book = {
    id: '69b4d647853c26e0d1560632',
    slug: 'de-secretis',
    title: 'De secretis antimonii liber unus',
    display_title: 'On the Secrets of Antimony',
    place_published: 'Basel',
    publisher: 'Peter Perna',
    author: 'Suchten, Alexander von',
    published: '1570',
    language: 'Latin',
  };
  state.page = { id: PAGE_ID, page_number: 99, printed_page: { label: '97' }, translation: { data: 'Of antimony.', updated_at: '2026-03-14T00:00:00Z' } };
});

describe('reader page citation tags', () => {
  it('describes our translation, and names the printing it was made from', async () => {
    const t = await tags();
    expect(t).toMatchObject({
      citation_title: 'On the Secrets of Antimony',
      citation_author: 'Suchten, Alexander von',
      citation_publication_date: '2026',
      citation_publisher: 'Source Library',
      citation_language: 'English',
      citation_firstpage: '97',
      citation_fulltext_html_url: `https://sourcelibrary.org/book/de-secretis/page/${PAGE_ID}`,
      'DC.title': 'On the Secrets of Antimony',
      'DC.title.alternative': 'De secretis antimonii liber unus',
      'DC.contributor': 'Source Library (translator)',
      'DC.date': '2026',
      'DC.source': 'De secretis antimonii liber unus, the edition Basel: Peter Perna, 1570',
    });
    expect(t.citation_public_url).toMatch(/^https:\/\/sourcelibrary\.org\/q\//);
  });

  it('gives the original edition, and no translator, on a page we only transcribed', async () => {
    state.page = { id: PAGE_ID, page_number: 99 };
    const t = await tags();
    expect(t).toMatchObject({ citation_publication_date: '1570', citation_publisher: 'Peter Perna', citation_language: 'Latin' });
    expect(t).not.toHaveProperty(['DC.contributor']);
    expect(t).not.toHaveProperty(['DC.source']);
  });

  it('never gives a scan index as the printed page', async () => {
    state.page = { ...state.page, printed_page: undefined };
    expect(await tags()).not.toHaveProperty('citation_firstpage');
  });

  it('never gives a year it cannot assert', async () => {
    state.book = { ...state.book, published: '16th century' };
    state.page = { id: PAGE_ID, page_number: 99 };
    expect(await tags()).not.toHaveProperty('citation_publication_date');
  });

  it("never gives the original's year to a translation whose date we do not hold", async () => {
    state.page = { id: PAGE_ID, page_number: 99, translation: { data: 'Of antimony.' } };
    expect(await tags()).not.toHaveProperty('citation_publication_date');
  });

  it('does not name a holding institution as the author', async () => {
    state.book = { ...state.book, author: 'Thadrak Temple' };
    const t = await tags();
    expect(t).not.toHaveProperty('citation_author');
    expect(t).not.toHaveProperty(['DC.creator']);
    expect(t['DCTERMS.provenance']).toContain('Thadrak Temple');
  });

  it("names the partner's own host, and only that, in a partner reading room", async () => {
    state.ctx = { id: 'tenant-1', slug: 'bph', source: 'subdomain' };
    const t = await tags();
    expect(t.citation_fulltext_html_url).toBe(`https://bph.sourcelibrary.org/book/de-secretis/page/${PAGE_ID}`);
    expect(t.citation_public_url).toMatch(/^https:\/\/bph\.sourcelibrary\.org\/q\//);
    expect(JSON.stringify(t)).not.toContain('//sourcelibrary.org');
  });

  it.each(['embed-path', 'path', 'referer', 'header', 'query'])(
    'writes no tags in a tenant context from %s, which could link out of a partner frame',
    async source => {
      state.ctx = { id: 'tenant-1', slug: 'bph', source };
      expect(await tags()).toEqual({});
    },
  );
});
