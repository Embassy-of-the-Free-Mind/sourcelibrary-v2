import { NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import type { Book, TranslationEdition } from '@/lib/types';
import { withAuth } from '@/lib/auth-helpers';
import { resolveTenantId } from '@/lib/tenant-context';
import { frontMatterResponse } from '@/lib/edition-front-matter-route';

// POST /api/[tenant]/books/[id]/editions/front-matter: the tenant's twin of
// /api/books/[id]/editions/front-matter. The book is found in the tenant's scope; every
// read after it is keyed on that book (tenant-lockdown.md, invariant 2, corollary).
export const POST = withAuth(async (request, session, context) => {
  try {
    const { tenant, id: bookId } = await context.params;
    const body = await request.json();
    const db = await getDb();
    const tenantId = await resolveTenantId(tenant);
    if (!tenantId) return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    const book = await db.collection('books').findOne({ id: bookId, tenantId }) as unknown as Book | null;
    if (!book) return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    return await frontMatterResponse(body ?? {}, {
      db,
      book,
      user: session?.user?.email ?? null,
      endpoint: '/api/[tenant]/books/[id]/editions/front-matter',
      saveEditions: (editions: TranslationEdition[]) =>
        db.collection('books').updateOne({ id: bookId, tenantId }, { $set: { editions, updated_at: new Date() } }),
    });
  } catch (error) {
    console.error('Error generating front matter:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to generate front matter' },
      { status: 500 }
    );
  }
}, { minRole: 'editor' });
