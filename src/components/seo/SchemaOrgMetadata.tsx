import { Book, TranslationEdition } from '@/lib/types';
import { CONTENT_LICENSE } from '@/lib/license-info';
import { BASE_URL, getLicenseUrl, imageRightsFields } from './schema-utils';
import { formatAuthor } from '@/lib/utils';
import { jsonLdHtml } from '@/lib/json-ld';
import { bookNodeId, bookTranslationNodeId, personNodeId, workNodeId } from '@/lib/jsonld';
import { canonWorkForWorkId } from '@/lib/canon-works';
import { institutionalByline, bylineClaimsAuthorship } from '@/lib/corporate-bylines';
import { resolveImprintPlace } from '@/lib/imprint';
import { toLanguageCodes, toBcp47 } from '@/lib/language-normalize';
import type { BookPassage } from '@/lib/book-opening-passage';
import { isUnreviewedMachineTranslation, textProducedAt, translationCorpus } from '@/lib/text-provenance';
import { citableUstcId } from '@/lib/ustc-citation';
import { citedAsOurTranslation } from '@/lib/citation';

/**
 * `inLanguage` as schema.org asks for it: IETF BCP 47 tags ("la", "grc"), not our display label
 * ("Latin"). A label the vocabulary cannot resolve in full is passed through unchanged: a name is a
 * weaker answer than a code, and a guessed code is a wrong one (#103).
 */
export function schemaInLanguage(label: string | null | undefined): string | string[] | undefined {
  if (!label) return undefined;
  const { codes, unresolved } = toLanguageCodes(label);
  const tags = codes.map((c) => toBcp47(c));
  if (!codes.length || unresolved.length || tags.some((t) => !t)) return label;
  return tags.length === 1 ? (tags[0] as string) : (tags as string[]);
}

/**
 * `sameAs` URIs for the edition: its USTC record and its Wikidata EDITION item (#1653).
 * The Wikidata id is emitted only for a book with pages: artwork records carry `wikidata_id` too,
 * from importers that were never checked against the item (#1344), and a wrong `sameAs` tells a
 * search engine two different things are the same.
 */
export function editionSameAs(book: Pick<Book, 'ustc_id' | 'edition_external_ids' | 'wikidata_id' | 'pages_count'>): string[] {
  const out: string[] = [];
  // USTC only when verified as this edition (#1685): an unverified number is
  // another printing or another work about a third of the time.
  const ustcId = citableUstcId(book);
  if (ustcId) out.push(`https://www.ustc.ac.uk/editions/${ustcId}`);
  if (book.wikidata_id && /^Q\d+$/.test(book.wikidata_id) && (book.pages_count ?? 0) > 0) {
    out.push(`https://www.wikidata.org/wiki/${book.wikidata_id}`);
  }
  return out;
}

interface SchemaOrgMetadataProps {
  book: Book;
  pageCount: number;
  translatedCount: number;
  currentEdition?: TranslationEdition;
  baseUrl?: string;
  /** Current page number if viewing a specific page */
  currentPage?: number;
  /** The book's summary as the front page shows it (#1329): emitted as the Book's `abstract`. */
  abstract?: string | null;
  /** The book's contents as the front page lists them (#1329): emitted as the Book's `hasPart`. */
  contents?: SchemaChapter[];
  /** The passages the front page quotes (#1329): emitted as `Quotation`s of the translation. */
  quotations?: SchemaQuotation[];
}

/** One row of the Contents list, with the address the front page links it to. */
export interface SchemaChapter {
  name: string;
  /** The title as printed, when the shown name is an English gloss of it. */
  originalName?: string;
  pageNumber?: number;
  /** Absolute URL (chapter page or reader page), as the front page links it. */
  url?: string;
}

/** A passage the front page quotes, with the page it stands on and who translated it. */
export interface SchemaQuotation {
  /** The English, verbatim as shown on the front page. */
  text: string;
  /** The original-language paragraphs it translates, when the picker paired them. */
  original: string | null;
  pageNumber: number;
  /** Absolute URL of the page the passage links to: the citation address. */
  url: string;
  /** Who made the English: a published corpus (people), or Source Library's own translation. */
  translation:
    | { kind: 'corpus'; name: string }
    | { kind: 'ours'; reviewed: boolean; producedAt: string | null }
    | { kind: 'unknown' };
}

/** Contents rows past this many are left out of the JSON-LD (the page still lists them all). */
const MAX_SCHEMA_CHAPTERS = 200;

/**
 * The front page's passages as the JSON-LD carries them (#1329): the same English the reader sees
 * (book-opening-passage.ts already chose and cleaned it), the page it links to, and the same
 * provenance the passage's own line states (text-provenance.ts), so no surface says more than
 * another.
 */
export function schemaQuotationsFromPassages(
  passages: BookPassage[],
  hrefFor: (p: BookPassage) => string,
  baseUrl: string = BASE_URL,
): SchemaQuotation[] {
  return passages
    .map((p): SchemaQuotation | null => {
      const text = p.paragraphs.map((x) => x.en).filter(Boolean).join('\n\n').trim();
      if (!text) return null;
      const originals = p.paragraphs.map((x) => x.original);
      const original = originals.every((o): o is string => !!o) ? originals.join('\n\n').trim() || null : null;
      const corpus = translationCorpus(p.page);
      const href = hrefFor(p);
      const produced = textProducedAt(p.page, 'translation');
      return {
        text,
        original,
        pageNumber: p.pageNumber,
        url: href.startsWith('http') ? href : `${baseUrl}${href}`,
        translation: corpus
          ? { kind: 'corpus', name: corpus.name }
          : p.page.translation?.model
            ? {
                kind: 'ours',
                reviewed: !isUnreviewedMachineTranslation(p.page),
                producedAt: produced ? produced.toISOString().slice(0, 10) : null,
              }
            : { kind: 'unknown' },
      };
    })
    .filter((q): q is SchemaQuotation => q !== null);
}

/**
 * Generates Schema.org JSON-LD metadata for Google Scholar and search engines.
 * See: https://schema.org/Book, https://schema.org/ScholarlyArticle
 */
export default function SchemaOrgMetadata({
  book,
  pageCount,
  translatedCount,
  currentEdition,
  baseUrl = BASE_URL,
  currentPage,
  abstract,
  contents,
  quotations,
}: SchemaOrgMetadataProps) {
  // Canonical book path segment (slug preferred for SEO)
  const bookPath = book.slug || book.id;
  // Whether the page declares an English translation of ours: the line the Cite menu, the
  // Scholar and Dublin Core tags and the OAI feed draw (v3#2273). Before, one translated page
  // of 400 declared a `workTranslation` while the tags on the same page cited the printing.
  const ourTranslation = citedAsOurTranslation({ pages_translated: translatedCount, pages_count: pageCount });

  // Composition date from source work timeline (if available)
  const compositionLayer = book.source_work_dates?.find(l => l.type === 'composition');

  const cleanAuthor = formatAuthor(book.author).name || book.author;
  // The author's node is the SAME URI their author page declares (personNodeId),
  // so the graph joins this book to that person, their VIAF/Wikidata/GND links
  // and their other books. Only `author_id` — the thesaurus link — earns an @id:
  // a slug made from the byline can name the wrong person ("Thomas", #4318), and
  // an encyclopedia URL built from the name (the old @id) broke on any rename.
  const authorPageUrl = book.author_id ? `${baseUrl}/author/${book.author_id}` : undefined;

  /**
   * `author` USED TO BE EMITTED AS `Person` UNCONDITIONALLY, which told search
   * engines that Thadrak Temple is a human being who wrote the Tantra
   * collection — 142 books — and the same of the Council of Trent, the Indian
   * Hemp Drugs Commission and the Bible societies. That is #3483's defect
   * (institutions rendered as schema.org `Person`) reappearing here, reached
   * through `books.author` rather than through the thesaurus.
   *
   * Two independent corrections, because they are two different mistakes:
   *   - an organisation is an `Organization`, never a `Person`; and
   *   - a HOLDER or an ISSUER did not write the book, so no `author` should be
   *     asserted for it at all. A monastery that keeps a manuscript is
   *     provenance; the volume itself is a collective work with no one author.
   * A hand-typed corporate author (a council's own canons) keeps its `author`
   * slot and only changes @type.
   */
  const institutional = institutionalByline(book.author);
  const authorNode = cleanAuthor && bylineClaimsAuthorship(book.author)
    ? {
        '@type': institutional ? 'Organization' : 'Person',
        name: cleanAuthor,
        ...(authorPageUrl && book.author_id && {
          '@id': personNodeId(book.author_id),
          url: authorPageUrl,
        }),
      }
    : undefined;
  // A holder/issuer still belongs in the record — just not as the author.
  const provenanceNode = institutional && !bylineClaimsAuthorship(book.author)
    ? { '@type': 'Organization', name: cleanAuthor }
    : undefined;

  // Original work metadata
  const originalWork = {
    '@type': 'Book',
    '@id': bookNodeId(book.id),
    url: `${baseUrl}/book/${bookPath}`,
    name: book.title,
    // The work this edition is an example of — the same node /work/<key> declares,
    // so every edition and translation of the Corpus Hermeticum joins up.
    ...(book.work_id && {
      exampleOfWork: {
        '@id': workNodeId(canonWorkForWorkId(book.work_id)?.slug ?? book.work_id),
        url: `${baseUrl}/work/${encodeURIComponent(canonWorkForWorkId(book.work_id)?.slug ?? book.work_id)}`,
      },
    }),
    ...(authorNode && { author: authorNode }),
    ...(provenanceNode && institutional?.role === 'holder' && { provider: provenanceNode }),
    ...(provenanceNode && institutional?.role !== 'holder' && { publisher: provenanceNode }),
    ...(schemaInLanguage(book.language) !== undefined && { inLanguage: schemaInLanguage(book.language) }),
    // The English translation we serve of this edition (#103), on the Cite menu's line: from a
    // tenth of its pages, not from one (v3#2273, `citedAsOurTranslation`).
    ...(ourTranslation && { workTranslation: { '@id': bookTranslationNodeId(book.id) } }),
    ...(book.published && { datePublished: book.published }),
    ...(compositionLayer && { dateCreated: compositionLayer.date_display }),
    ...(book.publisher && {
      publisher: {
        '@type': 'Organization',
        name: book.publisher,
      },
    }),
    // Family resolver (#4043) — the place may live in a sibling column.
    ...(resolveImprintPlace(book) && {
      locationCreated: {
        '@type': 'Place',
        name: resolveImprintPlace(book)!.display,
      },
    }),
    ...(citableUstcId(book) && {
      identifier: {
        '@type': 'PropertyValue',
        propertyID: 'USTC',
        value: citableUstcId(book),
      },
    }),
    // The same edition elsewhere, as URIs a knowledge graph can join on: the
    // Universal Short Title Catalogue, and the Wikidata EDITION item that
    // shares this scan or USTC record (books.wikidata_id, #1653).
    ...(editionSameAs(book).length > 0 && { sameAs: editionSameAs(book) }),
    ...(pageCount > 0 && { numberOfPages: pageCount }),
    ...((book.thumbnail_blob || book.thumbnail) && {
      image: book.thumbnail_blob || book.thumbnail,
      thumbnailUrl: book.thumbnail_blob || book.thumbnail,
    }),
    ...(book.categories && book.categories.length > 0 && {
      genre: book.categories,
      about: book.categories.map(c => ({ '@type': 'Thing', name: c })),
    }),
    // What the book is about and what is in it, as the front page says (#1329): an answer engine
    // reads these without having to find them in the page's prose.
    ...(abstract?.trim() && { abstract: abstract.trim() }),
    ...(contents?.length && {
      hasPart: contents.slice(0, MAX_SCHEMA_CHAPTERS).map((c, i) => ({
        '@type': 'Chapter',
        name: c.name,
        ...(c.originalName && c.originalName !== c.name && { alternateName: c.originalName }),
        position: i + 1,
        ...(typeof c.pageNumber === 'number' && { pageStart: c.pageNumber }),
        ...(c.url && { url: c.url }),
      })),
    }),
    usageInfo: `${baseUrl}/licensing`,
    ...imageRightsFields(book.image_source, {
      published: book.published,
      licensePage: `${baseUrl}/book/${bookPath}`,
    }),
  };

  // The translator is Source Library, as the Cite menu and the DOI record say (#2181, #2265).
  // An edition's model entries ("Google Gemini") are not named as translator or author;
  // the people and bodies an edition lists (an editor, a partner) stay, as contributors.
  const SOURCE_LIBRARY = { '@type': 'Organization' as const, name: 'Source Library', url: baseUrl };
  const editionContributors = (currentEdition?.contributors ?? [])
    .filter(c => c.type !== 'ai' && c.name?.trim() && c.name.trim() !== 'Source Library')
    .map(c => ({
      '@type': c.type === 'org' ? 'Organization' as const : 'Person' as const,
      name: c.name,
      ...(c.orcid && { identifier: `https://orcid.org/${c.orcid}` }),
      ...(c.affiliation && { affiliation: { '@type': 'Organization' as const, name: c.affiliation } }),
    }));

  // Translation metadata (if we have translations)
  const translationWork = ourTranslation ? {
    '@type': 'CreativeWork',
    '@id': bookTranslationNodeId(book.id),
    name: `English Translation of ${book.display_title || book.title}`,
    url: `${baseUrl}/book/${bookPath}`,
    translationOfWork: { '@id': bookNodeId(book.id) },
    inLanguage: 'en',
    isAccessibleForFree: true,
    translator: SOURCE_LIBRARY,
    ...(editionContributors.length > 0 && { contributor: editionContributors }),
    ...(currentEdition && {
      version: currentEdition.version,
      datePublished: currentEdition.published_at
        ? new Date(currentEdition.published_at).toISOString().split('T')[0]
        : undefined,
      ...(currentEdition.doi && {
        identifier: {
          '@type': 'PropertyValue',
          propertyID: 'DOI',
          value: currentEdition.doi,
        },
        sameAs: `https://doi.org/${currentEdition.doi}`,
      }),
    }),
    // Translations/OCR default to the site-wide CC BY-NC-SA license; a published
    // edition's own license (which may differ, e.g. CC0 on Zenodo) wins.
    license:
      (currentEdition?.license && getLicenseUrl(currentEdition.license)) ||
      CONTENT_LICENSE.url,
    usageInfo: `${baseUrl}/licensing`,
    provider: {
      '@type': 'Organization',
      name: 'Source Library',
      url: baseUrl,
    },
    // The passages the front page quotes, each with the page to cite and who made its English
    // (#1329). The original it translates rides along as `isBasedOn`.
    ...(quotations?.length && {
      hasPart: quotations.map((q) => schemaQuotation(q, book.language)),
    }),
  } : null;

  // Main page metadata
  const pageUrl = currentPage
    ? `${baseUrl}/book/${bookPath}/page/${currentPage}`
    : `${baseUrl}/book/${bookPath}`;

  const webPage = {
    '@type': 'WebPage',
    '@id': pageUrl,
    name: currentPage
      ? `${book.display_title || book.title} - Page ${currentPage}`
      : book.display_title || book.title,
    description: getDescription(book, translatedCount, pageCount),
    url: pageUrl,
    mainEntity: translationWork ? { '@id': bookTranslationNodeId(book.id) } : { '@id': bookNodeId(book.id) },
    ...((book.thumbnail_blob || book.thumbnail) && { thumbnailUrl: book.thumbnail_blob || book.thumbnail }),
  };

  // Breadcrumb navigation
  // Insert primary collection as intermediate level when available
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const collections = (book as any).collections as string[] | undefined;
  const primaryCollection = collections?.[0];
  const primaryCollectionName = primaryCollection
    ? primaryCollection.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
    : undefined;

  const breadcrumbItems: Array<{ '@type': string; position: number; name: string; item: string }> = [
    {
      '@type': 'ListItem',
      position: 1,
      name: 'Home',
      item: baseUrl,
    },
  ];

  let nextPosition = 2;

  if (primaryCollection && primaryCollectionName) {
    breadcrumbItems.push({
      '@type': 'ListItem',
      position: nextPosition++,
      name: primaryCollectionName,
      item: `${baseUrl}/collections/${primaryCollection}`,
    });
  }

  breadcrumbItems.push({
    '@type': 'ListItem',
    position: nextPosition++,
    name: book.display_title || book.title,
    item: `${baseUrl}/book/${bookPath}`,
  });

  // Add page breadcrumb if viewing a specific page
  if (currentPage) {
    breadcrumbItems.push({
      '@type': 'ListItem',
      position: nextPosition++,
      name: `Page ${currentPage}`,
      item: `${baseUrl}/book/${bookPath}/page/${currentPage}`,
    });
  }

  const breadcrumbList = {
    '@type': 'BreadcrumbList',
    itemListElement: breadcrumbItems,
  };

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      webPage,
      originalWork,
      ...(translationWork ? [translationWork] : []),
      breadcrumbList,
    ],
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: jsonLdHtml(jsonLd) }}
    />
  );
}

function schemaQuotation(q: SchemaQuotation, bookLanguage: string | null | undefined) {
  const tr = q.translation;
  const lang = schemaInLanguage(bookLanguage);
  return {
    '@type': 'Quotation',
    text: q.text,
    inLanguage: 'en',
    name: `Page ${q.pageNumber}`,
    url: q.url,
    ...(tr.kind === 'corpus' && { translator: { '@type': 'Organization', name: tr.name } }),
    // Plain "translation", no machine/AI label and no draft status (Derek 2026-12-09, #2070). The
    // translator stays typed SoftwareApplication: that is provenance data, like the date.
    ...(tr.kind === 'ours' && {
      translator: { '@type': 'SoftwareApplication', name: 'Source Library' },
      ...(tr.reviewed && { creativeWorkStatus: 'Translation, edited by a person' }),
      ...(tr.producedAt && { dateCreated: tr.producedAt }),
    }),
    ...(q.original && {
      isBasedOn: {
        '@type': 'Quotation',
        text: q.original,
        ...(lang !== undefined && { inLanguage: lang }),
        url: q.url,
      },
    }),
  };
}

function getDescription(book: Book, translatedCount: number, pageCount: number): string {
  const parts = [];

  if (book.display_title && book.display_title !== book.title) {
    parts.push(`${book.display_title} (${book.title})`);
  } else {
    parts.push(book.title);
  }

  // "by X" is an authorship claim in prose. A holding monastery or an issuing
  // Bible society did not write the book, so name the relation instead.
  //
  // The parts are joined with spaces, so a bare qualifier ran straight into the
  // title — "…rGyud 'bum Ka manuscript collection Thadrak Temple". Punctuate
  // the non-author cases so the relation reads as an aside rather than as more
  // title.
  const bylineName = formatAuthor(book.author).name || book.author;
  if (bylineName) {
    const inst = institutionalByline(book.author);
    if (!inst || inst.role === 'corporate-author') {
      parts.push(`by ${bylineName}`);
    } else if (inst.role === 'holder') {
      parts.push(`· ${bylineName} ${inst.qualifier || 'collection'}`);
    } else {
      parts.push(`· ${inst.qualifier || 'issued by'} ${bylineName}`);
    }
  }

  if (book.published) {
    parts.push(`(${book.published})`);
  }

  if (translatedCount > 0) {
    const percent = Math.round((translatedCount / pageCount) * 100);
    parts.push(`- English translation ${percent}% complete`);
  }

  return parts.join(' ');
}
