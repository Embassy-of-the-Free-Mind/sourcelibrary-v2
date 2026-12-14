import { NextRequest, NextResponse } from 'next/server';
import { getReadDb } from '@/lib/mongodb';
import { findKnownItem } from '@/lib/known-item';
import { withApiAuth } from '@/lib/api-auth';
import { resolveSearchScope } from '@/lib/tenant-search-scope';

export const preferredRegion = 'fra1';

/**
 * GET /api/works/find?author=Seneca&work=De ira&aka=On Anger&locator=II.21&quote=…
 *
 * Known-item lookup (#2382): "do you hold THIS work, and which book do I open?"
 * The backend of the MCP `find_work` tool. Matching is `findKnownItem()`
 * (src/lib/known-item.ts): the books that ARE the work, best edition to read
 * first, and the page where the work or the cited part starts when a chapter
 * list says so. A search ranks books that mention the words; this refuses them.
 *
 * PUBLIC, so unpublished copies are counted (`held_not_public`), never
 * described — the same rule as /api/books/check-duplicate.
 *
 * Query params:
 *   work     — title of the work, in any language (required)
 *   author   — author, any form; leave out for an anonymous work
 *   aka      — another title of the same work (repeatable, up to 5): give the
 *              original title AND the English one when you know both
 *   locator  — where in the work ("Book VI", "II.21", "1259a")
 *   quote    — a line of the work; its page is looked for in the matched books
 *   prefer   — english (default) | original: which edition ranks first
 *   limit    — editions returned (default 10, max 25)
 *
 * Response: { verdict, summary, editions[], total_editions, held_not_public,
 *   related[], by_same_author[], passage, canonical_reference, next_steps[], limits[] }
 *
 * Whole-library only: on a partner reading room it answers 404, because it
 * would describe books outside that room with links to the main site
 * (tenant-lockdown.md).
 *
 * Read-only.
 */
export const GET = withApiAuth(async (request: NextRequest) => {
  const { searchParams } = new URL(request.url);
  const work = (searchParams.get('work') || searchParams.get('title') || '').trim();
  if (work.length < 2 || !/[\p{L}\p{N}]/u.test(work)) {
    return NextResponse.json({ error: 'work (the title of the work, min 2 chars) required' }, { status: 400 });
  }
  const scope = await resolveSearchScope(request);
  if (scope.kind !== 'global') {
    return NextResponse.json({ error: 'This lookup covers the whole library and is served on sourcelibrary.org only.' }, { status: 404 });
  }
  const clip = (v: string | null, n: number) => (v ? v.trim().slice(0, n) : undefined);
  const limitRaw = parseInt(searchParams.get('limit') || '', 10);
  try {
    const db = await getReadDb();
    const result = await findKnownItem(db, {
      work: work.slice(0, 200),
      author: clip(searchParams.get('author'), 120),
      also_known_as: searchParams.getAll('aka').concat(searchParams.getAll('also_known_as')).map((s) => s.trim().slice(0, 200)).filter(Boolean).slice(0, 5),
      locator: clip(searchParams.get('locator'), 120),
      quote: clip(searchParams.get('quote'), 600),
      prefer: searchParams.get('prefer') === 'original' ? 'original' : 'english',
      limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
    });
    return NextResponse.json(result);
  } catch (err) {
    console.error('[works/find]', err);
    // Never a bare empty answer: a caller would read it as "not held".
    return NextResponse.json({ error: 'The lookup failed. This is not an answer about holdings; try again.' }, { status: 503 });
  }
}, { route: 'works-find' });
