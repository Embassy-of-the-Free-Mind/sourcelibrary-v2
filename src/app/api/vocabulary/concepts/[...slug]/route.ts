// PRIOR ART: ../route.ts serves the whole vocabulary; this serves one URI of it. Same serialisers
// (scripts/lib/concept-aliases-skos.mjs), reused with its `focus` option rather than re-written.
import { NextRequest, NextResponse } from 'next/server';
import vocab from '@/data/concept-aliases.json';
import { NS, hasNode, toJsonLd, toTurtle } from '../../../../../../scripts/lib/concept-aliases-skos.mjs';

/**
 * GET /api/vocabulary/concepts/<slug> — one SKOS concept, the URI the whole-vocabulary dump names it by.
 *
 * Also answers the other URIs the dump mints under the same base: `term/<slug>` (a translator's rendering),
 * `scheme/concept-aliases` and `<slug>/alias/<term>` (the PROV-O assertion behind one alias row).
 * Content negotiation is the same as the collection: Turtle by default, JSON-LD on `?format=jsonld` or
 * `Accept: application/ld+json`. A concept carries prefLabel, altLabel, inScheme, closeMatch and related; the
 * vocabulary has no broader/narrower or exactMatch rows, so none are emitted. https://sourcelibrary.org/concept/<slug>
 * 308-redirects here for browsers (next.config.ts). Under /api/ because the edge 403s plain HTTP clients on HTML paths.
 */
function wantsJsonLd(request: NextRequest): boolean {
  const format = request.nextUrl.searchParams.get('format');
  if (format) return format === 'jsonld' || format === 'json-ld' || format === 'json';
  return (request.headers.get('accept') || '').includes('application/ld+json');
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  // Params arrive decoded; the vocabulary's slugs are percent-encoded per segment (non-Latin terms), so re-encode.
  const uri = NS.base + slug.map((s) => encodeURIComponent(s)).join('/');
  if (!hasNode(vocab, uri)) {
    return NextResponse.json(
      { error: 'Unknown concept' },
      { status: 404, headers: { 'Cache-Control': 'public, max-age=300, s-maxage=3600', 'Access-Control-Allow-Origin': '*' } },
    );
  }
  const headers = {
    'Cache-Control': 'public, max-age=3600, s-maxage=86400',
    'Access-Control-Allow-Origin': '*',
    Vary: 'Accept',
  };
  if (wantsJsonLd(request)) {
    return new NextResponse(JSON.stringify(toJsonLd(vocab, { focus: uri })), {
      headers: { ...headers, 'Content-Type': 'application/ld+json; charset=utf-8' },
    });
  }
  return new NextResponse(toTurtle(vocab, { focus: uri }), {
    headers: { ...headers, 'Content-Type': 'text/turtle; charset=utf-8' },
  });
}
