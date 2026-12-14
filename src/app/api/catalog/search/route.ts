import { NextRequest, NextResponse } from 'next/server';
import { getReadDb } from '@/lib/mongodb';
import { withCuratorAuth } from '@/lib/auth-helpers';

export const dynamic = 'force-dynamic';

// Escape special regex characters to prevent ReDoS
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const MAX_LIMIT = 50;
const MAX_QUERY_CHARS = 100;
const MAX_QUERY_WORDS = 8;
// A query that matches nothing reads all 250K catalogue rows (0.8 s for one word, measured
// 2026-12-13); no index can serve an unanchored, case-insensitive match. This stops a slow one.
const MAX_SCAN_MS = 5000;

interface CatalogResult {
  id: string;
  title: string;
  author: string;
  year: string;
  language: string;
  description: string;
  publisher?: string;
  placeOfPublication?: string;
  printer?: string;
  source: 'ia' | 'bph';
  iaIdentifier?: string;
  imageUrl?: string;
}

// Curators only (ops #31): the one caller is the catalogue lookup on the upload form, which
// only staff can submit. Each call is a scan of the whole catalogue, so it is not a route for
// anonymous callers. Same gate as its sibling /api/ustc/search.
export const GET = withCuratorAuth(async (request: NextRequest) => {
  const searchParams = request.nextUrl.searchParams;
  const query = (searchParams.get('q')?.toLowerCase() || '').trim().slice(0, MAX_QUERY_CHARS);
  const source = searchParams.get('source') || 'all'; // 'ia', 'bph', or 'all'
  // 1 to 50: the two callers ask for 10 and 20, and `limit=0` means "no limit" to MongoDB.
  const asked = parseInt(searchParams.get('limit') || '20', 10);
  const limit = Number.isFinite(asked) ? Math.min(Math.max(asked, 1), MAX_LIMIT) : 20;

  if (!query || query.length < 2) {
    return NextResponse.json({
      results: [],
      total: 0,
      message: 'Please enter at least 2 characters to search'
    });
  }

  try {
    const db = await getReadDb();

    // Split query into words and search for all of them
    const words = query.split(/\s+/).filter(w => w.length >= 2).slice(0, MAX_QUERY_WORDS);

    // Build query - each word must match in title, author, year, or description
    const wordConditions = words.map(word => {
      const safe = escapeRegex(word);
      return {
        $or: [
          { title: { $regex: safe, $options: 'i' } },
          { author: { $regex: safe, $options: 'i' } },
          { year: { $regex: safe, $options: 'i' } },
          { description: { $regex: safe, $options: 'i' } }
        ]
      };
    });

    const searchQuery: Record<string, unknown> = wordConditions.length > 0
      ? { $and: wordConditions }
      : {};

    // Filter by source if specified
    if (source !== 'all') {
      searchQuery.source = source;
    }

    const docs = await db.collection('external_catalog')
      .find(searchQuery, { maxTimeMS: MAX_SCAN_MS })
      .limit(limit)
      .toArray();

    const results: CatalogResult[] = docs.map(doc => ({
      id: doc.identifier || doc._id.toString(),
      title: doc.title || 'Untitled',
      author: doc.author || 'Unknown',
      year: doc.year || 'Unknown',
      language: doc.language || 'Unknown',
      description: doc.description || '',
      publisher: doc.publisher || undefined,
      placeOfPublication: doc.placeOfPublication || undefined,
      printer: doc.printer || undefined,
      source: doc.source as 'ia' | 'bph',
      iaIdentifier: doc.source === 'ia' ? doc.identifier : undefined,
      imageUrl: doc.imageUrl || undefined
    }));

    return NextResponse.json({
      results,
      total: results.length,
      query,
      source
    });
  } catch (error) {
    console.error('Catalog search error:', error);
    return NextResponse.json({
      results: [],
      total: 0,
      error: 'Search failed'
    }, { status: 500 });
  }
});
