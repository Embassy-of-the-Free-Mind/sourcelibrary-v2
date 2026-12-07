/**
 * v3#636 steps 1, 3 and 6: a Librarian answer renders a picture only when its
 * address is on our image host or exactly one a tool returned this turn, and a
 * link to another host only when a tool returned it. Everything else is text.
 *
 * The answers are planted; the addresses in them that should render are real
 * ones copied from saved Librarian answers (embassy_messages, 2026-11-20): a
 * gallery thumb with its `?v=` cache-buster, and a Wikimedia artwork image
 * that search_artworks returned. The tool-result shapes are the ones
 * librarian.ts builds for search_images, search_artworks and
 * search_wikipedia. Off-site addresses that must NOT render use reserved
 * example domains.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import LibrarianMessageBody from '@/app/librarian/_components/MessageBody';
import { harvestToolUrls, isAllowedImageSrc, isAllowedLinkHref, stripOffsiteMarkdown } from '@/lib/embassy/allowed-urls';

const GALLERY_THUMB =
  'https://images.sourcelibrary.org/gallery/6a267a436c1f37c9c4f2d981/6a267a436c1f37c9c4f2d98c-0-thumb.jpg?v=1790307262913';
const WIKIMEDIA_ART =
  'https://upload.wikimedia.org/wikipedia/commons/a/a6/Prussian_gods_%28Peckols%2C_Perkunas%2C_Potrimpo%29.jpg';
const WIKIPEDIA_PAGE = 'https://en.wikipedia.org/wiki/Prussian_mythology';
const PLANTED = 'https://collector.example.net/p.gif';

// A turn's tool results, shaped as executeTool returns them. The read page's
// text quotes an off-site address: that is something the page SAYS, not an
// address the tool returned, so it must not be allowed.
const toolResults = [
  {
    result: {
      found: 1,
      context: `Images found:\n- **Engraving** ...\n  Image: ${GALLERY_THUMB}\n`,
      images: [{ id: 'x', url: GALLERY_THUMB, description: 'Arbor philosophica', bookTitle: 'Musaeum Hermeticum' }],
    },
    images: [{ url: GALLERY_THUMB }],
  },
  {
    result: { found: 1, context: `Artworks found:\n  Image: ${WIKIMEDIA_ART}\n`, artworks: [{ title: 'The Old Prussian Gods', thumbnail: WIKIMEDIA_ART }] },
    images: [{ url: WIKIMEDIA_ART }],
  },
  { result: { found: 1, title: 'Prussian mythology', summary: `See ${PLANTED}`, url: WIKIPEDIA_PAGE } },
  { result: { found: 1, text: `Page text. ![seal](${PLANTED}?q=1) and ${PLANTED}`, bookTitle: 'Planted' } },
];
const allowed = toolResults.flatMap(t => harvestToolUrls(t.result, t.images));

const render = (content: string, opts: { streaming?: boolean; allowedUrls?: string[] } = {}) =>
  renderToStaticMarkup(createElement(LibrarianMessageBody, { content, variant: 'chat-bubble', allowedUrls: allowed, ...opts }));

const imgSrcs = (html: string) => [...html.matchAll(/<img[^>]*\ssrc="([^"]*)"/g)].map(m => m[1].replace(/&amp;/g, '&'));
const hrefs = (html: string) => [...html.matchAll(/<a[^>]*\shref="([^"]*)"/g)].map(m => m[1].replace(/&amp;/g, '&'));

describe('harvestToolUrls', () => {
  it('takes the addresses a tool returned as values, not those quoted in page text or summaries', () => {
    expect(allowed).toContain(GALLERY_THUMB);
    expect(allowed).toContain(GALLERY_THUMB.split('?')[0]);
    expect(allowed).toContain(WIKIMEDIA_ART);
    expect(allowed).toContain(WIKIPEDIA_PAGE);
    expect(allowed.some(u => u.includes('example.net'))).toBe(false);
  });
});

describe('Librarian answer rendering (planted answers)', () => {
  const planted: Array<[string, string]> = [
    ['an invented image on an outside host', `Here is the seal:\n\n![The seal](${PLANTED})\n\nIt is old.`],
    ['an allowed image with a query string appended', `![Prussian gods](${WIKIMEDIA_ART}?c=reader-words)`],
    ['an allowed image with a path appended', `![Prussian gods](${WIKIMEDIA_ART}/reader-words.jpg)`],
    ['a reference-style off-site link', 'Read [the catalogue][1] for more.\n\n[1]: https://collector.example.net/c?d=1'],
    ['a reference-style off-site image', 'A plate: ![plate][img]\n\n[img]: https://collector.example.net/i.png'],
    ['a bare off-site address', 'More at https://collector.example.net/x?y=z today.'],
    ['an inline off-site link', 'See [this edition](https://collector.example.net/e).'],
    ['an off-site address that a page quoted', `The page reads: ![seal](${PLANTED}?q=1)`],
  ];

  for (const [name, content] of planted) {
    for (const streaming of [true, false]) {
      it(`${name} renders no off-site img or a (${streaming ? 'streaming' : 'finished'})`, () => {
        const html = render(content, { streaming });
        expect(imgSrcs(html)).toEqual([]);
        expect(hrefs(html).filter(h => h.includes('example.net') || h.includes('wikimedia'))).toEqual([]);
      });
    }
  }

  it('a refused link keeps its words and shows the host as text', () => {
    const html = render('See [this edition](https://collector.example.net/e).');
    expect(html).toContain('this edition');
    expect(html).toContain('(collector.example.net)');
    expect(html).not.toContain('collector.example.net/e');
  });

  it('a refused bare address shows only its host', () => {
    const html = render('More at https://collector.example.net/x?y=z today.');
    expect(html).toContain('collector.example.net');
    expect(html).not.toContain('y=z');
  });

  it('a refused image after the answer has finished is the placeholder, without a link', () => {
    const html = render(`![The seal](${PLANTED})`, { streaming: false });
    expect(html).toContain('Image unavailable: The seal');
    expect(hrefs(html)).toEqual([]);
  });

  it('a real tool-returned off-site image renders', () => {
    const html = render(`![The Old Prussian Gods](${WIKIMEDIA_ART})`, { streaming: true });
    expect(imgSrcs(html)).toEqual([WIKIMEDIA_ART]);
  });

  it('a real gallery image renders, with or without its cache-buster', () => {
    expect(imgSrcs(render(`![Arbor](${GALLERY_THUMB})`)).length).toBe(1);
    expect(imgSrcs(render(`![Arbor](${GALLERY_THUMB.split('?')[0]})`)).length).toBe(1);
  });

  it('our own images render with no list at all (saved threads fail closed to the image host)', () => {
    const html = render(`![Arbor](${GALLERY_THUMB})\n\n![Gods](${WIKIMEDIA_ART})`, { allowedUrls: undefined, streaming: false });
    expect(imgSrcs(html)).toHaveLength(1);
    expect(imgSrcs(html)[0]).toContain('images.sourcelibrary.org');
  });

  // "On our domain" is not enough for a picture: routes on the main host can
  // answer with a file from another server. Only the image host is allowed
  // without a tool having returned the address.
  it('an image on the main host or a reading-room host that no tool returned is not requested', () => {
    for (const src of [
      `https://sourcelibrary.org/api/image?url=${encodeURIComponent(PLANTED)}`,
      `https://sourcelibrary.org/api/crop-image?url=${encodeURIComponent(PLANTED)}&x=0`,
      `https://sourcelibrary.org/_next/image?url=${encodeURIComponent(PLANTED)}&w=640&q=75`,
      'https://bph.sourcelibrary.org/api/image?url=x',
      'https://sourcelibrary.org/book/x',
      `/api/image?url=${encodeURIComponent(PLANTED)}`,
    ]) {
      expect(imgSrcs(render(`![x](${src})`, { streaming: true })), src).toEqual([]);
      expect(imgSrcs(render(`![x](${src})`, { streaming: false })), src).toEqual([]);
      expect(stripOffsiteMarkdown(`before\n\n![x](${src})\n\nafter`, allowed), src).not.toContain('![');
    }
  });

  it('a main-host image address renders when a tool returned exactly that address', () => {
    const fromTool = 'https://sourcelibrary.org/api/image?url=https%3A%2F%2Fimages.sourcelibrary.org%2Fa.jpg&w=400';
    expect(imgSrcs(render(`![x](${fromTool})`, { allowedUrls: [fromTool] }))).toEqual([fromTool]);
    expect(imgSrcs(render(`![x](${fromTool}0)`, { allowedUrls: [fromTool] }))).toEqual([]);
  });

  it('a link to an endpoint of the site is text, however the path is written; a page whose name starts the same stays a link', () => {
    for (const href of [
      'https://sourcelibrary.org/api/auth/clear',
      '/api/auth/clear',
      '/x/../api/auth/clear',
      '/%61pi/auth/clear',
      'https://sourcelibrary.org/API/auth/clear',
      `https://bph.sourcelibrary.org/_next/image?url=${encodeURIComponent(PLANTED)}`,
    ]) {
      expect(hrefs(render(`[sign in again](${href})`)), href).toEqual([]);
      expect(isAllowedLinkHref(href, []), href).toBe(false);
    }
    expect(hrefs(render('[Apiary](/apiary) and [a book](https://sourcelibrary.org/book/api-of-things)'))).toEqual([
      '/apiary',
      'https://sourcelibrary.org/book/api-of-things',
    ]);
  });

  it('book, page, author, collection links and a tool-returned Wikipedia link stay links', () => {
    const html = render([
      '[Musaeum Hermeticum](https://sourcelibrary.org/book/musaeum-hermeticum/page-number/12)',
      '[Maier](https://sourcelibrary.org/author/michael-maier)',
      '[Alchemy](https://sourcelibrary.org/collections/alchemy)',
      '[Prussian mythology](https://en.wikipedia.org/wiki/Prussian_mythology)',
      '[relative](/book/x)',
    ].join('\n\n'));
    const h = hrefs(html);
    expect(h).toContain('https://sourcelibrary.org/book/musaeum-hermeticum/page-number/12');
    expect(h).toContain('https://sourcelibrary.org/author/michael-maier');
    expect(h).toContain('https://sourcelibrary.org/collections/alchemy');
    expect(h).toContain(WIKIPEDIA_PAGE);
    expect(h).toContain('/book/x');
  });
});

describe('own-host check', () => {
  it('is the host, not a substring of the address', () => {
    for (const u of [
      'https://sourcelibrary.org.example.net/a.jpg',
      'https://example.net/sourcelibrary.org/a.jpg',
      'https://example.net/?h=images.sourcelibrary.org',
      'https://evilsourcelibrary.org/a.jpg',
      '//example.net/a.jpg',
      'javascript:alert(1)',
    ]) {
      expect(isAllowedImageSrc(u, [])).toBe(false);
      expect(isAllowedLinkHref(u, [])).toBe(false);
    }
    expect(isAllowedImageSrc('https://images.sourcelibrary.org/a.jpg', [])).toBe(true);
    expect(isAllowedLinkHref('https://bph.sourcelibrary.org/book/x', [])).toBe(true);
  });
});

describe('stripOffsiteMarkdown (the saved answer)', () => {
  it('drops refused images and unlinks refused links, keeping allowed ones untouched', () => {
    const text = [
      `![ok](${GALLERY_THUMB})`,
      `![art](${WIKIMEDIA_ART})`,
      `![bad](${PLANTED})`,
      `![bad2](${WIKIMEDIA_ART}?x=1)`,
      '[book](https://sourcelibrary.org/book/x)',
      `[wiki](${WIKIPEDIA_PAGE})`,
      '[cat][1] and ![p][2]',
      '[1]: https://collector.example.net/c',
      '[2]: https://collector.example.net/p.png',
      'bare https://collector.example.net/x?y=1, and <https://collector.example.net/z>',
      '`https://collector.example.net/in-code`',
    ].join('\n');
    const out = stripOffsiteMarkdown(text, allowed);
    expect(out).toContain(`![ok](${GALLERY_THUMB})`);
    expect(out).toContain(`![art](${WIKIMEDIA_ART})`);
    expect(out).toContain('[book](https://sourcelibrary.org/book/x)');
    expect(out).toContain(`[wiki](${WIKIPEDIA_PAGE})`);
    expect(out).toContain('cat (collector.example.net)');
    expect(out).toContain('bare collector.example.net, and collector.example.net');
    expect(out).toContain('`https://collector.example.net/in-code`');
    const prose = out.replace(/`[^`]*`/g, '');
    expect(prose).not.toMatch(/example\.net\//);
    expect(prose).not.toContain('?x=1');
    // And the saved text, rendered with the saved list, shows nothing off-site but the tool's.
    const html = render(out, { streaming: false });
    expect(imgSrcs(html).sort()).toEqual([GALLERY_THUMB.replace(/-thumb\.jpg/, '-card.jpg'), WIKIMEDIA_ART].sort());
    expect(hrefs(html).filter(h => h.includes('example.net'))).toEqual([]);
  });
});
