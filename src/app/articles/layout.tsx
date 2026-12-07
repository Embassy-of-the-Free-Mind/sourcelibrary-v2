import BlogTableOfContents from '@/components/blog/BlogTableOfContents';
import BlogShareButton from '@/components/blog/BlogShareButton';
import NoteFooter from '@/components/blog/NoteFooter';
import ArticleExtras, { ArticleBooksHere } from './ArticleExtras';
import ArticleLightbox from './ArticleLightbox';
import ArticleEnd from './ArticleEnd';
import { getArticleEpubs } from './article-epubs-server';

export default async function BlogLayout({ children }: { children: React.ReactNode }) {
  // The EPUB links come from the shelf manifest (cached an hour), so a rebuilt book needs no commit.
  const epubs = await getArticleEpubs();
  return (
    <>
      <div className="article-page">{children}</div>
      <ArticleEnd epubs={epubs} />
      <ArticleBooksHere />
      <NoteFooter />
      <ArticleExtras />
      <BlogTableOfContents />
      <BlogShareButton />
      <ArticleLightbox />
    </>
  );
}
