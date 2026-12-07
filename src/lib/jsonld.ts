/**
 * JSON-LD builder utilities for linked data / knowledge graph.
 *
 * Builds Schema.org JSON-LD documents for entities, used by:
 * - API routes (?format=jsonld)
 * - EntitySchema component (embedded in HTML)
 */

const BASE_URL = 'https://sourcelibrary.org';

/**
 * ONE linked-data URI per book and per person, used by every surface that names
 * them (book page, page reader, author page, encyclopedia, entities API).
 * Before this, a book was `/book/<slug>#original` on its own page, `/book/<slug>`
 * on its author's page and `/book/<id>` in the encyclopedia, and a person was
 * `/encyclopedia/<name>#entity` on book pages but `/author/<slug>#person` on
 * their own page — five URIs a knowledge graph could not join.
 *
 * Books are keyed on `books.id`, not the slug: every surface has the id (the
 * encyclopedia's book lists carry nothing else), and a slug can be re-minted.
 * The `url` a node carries stays the readable slug path.
 */
export function bookNodeId(bookId: string): string {
  return `${BASE_URL}/book/${encodeURIComponent(bookId)}#original`;
}

/** The English translation we serve of that book. */
export function bookTranslationNodeId(bookId: string): string {
  return `${BASE_URL}/book/${encodeURIComponent(bookId)}#translation`;
}

/**
 * The work an edition is an example of (/work/<key>). `workKey` is the canon slug
 * when a canon entry owns the edition's work_id, else the work_id itself — the
 * book page and the work page must both derive it that way.
 */
export function workNodeId(workKey: string): string {
  return `${BASE_URL}/work/${encodeURIComponent(workKey)}#work`;
}

/**
 * A person or organisation credited as author, keyed on the author thesaurus slug
 * (`books.author_id` / `authors.slug`) — the same URI the author page declares.
 */
export function personNodeId(authorSlug: string): string {
  return `${BASE_URL}/author/${authorSlug}#person`;
}

interface EntityForJsonLd {
  name: string;
  type: 'person' | 'place' | 'concept';
  aliases?: string[];
  description?: string;
  wikipedia_url?: string;
  wikidata_id?: string;
  wikidata_birth_date?: string;
  wikidata_death_date?: string;
  wikidata_coordinates?: { lat: number; lng: number };
  books?: Array<{ book_id: string; book_title?: string; book_author?: string }>;
}

/**
 * Build sameAs array from Wikipedia URL and Wikidata ID.
 * Derives DBpedia URL from Wikipedia URL when available.
 */
export function buildSameAsArray(entity: { wikipedia_url?: string; wikidata_id?: string }): string[] {
  const urls: string[] = [];

  if (entity.wikipedia_url) {
    urls.push(entity.wikipedia_url);
    // Derive the DBpedia URI — only from ENGLISH Wikipedia: dbpedia.org/resource/
    // names en.wikipedia titles, so a de.wikipedia "Theophrastus_Paracelsus" would
    // mint a URI for a different (or no) resource.
    const match = entity.wikipedia_url.match(/^https?:\/\/en\.(?:m\.)?wikipedia\.org\/wiki\/(.+?)(?:#.*)?$/);
    if (match) {
      urls.push(`https://dbpedia.org/resource/${match[1]}`);
    }
  }

  if (entity.wikidata_id) {
    urls.push(`https://www.wikidata.org/wiki/${entity.wikidata_id}`);
  }

  return urls;
}

const SCHEMA_TYPE_MAP: Record<string, string> = {
  person: 'Person',
  place: 'Place',
  concept: 'DefinedTerm',
};

/**
 * Build a Schema.org JSON-LD object for a single entity.
 * When standalone=true (default), includes @context. Set false for @graph arrays.
 */
export function buildEntityJsonLd(entity: EntityForJsonLd, { standalone = true } = {}): Record<string, unknown> {
  const pageUrl = `${BASE_URL}/encyclopedia/${encodeURIComponent(entity.name)}`;
  const schemaType = SCHEMA_TYPE_MAP[entity.type] || 'Thing';

  const doc: Record<string, unknown> = {
    ...(standalone && { '@context': 'https://schema.org' }),
    '@type': schemaType,
    '@id': `${pageUrl}#entity`,
    name: entity.name,
  };

  if (entity.aliases?.length) {
    doc.alternateName = entity.aliases;
  }

  if (entity.description) {
    doc.description = entity.description;
  }

  // sameAs: Wikipedia, Wikidata, DBpedia
  const sameAs = buildSameAsArray(entity);
  if (sameAs.length > 0) {
    doc.sameAs = sameAs;
  }

  // Wikidata identifier
  if (entity.wikidata_id) {
    doc.identifier = {
      '@type': 'PropertyValue',
      propertyID: 'wikidata',
      value: entity.wikidata_id,
    };
  }

  // Person-specific: birth/death dates
  if (schemaType === 'Person') {
    if (entity.wikidata_birth_date) {
      doc.birthDate = entity.wikidata_birth_date;
    }
    if (entity.wikidata_death_date) {
      doc.deathDate = entity.wikidata_death_date;
    }
  }

  // Place-specific: coordinates
  if (schemaType === 'Place' && entity.wikidata_coordinates) {
    doc.geo = {
      '@type': 'GeoCoordinates',
      latitude: entity.wikidata_coordinates.lat,
      longitude: entity.wikidata_coordinates.lng,
    };
  }

  // DefinedTerm-specific
  if (schemaType === 'DefinedTerm') {
    doc.inDefinedTermSet = {
      '@type': 'DefinedTermSet',
      name: 'Source Library Encyclopedia',
      url: `${BASE_URL}/encyclopedia`,
    };
  }

  // subjectOf: books this entity appears in
  if (entity.books?.length) {
    doc.subjectOf = entity.books.slice(0, 20).map(b => ({
      '@type': 'Book',
      '@id': bookNodeId(b.book_id),
      url: `${BASE_URL}/book/${b.book_id}`,
      name: b.book_title,
    }));
  }

  return doc;
}

/**
 * Build a JSON-LD @graph document for a list of entities.
 */
export function buildEntityListJsonLd(entities: EntityForJsonLd[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@graph': entities.map(e => buildEntityJsonLd(e, { standalone: false })),
  };
}
