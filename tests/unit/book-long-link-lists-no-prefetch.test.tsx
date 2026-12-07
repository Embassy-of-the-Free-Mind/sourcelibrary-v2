/**
 * The book landing page's long same-book link lists do not prefetch (#1258).
 *
 * Opening the Index or the Contents of a long book put up to a few hundred page links in the
 * viewport, and Next's <Link> prefetched each one: an RSC request, a box render each. On
 * 27 November one reader's open Contents sent 212 of them; over 6.75 hours, links from a book
 * page to its own pages were about a third of all RSC requests the web boxes answered, and
 * almost none was followed. These lists now pass `prefetch={false}`; a click still navigates.
 *
 * The test renders the real components with next/link replaced by an <a> that records the
 * `prefetch` prop it was given, so a list that drops the prop (or sets it back to the default)
 * goes red.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/link', () => ({
  default: ({ href, prefetch, children, ...rest }: { href: string; prefetch?: boolean | null; children: React.ReactNode }) => (
    <a href={href} data-prefetch={prefetch === undefined ? 'default' : String(prefetch)} {...rest}>{children}</a>
  ),
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({}),
  usePathname: () => '/book/test-book',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}));

// ChaptersDropdown renders its links only once opened; start it open.
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, useState: <T,>(init: T) => (init === false ? [true as unknown as T, () => {}] : actual.useState(init)) };
});

import BookIndex from '@/components/book/BookIndex';
import ChaptersDropdown from '@/components/book/ChaptersDropdown';

function links(html: string): { href: string; prefetch: string }[] {
  return [...html.matchAll(/<a href="([^"]*)" data-prefetch="([^"]*)"/g)].map((m) => ({ href: m[1], prefetch: m[2] }));
}

describe('book landing link lists (#1258)', () => {
  it('BookIndex: every page link has prefetch off', () => {
    const entries = Array.from({ length: 30 }, (_, i) => ({
      term: `term ${String(i).padStart(2, '0')}`,
      pages: [i + 1, i + 2, i + 3],
      type: 'term' as const,
    }));
    const html = renderToStaticMarkup(
      <BookIndex entries={entries} bookSlug="test-book" pageIdByNumber={{ 1: 'p1', 2: 'p2' }} totalPages={400} />,
    );
    const found = links(html);
    expect(found.length).toBe(90);
    expect(found.some((l) => l.href === '/book/test-book/page/p1')).toBe(true);
    expect(found.filter((l) => l.prefetch !== 'false')).toEqual([]);
  });

  it('BookIndex embedded: no page links at all (unchanged)', () => {
    const html = renderToStaticMarkup(
      <BookIndex entries={[{ term: 'a', pages: [1, 2], type: 'term' }]} bookSlug="test-book" totalPages={400} isEmbedded />,
    );
    expect(links(html)).toEqual([]);
  });

  it('ChaptersDropdown: every chapter link has prefetch off', () => {
    const chapters = Array.from({ length: 12 }, (_, i) => ({ title: `Chapter ${i + 1}`, pageNumber: i * 10 + 1, level: 1 }));
    const html = renderToStaticMarkup(<ChaptersDropdown chapters={chapters} bookSlug="test-book" />);
    const found = links(html);
    expect(found.length).toBe(12);
    expect(found[0].href).toBe('/book/test-book/page-number/1');
    expect(found.filter((l) => l.prefetch !== 'false')).toEqual([]);
  });
});
