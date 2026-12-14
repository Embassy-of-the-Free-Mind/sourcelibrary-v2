import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { resolveTenantId } from '@/lib/tenant-context';
import BookDetailPage, { generateMetadata as parentGenerateMetadata } from '@/app/book/[id]/page';

// Iframe-target wrapper. Partner Webflow sites embed Source Library via
// public/embed/v1.js, which loads iframes at
// `${BASE_URL}/embed/${tenant}/book/${slug}` (BASE_URL defaults to
// sourcelibrary.org). Phase Final kept this wrapper intact — proxy.ts
// stamps the x-tenant-* headers for /embed/[tenant]/* so the global
// BookDetailPage downstream sees `isEmbedded` and applies the lockdown UI.

export async function generateMetadata({ params }: { params: Promise<{ tenant: string; slug: string }> }): Promise<Metadata> {
    const { tenant, slug } = await params;
    const meta = await parentGenerateMetadata({
      params: Promise.resolve({ id: slug }),
      // Read only for the host the citation tags name (src/lib/citation-tags.ts).
      tenantContext: { id: null, slug: tenant, isEmbedded: true, source: 'embed-path' },
    });
    // The parent's canonical is relative, so it resolves against sourcelibrary.org, which
    // now 308s BPH books back here: a canonical loop. BPH books are canonical on their own host.
    if (tenant === 'bph' && meta.alternates?.canonical) {
      return { ...meta, alternates: { ...meta.alternates, canonical: `https://bph.sourcelibrary.org/book/${slug}`, languages: undefined } };
    }
    return meta;
}

export const preferredRegion = 'fra1';
export const dynamicParams = true;
export async function generateStaticParams() { return []; }

export default async function EmbedBookPage({ params }: { params: Promise<{ tenant: string; slug: string }> }) {
    const { tenant, slug } = await params;
    const tenantId = await resolveTenantId(tenant);

    if (!tenantId) notFound();

    return (
        <BookDetailPage
            params={Promise.resolve({ id: slug })}
            tenantContext={{ id: tenantId, slug: tenant, isEmbedded: true, source: 'embed-path' }}
        />
    );
}
