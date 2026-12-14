import { NextRequest, NextResponse } from 'next/server';
import { getReadDb } from '@/lib/mongodb';
import { resolveApiKey, checkKeyRequestRate } from '@/lib/dataset/api-keys';
import { apiTermsRequiredBody } from '@/lib/api-terms-version';
import { logAccess } from '@/lib/dataset/access-logger';
import { apiKeyIdentity, keyCollections } from '@/lib/api-limits';
import { checkPageBudget, bulkBudgetExceededBody, reservePageBudget, type PageReservation } from '@/lib/api-budget';
import { getClientIp } from '@/lib/rate-limit';
import { DatasetPageRecord } from '@/lib/dataset/types';
import { markForExport } from '@/lib/provenance';
import { keyRef } from '@/lib/bot-attribution';
import { traceRefFor } from '@/lib/trace-ref';
import { gradePages, GRADE_SUBFIELDS } from '@/lib/provenance-grade';

export const maxDuration = 30;

/**
 * Keyset cursor over the (book_id, page_number) sort key: "<book_id>:<page>".
 * Returns a Mongo clause selecting everything strictly after that point, or
 * null for an absent/malformed cursor (which falls back to `offset` rather
 * than erroring — a bad cursor should not lose a caller their whole walk).
 */
function parseCursor(after: string | null): Record<string, unknown> | null {
  if (!after) return null;
  const sep = after.lastIndexOf(':');
  if (sep <= 0) return null;
  const bookId = after.slice(0, sep);
  const pageNumber = parseInt(after.slice(sep + 1), 10);
  if (!bookId || !Number.isFinite(pageNumber)) return null;
  return {
    $or: [
      { book_id: { $gt: bookId } },
      { book_id: bookId, page_number: { $gt: pageNumber } },
    ],
  };
}

/**
 * GET /api/dataset/v1/pages
 *
 * Streaming JSONL endpoint for dataset pages.
 * Requires API key via Authorization: Bearer sl_data_...
 *
 * Query params:
 *   language  - filter by book language
 *   cluster   - filter by taxonomy cluster
 *   from_year - minimum publication year
 *   to_year   - maximum publication year
 *   content   - ocr, translation, or both (default: both)
 *   after     - keyset cursor "<book_id>:<page_number>"; USE THIS to walk the
 *               corpus. Echo the X-Next-Cursor response header back until it
 *               stops being returned. Constant-time; offset is not.
 *   offset    - pagination offset (default: 0). Fine for shallow reads; at
 *               deep offsets it walks every skipped document and will exceed
 *               maxDuration. Ignored when `after` is supplied.
 *   limit     - max records (default: 1000, max: 10000)
 *
 * Each row carries `provenance_grade` per text field (sourcelibrary-v3 #201): recorded, human,
 * recorded_on_page, imported, inferred or not_recorded, the month written, and the batch_jobs /
 * gemini_usage record that corroborates it. Graded on read (src/lib/provenance-grade.ts); the call
 * log is read once per book in the response, through indexes.
 */
export async function GET(request: NextRequest) {
  // The pages this call reserved (#855). This door's served pages are counted
  // from the access log, which serveBulk writes and awaits; the reservation only
  // holds them until then, so it settles to 0 whatever the call returned.
  const held: { reservation: PageReservation | null } = { reservation: null };
  try {
    return await serveBulk(request, held);
  } finally {
    await held.reservation?.settle(0).catch((err) => console.error('[dataset] reservation settle failed:', err));
  }
}

async function serveBulk(request: NextRequest, held: { reservation: PageReservation | null }): Promise<Response> {
  // Authenticate
  const { doc: apiKey, termsRequired } = await resolveApiKey(request.headers.get('authorization'));
  if (termsRequired) return NextResponse.json(apiTermsRequiredBody(), { status: 403 });
  if (!apiKey) {
    return NextResponse.json(
      { error: 'Invalid or missing API key. Get one at https://sourcelibrary.org/dataset' },
      { status: 401 }
    );
  }

  const rpm = checkKeyRequestRate(apiKey);
  if (!rpm.allowed) {
    return NextResponse.json(
      { error: 'Requests-per-minute limit reached for this key. Slow down and retry.' },
      { status: 429, headers: { 'Retry-After': String(rpm.retryAfter ?? 60) } }
    );
  }

  // Daily page cap: the SAME pool and the same number as /text, /quote and the
  // MCP text tools (#828). This door used to keep its own count against the
  // stored per-key number, so a key had one allowance here and another there.
  const budget = await checkPageBudget({ identity: apiKeyIdentity(apiKey), request });
  if (!budget.allowed) {
    return NextResponse.json(bulkBudgetExceededBody(budget), { status: 429, headers: { 'Retry-After': '3600' } });
  }

  const { searchParams } = new URL(request.url);
  const language = searchParams.get('language');
  const cluster = searchParams.get('cluster');
  const fromYear = searchParams.get('from_year');
  const toYear = searchParams.get('to_year');
  const content = searchParams.get('content') || 'both';
  const offset = Math.max(0, parseInt(searchParams.get('offset') || '0'));
  const requestedLimit = Math.min(10000, Math.max(1, parseInt(searchParams.get('limit') || '1000')));
  // A capped key is served no more rows than it has left today. Before #828 the
  // check ran once, ahead of the read, so the first call of the day could take
  // 10,000 rows on a 2,000-page key. `budget.limit` is -1 for an uncapped key.
  const askLimit = budget.limit > 0 ? Math.min(requestedLimit, budget.remaining) : requestedLimit;

  // Check permissions
  if (language && apiKey.permissions.languages !== '*') {
    if (!apiKey.permissions.languages.includes(language)) {
      return NextResponse.json(
        { error: `Your API key does not have access to "${language}". Upgrade your plan or contact sales.` },
        { status: 403 }
      );
    }
  }
  if (cluster && apiKey.permissions.clusters !== '*') {
    if (!apiKey.permissions.clusters.includes(cluster)) {
      return NextResponse.json(
        { error: `Your API key does not have access to cluster "${cluster}". Upgrade your plan or contact sales.` },
        { status: 403 }
      );
    }
  }

  // That remainder is as this call read it; keys sent together each read the same
  // one. Reserve the rows before reading them, and serve no more than the grant (#855).
  let limit = askLimit;
  if (budget.limit > 0) {
    held.reservation = await reservePageBudget({ identity: apiKeyIdentity(apiKey), request, route: 'dataset.pages', want: askLimit });
    if (held.reservation.granted === 0) {
      return NextResponse.json(bulkBudgetExceededBody(held.reservation.check), { status: 429, headers: { 'Retry-After': held.reservation.check.busy ? '5' : '3600' } });
    }
    limit = held.reservation.granted;
  }

  const db = await getReadDb();

  // Build book filter
  const bookFilter: any = { visible: true };
  if (language) bookFilter.language = language;
  if (cluster) bookFilter['taxonomy.cluster'] = cluster;
  // A key limited to some collections walks only their books, whatever it asks for (#828).
  const scope = keyCollections(apiKey);
  if (scope) bookFilter.collections = { $in: scope };
  if (fromYear || toYear) {
    bookFilter.year = {};
    if (fromYear) bookFilter.year.$gte = parseInt(fromYear);
    if (toYear) bookFilter.year.$lte = parseInt(toYear);
  }

  // Require at least OCR or translation
  const pageFilter: any = {};
  if (content === 'ocr') {
    pageFilter['ocr.data'] = { $exists: true, $ne: '' };
  } else if (content === 'translation') {
    pageFilter['translation.data'] = { $exists: true, $ne: '' };
  } else {
    pageFilter.$or = [
      { 'ocr.data': { $exists: true, $ne: '' } },
      { 'translation.data': { $exists: true, $ne: '' } },
    ];
  }

  // Get matching book IDs with metadata.
  // pages.book_id holds the PUBLIC string id (books.id), never the ObjectId —
  // joining on _id matches nothing and this endpoint served 0 records for
  // every query until 2026-08-31 (books.id ≠ _id, see
  // book-deletion-and-identity.md). Positive control before shipping a change
  // here: one known-good language filter must return rows.
  const books = await db.collection('books')
    .find(bookFilter)
    .project({ _id: 1, id: 1, title: 1, author: 1, year: 1, language: 1, slug: 1, 'taxonomy.cluster': 1, 'taxonomy.subcluster': 1 })
    .toArray();

  const publicId = (b: { id?: string; _id?: unknown }) => b.id || String(b._id);
  const bookMap = new Map(books.map(b => [publicId(b), b]));
  const bookIds = books.map(publicId);

  if (bookIds.length === 0) {
    return new Response('', {
      status: 200,
      headers: {
        'Content-Type': 'application/x-ndjson',
        'X-Total-Records': '0',
      },
    });
  }

  // Query pages.
  // Two pagination modes. `after` is a keyset cursor on the sort key
  // (book_id, page_number) and is the one to use for walking the corpus:
  // measured on prod, offset=50000 costs 12.2s and grows linearly (it walks
  // every skipped doc), while the equivalent cursor read is 155ms and flat,
  // because {book_id:1, page_number:1} is indexed. At a few hundred thousand
  // rows in, offset alone exceeds this route's 30s maxDuration. `offset` is
  // kept for compatibility and for shallow reads.
  const cursorClause = parseCursor(searchParams.get('after'));
  const pageQuery = {
    $and: [
      { book_id: { $in: bookIds } },
      pageFilter,
      ...(cursorClause ? [cursorClause] : []),
    ],
  };

  const pages = await db.collection('pages')
    .find(pageQuery)
    .project({
      _id: 1,
      id: 1,
      book_id: 1,
      page_number: 1,
      'ocr.data': 1,
      'translation.data': 1,
      // what the provenance grader reads (no text bodies beyond the two above)
      ...Object.fromEntries(GRADE_SUBFIELDS.flatMap((k) => [[`ocr.${k}`, 1], [`translation.${k}`, 1]])),
    })
    .sort({ book_id: 1, page_number: 1 })
    .skip(cursorClause ? 0 : offset)
    .limit(limit)
    .toArray();

  // Build JSONL. Every text field carries the invisible provenance imprimatur
  // with a key-derived ref (#4491): this is the KEYED bulk egress, and a key
  // is attribution by design — the mark names the consumer that pulled the
  // passage. Invisible, deliberately strippable (attribution, not DRM); a
  // negotiated bit-clean corpus is delivered offline, never through this
  // endpoint.
  // Opaque SLA- ref instead when traced copies are on (#8150 slice 8, dark by default).
  const ref = traceRefFor({ apiKeyId: String(apiKey._id) }) ?? keyRef(String(apiKey._id));
  const markText = (text: string | undefined, bookId: string) =>
    text ? markForExport(text, bookId, { ref }) : null;

  // Provenance grade per field, for the text this response serves. A failed call-log read leaves
  // the grade standing and `corroborated: null`, and says so in a header — never a silent `false`.
  const servesText = (p: any, f: 'ocr' | 'translation') => typeof p[f]?.data === 'string' && p[f].data.length > 0;
  let callLog = 'read';
  let graded: Awaited<ReturnType<typeof gradePages>>['grades'];
  try {
    ({ grades: graded } = await gradePages(db, pages as any[], servesText));
  } catch (e) {
    console.error('[dataset/v1/pages] provenance call-log read failed:', (e as Error).message);
    callLog = 'unavailable';
    ({ grades: graded } = await gradePages(db, pages as any[], servesText, { skipCallLog: true }));
  }

  const bookIdsAccessed = new Set<string>();
  const lines: string[] = [];

  for (const page of pages) {
    const bookId = String(page.book_id);
    const book = bookMap.get(bookId);
    if (!book) continue;

    bookIdsAccessed.add(bookId);

    const record: DatasetPageRecord = {
      book_id: bookId,
      page_number: page.page_number,
      language: book.language || 'Unknown',
      original_text: markText(page.ocr?.data, bookId),
      english_translation: markText(page.translation?.data, bookId),
      book_title: book.title || '',
      author: book.author || '',
      year: book.year || null,
      cluster: book.taxonomy?.cluster || null,
      subcluster: book.taxonomy?.subcluster || null,
      source_url: `https://sourcelibrary.org/book/${book.slug || bookId}?page=${page.page_number}`,
      provenance_grade: graded.get(page) ?? {},
    };

    lines.push(JSON.stringify(record));
  }

  // Awaited: the daily cap is read from this log, so the next call has to see it.
  await logAccess({
    api_key_id: apiKey._id,
    user_id: apiKey.user_id,
    timestamp: new Date(),
    endpoint: '/api/dataset/v1/pages',
    filters: { language, cluster, fromYear, toYear, content },
    records_returned: lines.length,
    book_ids: Array.from(bookIdsAccessed),
    format: 'jsonl',
    // cf-connecting-ip first — behind the CDN, x-forwarded-for is a Cloudflare
    // edge node (#3491). logAccess anonymizes before storing.
    ip_address: getClientIp(request),
  });

  // Keyset cursor for the next page. Derived from the last PAGE row, not the
  // last emitted line: a row whose book was filtered out still advances the
  // scan, and dropping it from the cursor would replay it forever.
  const lastPage = pages[pages.length - 1];
  const nextCursor = pages.length === limit && lastPage
    ? `${String(lastPage.book_id)}:${lastPage.page_number}`
    : null;

  return new Response(lines.join('\n') + (lines.length ? '\n' : ''), {
    status: 200,
    headers: {
      ...(nextCursor ? { 'X-Next-Cursor': nextCursor } : {}),
      'Content-Type': 'application/x-ndjson',
      'X-Total-Records': String(lines.length),
      'X-Provenance-Call-Log': callLog,
      'X-Offset': String(offset),
      'X-Limit': String(limit),
      ...(budget.limit > 0 ? { 'X-Daily-Page-Limit': String(budget.limit), 'X-Daily-Pages-Left': String(Math.max(0, budget.remaining - lines.length)) } : {}),
    },
  });
}
