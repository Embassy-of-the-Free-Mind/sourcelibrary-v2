import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { TranslationEdition, Contributor, Page, Book } from '@/lib/types';
import crypto from 'crypto';
import { logAuditEvent } from '@/lib/audit-logger';
import { withAuth } from '@/lib/auth-helpers';
import { resolveTenantId } from '@/lib/tenant-context';
import { citationLanguageFields } from '@/lib/edition-language';
import { isReaderListedPage } from '@/lib/reader-pages';
import { DEFAULT_EDITION_LICENCE, depositTitle, isEditionLicence } from '@/lib/zenodo-metadata';

// SPDX license options
export const LICENSES = [
  { id: 'CC0-1.0', name: 'CC0 1.0 (Public Domain)', description: 'No rights reserved' },
  { id: 'CC-BY-4.0', name: 'CC BY 4.0', description: 'Attribution required' },
  { id: 'CC-BY-SA-4.0', name: 'CC BY-SA 4.0', description: 'Attribution + ShareAlike' },
  { id: 'CC-BY-NC-4.0', name: 'CC BY-NC 4.0', description: 'Attribution + NonCommercial' },
  { id: 'CC-BY-NC-SA-4.0', name: 'CC BY-NC-SA 4.0', description: 'Attribution + NonCommercial + ShareAlike' },
] as const;

interface RouteContext {
  params: Promise<{ tenant: string; id: string }>;
}

// GET /api/books/[id]/editions - List all editions for a book
export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const { tenant, id: bookId } = await context.params;
    const db = await getDb();
    const tenantId = await resolveTenantId(tenant);

    if (!tenantId) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }

    const book = await db.collection('books').findOne({ id: bookId, tenantId });
    if (!book) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }

    const editions = book.editions || [];

    return NextResponse.json({ editions });
  } catch (error) {
    console.error('Error fetching editions:', error);
    return NextResponse.json(
      { error: 'Failed to fetch editions' },
      { status: 500 }
    );
  }
}

// POST /api/books/[id]/editions - Create a new edition
export const POST = withAuth(async (request, session, context) => {
  try {
    const { tenant, id: bookId } = await context.params;
    const body = await request.json();
    const {
      version_label,
      license = DEFAULT_EDITION_LICENCE,
      contributors = [],
      changelog,
      front_matter,
    } = body as {
      version_label?: string;
      license?: string;
      contributors?: Contributor[];
      changelog?: string;
      front_matter?: {
        introduction?: string;
        methodology?: string;
        acknowledgments?: string;
        generated_at?: Date;
        generated_by?: string;
      };
    };

    if (!isEditionLicence(license)) {
      return NextResponse.json({ error: `Unknown licence: ${JSON.stringify(license)}` }, { status: 400 });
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

    // Get all pages with translations
    const pages = await db.collection('pages')
      .find({ book_id: bookId, tenantId })
      .sort({ page_number: 1 })
      .toArray() as unknown as Page[];

    // Only the pages a reader pages through: an archived split parent or a repeat capture is a
    // row, not a page, and the front matter counts the same set (depositPagesFilter, v3#2264).
    const translatedPages = pages.filter(p => isReaderListedPage(p) && p.translation?.data);
    if (translatedPages.length === 0) {
      return NextResponse.json(
        { error: 'No translated pages found. Complete some translations first.' },
        { status: 400 }
      );
    }

    // Calculate content hash (SHA-256 of all translation text)
    const translationText = translatedPages
      .map(p => `--- Page ${p.page_number} ---\n${p.translation ? p.translation.data : ''}`)
      .join('\n\n');
    const contentHash = crypto.createHash('sha256').update(translationText).digest('hex');

    // Determine version number
    const existingEditions = (book.editions || []) as TranslationEdition[];
    let version: string;

    if (existingEditions.length === 0) {
      version = '1.0.0';
    } else {
      // Find the latest version and increment
      const latestVersion = existingEditions
        .map(e => e.version)
        .sort((a, b) => {
          const [aMajor, aMinor, aPatch] = a.split('.').map(Number);
          const [bMajor, bMinor, bPatch] = b.split('.').map(Number);
          if (aMajor !== bMajor) return bMajor - aMajor;
          if (aMinor !== bMinor) return bMinor - aMinor;
          return bPatch - aPatch;
        })[0];

      const [major, minor, patch] = latestVersion.split('.').map(Number);
      // Default to minor version bump
      version = `${major}.${minor + 1}.0`;
    }

    // Build contributors list - add AI translator if not specified
    const allContributors: Contributor[] = [...contributors];

    // Check if we have translation model info from pages
    const models = new Set<string>();
    translatedPages.forEach(p => {
      if (p.translation?.model) {
        models.add(p.translation.model);
      }
    });

    // Add AI contributors for each model used
    models.forEach(model => {
      if (!allContributors.some(c => c.model === model)) {
        allContributors.push({
          name: model.includes('gemini') ? 'Google Gemini' : model,
          role: 'translator',
          type: 'ai',
          model: model,
        });
      }
    });

    // Get previous edition info
    const previousEdition = existingEditions.find(e => e.status === 'published');

    // Create the edition as draft — publish after review/DOI minting
    const edition: TranslationEdition = {
      id: crypto.randomUUID(),
      book_id: bookId,
      tenantId,
      version,
      version_label,
      status: 'draft',
      created_at: new Date(),
      page_ids: translatedPages.map(p => p.id),
      page_count: translatedPages.length,
      content_hash: contentHash,
      contributors: allContributors,
      citation: {
        title: depositTitle(book),
        original_title: book.title,
        original_author: book.author,
        // original_language is the language we translated FROM; work_language
        // appears beside it only when the work itself is in a third language.
        ...citationLanguageFields(book),
        original_published: book.published,
        target_language: 'en',
      },
      license,
      previous_version_id: previousEdition?.id,
      previous_version_doi: previousEdition?.doi,
      changelog,
      front_matter,
    };

    // Add draft edition alongside existing ones (don't supersede until DOI minting)
    const updatedEditions = [...existingEditions, edition];

    // Update the book
    await db.collection('books').updateOne(
      { id: bookId, tenantId },
      {
        $set: {
          editions: updatedEditions,
          updated_at: new Date(),
        }
      }
    );

    logAuditEvent({
      action: 'edition_created',
      book_id: bookId,
      book_title: book.title,
      pages_affected: translatedPages.length,
      metadata: { version, license, edition_id: edition.id },
    });

    return NextResponse.json({
      success: true,
      edition,
      message: `Edition ${version} draft created`,
    });
  } catch (error) {
    console.error('Error creating edition:', error);
    return NextResponse.json(
      { error: 'Failed to create edition' },
      { status: 500 }
    );
  }
}, { minRole: 'editor' });

// PATCH /api/books/[id]/editions - Update edition (add DOI after minting)
export const PATCH = withAuth(async (request, session, context) => {
  try {
    const { tenant, id: bookId } = await context.params;
    const body = await request.json();
    const { edition_id, doi, doi_url, license } = body as {
      edition_id: string;
      doi?: string;
      doi_url?: string;
      license?: string;
    };

    if (!edition_id) {
      return NextResponse.json({ error: 'edition_id is required' }, { status: 400 });
    }
    if (license && !isEditionLicence(license)) {
      return NextResponse.json({ error: `Unknown licence: ${JSON.stringify(license)}` }, { status: 400 });
    }

    const db = await getDb();
    const tenantId = await resolveTenantId(tenant);

    if (!tenantId) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }

    const book = await db.collection('books').findOne({ id: bookId, tenantId }) as unknown as Book | null;
    if (!book) {
      return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    }

    const editions = (book.editions || []) as TranslationEdition[];
    const editionIndex = editions.findIndex(e => e.id === edition_id);

    if (editionIndex === -1) {
      return NextResponse.json({ error: 'Edition not found' }, { status: 404 });
    }

    // Update the edition
    if (doi) {
      editions[editionIndex].doi = doi;
      // Adding a DOI promotes draft → published
      if (editions[editionIndex].status === 'draft') {
        // Supersede any currently published edition
        for (let i = 0; i < editions.length; i++) {
          if (editions[i].status === 'published') {
            editions[i] = { ...editions[i], status: 'superseded' };
          }
        }
        editions[editionIndex].status = 'published';
        editions[editionIndex].published_at = new Date();
      }
    }
    if (doi_url) editions[editionIndex].doi_url = doi_url;
    if (license) editions[editionIndex].license = license;

    await db.collection('books').updateOne(
      { id: bookId, tenantId },
      {
        $set: {
          editions,
          ...(doi ? { doi, current_edition_id: edition_id } : {}),
          updated_at: new Date(),
        }
      }
    );

    return NextResponse.json({
      success: true,
      edition: editions[editionIndex],
    });
  } catch (error) {
    console.error('Error updating edition:', error);
    return NextResponse.json(
      { error: 'Failed to update edition' },
      { status: 500 }
    );
  }
}, { minRole: 'editor' });
