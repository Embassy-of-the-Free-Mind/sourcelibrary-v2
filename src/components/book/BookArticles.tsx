import Link from 'next/link';
import { posts } from '@/app/articles/posts';
import { articlesForBook } from '@/lib/article-links';

/**
 * "Articles that quote this book": a reverse link from the book page to the
 * /articles pieces that cite it, so a reader of the book finds the essay and
 * the article's authority reaches the book. Static lookup (generated
 * article-books.json, inverted); no database call. Renders nothing if no
 * article cites the book.
 */
export default function BookArticles({ refs }: { refs: Array<string | undefined | null> }) {
  const found = articlesForBook(refs)
    .map((slug) => posts.find((p) => p.slug === slug))
    .filter((p): p is (typeof posts)[number] => !!p);
  if (!found.length) return null;
  return (
    <section id="articles" style={{ background: 'linear-gradient(180deg, #fdfcf9 0%, #f8f2ea 100%)' }} className="py-14 border-t border-[#e6e0d3] scroll-mt-4">
      <div className="max-w-[var(--container-wide)] mx-auto px-6 md:px-12">
        <h2 className="font-serif font-medium text-2xl md:text-[28px] mb-4" style={{ color: '#2b2620' }}>
          Articles that quote this book
        </h2>
        <ul className="space-y-3">
          {found.map((p) => (
            <li key={p.slug}>
              <Link href={`/articles/${p.slug}`} className="font-serif text-lg underline decoration-[#d9cfae] underline-offset-4 hover:decoration-[#2b2620]" style={{ color: '#2b2620' }}>
                {p.title}
              </Link>
              <p className="text-sm md:text-[15px]" style={{ color: '#8a8170' }}>{p.summary}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
