import { describe, expect, it } from 'vitest';
import { epubFromShelf, mergeArticleEpubs } from '@/app/articles/article-epubs';

const colour = { url: 'https://images.sourcelibrary.org/article-epubs/sacred-baths-6457896e.epub', mb: 10, built: '2026-11-13T04:58:16Z' };
const eink = { url: 'https://images.sourcelibrary.org/article-epubs/sacred-baths-bw-f8278c03.epub', mb: 4.6 };
const old = {
  colour: { href: 'https://images.sourcelibrary.org/article-epubs/sacred-baths-dabca65a.epub', mb: 10 },
  eink: { href: 'https://images.sourcelibrary.org/article-epubs/sacred-baths-bw-54d4c396.epub', mb: 4 },
};

describe('article EPUB links: shelf manifest first, posts.ts as fallback', () => {
  it('the manifest entry for the slug replaces the hand-copied links', () => {
    const out = mergeArticleEpubs([{ slug: 'sacred-baths', epub: old }], {
      books: [{ slug: 'sacred-baths', title: 'Sacred Baths', colour, eink }],
    });
    expect(out['sacred-baths']).toEqual({ colour: { href: colour.url, mb: 10 }, eink: { href: eink.url, mb: 4.6 } });
  });

  it('no manifest (unreadable, unconfigured) keeps posts.ts', () => {
    expect(mergeArticleEpubs([{ slug: 'sacred-baths', epub: old }], null)).toEqual({ 'sacred-baths': old });
  });

  it('a manifest without the article keeps posts.ts, and other books do not leak in', () => {
    const out = mergeArticleEpubs([{ slug: 'sacred-baths', epub: old }, { slug: 'no-epub' }], {
      books: [{ slug: 'some-other-book', title: 'Other', colour }],
    });
    expect(out).toEqual({ 'sacred-baths': old });
  });

  it('an article with no epub in posts.ts gets one from the manifest', () => {
    const out = mergeArticleEpubs([{ slug: 'new-essay' }], { books: [{ slug: 'new-essay', title: 'New', colour }] });
    expect(out['new-essay']).toEqual({ colour: { href: colour.url, mb: 10 } });
  });

  it('an e-ink-only book links the e-ink file as the EPUB and offers no second link', () => {
    expect(epubFromShelf({ slug: 'x', title: 'X', eink })).toEqual({ colour: { href: eink.url, mb: 4.6 } });
  });

  it('a manifest entry with no file falls back to posts.ts', () => {
    const out = mergeArticleEpubs([{ slug: 'sacred-baths', epub: old }], { books: [{ slug: 'sacred-baths', title: 'S' }] });
    expect(out['sacred-baths']).toEqual(old);
  });
});
