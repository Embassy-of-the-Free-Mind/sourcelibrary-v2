// PRIOR ART: scripts/lib/concept-aliases-skos.mjs builds the SKOS + PROV-O graph
// (tested by tests/unit/concept-aliases-skos.test.ts) but nothing served it;
// src/lib/concept-aliases.ts reads the same JSON for search expansion only.
// This route is the publication: the serialisers are reused, not re-written.
import { NextRequest, NextResponse } from 'next/server';
import vocab from '@/data/concept-aliases.json';
import { toJsonLd, toTurtle } from '../../../../../scripts/lib/concept-aliases-skos.mjs';

/**
 * GET /api/vocabulary/concepts — the curated concept vocabulary (#4725) as SKOS,
 * with each alias row's confidence, judge run and reason as PROV-O.
 *
 * Turtle by default; JSON-LD with `?format=jsonld` or `Accept: application/ld+json`.
 * It lives under /api/ because harvesters are plain HTTP clients, and the edge
 * challenges those on HTML paths but not on the API.
 *
 * The file only changes on a deploy, so each instance serialises it once and the
 * CDN holds it for a day.
 */
let turtle: string | null = null;
let jsonld: string | null = null;

function wantsJsonLd(request: NextRequest): boolean {
  const format = request.nextUrl.searchParams.get('format');
  if (format) return format === 'jsonld' || format === 'json-ld' || format === 'json';
  return (request.headers.get('accept') || '').includes('application/ld+json');
}

export async function GET(request: NextRequest) {
  const headers = {
    'Cache-Control': 'public, max-age=3600, s-maxage=86400',
    'Access-Control-Allow-Origin': '*',
    Vary: 'Accept',
  };
  if (wantsJsonLd(request)) {
    jsonld ??= JSON.stringify(toJsonLd(vocab));
    return new NextResponse(jsonld, { headers: { ...headers, 'Content-Type': 'application/ld+json; charset=utf-8' } });
  }
  turtle ??= toTurtle(vocab);
  return new NextResponse(turtle, { headers: { ...headers, 'Content-Type': 'text/turtle; charset=utf-8' } });
}
