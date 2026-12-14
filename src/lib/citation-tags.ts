/**
 * The citation as reference managers and library crawlers read it: the Highwire
 * `citation_*` tags (Google Scholar, Zotero) and Dublin Core, both from the facts
 * the Cite menu prints (v3#2181). They were written in three places and disagreed:
 * `citation_title` was the original's, `DC.title` the English, and every year the
 * original's, so a saved reference never matched the citation on the same page.
 *
 * Where the English is ours the tags describe OUR edition, and `DC.source` names
 * the printing it was made from. Neither vocabulary has a slot for a translator;
 * `DC.contributor` with the role in words is the nearest, and it is written only
 * where we did translate.
 *
 * PRIOR ART: src/lib/citation.ts — writes sentences; this is the same facts as
 * name/value pairs. src/components/seo/DublinCoreMeta.tsx — renders the DC half
 * on the book page, and no longer decides any of it.
 */
import { citationFacts, type BuildCitationInput } from '@/lib/citation';
import { isArtworkRecord } from '@/lib/artwork-record';
import { bylineClaimsAuthorship, institutionalByline } from '@/lib/corporate-bylines';
import { CONTENT_LICENSE_NAME, dcRightsForBook } from '@/lib/license-info';
import { getShortUrl } from '@/lib/shortlinks';
import { bookUrl, readerPageUrl } from '@/lib/slugify';
import { tenantOrigin } from '@/lib/tenant-subdomains';

export type MetaTags = Record<string, string | string[]>;

export interface CitationTagsInput extends Omit<BuildCitationInput, 'link' | 'lang' | 'accessed' | 'baseUrl'> {
  /** The partner whose reading room this is: its links name its own host (tenant-lockdown.md). */
  room?: string | null;
  /** The record's editor, named as "X (ed.)" where it has no author: neither vocabulary has an editor's slot. */
  editor?: string | null;
  /** `dublin_core.dc_rights`: the holder's statement about its scan. */
  rights?: string | null;
  /** The page's own path where it is not the book's (`/artwork/<slug>`). */
  path?: string;
}

/** Values the catalogue keeps in `language` that name no language (artwork records, mostly). */
const NOT_A_LANGUAGE = new Set(['visual', 'unknown', 'no linguistic content', 'und', 'zxx']);

/** "1493-1541", "c. 1195-c. 1270", "active 1753.", "v384-v322": a part of a heading that is only dates. */
const isDates = (part: string) =>
  /\d/.test(part) && !/\p{L}/u.test(part.replace(/\bv(?=\d)|\b(?:active|fl|born|died|approximately|circa|ca?|or|bce?|ce|ad|b|d)(?![a-z])/gi, ''));
/** The name without its life dates, for each name of a list kept in one field. */
const undated = (names: string) => names.split(/(?<!&\w+);/).map(name => name
  .replace(/\s*\([^)]*\d[^)]*\)\s*$/, '')
  .split(',').filter(part => !isDates(part)).join(',')
  .trim()).filter(Boolean).join('; ');

const drop = (tags: Record<string, string | string[] | false | null | undefined>): MetaTags =>
  Object.fromEntries(Object.entries(tags).filter(([, v]) => (Array.isArray(v) ? v.length : v))) as MetaTags;

/**
 * The Zotero item type `DC.type` names (#2252 item 5). Zotero takes a DC.type that is
 * one of its own type names as written, case and all: "artwork" and "manuscript" arrive
 * as those kinds, while "Artwork", "Manuscript", DCMI's "Image" and "StillImage" each
 * arrive as a journal article (measured with translation-server, 2026-12-11). "Book" is
 * mapped by a separate, case-blind list.
 *
 * Our translation is a book, whatever it was made from: Source Library published it.
 * A manuscript is named only where the record says so plainly. A title saying
 * "manuscript" with a printer, or in Latin ("ex manuscriptis codicibus"), is a printed
 * book about manuscripts. On 2026-12-11 the rule named 18,438 live records artworks and
 * 46 manuscripts.
 */
export function citedKind(book: CitationTagsInput['book'], ours: boolean): 'Book' | 'artwork' | 'manuscript' {
  const record = book as { content_type?: string | null; resource_type?: string | null; format?: string | null; title?: string | null; publisher?: string | null };
  if (record.resource_type === 'manuscript' && !ours) return 'manuscript';
  if (isArtworkRecord(record)) return 'artwork';
  if (ours || record.publisher?.trim()) return 'Book';
  const named = `${record.format ?? ''} ${record.title ?? ''}`;
  // "Catalogue of the … Collection of Byzantine Manuscripts", "Report on the search for
  // Sanskrit manuscripts": printed books about manuscripts.
  return /\bmanuscripts?\b/i.test(named) && !/\b(catalog|report)/i.test(named) ? 'manuscript' : 'Book';
}

/**
 * The value of the book page's `article:published_time`: the day our published edition
 * came out, or nothing.
 *
 * Wikipedia's Cite tool takes this tag as the date of the citation, over the year in the
 * `citation_*` tags. The page used to fall back to the day the record was added to the
 * catalogue, which is not a publication date of anything: on 2026-12-11 Wikipedia saved
 * Comenius as "2025-12-27" while the Cite menu and `citation_publication_date` said 2026
 * (#2181). With no published edition the tag is left off and the tool reads the year.
 */
export function articlePublishedTime(
  editions: ReadonlyArray<{ status?: string | null; published_at?: string | Date | null }> | null | undefined,
): string | undefined {
  const published = editions?.find((e) => e.status === 'published' && e.published_at);
  if (!published?.published_at) return undefined;
  const day = new Date(published.published_at);
  return Number.isNaN(day.getTime()) ? undefined : day.toISOString();
}

export function citationTags({ room, editor, rights, path, ...cited }: CitationTagsInput): { scholar: MetaTags; dublinCore: MetaTags; citeAs?: string } {
  const { book, page } = cited;
  // Only a partner with its own host gets it; any other room's links stay on the main
  // address, which is canonical there (tenant-lockdown.md, invariant 4).
  const origin = tenantOrigin(room) ?? 'https://sourcelibrary.org';
  const facts = citationFacts(cited);
  // A holding monastery or an issuing society did not write the book, and neither
  // vocabulary can say "held by" in an author's slot (#3483).
  const wrote = !facts.author || bylineClaimsAuthorship(book.author);
  const creator = wrote ? undated(facts.author) || (editor?.trim() ? `${undated(editor)} (ed.)` : '') : '';
  const language = facts.ours ? 'English' : NOT_A_LANGUAGE.has(book.language?.trim().toLowerCase() ?? '') ? '' : book.language;
  const address = `${origin}${path ?? (page ? readerPageUrl(book, page.id) : bookUrl(book))}`;
  const scan = dcRightsForBook(rights);
  // The Cite menu already chose: our English title for our edition, the printed one for a
  // book cited as its own printing; the other is the alternative (#2217, #2252).
  const { title, alternativeTitle } = facts;

  return {
    scholar: drop({
      citation_title: title,
      citation_author: creator,
      citation_publication_date: facts.year,
      citation_publisher: facts.publisher,
      citation_language: language,
      citation_doi: facts.doi,
      citation_firstpage: facts.printedPage,
      citation_fulltext_html_url: address,
      citation_public_url: page && getShortUrl(book.id, page.page_number, page.id, origin),
    }),
    dublinCore: drop({
      'DC.title': title,
      'DC.title.alternative': alternativeTitle,
      'DC.creator': creator,
      'DC.contributor': facts.ours && 'Source Library (translator)',
      'DC.publisher': [facts.publisher, !wrote && institutionalByline(book.author)?.role !== 'holder' && facts.author]
        .filter((p): p is string => !!p),
      'DC.date': facts.year,
      'DC.language': language,
      // What the translation was made from; its own title, place, printer and year.
      'DC.source': facts.ours && `${facts.printedTitle}, ${facts.source}`,
      'DCTERMS.provenance': [!wrote && institutionalByline(book.author)?.role === 'holder' && facts.author, facts.copy?.statement]
        .filter((p): p is string => !!p),
      // The stored statement is the holder's, about its scan. On a translated book it
      // stood alone and read as though the English were in the public domain too.
      'DC.rights': !facts.ours ? scan
        : scan === CONTENT_LICENSE_NAME ? scan
          : [`English translation: ${CONTENT_LICENSE_NAME}`, `Page images: ${scan}`],
      'DC.identifier': [address, facts.doi && `doi:${facts.doi}`].filter((p): p is string => !!p),
      // "Book", not DCMI's "Text": Zotero and Wikipedia's citation tool take the item's
      // kind from this tag, and with "Text" they save a journal article whose journal
      // name is DC.source and whose publisher is dropped (measured on #2181, 2026-12-11).
      // An artwork or a manuscript is named as one (citedKind).
      'DC.type': citedKind(book, facts.ours),
    }),
    // Signposting (https://signposting.org/conventions/#citeas): the address a tool
    // should cite instead of this page. Only a DOI qualifies; the page's own address
    // is already the canonical link.
    citeAs: facts.doi ? `https://doi.org/${facts.doi}` : undefined,
  };
}
