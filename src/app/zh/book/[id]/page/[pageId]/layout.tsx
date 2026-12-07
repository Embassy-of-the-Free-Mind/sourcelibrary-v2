import type { Metadata } from 'next';
import BaseLayout, { generateMetadata as baseMetadata } from '@/app/book/[id]/page/[pageId]/layout';

// Chinese twin of the reader segment (#6254, #6382). Same shell, same existence gate,
// same data; only the URL identity differs — canonical under /zh with hreflang
// twins. The reader client derives its language and its URL prefix from the
// /zh pathname, and opens on the Chinese transcription rather than the English.
// Segment config must be a static literal (Next parses it at build time) —
// keep in step with src/app/book/[id]/page/[pageId]/layout.tsx.
export const preferredRegion = 'fra1';

interface LayoutProps {
  children: React.ReactNode;
  params: Promise<{ id: string; pageId: string }>;
}

export async function generateMetadata(props: LayoutProps): Promise<Metadata> {
  const base = await baseMetadata({ ...props, lang: 'zh' });
  // robots, canonical and the hreflang alternates come from the base layout
  // (readerPageSeo in src/lib/single-page-crawlers.ts): this twin is its own canonical
  // while Googlebot and bingbot keep single pages, noindex once they do not (#1158).
  return {
    ...base,
    openGraph: { ...(base.openGraph || {}), locale: 'la_VA' },
  };
}

export default async function LaReaderLayout(props: LayoutProps) {
  // `lang='zh'` is what makes the base layout enforce the localized-URL promise:
  // a book that is not written in Chinese 307s to the English reader.
  return BaseLayout({ ...props, lang: 'zh' });
}
