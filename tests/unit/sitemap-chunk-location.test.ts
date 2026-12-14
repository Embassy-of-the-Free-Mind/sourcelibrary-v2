/**
 * The sitemap indexes list each chunk at the site root (#1092). A chunk at
 * /sitemap/N.xml may only list URLs under /sitemap/ (Google's location rule), and
 * Googlebot fetched none of them in 30 days. These pin the listed URL and the
 * rewrite that serves it.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// Next's own copy, the one that applies next.config.ts rewrites.
import { match, compile } from 'next/dist/compiled/path-to-regexp';
import { BOOKS_PER_CHUNK, PRIORITY_BOOK_CHUNK_ID, chunkUrl } from '../../src/lib/sitemap-index';

const config = readFileSync(join(__dirname, '../../next.config.ts'), 'utf8');

describe('sitemap chunk URLs (#1092)', () => {
  it('lists every chunk directly under the site root', () => {
    for (const id of [0, 1, 15, 3000, 4053]) {
      const url = new URL(chunkUrl(id));
      expect(url.origin).toBe('https://sourcelibrary.org');
      expect(url.pathname).toBe(`/sitemap-${id}.xml`);
      expect(url.pathname.lastIndexOf('/')).toBe(0);
    }
  });

  it('next.config.ts rewrites the root URL onto the /sitemap/N.xml route', () => {
    const m = config.match(/source: '(\/sitemap-:id[^']*)', destination: '([^']*)'/);
    expect(m).not.toBeNull();
    const source = m![1].replace(/\\\\/g, '\\');
    const matcher = match(source);
    const toDest = compile(m![2]);
    for (const id of [0, 1, 15, 3000, 4053]) {
      const hit = matcher(new URL(chunkUrl(id)).pathname);
      expect(hit).not.toBe(false);
      expect(toDest((hit as { params: Record<string, string> }).params)).toBe(`/sitemap/${id}.xml`);
    }
    // The core index keeps its own route.
    expect(matcher('/sitemap-core.xml')).toBe(false);
    expect(matcher('/sitemap-index')).toBe(false);
  });

  it('the priority-books chunk id cannot collide with a book or highlight chunk', () => {
    // Book chunks are 2..(1 + count/BOOKS_PER_CHUNK); 900 leaves room for ~4.5M books.
    expect(PRIORITY_BOOK_CHUNK_ID).toBeGreaterThan(1 + 1_000_000 / BOOKS_PER_CHUNK);
    expect(PRIORITY_BOOK_CHUNK_ID).toBeLessThan(1000);
  });
});
