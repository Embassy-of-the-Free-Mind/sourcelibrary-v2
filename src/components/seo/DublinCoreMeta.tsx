/**
 * Dublin Core meta tags for book pages.
 * Renders <meta name="DC.*"> and <link rel="schema.DCTERMS"> in the page head.
 * Makes book metadata discoverable by library crawlers and aggregators.
 *
 * Who wrote, translated, printed and licensed the book is decided in
 * src/lib/citation-tags.ts and passed in as `tags`; this adds what a citation
 * does not carry.
 */
import type { MetaTags } from '@/lib/citation-tags';

interface DublinCoreMetaProps {
  tags: MetaTags;
  description?: string;
  categories?: string[];
  keywords?: string[];
  source?: string; // source library URL
  pageCount?: number;
  ustcSn?: string;
  /** The DOI address to cite this book by (Signposting `cite-as`). */
  citeAs?: string;
}

export default function DublinCoreMeta({ tags, description, categories, keywords, source, pageCount, ustcSn, citeAs }: DublinCoreMetaProps) {
  return (
    <>
      <link rel="schema.DC" href="http://purl.org/dc/elements/1.1/" />
      <link rel="schema.DCTERMS" href="http://purl.org/dc/terms/" />
      {/* React places a <link> in the document head wherever it is rendered. */}
      {citeAs && <link rel="cite-as" href={citeAs} />}
      {Object.entries(tags).flatMap(([name, value]) => [value].flat().map((content, i) => (
        <meta key={`${name}-${i}`} name={name} content={content} />
      )))}
      {description && <meta name="DC.description" content={description} />}
      {categories?.map((cat, i) => (
        <meta key={`cat-${i}`} name="DC.subject" content={cat} />
      ))}
      {keywords?.map((kw, i) => (
        <meta key={`kw-${i}`} name="DC.subject" content={kw} />
      ))}
      {source && <meta name="DC.source" content={source} />}
      {pageCount && <meta name="DC.format" content={`${pageCount} pages`} />}
      {ustcSn && <meta name="DC.identifier" content={`USTC:${ustcSn}`} />}
    </>
  );
}
