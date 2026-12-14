import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import DublinCoreMeta from '@/components/seo/DublinCoreMeta';

/**
 * The book page renders its Dublin Core block inside the body; a Signposting reader
 * only looks in the head (#2252 item 3). React places a <link> in the head.
 */
describe('DublinCoreMeta cite-as', () => {
  const page = (citeAs?: string) => renderToString(
    <html><head /><body><main><DublinCoreMeta tags={{ 'DC.title': 'T' }} citeAs={citeAs} /></main></body></html>,
  );

  it('puts the cite-as link in the head', () => {
    const html = page('https://doi.org/10.5281/zenodo.2');
    const head = html.slice(0, html.indexOf('</head>'));
    expect(head).toContain('<link rel="cite-as" href="https://doi.org/10.5281/zenodo.2"/>');
  });

  it('writes none where the book has no DOI', () => {
    expect(page()).not.toContain('cite-as');
  });
});
