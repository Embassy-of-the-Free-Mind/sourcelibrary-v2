import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';
import { API_LIMITS } from '@/lib/api-limits';
import { withCuratorAuth } from '@/lib/auth-helpers';

export const dynamic = 'force-dynamic';

import { SUPABASE_URL, SUPABASE_ANON_KEY } from '@/lib/supabase';

interface SearchResult {
  id: string;
  title: string;
  englishTitle?: string;
  author?: string;
  language?: string;
  year?: string;
  place?: string;
  source?: string;
  workType?: string;
  subjectTags?: string[];
}

const MAX_QUERY_CHARS = 100;
const MAX_QUERY_WORDS = 8;

/** A reader's word, matched as text: no regex syntax reaches MongoDB. */
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A reader's query as one PostgREST `ilike` value. PostgREST reads `,` `.` `(`
 * `)` in a bare value as filter syntax, so a query like `x,id.gt.0` used to add
 * its own conditions to the `or=(…)` list. Inside double quotes they are text.
 * The characters that would end the quotes or act as extra wildcards are dropped.
 */
function ilikeContains(query: string): string {
  return `"*${query.replace(/[*%"\\]/g, ' ').trim()}*"`;
}

// Curators only: the one caller is the catalogue lookup in the book edit form, which only a
// curator can save. A query that matches nothing scans the whole catalogue table until the
// database's statement timeout, so this is not a route for anonymous callers.
export const GET = withCuratorAuth(async (request: NextRequest) => {
  const rl = checkRateLimit({ name: 'ustc-search', limit: API_LIMITS.publicReads.ustcSearchPerMinute, windowSeconds: 60 }, getClientIp(request));
  if (!rl.allowed) {
    return NextResponse.json({ results: [], error: 'Too many requests' }, { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } });
  }

  try {
    const { searchParams } = new URL(request.url);
    const query = searchParams.get('q')?.trim().slice(0, MAX_QUERY_CHARS);

    if (!query || query.length < 2) {
      return NextResponse.json({ results: [] });
    }

    const isNumericId = /^\d+$/.test(query);
    const results: SearchResult[] = [];

    // 1. Search local external_catalog (EFM + IA books, fast MongoDB)
    try {
      const db = await getDb();
      const words = query.toLowerCase().split(/\s+/).filter(w => w.length >= 2).slice(0, MAX_QUERY_WORDS).map(escapeRegex);

      if (words.length > 0) {
        const wordConditions = words.map(word => ({
          $or: [
            { title: { $regex: word, $options: 'i' } },
            { author: { $regex: word, $options: 'i' } },
            { year: { $regex: word, $options: 'i' } },
          ]
        }));

        const docs = await db.collection('external_catalog')
          .find({ $and: wordConditions })
          .limit(10)
          .toArray();

        for (const doc of docs) {
          results.push({
            id: doc.identifier || doc._id.toString(),
            title: doc.title || 'Untitled',
            author: doc.author || undefined,
            language: doc.language || undefined,
            year: doc.year || undefined,
            place: doc.placeOfPublication || undefined,
            source: doc.source === 'bph' ? 'EFM' : 'IA',
          });
        }
      }
    } catch (e) {
      console.error('Catalog search error:', e);
    }

    // 2. Search USTC enrichments (has English translations)
    try {
      const headers = {
        'apikey': SUPABASE_ANON_KEY,
        'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
      };

      const enrichedUrl = new URL(`${SUPABASE_URL}/rest/v1/ustc_enrichments`);
      enrichedUrl.searchParams.set('select', 'id,std_title,english_title,detected_language,work_type,original_author,subject_tags');
      enrichedUrl.searchParams.set('limit', '10');

      if (isNumericId) {
        enrichedUrl.searchParams.set('id', `eq.${query}`);
      } else {
        const value = ilikeContains(query);
        enrichedUrl.searchParams.set('or', `(std_title.ilike.${value},english_title.ilike.${value},original_author.ilike.${value})`);
      }

      const res = await fetch(enrichedUrl.toString(), { headers });
      if (res.ok) {
        const data = await res.json();
        for (const row of data) {
          results.push({
            id: `USTC-${row.id}`,
            title: row.std_title || '',
            englishTitle: row.english_title || undefined,
            author: row.original_author || undefined,
            language: row.detected_language || undefined,
            source: 'USTC',
            workType: row.work_type || undefined,
            subjectTags: row.subject_tags || undefined,
          });
        }
      }

      // For numeric IDs, also check full editions table (fast by primary key)
      if (isNumericId && results.length === 0) {
        const editionsUrl = new URL(`${SUPABASE_URL}/rest/v1/ustc_editions`);
        editionsUrl.searchParams.set('select', 'id,title,author_1,language_1,year,place');
        editionsUrl.searchParams.set('id', `eq.${query}`);
        const edRes = await fetch(editionsUrl.toString(), { headers });
        if (edRes.ok) {
          const edData = await edRes.json();
          for (const row of edData) {
            results.push({
              id: `USTC-${row.id}`,
              title: row.title || '',
              author: row.author_1 || undefined,
              language: row.language_1 || undefined,
              year: row.year ? String(row.year) : undefined,
              place: row.place || undefined,
              source: 'USTC',
            });
          }
        }
      }
    } catch (e) {
      console.error('USTC search error:', e);
    }

    return NextResponse.json({ results: results.slice(0, 15) });
  } catch (error) {
    console.error('Search error:', error);
    return NextResponse.json({ results: [], error: 'Search failed' }, { status: 500 });
  }
});
