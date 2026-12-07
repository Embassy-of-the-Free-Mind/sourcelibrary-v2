'use client';

import { useState } from 'react';
import { ChevronDown, ChevronUp, Copy, Check, ExternalLink, Image as ImageIcon, Pencil, ShieldCheck } from 'lucide-react';
import type { Book, ImageSource, FieldProvenanceEntry } from '@/lib/types';
import { displayablePriorPicks } from '@/lib/ft-prior-guard';
import { displayedImageRights } from '@/lib/types';
import BookEditModal from './BookEditModal';
import AdoptBookPanel from './AdoptBookPanel';
import { useRouter } from 'next/navigation';
import { AuthCheck } from '@/components/auth/AuthCheck';
import { firstTranslationDescription } from '@/lib/first-translation-labels';
import { getEffectiveByline } from '@/lib/byline';
import { resolveImprintPlace } from '@/lib/imprint';
import { displayPublished } from '@/lib/publication-date';
import { citableUstcId } from '@/lib/ustc-citation';
import { resolveHoldingLibrary } from '@/lib/library-partners';

const FIELD_LABELS: Record<string, string> = {
  display_title: 'Display Title',
  language: 'Language',
  author: 'Author',
  editor: 'Editor',
  year: 'Year',
  published: 'Published',
  categories: 'Categories',
  description: 'Description',
  subject_keywords: 'Keywords',
  is_first_translation: 'First Translation',
  first_translation: 'First Translation',
  title: 'Title',
  place_published: 'Place Published',
  publisher: 'Publisher',
  publication_place: 'Place Published',
  printer: 'Printer',
  english_title: 'English Title',
  place_of_publication: 'Place Published',
  dublin_core: 'Dublin Core',
  translation_census: 'Translation Census',
  index: 'Index',
};

const SOURCE_LABELS: Record<string, string> = {
  ai_enrichment: 'AI',
  import: 'Import',
  metadata_verification: 'Catalog',
  admin_edit: 'Manual',
  manual: 'Manual',
  ustc_catalog: 'USTC',
  bph_catalogue: 'BPH',
  cross_reference: 'Cross-ref',
  ai_generation: 'AI',
  ustc_enrichments: 'USTC',
  source_catalogue: 'Source catalogue',
};

const SOURCE_COLORS: Record<string, string> = {
  ai_enrichment: 'bg-accent-violet/15 text-accent-violet',
  ai_generation: 'bg-accent-violet/15 text-accent-violet',
  import: 'bg-accent-sage/15 text-accent-sage',
  metadata_verification: 'bg-accent-gold/15 text-accent-gold-dark',
  ustc_catalog: 'bg-accent-gold/15 text-accent-gold-dark',
  ustc_enrichments: 'bg-accent-gold/15 text-accent-gold-dark',
  bph_catalogue: 'bg-accent-gold/15 text-accent-gold-dark',
  source_catalogue: 'bg-accent-gold/15 text-accent-gold-dark',
  cross_reference: 'bg-accent-gold/15 text-accent-gold-dark',
  admin_edit: 'bg-accent-rust/15 text-accent-rust',
  manual: 'bg-accent-rust/15 text-accent-rust',
};

const CONFIDENCE_COLORS: Record<string, string> = {
  high: 'text-status-success',
  medium: 'text-status-warning',
  low: 'text-status-error',
};

function formatProvenanceDate(date: string | Date | undefined): string | null {
  if (!date) return null;
  try {
    return new Date(date).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return null;
  }
}

function formatPreviousValue(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
}

function getCatalogUrl(source: string, catalogId: string): string {
  // Some catalog_ids have comma-separated values — take the first
  const id = catalogId.split(',')[0].trim();
  switch (source) {
    case 'open_library':
      return id.startsWith('/')
        ? `https://openlibrary.org${id}`
        : `https://openlibrary.org/works/${id}`;
    case 'google_books':
      return `https://books.google.com/books?id=${id}`;
    case 'internet_archive':
      return `https://archive.org/details/${id}`;
    default:
      return '#';
  }
}

function getCatalogLabel(source: string): string {
  switch (source) {
    case 'open_library': return 'Open Library';
    case 'google_books': return 'Google Books';
    case 'internet_archive': return 'Internet Archive';
    default: return source;
  }
}

interface BibliographicInfoProps {
  book: Book;
  pagesCount: number;
  hasTranslations?: boolean;
  children?: React.ReactNode;
  showTranslationMethodologyLink?: boolean;
  showExternalLinks?: boolean;
  defaultExpanded?: boolean;
}

export default function BibliographicInfo({
  book,
  pagesCount,
  hasTranslations,
  children,
  showTranslationMethodologyLink = true,
  showExternalLinks = true,
  defaultExpanded = false,
}: BibliographicInfoProps) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [copied, setCopied] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [provenanceExpanded, setProvenanceExpanded] = useState(false);
  // Readers see a USTC number only when it is verified as this edition (#1685).
  // The edit modal below still receives the raw book.ustc_id.
  const ustcId = citableUstcId(book);

  // Format a bibliographic citation
  const formatCitation = () => {
    const parts: string[] = [];

    // Author (last name first if possible)
    if (book.author) {
      parts.push(book.author);
    }

    // Title in italics (original language)
    if (book.title) {
      parts.push(`_${book.title}_`);
    }

    // Publication info — place via the family resolver (#4043)
    const pubParts: string[] = [];
    const citePlace = resolveImprintPlace(book)?.display;
    if (citePlace) pubParts.push(citePlace);
    if (book.publisher) pubParts.push(book.publisher);
    const citePublished = displayPublished(book.published);
    if (citePublished) pubParts.push(citePublished);
    if (pubParts.length > 0) {
      parts.push(pubParts.join(': '));
    }

    // Format
    if (book.format) {
      parts.push(book.format);
    }

    // USTC — edition-verified numbers only (#1685)
    if (ustcId) {
      parts.push(`USTC ${ustcId}`);
    }

    return parts.join('. ') + '.';
  };

  const handleCopy = async () => {
    const citation = formatCitation();
    try {
      await navigator.clipboard.writeText(citation);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy:', err);
    }
  };

  const imprintPlace = resolveImprintPlace(book)?.display; // family resolver, #4043
  const shownPublished = displayPublished(book.published); // "Unknown" / n.d. never reach the reader (#8184)
  const hasExtraInfo = imprintPlace || book.publisher || book.format || ustcId;

  return (
    <div className="mt-4">
      {/* Toggle button and Edit */}
      <div className="flex items-center gap-3">
        <button
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-2 text-sm text-stone-400 hover:text-stone-200 transition-colors"
        >
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          Bibliographic Info
        </button>
        <AuthCheck role="inner_circle">
          <button
            onClick={() => setShowEditModal(true)}
            className="flex items-center gap-1.5 text-sm text-accent-gold hover:text-accent-gold transition-colors"
            title="Edit metadata"
          >
            <Pencil className="w-3.5 h-3.5" />
            Edit
          </button>
        </AuthCheck>
      </div>

      {/* Expanded content */}
      {expanded && (
        <div className="mt-3 p-4 bg-stone-800/50 rounded-lg border border-stone-700">
          <div className="space-y-2 text-sm">
            {/* Original title */}
            <div className="flex gap-2">
              <span className="text-stone-500 w-24 flex-shrink-0">Title:</span>
              <span className="text-stone-200 italic">{book.title}</span>
            </div>

            {/* Display title if different */}
            {book.display_title && book.display_title !== book.title && (
              <div className="flex gap-2">
                <span className="text-stone-500 w-24 flex-shrink-0">English:</span>
                <span className="text-stone-200">{book.display_title}</span>
              </div>
            )}

            {/* Author / Editor — for edited volumes, magazines and anthologies the
                catalogue often credits an editor with no author. Show whichever
                fields are present. See src/lib/byline.ts for the "Unknown"
                placeholder rules shared with the hero and cards. */}
            {(() => {
              const bib = getEffectiveByline(book);
              const showAuthorRow = bib.role === 'author' || !bib.editor;
              // Canonical author from VIAF (#1921 P3). Only render when an
              // authority record is actually linked — 99% of books have no
              // entity id and the regular author row stays untouched.
              const canonicalName = book.author_canonical_name;
              const viafId = book.author_viaf_id;
              const wikidataQid = book.author_wikidata_qid;
              // Require an actual displayable authority value. A book linked by
              // author_entity_id ALONE (no denormalized viaf/canonical) was
              // rendering "Standard name: VIAF undefined" here — the rich
              // authority for those books comes from <AuthorAuthority>, fed by
              // the entity record, so this denormalized row should stay silent.
              const hasCanonical = !!(canonicalName || viafId || wikidataQid);
              return (
                <>
                  {showAuthorRow && (
                    <div className="flex gap-2">
                      <span className="text-stone-500 w-24 flex-shrink-0">
                        {hasCanonical ? 'As printed:' : 'Author:'}
                      </span>
                      <span className="text-stone-200">{bib.role === 'author' ? bib.author : book.author}</span>
                    </div>
                  )}
                  {hasCanonical && (
                    <div className="flex gap-2">
                      <span className="text-stone-500 w-24 flex-shrink-0">Standard name:</span>
                      <span className="text-stone-200 flex flex-wrap items-baseline gap-x-2">
                        {canonicalName || (viafId ? `VIAF ${viafId}` : null)}
                        {viafId && (
                          <a
                            href={`https://viaf.org/viaf/${viafId}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-accent-gold hover:text-accent-gold/80 text-xs inline-flex items-center gap-0.5"
                          >
                            VIAF {viafId}
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        )}
                        {wikidataQid && (
                          <a
                            href={`https://www.wikidata.org/wiki/${wikidataQid}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-accent-gold hover:text-accent-gold/80 text-xs inline-flex items-center gap-0.5"
                          >
                            {wikidataQid}
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        )}
                      </span>
                    </div>
                  )}
                  {bib.editor && (
                    <div className="flex gap-2">
                      <span className="text-stone-500 w-24 flex-shrink-0">Editor:</span>
                      <span className="text-stone-200">{bib.editor}</span>
                    </div>
                  )}
                </>
              );
            })()}

            {/* Language */}
            {book.language && (
              <div className="flex gap-2">
                <span className="text-stone-500 w-24 flex-shrink-0">Language:</span>
                <span className="text-stone-200">{book.language}</span>
              </div>
            )}

            {/* Publication details */}
            {imprintPlace && (
              <div className="flex gap-2">
                <span className="text-stone-500 w-24 flex-shrink-0">Place:</span>
                <span className="text-stone-200">{imprintPlace}</span>
              </div>
            )}

            {book.publisher && (
              <div className="flex gap-2">
                <span className="text-stone-500 w-24 flex-shrink-0">Publisher:</span>
                <span className="text-stone-200">{book.publisher}</span>
              </div>
            )}

            {shownPublished && (
              <div className="flex gap-2">
                <span className="text-stone-500 w-24 flex-shrink-0">Published:</span>
                <span className="text-stone-200">{shownPublished}</span>
              </div>
            )}

            {/* Source Work Timeline */}
            {book.source_work_dates && book.source_work_dates.length > 0 && (
              <div className="mt-3 pt-3 border-t border-stone-700/50">
                <span className="text-stone-400 text-xs font-medium uppercase tracking-wide">Source Work</span>
                <div className="mt-2 space-y-1.5">
                  {book.source_work_dates.map((layer, i) => (
                    <div key={i} className="flex gap-2">
                      <span className="text-stone-500 w-24 flex-shrink-0 capitalize">{layer.type}:</span>
                      <span className="text-stone-200">
                        {layer.author && <span>{layer.author}, </span>}
                        {layer.work_title && <span className="italic">{layer.work_title} </span>}
                        {layer.language && <span className="text-stone-400">({layer.language}, </span>}
                        {layer.date_display}
                        {layer.language && <span className="text-stone-400">)</span>}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Known English Translations */}
            {book.translation_verification?.disposition && (
              <div className="mt-3 pt-3 border-t border-stone-700/50">
                <span className="text-stone-400 text-xs font-medium uppercase tracking-wide">English Translations</span>
                <div className="mt-2 space-y-2">
                  {book.translation_verification.disposition === 'translation_found' && (() => {
                    const translations = book.translation_verification!.validated_translations?.length
                      ? book.translation_verification!.validated_translations
                      : book.translation_verification!.translations_found?.length
                        ? book.translation_verification!.translations_found
                        : book.translation_verification!.translations || [];
                    return displayablePriorPicks(book, translations)
                      .filter(t => t.english_title || t.translator)
                      .map((t, i) => (
                        <div key={i} className="text-sm">
                          <div className="text-stone-200">
                            {t.english_title && (
                              <span className="italic">
                                {t.english_title.length > 100
                                  ? t.english_title.substring(0, 100).replace(/\s+\S*$/, '') + '...'
                                  : t.english_title}
                              </span>
                            )}
                            {t.translator && t.translator !== 'unknown' && t.translator !== 'Not specified' && (
                              <span className="text-stone-400">, trans. {t.translator}</span>
                            )}
                            {t.pub_year && <span className="text-stone-400"> ({t.pub_year})</span>}
                            {t.publisher && <span className="text-stone-500">, {t.publisher}</span>}
                          </div>
                          {showExternalLinks && t.catalog_id && t.evidence_source && t.evidence_source !== 'llm_knowledge' ? (
                              <a
                                href={getCatalogUrl(t.evidence_source, t.catalog_id)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-accent-gold hover:text-accent-gold/80 text-xs inline-flex items-center gap-1 mt-0.5"
                              >
                                View on {getCatalogLabel(t.evidence_source)}
                                <ExternalLink className="w-3 h-3" />
                              </a>
                          ) : showExternalLinks && t.url ? (
                              <a
                                href={t.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-accent-gold hover:text-accent-gold/80 text-xs inline-flex items-center gap-1 mt-0.5"
                              >
                                View source
                                <ExternalLink className="w-3 h-3" />
                              </a>
                          ) : null}
                        </div>
                      ));
                  })()}
                  {['confirmed_first', 'first_from_source', 'first_complete_translation', 'first_modern_translation'].includes(book.translation_verification.disposition) && (() => {
                    // A study that quotes the work is not an earlier translation of it (#4639).
                    const earlier = displayablePriorPicks(book, book.translation_verification!.translations_found);
                    return (
                    <div className="text-stone-500 text-xs space-y-1">
                      <p>
                        {firstTranslationDescription(book.translation_verification.disposition)}
                      </p>
                      {earlier.length > 0 && (
                        <div className="space-y-1 pt-1">
                          <span className="text-stone-400">Earlier translations</span>
                          {earlier.map((t, i: number) => (
                            <div key={i} className="pl-2">
                              <span className="text-stone-300 italic">{t.english_title}</span>
                              {t.translator && <span className="text-stone-400">, trans. {t.translator}</span>}
                              {t.pub_year && <span className="text-stone-400"> ({t.pub_year})</span>}
                              {t.publisher && <span className="text-stone-500">, {t.publisher}</span>}
                              {t.completeness && t.completeness !== 'complete' && t.completeness !== 'unknown' && (
                                <span className="text-stone-500">, {t.completeness === 'partial' ? 'partial translation' : 'translated excerpts'}</span>
                              )}
                              {showExternalLinks && t.url && (
                                <>{' '}<a href={t.url} target="_blank" rel="noopener noreferrer" className="text-accent-gold hover:text-accent-gold/80 underline">view</a></>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {book.translation_verification.tools_called && (
                        <details className="cursor-pointer">
                          <summary className="text-accent-gold hover:text-accent-gold/80 underline">
                            Verification evidence
                          </summary>
                          <div className="mt-1.5 pl-2 border-l border-stone-700/50 space-y-1">
                            <p className="text-stone-400">
                              <span className="text-stone-500">Catalogues searched:</span>{' '}
                              {book.translation_verification.tools_called
                                .filter((t: string) => t !== 'make_determination')
                                .map((t: string) => t.replace('search_', '').replace(/_/g, ' '))
                                .join(', ')}
                            </p>
                            {book.translation_verification.reasoning && (
                              <p className="text-stone-400">{book.translation_verification.reasoning}</p>
                            )}
                            <p className="text-stone-600 text-[10px]">
                              Verified {book.translation_verification.verified_at ? new Date(book.translation_verification.verified_at).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : ''} by an AI search of library catalogues
                              {showExternalLinks && <>{' '}&middot;{' '}<a href="/articles/first-translation-methodology" className="underline hover:text-stone-500">methodology</a></>}
                            </p>
                          </div>
                        </details>
                      )}
                    </div>
                    );
                  })()}
                </div>
              </div>
            )}

            {book.format && (
              <div className="flex gap-2">
                <span className="text-stone-500 w-24 flex-shrink-0">Format:</span>
                <span className="text-stone-200">{book.format}</span>
              </div>
            )}

            {/* Pages */}
            <div className="flex gap-2">
              <span className="text-stone-500 w-24 flex-shrink-0">Pages:</span>
              <span className="text-stone-200">{pagesCount}</span>
            </div>

            {/* USTC with link */}
            {showExternalLinks && ustcId && (
                <div className="flex gap-2">
                  <span className="text-stone-500 w-24 flex-shrink-0">USTC:</span>
                  <a
                    href={`https://www.ustc.ac.uk/editions/${ustcId}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent-gold hover:text-accent-gold flex items-center gap-1"
                  >
                    {ustcId}
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
            )}

            {/* Wikidata edition item (#1653): books with pages only — see editionSameAs */}
            {showExternalLinks && pagesCount > 0 && book.wikidata_id && /^Q\d+$/.test(book.wikidata_id) && (
                <div className="flex gap-2">
                  <span className="text-stone-500 w-24 flex-shrink-0">Wikidata:</span>
                  <a
                    href={`https://www.wikidata.org/wiki/${book.wikidata_id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent-gold hover:text-accent-gold flex items-center gap-1"
                  >
                    {book.wikidata_id}
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
            )}
          </div>

          {/* Image Source & License */}
          {book.image_source ? (
            <div className="mt-4 pt-4 border-t border-stone-700">
              <div className="flex items-center gap-2 mb-3">
                <ImageIcon className="w-4 h-4 text-stone-400" />
                <span className="text-sm font-medium text-stone-300">Provenance</span>
              </div>
              <div className="space-y-2 text-sm">
                {resolveHoldingLibrary(book.image_source) && (
                  <div className="flex gap-2">
                    <span className="text-stone-500 w-24 flex-shrink-0">Held by:</span>
                    <span className="text-stone-100 font-semibold">{resolveHoldingLibrary(book.image_source)}</span>
                  </div>
                )}
                {book.image_source.provider_name && (
                  <div className="flex gap-2">
                    <span className="text-stone-500 w-24 flex-shrink-0">Scans from:</span>
                    {showExternalLinks && book.image_source.source_url ? (
                        <a
                          href={book.image_source.source_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-accent-gold hover:text-accent-gold flex items-center gap-1"
                        >
                          {book.image_source.provider_name}
                          <ExternalLink className="w-3 h-3" />
                        </a>
                    ) : (
                      <span className="text-stone-200">{book.image_source.provider_name}</span>
                    )}
                  </div>
                )}
                {book.image_source.digitized_by && (
                  <div className="flex gap-2">
                    <span className="text-stone-500 w-24 flex-shrink-0">Digitized by:</span>
                    <span className="text-stone-200">{book.image_source.digitized_by}</span>
                  </div>
                )}
                {book.image_source.sponsor && (
                  <div className="flex gap-2">
                    <span className="text-stone-500 w-24 flex-shrink-0">Sponsor:</span>
                    <span className="text-stone-200">{book.image_source.sponsor}</span>
                  </div>
                )}
                {(() => {
                  // Resolved for display only — the stored value is the source's
                  // own rights statement and stays as it is. 3,740 live books
                  // store a rightsstatements.org URI or a Creative Commons deed
                  // URL rather than one of our seven ids, and this used to print
                  // the bare URL where a licence should be. When the holding library
                  // has stated its own licence, that is shown instead (#7771).
                  const lic = displayedImageRights(book.image_source).license;
                  if (!lic) return null;
                  return (
                    <div className="flex gap-2">
                      <span className="text-stone-500 w-24 flex-shrink-0">License:</span>
                      <span className="text-stone-200">
                        {showExternalLinks && lic.url ? (
                          <a href={lic.url} target="_blank" rel="noopener noreferrer" className="underline hover:text-white">
                            {lic.name}
                          </a>
                        ) : lic.name}
                      </span>
                    </div>
                  );
                })()}
                {(() => {
                  const { credit, terms } = displayedImageRights(book.image_source);
                  return (
                    <>
                      {credit && (
                        <div className="flex gap-2">
                          <span className="text-stone-500 w-24 flex-shrink-0">Credit:</span>
                          <span className="text-stone-200">{credit}</span>
                        </div>
                      )}
                      {terms && (
                        <div className="flex gap-2">
                          <span className="text-stone-500 w-24 flex-shrink-0">Terms:</span>
                          <span className="text-stone-200">{terms}</span>
                        </div>
                      )}
                    </>
                  );
                })()}
                {book.image_source.shelfmark && (
                  <div className="flex gap-2">
                    <span className="text-stone-500 w-24 flex-shrink-0">Shelfmark:</span>
                    <span className="text-stone-200">{book.image_source.shelfmark}</span>
                  </div>
                )}
                {showExternalLinks && book.image_source.iiif_manifest && (
                    <div className="flex gap-2">
                      <span className="text-stone-500 w-24 flex-shrink-0">IIIF:</span>
                      <a
                        href={book.image_source.iiif_manifest}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-accent-gold hover:text-accent-gold flex items-center gap-1"
                      >
                        View manifest
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                )}
              </div>
            </div>
          ) : null}

          {/* Digitization sponsor credit — "adopt a book" donor acknowledgement */}
          {book.digitization_sponsor ? (
            <div className="mt-4 pt-4 border-t border-stone-700">
              <p className="text-sm text-stone-300">
                Digitized thanks to{' '}
                {showExternalLinks && book.digitization_sponsor_url ? (
                  <a
                    href={book.digitization_sponsor_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent-gold hover:text-accent-gold font-medium inline-flex items-center gap-1"
                  >
                    {book.digitization_sponsor}
                    <ExternalLink className="w-3 h-3" />
                  </a>
                ) : (
                  <span className="text-accent-gold font-medium">{book.digitization_sponsor}</span>
                )}
                .
              </p>
            </div>
          ) : book.digitization_adopted_at ? (
            <div className="mt-4 pt-4 border-t border-stone-700">
              <p className="text-sm text-stone-400">Digitization supported by an anonymous patron.</p>
            </div>
          ) : showExternalLinks && process.env.NEXT_PUBLIC_ADOPT_ENABLED === 'true' ? (
            <AdoptBookPanel book={book} />
          ) : null}

          {/* Translation credit */}
          {hasTranslations && (
            <div className="mt-4 pt-4 border-t border-stone-700">
              <div className="flex gap-2 text-sm">
                <span className="text-stone-500 w-24 flex-shrink-0">Translation:</span>
                <span className="text-stone-200">
                  Source Library AI{' '}
                  {showTranslationMethodologyLink && (
                    <a href="/about/research" className="text-accent-gold hover:text-accent-gold/80 text-xs ml-1">
                      How our translations work
                    </a>
                  )}
                </span>
              </div>
            </div>
          )}

          {/* Data Provenance */}
          {book.field_provenance && Object.keys(book.field_provenance).length > 0 && (
            <div className="mt-4 pt-4 border-t border-stone-700">
              <button
                onClick={() => setProvenanceExpanded(!provenanceExpanded)}
                className="flex items-center gap-2 w-full"
              >
                <ShieldCheck className="w-4 h-4 text-stone-400" />
                <span className="text-sm font-medium text-stone-300">Data Provenance</span>
                <span className="text-xs text-stone-500 ml-1">({Object.keys(book.field_provenance).length} fields)</span>
                <span className="ml-auto">
                  {provenanceExpanded
                    ? <ChevronUp className="w-3.5 h-3.5 text-stone-500" />
                    : <ChevronDown className="w-3.5 h-3.5 text-stone-500" />}
                </span>
              </button>
              {provenanceExpanded && (
                <div className="mt-3 space-y-2">
                  {Object.entries(book.field_provenance).map(([field, entry]) => {
                    const prov = entry as FieldProvenanceEntry;
                    const label = FIELD_LABELS[field] || field.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
                    const sourceLabel = SOURCE_LABELS[prov.source] || prov.source;
                    const sourceColor = SOURCE_COLORS[prov.source] || 'bg-stone-700 text-stone-300';
                    const dateStr = formatProvenanceDate(prov.date);
                    // A reconstructed stamp (#7673) attests the value already stored; its previous_value is that same
                    // value, so "was:" would only repeat it.
                    const prevVal = prov.reconstructed ? null : formatPreviousValue(prov.previous_value);

                    return (
                      <div key={field} className="flex flex-col gap-1 py-1.5 border-b border-stone-700/30 last:border-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-stone-300 text-sm min-w-[100px]">{label}</span>
                          <span className={`text-xs px-1.5 py-0.5 rounded ${sourceColor}`}>
                            {sourceLabel}
                          </span>
                          {prov.confidence && (
                            <span className={`text-xs ${CONFIDENCE_COLORS[prov.confidence] || 'text-stone-500'}`}>
                              {prov.confidence}
                            </span>
                          )}
                          {dateStr && (
                            <span className="text-xs text-stone-500">{dateStr}</span>
                          )}
                        </div>
                        <div className="flex flex-col gap-0.5 pl-0.5">
                          {prov.provider_name && (
                            <span className="text-xs text-stone-500">{prov.provider_name}</span>
                          )}
                          {prov.pages_checked && (
                            <span className="text-xs text-stone-500">{prov.pages_checked} pages checked</span>
                          )}
                          {prevVal && (
                            <span className="text-xs text-stone-500 italic">was: {prevVal.length > 80 ? prevVal.slice(0, 80) + '...' : prevVal}</span>
                          )}
                          {prov.note && (
                            <span className="text-xs text-stone-500">{prov.note}</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Extra content (e.g. related editions) */}
          {children}

          {/* Copy citation button */}
          <div className="mt-4 pt-3 border-t border-stone-700">
            <button
              onClick={handleCopy}
              className="flex items-center gap-2 px-3 py-1.5 bg-stone-700 hover:bg-stone-600 text-stone-200 rounded-lg text-sm transition-colors"
            >
              {copied ? (
                <>
                  <Check className="w-4 h-4 text-green-400" />
                  Copied!
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4" />
                  Copy Citation
                </>
              )}
            </button>
            {/* Preview */}
            <p className="mt-2 text-xs text-stone-500 font-mono break-all">
              {formatCitation()}
            </p>
          </div>
        </div>
      )}

      {/* Edit Modal */}
      {showEditModal && (
        <BookEditModal
          book={book}
          onClose={() => setShowEditModal(false)}
          onSave={() => router.refresh()}
        />
      )}
    </div>
  );
}
