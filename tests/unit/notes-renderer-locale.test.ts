import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// #7098 — the handwritten-manuscript notice and the Page Info page chip were
// hard-coded English under /es, /la, /nl and /zh chrome.
let pathname = '/book/x/page/1';
vi.mock('next/navigation', () => ({ usePathname: () => pathname }));

import NotesRenderer from '@/components/reader/NotesRenderer';

const PAGE = '<script>handwritten</script>\n<page-num>12</page-num>\n\nVerum, sine mendacio, certum et verissimum.';

const render = (path: string, showMetadata: boolean) => {
  pathname = path;
  return renderToStaticMarkup(React.createElement(NotesRenderer, { text: PAGE, showMetadata, showNotes: true }));
};

describe('NotesRenderer chrome follows the URL locale (#7098)', () => {
  it('keeps the page chip at the root', () => {
    expect(render('/book/x/page/1', true)).toContain('p. 12');
  });

  it('renders the page chip in Chinese under /zh', () => {
    expect(render('/zh/book/x/page/1', true)).toContain('第 12 页');
  });
});

// #2095 — a handwritten page no longer carries a generic "may contain uncertain readings" banner, in any locale,
// with the metadata panel shown or hidden.
describe('NotesRenderer: no generic manuscript caveat (#2095)', () => {
  it('shows no uncertain-readings banner', () => {
    for (const path of ['/book/x/page/1', '/es/book/x/page/1', '/la/book/x/page/1', '/nl/book/x/page/1', '/zh/book/x/page/1']) {
      for (const shown of [true, false]) {
        const html = render(path, shown);
        for (const word of ['uncertain readings', 'lecturas inciertas', 'lectiones incertas', 'onzekere lezingen', '不确定的释读']) {
          expect(html, `${path} ${shown}`).not.toContain(word);
        }
      }
    }
  });
});

describe('NotesRenderer: a page whose only metadata is its script draws no empty panel (#2095)', () => {
  it('renders no metadata box for a handwritten page with nothing else to show', () => {
    pathname = '/book/x/page/1';
    const html = renderToStaticMarkup(React.createElement(NotesRenderer, { text: '<script>handwritten</script>\n\nVerum.', showMetadata: true, showNotes: true }));
    expect(html).not.toContain('bg-stone-50/50');
  });
});
