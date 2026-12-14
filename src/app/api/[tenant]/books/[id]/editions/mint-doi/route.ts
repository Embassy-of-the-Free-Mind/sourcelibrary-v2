import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { TranslationEdition, Book, Page } from '@/lib/types';
import { mintDoi, isZenodoConfigured } from '@/lib/zenodo';
import { notifyEditionPublished } from '@/lib/indexnow';
import { logAuditEvent } from '@/lib/audit-logger';
import { withAuth } from '@/lib/auth-helpers';
import { generateEditionEpub } from '@/lib/edition-epub';
import { authorRecords, pageEngines } from '@/lib/deposit-facts';
import { isEditionLicence } from '@/lib/zenodo-metadata';
import { pageSourceLanguages } from '@/lib/edition-front-matter';
import { depositPlan, dryRunReply, missingFrontMatter, translationTextFile } from '@/lib/mint-deposit';
import { IMPRINT_PAGES, screenBookPages, screenImprint } from '../../../../../../../../scripts/lib/modern-intrusion.mjs';
import { screenWithheldPages, untranslatedPages, UNTRANSLATED_SCREEN_FILTER, UNTRANSLATED_SCREEN_PROJECTION, WITHHELD_SCREEN_FILTER, WITHHELD_SCREEN_PROJECTION } from '../../../../../../../../scripts/lib/withheld-screen.mjs';
import { resolveTenantId } from '@/lib/tenant-context';

interface RouteContext {
  params: Promise<{ tenant: string; id: string }>;
}

// POST /api/books/[id]/editions/mint-doi - Mint a DOI for an edition via Zenodo
export const POST = withAuth(async (request, session, context) => {
  try {
    const { tenant, id: bookId } = await context.params;
    const body = await request.json();
    const { edition_id, dry_run, file } = body as { edition_id: string; dry_run?: boolean; file?: string };
    // A dry run builds every file and the record exactly as a mint would, and never reaches Zenodo (v3#2273 B3).
    const dryRun = dry_run === true;

    if (!dryRun && !isZenodoConfigured()) {
      return NextResponse.json(
        { error: 'Zenodo is not configured. Set ZENODO_ACCESS_TOKEN environment variable.' },
        { status: 503 }
      );
    }

    if (!edition_id) {
      return NextResponse.json({ error: 'edition_id is required' }, { status: 400 });
    }

    const db = await getDb();
    const tenantId = await resolveTenantId(tenant);

    if (!tenantId) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }

    // Get book
    const book = await db.collection('books').findOne({ id: bookId, tenantId }) as unknown as Book | null;
    if (!book) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }

    // Find the edition
    const editions = (book.editions || []) as TranslationEdition[];
    const editionIndex = editions.findIndex(e => e.id === edition_id);

    if (editionIndex === -1) {
      return NextResponse.json({ error: 'Edition not found' }, { status: 404 });
    }

    const edition = editions[editionIndex];

    // Check if already has DOI
    if (edition.doi) {
      return NextResponse.json(
        { error: 'Edition already has a DOI', doi: edition.doi },
        { status: 400 }
      );
    }

    // A licence on a deposit cannot be taken back, so an unknown one is never guessed at.
    if (!isEditionLicence(edition.license)) {
      return NextResponse.json(
        { error: `Edition licence ${JSON.stringify(edition.license ?? null)} is not one we know; set it before minting.` },
        { status: 400 }
      );
    }

    // The EPUB would print no introduction or no note on method, and the record would not say how
    // the text was made. Front matter is written and stored before a mint, never at it (v3#2273 B3).
    const missing = missingFrontMatter(edition);
    if (missing.length) {
      return NextResponse.json(
        { error: `The edition has no stored ${missing.join(' and no stored ')}; write and store the front matter before minting.`, missing },
        { status: 409 }
      );
    }

    // Get all translated pages for this edition
    const pages = await db.collection('pages')
      .find({
        book_id: bookId,
        tenantId,
        id: { $in: edition.page_ids }
      })
      .sort({ page_number: 1 })
      .toArray() as unknown as Page[];

    // quality_score is not a fabrication screen (#4960): refuse a permanent DOI while any page's
    // English carries text that cannot belong to a book of this date. A person reads the page first.
    const intrusions = screenBookPages(book, pages) as { page_number: number; hits: { marker: string }[] }[];
    if (intrusions.length) {
      return NextResponse.json(
        {
          error: `Modern text on page(s) ${intrusions.map(i => i.page_number).join(', ')} that cannot belong to this book; read and repair before minting.`,
          intrusions: intrusions.map(i => ({ page_number: i.page_number, markers: i.hits.map(h => h.marker) })),
        },
        { status: 409 }
      );
    }

    // The English cannot show a modern edition with an old `published` date. The colophon can.
    const frontMatter = await db.collection('pages')
      .find({ book_id: bookId, page_number: { $lte: IMPRINT_PAGES } }, { projection: { _id: 0, page_number: 1, 'ocr.data': 1 } })
      .toArray();
    const imprints = screenImprint(frontMatter) as { page_number: number; hits: { marker: string }[] }[];
    if (imprints.length) {
      return NextResponse.json(
        {
          error: `Modern imprint on page(s) ${imprints.map(i => i.page_number).join(', ')}; read the colophon before minting.`,
          imprints: imprints.map(i => ({ page_number: i.page_number, markers: i.hits.map(h => h.marker) })),
        },
        { status: 409 }
      );
    }

    // A page withheld for cause has no English, and the builders would leave it out without a word:
    // a permanent deposit missing pages, or carrying English readers are not shown (v3#2181, item 11).
    // The whole book, not only the edition's page list: a withheld page is not "translated".
    const withheldPages = await db.collection('pages')
      .find({ book_id: bookId, ...WITHHELD_SCREEN_FILTER }, { projection: WITHHELD_SCREEN_PROJECTION })
      .toArray();
    const withheld = screenWithheldPages(withheldPages) as { page_number: number; reason: string }[];
    if (withheld.length) {
      return NextResponse.json(
        {
          error: `English withheld for cause on page(s) ${withheld.map(w => `${w.page_number} (${w.reason})`).join(', ')}; repair and restore them before minting.`,
          withheld,
        },
        { status: 409 }
      );
    }

    // A page with a transcription, no English and no marker is not in the edition's page list (built
    // from translated pages), so it would drop out of the deposit without a word (v3#2264 C).
    const untranslated = untranslatedPages(await db.collection('pages')
      .find({ book_id: bookId, ...UNTRANSLATED_SCREEN_FILTER }, { projection: UNTRANSLATED_SCREEN_PROJECTION })
      .toArray()) as number[];
    if (untranslated.length) {
      return NextResponse.json(
        {
          error: `Page(s) ${untranslated.join(', ')} have a transcription and no English; translate them, or mark why not, before minting.`,
          untranslated,
        },
        { status: 409 }
      );
    }

    const authors = await authorRecords(db, book);
    // The text file says what it is before its first page: a file saved alone outlives its record.
    const englishText = pages
      .filter(p => p.translation?.data)
      .map(p => `--- Page ${p.page_number} ---\n\n${p.translation ? p.translation.data : ''}`)
      .join('\n\n\n');
    const translationText = englishText && translationTextFile(book, edition, englishText, { authors });

    if (!translationText) {
      return NextResponse.json(
        { error: 'No translation content found' },
        { status: 400 }
      );
    }

    // Find previous Zenodo ID if this is a new version
    let previousZenodoId: number | undefined;
    if (edition.previous_version_id) {
      const previousEdition = editions.find(e => e.id === edition.previous_version_id);
      previousZenodoId = typeof previousEdition?.zenodo_id === 'number'
        ? previousEdition.zenodo_id
        : previousEdition?.zenodo_id ? parseInt(previousEdition.zenodo_id) : undefined;
    }

    // From the pages as they stand, not the edition row: a page read again has a new model.
    const { models, unrecorded, byPerson } = pageEngines(book, pages);

    // The EPUB is part of the deposit. If it cannot be built, stop before anything permanent.
    let epubBuffer: Buffer;
    try {
      epubBuffer = await generateEditionEpub(db, book, pages, {
        introduction: edition.front_matter?.introduction,
        methodology: edition.front_matter?.methodology,
        license: edition.license,
        models,
        unrecorded,
      });
      console.log(`Scholarly EPUB generated: ${(epubBuffer.length / 1024 / 1024).toFixed(1)}MB`);
    } catch (e) {
      console.error('EPUB generation failed, not minting:', e);
      return NextResponse.json(
        { error: `The EPUB could not be built, so nothing was deposited: ${e instanceof Error ? e.message : String(e)}` },
        { status: 500 }
      );
    }

    const deposit = {
      epubBuffer,
      models,
      unrecorded,
      byPerson,
      authors,
      // The EPUB's title page names the same languages, from the same pages (v3#2273 B1).
      sourceLanguages: pageSourceLanguages(book, pages),
      epubFilename: `${(book as any).slug || book.id}-scholarly-v${edition.version}.epub`,
    };

    // Everything a mint would send, returned; nothing written anywhere.
    if (dryRun) return dryRunReply(depositPlan(book, edition, translationText, deposit), file);

    // Mint DOI via Zenodo
    const result = await mintDoi(book, edition, translationText, { ...deposit, previousZenodoId });

    // Mark previous published editions as superseded
    for (let i = 0; i < editions.length; i++) {
      if (editions[i].status === 'published' && editions[i].id !== edition.id) {
        editions[i] = { ...editions[i], status: 'superseded' };
      }
    }

    // Update edition with DOI info and publish it
    editions[editionIndex] = {
      ...edition,
      status: 'published',
      published_at: new Date(),
      doi: result.doi,
      doi_url: result.doi_url,
      zenodo_id: result.zenodo_id,
      zenodo_url: result.zenodo_url,
    };

    // Update book
    await db.collection('books').updateOne(
      { id: bookId, tenantId },
      {
        $set: {
          editions,
          doi: result.doi, // Also set at book level for current edition
          updated_at: new Date(),
        }
      }
    );

    // Audit log (non-blocking)
    logAuditEvent({
      action: 'doi_minted',
      book_id: bookId,
      book_title: book.title,
      metadata: { doi: result.doi, zenodo_id: result.zenodo_id, edition_id },
    });

    // Notify search engines about the published edition (non-blocking)
    notifyEditionPublished(bookId, (book as any).slug).catch(console.error);

    return NextResponse.json({
      success: true,
      doi: result.doi,
      doi_url: result.doi_url,
      zenodo_id: result.zenodo_id,
      zenodo_url: result.zenodo_url,
      message: `DOI minted successfully: ${result.doi}`,
    });
  } catch (error) {
    console.error('Error minting DOI:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to mint DOI' },
      { status: 500 }
    );
  }
}, { minRole: 'editor' });
