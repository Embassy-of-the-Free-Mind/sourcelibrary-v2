/**
 * One book as an OAI-PMH `oai_dc` record (v3#2265): what a library harvester takes
 * (WorldCat, OAIster, BASE, Europeana) says what the Cite menu says.
 *
 * The record is written from `citationTags`, the same facts the Cite menu, the
 * Google Scholar tags and the page's Dublin Core come from (`citation.ts`). Before
 * this it was written by hand in the route, and on 2026-12-11 it disagreed with the
 * menu on every record (#2252, comment 7620093882): no record had a date (it read
 * `year_published`, which no live book has), a `dc_identifier` stored as a string
 * came out one identifier per character, the publisher was the 1589 printer or the
 * digitiser, and every record credited a translator, including the books with no
 * translated page.
 *
 * So, as in the menu:
 * - our translation: our English title, then the printed one; Source Library as
 *   publisher and translator; our year; the printing it was made from in `dc:source`.
 * - a book we have not translated: its printed title first; the printer (never the
 *   digitiser) as publisher; its own year; no translator.
 *
 * `oai_dc.xsd` allows the fifteen DC elements only, each repeatable, in any order.
 * Tags with no DC element (`DCTERMS.provenance`) are left out here.
 *
 * PRIOR ART: src/app/api/oai/route.ts — held the hand-written mapper this replaces;
 * src/lib/citation-tags.ts — the facts as name/value pairs, read here, not re-derived.
 */
import { citationTags } from '@/lib/citation-tags';
import type { Book } from '@/lib/types';
import { citableUstcUrl } from '@/lib/ustc-citation';
import { bookRecordUrl } from '@/lib/source-record-url';

export const OAI_DC_ELEMENTS = [
  'title', 'creator', 'subject', 'description', 'publisher', 'contributor', 'date', 'type',
  'format', 'identifier', 'source', 'language', 'relation', 'coverage', 'rights',
] as const;
type DcElement = typeof OAI_DC_ELEMENTS[number];

function escXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * A stored field as a list of strings. The catalogue keeps some of these as an array on
 * one book and a bare string on another (2,457 `dc_identifier` strings in the feed's
 * scope, 2026-12-11); a string iterated is one value per character.
 */
export function asList(value: unknown): string[] {
  const items = Array.isArray(value) ? value : value == null ? [] : [value];
  return items
    .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
    .map(v => String(v).trim())
    .filter(Boolean);
}

/** A book record as the feed reads it: the whole document, as `ListRecords` returns it. */
export type OaiBook = Book & {
  editor?: string | null;
  categories?: unknown;
  subject_keywords?: unknown;
  ai_metadata?: { description?: string | null } | null;
  image_source?: { source_url?: string | null } | null;
  dublin_core?: {
    dc_identifier?: unknown;
    dc_rights?: unknown;
    dc_contributor?: unknown;
    dc_relation?: unknown;
    dc_coverage?: unknown;
  } | null;
};

/** The DC elements of one book, in the order the record prints them. */
export function oaiDcFields(book: OaiBook): Array<[DcElement, string]> {
  // The holder's statement about its scan. Five live records keep it as a list.
  const rights = asList(book.dublin_core?.dc_rights).join('; ') || null;
  const { dublinCore: tags } = citationTags({ book, editor: book.editor, rights });
  const fields: Array<[DcElement, string]> = [];
  const seen = new Set<string>();
  const add = (element: DcElement, value: unknown) => {
    for (const v of asList(value)) {
      const key = `${element}\u0000${v}`;
      if (seen.has(key)) continue;
      seen.add(key);
      fields.push([element, v]);
    }
  };

  add('title', tags['DC.title']);
  add('title', tags['DC.title.alternative']);
  add('creator', tags['DC.creator']);
  add('publisher', tags['DC.publisher']);
  add('contributor', tags['DC.contributor']);
  add('contributor', book.dublin_core?.dc_contributor);
  add('date', tags['DC.date']);
  add('language', tags['DC.language']);
  add('type', tags['DC.type']);
  // What our translation was made from; then the scan's own page at its library.
  add('source', tags['DC.source']);
  add('source', bookRecordUrl(book));
  add('description', book.ai_metadata?.description);
  add('rights', tags['DC.rights']);
  add('identifier', tags['DC.identifier']);
  add('identifier', book.dublin_core?.dc_identifier);
  // The edition's USTC record, only where verified as THIS edition (#1685).
  add('identifier', citableUstcUrl(book));
  add('subject', book.categories);
  add('subject', book.subject_keywords);
  if (book.pages_count) add('format', `${book.pages_count} pages`);
  add('coverage', book.dublin_core?.dc_coverage);
  add('relation', book.dublin_core?.dc_relation);
  return fields;
}

export function bookToOaiDc(book: OaiBook): string {
  const dc = oaiDcFields(book).map(([element, value]) => `    <dc:${element}>${escXml(value)}</dc:${element}>`);
  return `      <oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/"
                  xmlns:dc="http://purl.org/dc/elements/1.1/"
                  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
                  xsi:schemaLocation="http://www.openarchives.org/OAI/2.0/oai_dc/ http://www.openarchives.org/OAI/2.0/oai_dc.xsd">
${dc.join('\n')}
      </oai_dc:dc>`;
}
