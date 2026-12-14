import type { Metadata } from 'next';
import Script from 'next/script';
import MapFeedbackButton from '@/components/feedback/MapFeedbackButton';

// The Book Map: every readable book as one point, placed near the books about similar things (each
// book's embedding of its title, author, summary and index, laid out with UMAP), grouped into named
// regions and sub-regions, coloured by the language the book was first written in. Fully static, like
// the Picture Map (/gallery/map): the engine (public/book-map/engine.js) reads
// images.sourcelibrary.org/book-map/latest.json and that version's data, rebuilt weekly on a box by
// scripts/maps/book-map-weekly.sh. This page only hosts it, plus the still shown while it loads
// (public/maps/poster.*, #1574; book-map/poster.webp is one stable object, so a rebuild can replace it).

export const metadata: Metadata = {
  title: 'Book Map',
  description: 'Every readable book in Source Library on one map, placed near the books about similar things, with its regions named. Search an idea and watch it light up across languages and centuries.',
  alternates: { canonical: '/explore/book-map' },
};

const MARKUP = `<canvas id="c"></canvas>
<div class="map-poster" aria-hidden="true" data-src="https://images.sourcelibrary.org/book-map/poster.webp"></div>
<div id="regions"></div>
<div id="thumbs"></div>
<div class="hud" id="title"><h1>Book Map</h1>
  <p id="sub">Every readable book in Source Library, each one a point, placed near the books about similar things.</p></div>
<div class="hud" id="search"><input id="q" placeholder="Search an idea: alchemy, the soul's ascent, plague…" autocomplete="off" aria-label="Search the map"><span id="count"></span></div>
<div class="hud" id="chips"></div>
<div class="hud" id="legend"></div>
<a href="/" title="Source Library"><img class="hud" id="logo" src="/brand/svg/logo-full--white-on-dark.svg" alt="Source Library"></a>
<div class="hud" id="hint">Scroll to zoom in until the covers appear · drag to move · click a book to open it</div>
<div class="hud" id="tip"></div>
<div class="hud" id="panel"><button id="close" title="Close" aria-label="Close">×</button><img id="pimg" alt=""><h2 id="ptitle"></h2><p id="pdesc"></p><p id="pplace"></p>
  <a id="plink">Read the book</a><a id="pnear" href="#">Show neighbours</a></div>
<div class="hud" id="msg">drawing the map…</div>
`;

export default function BookMapPage() {
  return (
    <>
      <link rel="stylesheet" href="/book-map/style.css" precedence="default" />
      <link rel="stylesheet" href="/maps/poster.css" precedence="default" />
      <div id="bm" dangerouslySetInnerHTML={{ __html: MARKUP }} />
      <Script src="/book-map/engine.js" strategy="afterInteractive" />
      <MapFeedbackButton />
      <Script src="/maps/poster.js" strategy="afterInteractive" />
    </>
  );
}
