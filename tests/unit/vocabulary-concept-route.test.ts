import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/vocabulary/concepts/[...slug]/route';
import vocab from '@/data/concept-aliases.json';
import { NS, buildGraph, slug as slugOf } from '../../scripts/lib/concept-aliases-skos.mjs';

const call = (segments: string[], qs = '', accept = '') =>
  GET(
    new NextRequest(`https://sourcelibrary.org/api/vocabulary/concepts/${segments.join('/')}${qs}`, { headers: accept ? { accept } : {} }),
    { params: Promise.resolve({ slug: segments }) },
  );

type Node = Record<string, unknown> & { '@id': string };
const graphOf = async (segments: string[]) => ((await (await call(segments, '?format=jsonld')).json()) as { '@graph': Node[] })['@graph'];

describe('GET /api/vocabulary/concepts/<slug>', () => {
  const g = buildGraph(vocab);
  const withRelated = g.concepts.find((c) => c.related.length || c.closeMatch.length)!;

  it('serves the concept as JSON-LD with prefLabel, inScheme and its links', async () => {
    const graph = await graphOf([slugOf(withRelated.prefLabel)]);
    const concept = graph.find((n) => n['@id'] === withRelated.id)!;
    expect(concept['@type']).toBe('skos:Concept');
    expect(concept['skos:inScheme']).toEqual({ '@id': NS.scheme });
    expect(concept['skos:prefLabel']).toBeTruthy();
    const links = [...((concept['skos:related'] as unknown[]) || []), ...((concept['skos:closeMatch'] as unknown[]) || [])];
    expect(links.length).toBe(withRelated.related.length + withRelated.closeMatch.length);
    // only this concept, never the other 125
    expect(graph.filter((n) => n['@type'] === 'skos:Concept' && n['@id'].startsWith(NS.base) && !n['@id'].includes('/term/')).length).toBe(1);
  });

  it('serves Turtle by default and negotiates JSON-LD on Accept', async () => {
    const ttl = await call([slugOf(withRelated.prefLabel)]);
    expect(ttl.headers.get('content-type')).toContain('text/turtle');
    expect(await ttl.text()).toContain(`<${withRelated.id}>`);
    const ld = await call([slugOf(withRelated.prefLabel)], '', 'application/ld+json');
    expect(ld.headers.get('content-type')).toContain('application/ld+json');
  });

  it('resolves every concept URI the collection publishes, non-Latin slugs included', async () => {
    for (const c of g.concepts) {
      const segs = c.id.slice(NS.base.length).split('/').map(decodeURIComponent);
      expect((await call(segs)).status).toBe(200);
    }
  });

  it('resolves a minted term and the scheme, and 404s an unknown slug', async () => {
    const term = g.terms[0];
    expect((await call(['term', decodeURIComponent(term.id.slice((NS.base + 'term/').length))])).status).toBe(200);
    expect((await call(['scheme', 'concept-aliases'])).status).toBe(200);
    expect((await call(['no-such-concept'])).status).toBe(404);
  });
});
