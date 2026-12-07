import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/vocabulary/concepts/route';
import { NS } from '../../scripts/lib/concept-aliases-skos.mjs';

const req = (qs = '', accept = '') =>
  new NextRequest(`https://sourcelibrary.org/api/vocabulary/concepts${qs}`, { headers: accept ? { accept } : {} });

describe('GET /api/vocabulary/concepts', () => {
  it('serves Turtle by default, with the concept scheme in it', async () => {
    const res = await GET(req());
    expect(res.headers.get('content-type')).toContain('text/turtle');
    const body = await res.text();
    expect(body).toContain(`<${NS.scheme}> a skos:ConceptScheme`);
    expect(body).toContain('skos:prefLabel');
  });

  it('serves JSON-LD on ?format=jsonld and on the Accept header', async () => {
    for (const r of [req('?format=jsonld'), req('', 'application/ld+json')]) {
      const res = await GET(r);
      expect(res.headers.get('content-type')).toContain('application/ld+json');
      const doc = await res.json();
      expect(doc['@graph'].some((n: { '@id': string }) => n['@id'] === NS.scheme)).toBe(true);
    }
  });
});
