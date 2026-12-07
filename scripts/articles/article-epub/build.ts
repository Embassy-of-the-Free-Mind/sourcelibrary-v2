// Assembles the EPUB from article.html, refs.txt and pages/ in the cwd (see README.md).
// Usage: node build.mjs <article-slug> <out.epub>
import fs from 'fs';
import crypto from 'crypto';
import { markdownToHtml } from '@/lib/export-markdown-html';
import { EPub } from 'epub-gen-memory';
import { posts } from '@/app/articles/posts';
import { imageAccessFor } from '@/lib/types/image-source';
import { fetchAndCompressImage, pageExportImageUrl } from '@/lib/export-page-images';
import type { Page } from '@/lib/types';
import sharp from 'sharp';
import { preparePicture } from './pictures';
import { markQuote, quotedWords, letters, QUOTED, UNQUOTED } from './quotes';
import { makeCover, type CoverCrop } from './cover';
import covers from './covers.json';
import openers from './openers.json';
import ornamentSet from './ornaments.json';
import briefs from './briefs.json';
import plates from './plates.json';
import { images } from '@/lib/api-client';

const [slug, out] = process.argv.slice(2);
// STYLE=bw: pictures for e-ink (page scans 1-bit, figures grayscale: pictures.ts). Default: colour.
// Either way every picture is cropped to its printed area.
const BW = process.env.STYLE === 'bw';
const post = posts.find((p) => p.slug === slug);
if (!post) throw new Error(`no post ${slug} in src/app/articles/posts.ts`);

const SITE = 'https://sourcelibrary.org';
const refs = fs.readFileSync('refs.txt', 'utf8').trim().split('\n').filter(Boolean);
const anchor = (r: string) => 'r-' + r.replace(/\?page=/, '-');
const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Tags in the stored page text that are layout, not reading (running heads, signatures, catchwords).
const LAYOUT = /<(page-num|sig|catch|header|footer)>[\s\S]*?<\/\1>/g;

/** A picture, sized for an e-reader (800×1200) and prepared by pictures.ts, as a local file the EPUB embeds;
 *  null when it cannot be read. */
async function picture(url: string, name: string, kind: 'scan' | 'figure', rotate = 0): Promise<string | null> {
  const buf = url.startsWith('file://')
    ? await sharp(fs.readFileSync(url.slice(7))).resize(800, 1200, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 75, mozjpeg: true }).toBuffer()
    : await fetchAndCompressImage(url, { colour: true, width: 800, height: 1200 });
  if (!buf) return null;
  const { data, ext } = await preparePicture(rotate ? await sharp(buf).rotate(rotate).toBuffer() : buf, kind, BW);
  const f = `${process.cwd()}/scans/${name}.${ext}`;
  fs.writeFileSync(f, data);
  return `file://${f}`;
}
fs.mkdirSync('scans', { recursive: true });

// The house ornaments (ornaments/*.png, cut from the library's own woodcuts by ornaments.mjs) are ink masks:
// black, with the ink as alpha. In colour they are tinted to a brand ink that also shows on a dark page
// (Apple Books' night theme does not invert pictures); for e-ink they are black on white.
const HERE = process.env.EPUB_DIR!;
const INK = { rust: '#7d3021', gold: '#9e7c3c' };
const ornamentCache = new Map<string, string>();
async function ornament(name: string, ink: keyof typeof INK): Promise<string | null> {
  const key = `${name}-${ink}`;
  if (ornamentCache.has(key)) return ornamentCache.get(key)!;
  const src = `${HERE}/ornaments/${name}.png`;
  if (!fs.existsSync(src)) return null;
  const f = `${process.cwd()}/scans/orn-${key}.png`;
  if (BW) {
    fs.writeFileSync(f, await sharp(src).flatten({ background: '#ffffff' }).grayscale().png({ palette: true, colours: 16 }).toBuffer());
  } else {
    const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(INK[ink].slice(i, i + 2), 16));
    for (let i = 0; i < data.length; i += 4) { data[i] = r; data[i + 1] = g; data[i + 2] = b; }
    fs.writeFileSync(f, await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png({ palette: true, colours: 64 }).toBuffer());
  }
  ornamentCache.set(key, `file://${f}`);
  return `file://${f}`;
}
const orn = async (name: string, cls: string, ink: keyof typeof INK = 'gold') => {
  const f = await ornament(name, ink);
  return f ? `<div class="orn ${cls}"><img src="${f}" alt=""/></div>` : '';
};

// The essay. Its links to cited pages are pointed at the readings in the back further down ("Citations"),
// once the readings exist.
const rendered = fs.readFileSync('article.html', 'utf8');
const unesc = (v: string) => v.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const header = rendered.match(/<div data-epub-header="" data-title="([^"]*)"(?: data-subtitle="([^"]*)")?/);
const displayTitle = header ? unesc(header[1]) : post.title.split(': ')[0];
const displaySubtitle = header?.[2] ? unesc(header[2]) : post.title.split(': ').slice(1).join(': ');
let essay = rendered
  .replace(/<div data-epub-header=""[^>]*><\/div>/, '')
  .replace(/<link rel="preload"[^>]*\/>/g, '') // React's image preload hints: page furniture, not content
  // Web-only furniture (the e-book download links and related reading at the top of an article): an element
  // marked data-epub-skip="" is not printed in the book. The marker goes on an <aside>, <nav>, <div> or <p> that holds
  // no element of its own tag.
  .replace(/<(aside|nav|div|p) data-epub-skip=""[^>]*>[\s\S]*?<\/\1>/g, '');

// An interactive chart (a figure of buttons: the Hyperborea timeline) cannot run in a book. Its lanes and the
// dots' labels are in the rendered HTML, so it is set as a table of what it shows; any other button is dropped.
essay = essay.replace(/<figure class="not-prose[^"]*">([\s\S]*?)<\/figure>/g, (m, inner: string) => {
  if (!/<button/.test(inner)) return m;
  const title = inner.match(/<figcaption[^>]*>([\s\S]*?)<\/figcaption>/)?.[1] ?? '';
  const lanes = inner.split(/<div class="text-xs text-muted leading-tight">/).slice(1).map((seg) => ({
    label: seg.slice(0, seg.indexOf('</div>')),
    items: [...seg.matchAll(/aria-label="([^"]+)"/g)].map((x) => x[1]),
  })).filter((l) => l.items.length);
  if (!lanes.length) return '';
  return `<div class="table"><p class="tabletitle">${title}</p>${lanes.map((l) =>
    `<p class="lane">${l.label}</p><p class="laneitems">${l.items.map((it) => it.replace(/, (?=[^,]*$)/, ' <span class="when">') + '</span>').join('<br/>')}</p>`).join('')}</div>`;
}).replace(/<button[\s\S]*?<\/button>/g, '');

{
  let i = 0;
  for (const src of [...new Set([...essay.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&')))]) {
    const local = await picture(src, `figure-${i++}`, 'figure');
    if (local) essay = essay.split(`src="${src.replace(/&/g, '&amp;')}"`).join(`src="${local}"`);
  }
}

// The sources: the cited pages, grouped by book, books in the order the essay first cites them, each book's
// pages in page order. Each page carries its scan, as the site's continuous EPUB does: only when the book's
// scans may be redistributed (imageAccessFor 'open'), resolved by pageExportImageUrl, recompressed.
type SourcePage = { id: string; page: number; label: string; scan: string; text: string; online: string };
type SourceBook = { file: string; title: string; author: string; published: string; translated: boolean; pages: SourcePage[] };
const books = new Map<string, SourceBook>();
const readings = new Map<string, { book: SourceBook; page: SourcePage }>(); // by ref ("<book-slug>?page=N")
// A heading inside a page's text is the old book's own ("De la Canela.", "SIXTEENTH CHAPTER."): set as a line
// of the page, not as a heading of this book, where it stood as large as the title of the book it came from.
const sourceHeadings = (html: string) => html.replace(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/g, '<p class="srchead">$1</p>');
let words = 0, scans = 0, withheld = 0, readingCount = 0;
for (const r of refs) {
  const [book, page] = r.split('?page=');
  const file = `pages/${book}-${page}.json`;
  if (!fs.existsSync(file)) continue;
  const q = JSON.parse(fs.readFileSync(file, 'utf8'));
  const english = /^english/i.test(q.language || '');
  const text: string = ((english && q.original) || q.translation || q.original || '').replace(LAYOUT, '');
  if (!text.trim()) continue;
  // printed_page is the fitted page-number record ({ label, numbering, … }); older rows hold a bare value.
  // The reader sees the page number printed on the leaf; the scan number only when the leaf has none.
  const printed = q.printed_page && typeof q.printed_page === 'object' ? q.printed_page.label : q.printed_page;
  const label = `p. ${esc(printed || page)}`;
  words += text.split(/\s+/).length;
  readingCount++;
  let scan = '';
  const url = q.pageDoc ? pageExportImageUrl(q.pageDoc as Page) : null;
  if (url && imageAccessFor(q.book ?? {}) === 'open') {
    const local = await picture(url, anchor(r), 'scan');
    if (local) { scan = `<figure class="scan"><img src="${local}" alt="${esc(q.title)}, ${label}"/></figure>`; scans++; }
  } else if (url) withheld++;
  if (!books.has(book)) {
    // One file per book (source-01.xhtml …), in the order the essay first cites them: the contents can then
    // list each book, and an e-reader opens one book's pages rather than all of them at once.
    books.set(book, {
      file: `source-${String(books.size + 1).padStart(2, '0')}.xhtml`,
      title: q.title, author: q.author || '', published: q.published && q.published !== 'Unknown' ? String(q.published) : '',
      translated: !english, pages: [],
    });
  }
  const reading = { id: anchor(r), page: +page, label, scan, text: sourceHeadings(markdownToHtml(text)), online: `${SITE}/book/${r}` };
  books.get(book)!.pages.push(reading);
  readings.set(r, { book: books.get(book)!, page: reading });
}
for (const b of books.values()) b.pages.sort((x, y) => x.page - y.page);

// Citations. Every link in the essay to a page that has a reading becomes a numbered place (id c-N) that points
// into that book's file, and the reading links back to it. Where the essay quotes the page (a SourceQuote block,
// or link text in quotation marks), the quoted words are underlined on the page (quotes.ts) and the link lands on
// them, not at the top of a full page. A link to a page with no reading (no text held) keeps its online address.
type Citation = { n: number; ref: string; quote: string; quoted: boolean; share: number; chapter?: { file: string; title: string } };
const citations: Citation[] = [];
const plainText = (h: string) => unesc(h.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const BOOK_LINK = /<a\b([^>]*?)href="https:\/\/sourcelibrary\.org\/book\/([a-z0-9-]+\?page=\d+)"([^>]*)>/;
function cite(link: string, quote: string, quoted: boolean): string {
  return link.replace(BOOK_LINK, (m, before: string, r: string, after: string) => {
    const reading = readings.get(r);
    if (!reading) return m;
    const c: Citation = { n: citations.length + 1, ref: r, quote, quoted, share: 0 };
    citations.push(c);
    // Link text without quotation marks is looked for only when it is a phrase: a name or a title ("Hyperboreans")
    // stands on the page somewhere, and underlining its first appearance would pass it off as the passage meant.
    const phrase = quoted || quote.trim().split(/\s+/).length >= 4;
    const marked = markQuote(reading.page.text, phrase ? quote : '', `q-${c.n}`, quoted ? QUOTED : UNQUOTED);
    reading.page.text = marked.html;
    c.share = marked.total ? marked.found / marked.total : 0;
    const keep = (attrs: string) => attrs.replace(/\s(?:target|rel)="[^"]*"/g, '');
    return `<a id="c-${c.n}"${keep(before)}href="${reading.book.file}#${marked.found ? `q-${c.n}` : reading.page.id}"${keep(after)}>`;
  });
}
essay = essay.replace(
  new RegExp(`<blockquote data-book="[^"]*" data-page="[^"]*" data-src="[^"]*">([\\s\\S]*?)</blockquote>|${BOOK_LINK.source}([\\s\\S]*?)</a>`, 'g'),
  (m, block: string | undefined, _b, _r, _a, linkText: string | undefined) => {
    if (block !== undefined) {
      // mocks/SourceQuote.jsx: the quoted words are the <div>, the citation the link in p.cite.
      const words = plainText(block.match(/<div>([\s\S]*)<\/div>\s*<p class="cite">/)?.[1] ?? '');
      const at = Math.max(0, block.lastIndexOf('<p class="cite">'));
      return `<blockquote>${block.slice(0, at)}${cite(block.slice(at), words, true)}</blockquote>`;
    }
    const text = plainText(linkText ?? '');
    return cite(m, quotedWords(text), /“/.test(text));
  });

/** Catalogue names as a reader says them: "Keyssler, Johann Georg" → "Johann Georg Keyssler", life dates dropped,
 *  several people joined with "and". Names already in reading order ("Pindar (tr. …)") pass through. */
function displayAuthor(a: string): string {
  return a.split(/\s*;\s*/).map((part) => {
    const p = part.replace(/,?\s*\d{3,4}\s*[-–]\s*\d{3,4}/, '').trim();
    const m = p.match(/^([^,()]+),\s*([^,()]+)$/);
    return m && !/\b(ed|tr|trans)\b/i.test(p) ? `${m[2]} ${m[1]}` : p;
  }).filter(Boolean).reduce((acc, p) => !acc ? p : /^(ed|tr|trans)\b/i.test(p) ? `${acc}, ${p}` : `${acc} and ${p}`, '');
}

// One face (EB Garamond, static TTFs so every reader loads it: fonts/), one accent (the site's rust) with gold
// for rules. Derek's review, 2026-11-12: headings must not fall back to a sans, links must not show blue, italic
// only for titles and foreign words, nothing smaller than 0.9em except spaced capitals. Text colour is left to
// the reader's theme (a fixed dark ink vanishes on Apple Books' night page); only the accents are coloured, and
// both show on white, sepia and black.
const RUST = '#9e4a3a', GOLD = '#9e7c3c';
const SERIF = '"EB Garamond", Garamond, "Iowan Old Style", Palatino, Georgia, serif';
const css = `
@font-face { font-family: "EB Garamond"; font-style: normal; font-weight: normal; src: url(fonts/EBGaramond-Regular.ttf); }
@font-face { font-family: "EB Garamond"; font-style: italic; font-weight: normal; src: url(fonts/EBGaramond-Italic.ttf); }
body { font-family: ${SERIF}; font-size: 1.08em; line-height: 1.5; font-kerning: normal; }
p { margin: 0; text-indent: 1.4em; text-align: justify; hyphens: auto; -webkit-hyphens: auto; }
h1 + p, h2 + p, figure + p, blockquote + p, .orn + p, .table + p, ul + p, p.first, .noindent { text-indent: 0; }
h1, h2, h3, h4 { font-family: ${SERIF}; font-weight: normal; font-style: normal; color: ${RUST}; -webkit-text-fill-color: ${RUST}; hyphens: none; -webkit-hyphens: none; }
h1 { font-size: 1.9em; text-align: center; margin: 0.6em 0 0.8em; line-height: 1.2; }
h2 { font-size: 1.5em; text-align: center; margin: 0.2em 0 1em; line-height: 1.25; }
h3 { font-size: 1.2em; margin: 1.2em 0 0.3em; line-height: 1.25; }
a, a:link, a:visited, a:hover, a:active { color: ${RUST}; -webkit-text-fill-color: ${RUST}; text-decoration: none; }
em, i, cite { font-style: italic; }
strong, b { font-weight: normal; font-variant: normal; text-transform: uppercase; font-size: 0.86em; letter-spacing: 0.06em; }
ul { margin: 0.8em 0 0.8em 1.2em; padding: 0; }
li { margin: 0 0 0.5em; text-align: left; }
.chapnum { text-align: center; text-indent: 0; font-size: 1em; letter-spacing: 0.3em; color: ${GOLD}; -webkit-text-fill-color: ${GOLD}; margin: 0.9em 0 0.1em; }
.orn { text-align: center; margin: 0; padding: 0; page-break-inside: avoid; }
.orn img { max-width: 100%; }
.headpiece { margin: 0.4em 0 0; }
.headpiece img { width: 86%; }
.fleuron { margin: 1.8em 0 0.6em; }
.fleuron img { width: 26%; }
.fleuron.small { margin: 1em 0 0.2em; }
.fleuron.small img { width: 18%; }
.tailpiece { margin: 2em 0 0; }
.tailpiece img { width: 42%; }
.device { margin: 0 0 1.4em; }
.device img { width: 40%; }
p.first { text-indent: 0; }
img.initial { float: left; width: 4.1em; height: auto; margin: 0.25em 0.55em 0 0; }
.lead { text-transform: uppercase; letter-spacing: 0.07em; font-size: 0.9em; }
p.dropcap::first-letter { float: left; font-size: 3.3em; line-height: 0.85; margin: 0.06em 0.08em 0 0; color: ${RUST}; -webkit-text-fill-color: ${RUST}; }
blockquote { margin: 1.2em 0 1.2em 0.2em; padding: 0.1em 0 0.1em 0.9em; border-left: 2px solid ${GOLD}; }
blockquote p { text-align: left; text-indent: 0; margin-bottom: 0.4em; }
.cite { font-size: 0.92em; text-align: right; margin: 0.4em 0 0; }
figure { margin: 1.5em 0; text-align: center; page-break-inside: avoid; }
figure img { max-width: 100%; }
figcaption { font-size: 0.92em; font-style: normal; margin-top: 0.45em; text-align: center; line-height: 1.35; hyphens: none; -webkit-hyphens: none; }
figure.opener { margin: 0 0 1.4em; }
figure.opener img { max-height: 62vh; }
figure.plate { margin: 1.6em 0 0.6em; page-break-before: always; }
.key { margin: 0.6em 0 1.2em; }
.key p { text-indent: -1.7em; margin: 0 0 0.15em 1.7em; text-align: left; }
.key .n { color: ${RUST}; -webkit-text-fill-color: ${RUST}; display: inline-block; width: 1.7em; text-indent: 0; }
.table { margin: 1.6em 0; padding: 0.9em 0 0.6em; border-top: 1px solid ${GOLD}; border-bottom: 1px solid ${GOLD}; page-break-inside: avoid; }
.table p { text-indent: 0; text-align: left; }
.tabletitle { text-align: center !important; font-size: 1.15em; color: ${RUST}; -webkit-text-fill-color: ${RUST}; margin-bottom: 0.5em; }
.lane { text-transform: uppercase; letter-spacing: 0.1em; font-size: 0.82em; color: ${GOLD}; -webkit-text-fill-color: ${GOLD}; margin: 0.8em 0 0.1em; }
.laneitems { margin: 0 0 0 1em; line-height: 1.4; }
.when { float: right; }
.coverpage { margin: 0; padding: 0; text-align: center; }
.coverpage img { height: 100vh; max-width: 100%; }
.titlepage { text-align: center; padding-top: 6%; }
.titlepage p { text-indent: 0; text-align: center; hyphens: none; -webkit-hyphens: none; }
.titlepage .logo { width: 46%; margin: 0 auto 22%; }
.titlepage h1 { font-size: 2.4em; line-height: 1.12; margin: 0 0 0.45em; }
.titlepage .subtitle { font-size: 1.1em; line-height: 1.4; margin: 0 6% 1.2em; }
.label { text-transform: uppercase; letter-spacing: 0.14em; font-size: 0.82em; text-align: center; text-indent: 0; margin-bottom: 0.3em; }
.front p { text-indent: 0; margin-bottom: 0.8em; text-align: left; hyphens: none; -webkit-hyphens: none; }
.front .big { font-size: 1.22em; line-height: 1.42; }
.front .closing { text-align: center; margin-top: 1.4em; }
.intro { text-indent: 0; text-align: center; margin: 0 6% 1.6em; hyphens: none; -webkit-hyphens: none; }
.sources .src { text-align: left; text-indent: -1.4em; margin: 0 0 0.55em 1.4em; line-height: 1.35; hyphens: none; -webkit-hyphens: none; }
.sources .pp { color: ${GOLD}; -webkit-text-fill-color: ${GOLD}; }
.book { page-break-before: always; }
h2.booktitle { font-size: 1.5em; margin: 0.5em 0 0.35em; }
.byline { text-align: center; text-indent: 0; margin: 0 0 0.2em; hyphens: none; -webkit-hyphens: none; }
.byline.plain { font-size: 0.92em; }
.reading { margin-top: 1.6em; }
.reading.next { page-break-before: always; margin-top: 0; }
.pagelabel { text-align: center; text-indent: 0; color: ${GOLD}; -webkit-text-fill-color: ${GOLD}; text-transform: uppercase; letter-spacing: 0.2em; font-size: 0.86em; margin: 0 0 0.8em; }
.reading .text p { text-indent: 0; margin-bottom: 0.6em; }
.reading .text p.srchead { text-align: center; font-size: 1.08em; margin: 1em 0 0.5em; hyphens: none; -webkit-hyphens: none; }
.quoted { text-decoration: underline; -webkit-text-decoration-color: ${GOLD}; text-decoration-color: ${GOLD}; text-decoration-thickness: 0.09em; text-underline-offset: 0.2em; }
.back { text-align: left; text-indent: 0; font-size: 0.92em; margin-top: 1em; hyphens: none; -webkit-hyphens: none; }
.online { text-align: right; text-indent: 0; font-size: 0.92em; margin-top: 0.6em; }
.contents ol { list-style: none; margin: 1.6em 0 0; padding: 0; }
.contents li { margin: 0 0 0.75em; text-align: center; font-size: 1.12em; line-height: 1.3; hyphens: none; -webkit-hyphens: none; }
.contents a { color: inherit; -webkit-text-fill-color: currentColor; text-decoration: none; }
.contents li.back { font-size: 0.86em; letter-spacing: 0.12em; text-transform: uppercase; margin-bottom: 0.6em; }
.contents li.back a { color: ${RUST}; -webkit-text-fill-color: ${RUST}; }
.contents li:not(.back) + li.back { margin-top: 2.2em; }
.contents [hidden] { display: none; }
.contents ol ol { margin: 0.5em 0 0 1.3em; font-size: 0.92em; }
.contents ol ol li { margin-bottom: 0.35em; line-height: 1.3; }
.scan { margin: 0 0 1.2em; }
.scan img { max-height: 92vh; }
.colophon { margin-top: 12%; }
.colophon p { text-align: center; text-indent: 0; font-size: 0.95em; margin: 0 4% 0.7em; hyphens: none; -webkit-hyphens: none; }
`;

// Pictures that open each chapter: the best illustration (the gallery's crops) from a book the chapter cites,
// one not yet used, nearest its cited page, from a book whose scans may be shared. A chapter that already opens
// with a picture keeps it.
type GalleryImage = { page_number: number; extracted_url: string; description?: string; gallery_quality?: number; type?: string };
const PICTURE_TYPES = new Set(['woodcut', 'engraving', 'emblem', 'portrait', 'map', 'frontispiece']);
const WHOLE_BOOK_TYPES = new Set(['frontispiece', 'map', 'portrait']);
/** The gallery's description, to its first sentence: a caption, not a catalogue entry. */
// A gallery description is often cut off mid-word ("…within concentric celestia"). Keep its first sentence; with no
// sentence end, keep only the clause before the last comma or dash, else nothing (the credit line stands alone).
// Never cut inside a word.
const shortCaption = (d = '') => {
  const sentence = d.match(/^.*?[.!?](?=\s|$)/)?.[0];
  let t = (sentence ?? d).replace(/\.$/, '').trim();
  if (!sentence) t = t.slice(0, 140).match(/^(.*?)\s*[,;:\u2014\u2013](?:\s|$)(?!.*[,;:\u2014\u2013](?:\s|$))/)?.[1] ?? '';
  return t.length > 140 ? t.slice(0, 140).replace(/[\s,;:]+\S*$/, '') : t;
};
const gallery: Record<string, { title: string; author?: string; book: Parameters<typeof imageAccessFor>[0]; images: GalleryImage[] }> =
  fs.existsSync('gallery.json') ? JSON.parse(fs.readFileSync('gallery.json', 'utf8')) : {};
const usedPictures = new Set<string>();
// A picture must be about what the chapter is about: its description shares a telling word with the chapter
// (Stonehenge, Apollo, Prussia), not just the picture vocabulary every description has. Reviewed on Hyperborea,
// where nearness alone opened chapters with Alciato's portrait and a map of the Tigris.
const GENERIC = new Set(('engraving engraved woodcut portrait showing depicting depicted detailed figure figures plate title '
  + 'image illustration ancient various large small above below left right centre center within frame framed border '
  + 'decorative scene features featuring including labeled labelled several standing seated around '
  + 'library source author renowned famous known first italian greek roman latin german french english early likely')
  .split(' '));
const wordsOf = (t: string) => new Set((t.toLowerCase().match(/[a-zà-ÿ]{5,}/g) ?? []).filter((w) => !GENERIC.has(w)));
// A shared name (capitalised in the description: Stonehenge, Ammianus) counts double; a pass needs 2.
const names = (t: string) => new Set((t.match(/(?<=\S\s+)[A-ZÀ-Þ][a-zà-ÿ]{3,}/g) ?? []).map((w) => w.toLowerCase()));
const relevance = (desc: string | undefined, chapter: Set<string>) => {
  const shared = [...wordsOf(desc ?? '')].filter((w) => chapter.has(w));
  const named = names(desc ?? '');
  return shared.length + shared.filter((w) => named.has(w)).length;
};
type Pick = { book: string; page: number; image: string; caption: string; rotate?: number };
const curated = (openers as unknown as Record<string, Record<string, Pick>>)[slug];
async function opener(html: string, n: number, title: string): Promise<string> {
  if (curated) {
    // Chosen by eye for this article: exactly these, and no automatic picks beside them.
    const c = curated[title];
    if (!c || imageAccessFor(gallery[c.book]?.book ?? {}) !== 'open') return '';
    const local = await picture(c.image, `opener-${n}`, 'figure', c.rotate);
    return local ? `<figure class="opener"><img src="${local}" alt="${esc(c.caption)}"/><figcaption>${esc(c.caption)}. <a href="${SITE}/book/${c.book}?page=${c.page}">${esc(gallery[c.book]?.title ?? c.book)}, p. ${c.page}</a></figcaption></figure>` : '';
  }
  const chapterWords = wordsOf(html.replace(/<[^>]+>/g, ' '));
  if (/^[\s\S]{0,1200}<img /.test(html.replace(/^<h2[\s\S]*?<\/h2>/, ''))) return '';
  // The opening chapter opens on the article's own hero, as the web page does: it was chosen by eye, and the
  // essay may speak of it ("the picture above is Fludd's world monochord"). Caption: the alt text's first
  // sentence; a long one is cut at its last clause break before 160 characters, never inside a word.
  if (n === 0 && post.image) {
    const src = post.image.startsWith('/') ? `file://${process.env.PUBLIC_DIR}${post.image}` : post.image;
    const local = await picture(src, 'opener-0', 'figure');
    if (local) {
      usedPictures.add(post.image);
      const alt = post.imageAlt ?? '';
      const first = (alt.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? alt).replace(/\.$/, '').trim();
      const what = first.length <= 160 ? first
        : first.slice(0, 160).match(/^(.*)\s*[,;—–](?:\s)/)?.[1]?.trim() ?? first.slice(0, 160).replace(/\s+\S*$/, '');
      return `<figure class="opener"><img src="${local}" alt="${esc(alt)}"/>${what ? `<figcaption>${esc(what)}</figcaption>` : ''}</figure>`;
    }
  }
  const cited = [...html.matchAll(/<a id="c-(\d+)"/g)].map((m) => citations[+m[1] - 1].ref.split('?page='))
    .map(([slug, page]) => ({ slug, page: +page }));
  const candidates = cited.flatMap(({ slug, page }) => {
    const g = gallery[slug];
    if (!g || imageAccessFor(g.book ?? {}) !== 'open') return [];
    // Pictures, not diagrams or ornament; near the cited page (the same passage's plate), or a book's
    // frontispiece, map or portrait, which stand for the whole book.
    return g.images.filter((im) => !usedPictures.has(im.extracted_url) && PICTURE_TYPES.has(im.type ?? '')
      && !/\bcoins?\b|\btable\b/i.test(im.description ?? '')
      && (Math.abs(im.page_number - page) <= 12 || WHOLE_BOOK_TYPES.has(im.type ?? ''))
      && relevance(im.description, chapterWords) >= 2)
      .map((im) => ({ im, g, slug, score: (im.gallery_quality ?? 0) + relevance(im.description, chapterWords) / 4 - Math.abs(im.page_number - page) / 60 }));
  }).sort((a, b) => b.score - a.score);
  for (const c of candidates) {
    const local = await picture(c.im.extracted_url, `opener-${n}`, 'figure');
    if (!local) continue;
    usedPictures.add(c.im.extracted_url);
    const what = shortCaption(c.im.description);
    return `<figure class="opener"><img src="${local}" alt="${esc(what)}"/><figcaption>${esc(what)}${what ? '. ' : ''}<a href="${SITE}/book/${c.slug}?page=${c.im.page_number}">${esc(c.g.title)}, p. ${c.im.page_number}</a></figcaption></figure>`;
  }
  return '';
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX', 'XXI', 'XXII', 'XXIII', 'XXIV'];
const romanYear = (y: number) => [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]
  .reduce((acc, [v, r]) => { while (y >= (v as number)) { acc += r; y -= v as number; } return acc; }, '');

// A chapter's first paragraph opens with a woodcut initial from the house set (ornaments.json) and its first
// words in capitals, as a printed book's would. A letter the set lacks (J, W, X, Y), or a paragraph that opens
// with a quotation mark or a link, gets a plain large capital. A letter met again takes its second cut if any.
const initialUses = new Map<string, number>();
async function firstPara(html: string): Promise<string> {
  const m = html.match(/^((?:\s*<(?:article|div|section)[^>]*>)*\s*)<p(?: class="[^"]*")?>([A-Z])([^<]*)/);
  if (!m) return html.replace(/^((?:\s*<(?:article|div|section)[^>]*>)*\s*)<p(?: class="[^"]*")?>/, '$1<p class="first dropcap">');
  const [all, lead0, letter, run] = m;
  const words = run.match(/^(\S*(?:\s+\S+){0,3})([\s\S]*)$/)!;
  const uses = initialUses.get(letter) ?? 0;
  initialUses.set(letter, uses + 1);
  const cuts = [`initial-${letter}`, `initial-${letter}-2`].filter((n) => fs.existsSync(`${HERE}/ornaments/${n}.png`));
  const img = cuts.length ? await ornament(cuts[uses % cuts.length], 'rust') : null;
  const rest = `<span class="lead">${words[1]}</span>${words[2]}`;
  return html.replace(all, img
    ? `${lead0}<p class="first"><img class="initial" src="${img}" alt="${letter}"/>${rest}`
    : `${lead0}<p class="first dropcap">${letter}${rest}`);
}

// Plates made for an article (a map, a table): plates.json names the chapter each closes, and an HTML fragment
// in plates/ whose pictures (src="plate:<file>") are rendered files beside it.
async function platesFor(title: string): Promise<string> {
  let out = '';
  for (const pl of ((plates as unknown as Record<string, { chapter: string; html: string }[]>)[slug] ?? []).filter((x) => x.chapter === title)) {
    let html = fs.readFileSync(`${HERE}/plates/${pl.html}`, 'utf8');
    for (const name of new Set([...html.matchAll(/src="plate:([^"]+)"/g)].map((x) => x[1]))) {
      const base = sharp(fs.readFileSync(`${HERE}/plates/${name}`)).resize({ width: 1100, withoutEnlargement: true });
      const f = `${process.cwd()}/scans/plate-${name.replace(/\.\w+$/, '')}.jpg`;
      fs.writeFileSync(f, await (BW ? base.grayscale().normalize() : base).jpeg({ quality: 82, mozjpeg: true }).toBuffer());
      html = html.split(`src="plate:${name}"`).join(`src="file://${f}"`);
    }
    out += html;
  }
  return out;
}

// The essay, one chapter per section, so the contents page lists them. The opening before the first
// section heading is the first chapter, under the article's title. Sections are numbered; a closing note on
// the sources is not. Each opens under the headpiece and closes on a fleuron; the last on the tailpiece.
const parts = essay.split(/(?=<h2[\s>])/);
const essayChapters = [];
const headpiece = await orn('headpiece', 'headpiece');
for (const [i, html] of parts.entries()) {
  const h = html.match(/^<h2[^>]*>([\s\S]*?)<\/h2>([\s\S]*)$/);
  const title = h ? unesc(h[1].replace(/<[^>]+>/g, '')) : displayTitle;
  const pic = await opener(html, i, title);
  const numbered = h && !/^(sources|a note on the sources|notes?)$/i.test(title.trim());
  const text = h ? h[2] : html;
  const body = `${headpiece}${numbered ? `<p class="chapnum">${ROMAN[i - 1] ?? i}</p>` : ''}`
    + (h ? `<h2>${h[1]}</h2>` : `<h1>${esc(displayTitle)}</h1>`) + pic
    + (numbered || !h ? await firstPara(text) : text)
    + await platesFor(title)
    + (i === parts.length - 1 ? await orn('tailpiece', 'tailpiece') : await orn('fleuron', 'fleuron'));
  const filename = `essay-${String(i).padStart(2, '0')}.xhtml`;
  essayChapters.push({ title, filename, content: body });
  for (const m of body.matchAll(/<a id="c-(\d+)"/g)) citations[+m[1] - 1].chapter = { file: filename, title };
}

// The sources: a first page listing the books and their cited pages, then a file per book. Each page ends with
// the way back: a link to every place in the essay that cites it, named by its chapter (and by the quotation's
// opening words when one chapter cites the page more than once).
const sourceList = [...books.values()].map((b) =>
  `<p class="src">${b.author ? `<span class="au">${esc(displayAuthor(b.author))}</span>, ` : ''}<i>${esc(b.title)}</i>${b.published ? ` (${esc(b.published)})` : ''}<span class="pp"> · ${b.pages.length > 1 ? 'pp.' : 'p.'} ${b.pages.map((pg) => `<a href="${b.file}#${pg.id}">${pg.label.replace('p. ', '')}</a>`).join(', ')}</span></p>`,
).join('');
function wayBack(pg: SourcePage): string {
  const here = citations.filter((c) => c.chapter && readings.get(c.ref)?.page === pg);
  if (!here.length) return '';
  const links = here.map((c) => {
    const sameChapter = here.filter((x) => x.chapter!.file === c.chapter!.file);
    const opening = c.quote.split(/\s+/).slice(0, 4).join(' ').replace(/[,;:.]$/, '');
    const which = sameChapter.length < 2 ? '' : c.quoted && opening ? `, “${esc(opening)}…”` : ` (${sameChapter.indexOf(c) + 1})`;
    return `<a href="${c.chapter!.file}#c-${c.n}">${esc(c.chapter!.title)}${which}</a>`;
  });
  return `<p class="back">Back to the essay: ${links.join(' · ')}</p>`;
}
const bookRule = await orn('fleuron', 'fleuron small');
const sourceTail = await orn('tailpiece', 'tailpiece');
const bookName = (b: SourceBook) => `${b.author ? `${displayAuthor(b.author)}, ` : ''}${b.title}`;
const sourceChapters = [...books.values()].map((b, n, all) => ({
  title: bookName(b), filename: b.file,
  content: `<section class="book">
${bookRule}
<h2 class="booktitle">${esc(b.title)}</h2>
<p class="byline">${esc(displayAuthor(b.author))}${b.published ? ` · ${esc(b.published)}` : ''}</p>
${b.translated ? '<p class="byline plain">In Source Library’s English translation</p>' : ''}
${b.pages.map((pg, i) => `<section id="${pg.id}" class="reading${i ? ' next' : ''}">
<p class="pagelabel">${pg.label}</p>
${pg.scan}
<div class="text">${pg.text}</div>
${wayBack(pg)}
<p class="online"><a href="${pg.online}">Read this page online</a></p>
</section>`).join('\n')}
</section>${n === all.length - 1 ? sourceTail : ''}`,
}));
// What the build found, said aloud: a quotation the cited page does not carry whole is either the essay's own
// wording or a page whose text has changed since the essay was written, and its author should look.
{
  const quotedOnes = citations.filter((c) => c.quoted);
  const short = quotedOnes.filter((c) => c.share < 0.95);
  console.log(`citations: ${citations.length} (${quotedOnes.length} quotations: ${quotedOnes.length - short.length} underlined whole, ${short.filter((c) => c.share >= QUOTED).length} in part, ${short.filter((c) => c.share < QUOTED).length} not found on the cited page)`);
  for (const c of short) console.log(`  ${c.share >= QUOTED ? `${Math.round(c.share * 100)}%` : 'not found'}  ${c.ref}  “${c.quote.slice(0, 90)}”`);
  const orphans = citations.filter((c) => !c.chapter);
  if (orphans.length) throw new Error(`citations with no chapter (the link was dropped from the essay after it was numbered): ${orphans.map((c) => c.ref).join(', ')}`);
}

const coverFile = `${process.cwd()}/scans/cover.jpg`;
{
  // covers.json may name a better picture and a crop (in its own pixels); else the hero. A picture kept in the
  // repo (/articles/<slug>/x.jpg) is read from public/ (PUBLIC_DIR, set by build.sh).
  const spec = (covers as Record<string, { src?: string; crop?: CoverCrop }>)[slug] ?? {};
  const src = spec.src ?? post.image;
  const picture = src.startsWith('/')
    ? fs.readFileSync(`${process.env.PUBLIC_DIR}${src}`)
    : await images.fetchBuffer(src, { timeout: 60000 });
  fs.writeFileSync(coverFile, await makeCover({
    picture, crop: spec.crop, title: displayTitle, subtitle: displaySubtitle, kicker: 'An essay with its sources',
    logo: `${process.env.PUBLIC_DIR}/brand/png/logo-full--white-on-transparent--512h.png`,
  }));
}
const year = (post.date.match(/\d{4}/) || [''])[0];

// Front matter. The book opens on what Source Library is for (briefs.json `_source_library`, shared by every
// article), then the essay in brief (briefs.json, per article; a book without one simply has no such page).
type Brief = { tldr: string; summary: string };
const purpose = (briefs as unknown as { _source_library: { title: string; paragraphs: string[]; thisBook: string; closing: string } })._source_library;
const brief = (briefs as unknown as Record<string, Brief | undefined>)[slug];
const frontHead = await orn('headpieceAlt', 'headpiece');
// Credit the books the set's cuts come from, in the order initials, headpieces, tailpieces.
const picks = ornamentSet as unknown as { sources: Record<string, string>; initials: Record<string, { book: string }>; initialsAlt?: Record<string, { book: string }> } & Record<string, { book?: string }>;
const usedSources = [...new Set([...Object.values(picks.initials), ...Object.values(picks.initialsAlt ?? {}), picks.headpiece, picks.headpieceAlt, picks.tailpiece, picks.fleuron]
  .map((x) => picks.sources[x?.book ?? '']).filter(Boolean))];

// What the package and the contents page both name. The identifier is made from the article and the edition,
// so it is the same on every rebuild; colour and e-ink are two books and may stand side by side.
const idHash = crypto.createHash('sha1').update(`${SITE}/articles/${slug}#${BW ? 'eink' : 'colour'}`).digest('hex');
const BOOK_ID = `urn:uuid:${idHash.slice(0, 8)}-${idHash.slice(8, 12)}-5${idHash.slice(13, 16)}-8${idHash.slice(17, 20)}-${idHash.slice(20, 32)}`;
const SERIES = 'Source Library Essays';
// As /terms has it, layer by layer (src/app/terms/page.tsx LAYERS): keep the two in step.
const RIGHTS = `Original texts: public domain. Page scans: the holding library’s terms apply. Essay, transcriptions and translations: CC BY-NC-SA 4.0 (https://creativecommons.org/licenses/by-nc-sa/4.0/). Terms: ${SITE}/terms`;
// posts.ts dates read "11 November 2026"; the package wants 2026-11-11.
const published = new Date(`${post.date} UTC`);
const PUBLISHED = (Number.isNaN(+published) ? new Date() : published).toISOString().slice(0, 10);
const hasCover = fs.existsSync(coverFile);
// Where a reader starts: the page that says what the library is for (Derek's review, 2026-11-12), not the contents.
const START = 'source-library.xhtml';

// The contents, written here rather than by epub-gen-memory, whose list is flat: the books stand under "The
// Sources", on the contents page and in the reader's own menu (toc.ncx is the same list for older readers).
// These are whole files passed as that library's templates; the only template tag left is the book's id.
const frontEntries = [{ title: 'Source Library', file: 'source-library.xhtml' }, ...(brief ? [{ title: 'In brief', file: 'in-brief.xhtml' }] : [])];
type Entry = { title: string; file: string; under?: Entry[] };
const entries: Entry[] = [
  ...frontEntries,
  ...essayChapters.map((c) => ({ title: c.title, file: c.filename })),
  // An essay that cites no page (one linking only to whole books) has no sources section.
  ...(readingCount ? [{ title: 'The Sources', file: 'sources.xhtml', under: sourceChapters.map((c) => ({ title: c.title, file: c.filename })) }] : []),
  { title: 'Colophon', file: 'colophon.xhtml' },
];
// The contents PAGE is the first thing a reader turns to: the essay's chapters, The Sources and the colophon, on one
// page. The books under The Sources are in the nav with \`hidden\`, so the reader's own menu (and toc.ncx, for Kindle)
// still lists every one, but the page is not several screens of links before the essay starts (Derek, 2026-11-20).
// The front pages (Source Library, In brief) sit before the contents, so the page leaves them out too; the back
// matter is set apart in small capitals.
const FRONT = new Set(frontEntries.map((e) => e.file));
const BACK = new Set(['sources.xhtml', 'colophon.xhtml']);
const listOf = (es: Entry[], hide = false): string => `<ol${hide ? ' hidden=""' : ''}>${es.map((e) => {
  const attrs = hide ? '' : FRONT.has(e.file) ? ' hidden=""' : BACK.has(e.file) ? ' class="back"' : '';
  return `<li${attrs}><a href="${e.file}">${esc(e.title)}</a>${e.under?.length ? listOf(e.under, true) : ''}</li>`;
}).join('')}</ol>`;
const tocXHTML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">
<head><title>${esc(displayTitle)}</title><meta charset="UTF-8" /><link rel="stylesheet" type="text/css" href="style.css" /></head>
<body><h1>Contents</h1><nav id="toc" epub:type="toc" class="contents">${listOf(entries)}</nav>
<nav epub:type="landmarks" hidden="hidden"><ol>${hasCover ? '<li><a epub:type="cover" href="cover-page.xhtml">Cover</a></li>' : ''}<li><a epub:type="toc" href="toc.xhtml">Contents</a></li><li><a epub:type="bodymatter" href="${START}">Start</a></li></ol></nav></body>
</html>`;
let playOrder = 0;
const navPoints = (es: Entry[]): string => es.map((e) =>
  `<navPoint id="nav-${playOrder}" playOrder="${playOrder++}"><navLabel><text>${esc(e.title)}</text></navLabel><content src="${e.file}"/>${e.under ? navPoints(e.under) : ''}</navPoint>`).join('');
const tocNCX = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="${BOOK_ID}"/><meta name="dtb:depth" content="2"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>
<docTitle><text>${esc(displayTitle)}</text></docTitle>
<navMap>${navPoints(entries)}</navMap>
</ncx>`;

// The package file (content.opf), also written here. epub-gen-memory's own says "All rights reserved" (the
// colophon and /terms say CC BY-NC-SA 4.0), mints a new random identifier on every build (so a rebuilt book
// lands on a reader's shelf as a second book and the place they had reached is lost), and names the contents
// page as the place to start reading. This one states the licence the site states, keeps one identifier per
// article and edition, puts the essays in one series on the shelf, and starts at the opening page.
const contentOPF = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId" xml:lang="en"
  prefix="ibooks: http://vocabulary.itunes.apple.com/rdf/ibooks/vocabulary-extensions-1.0/">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
<dc:identifier id="BookId">${BOOK_ID}</dc:identifier>
<dc:title>${esc(displayTitle)}</dc:title>
<dc:description><%= description %></dc:description>
<dc:language>en</dc:language>
<meta property="dcterms:modified"><%= (new Date()).toISOString().split(".")[0] + "Z" %></meta>
<dc:creator id="creator">Source Library</dc:creator>
<meta refines="#creator" property="file-as">Source Library</meta>
<dc:publisher>Source Library</dc:publisher>
<dc:date>${PUBLISHED}</dc:date>
<dc:source>${SITE}/articles/${slug}</dc:source>
<dc:rights>${esc(RIGHTS)}</dc:rights>
<meta property="belongs-to-collection" id="series">${SERIES}</meta>
<meta refines="#series" property="collection-type">series</meta>
<meta name="calibre:series" content="${SERIES}"/>
<% if (cover) { %><meta name="cover" content="image_cover"/><% } %>
<meta property="ibooks:specified-fonts">true</meta>
</metadata>
<manifest>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="toc" href="toc.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="css" href="style.css" media-type="text/css"/>
<% if (cover) { %><item id="image_cover" href="cover.<%= cover.extension %>" media-type="<%= cover.mediaType %>" properties="cover-image"/><% } %>
<% images.forEach(function (image, index) { %><item id="image_<%= index %>" href="images/<%= image.id %>.<%= image.extension %>" media-type="<%= image.mediaType %>"/>
<% }) %>
<% content.forEach(function (content, index) { %><item id="content_<%= index %>_<%= content.id %>" href="<%= content.filename %>" media-type="application/xhtml+xml"/>
<% }) %>
<% fonts.forEach(function (font, index) { %><item id="font_<%= index %>" href="fonts/<%= font.filename %>" media-type="<%= font.mediaType %>"/>
<% }) %>
</manifest>
<spine toc="ncx">
<% content.forEach(function (content, index) { if (content.beforeToc) { %><itemref idref="content_<%= index %>_<%= content.id %>"/>
<% } }) %>
<itemref idref="toc"/>
<% content.forEach(function (content, index) { if (!content.beforeToc) { %><itemref idref="content_<%= index %>_<%= content.id %>"/>
<% } }) %>
</spine>
<guide>
${hasCover ? '<reference type="cover" title="Cover" href="cover-page.xhtml"/>' : ''}
<reference type="toc" title="Contents" href="toc.xhtml"/>
<reference type="text" title="Start" href="${START}"/>
</guide>
</package>`;

const options = {
  tocXHTML, tocNCX, contentOPF,
  title: displayTitle,
  author: 'Source Library',
  publisher: 'Source Library',
  description: `${post.summary} The article, with every page it cites gathered at the back.`,
  cover: fs.existsSync(coverFile) ? `file://${coverFile}` : post.image,
  lang: 'en', css, tocTitle: 'Contents', ignoreFailedDownloads: true, verbose: false,
  prependChapterTitles: false, numberChaptersInTOC: false, // every chapter carries its own heading
  date: new Date().toISOString(),
  fonts: ['EBGaramond-Regular.ttf', 'EBGaramond-Italic.ttf'].map((f) => ({ filename: f, url: `file://${HERE}/fonts/${f}` })),
};
const chapters = [
  // The first page inside the book is the cover, full page: e-readers open there, and show the cover only on the shelf.
  ...(fs.existsSync(coverFile) ? [{ title: 'Cover', filename: 'cover-page.xhtml', excludeFromToc: true, beforeToc: true, content: `<div class="coverpage"><img src="file://${coverFile}" alt="${esc(displayTitle)}"/></div>` }] : []),
  {
    title: 'Title page', filename: 'title.xhtml', excludeFromToc: true, beforeToc: true,
    content: `<div class="titlepage"><img class="logo" src="file://${process.env.PUBLIC_DIR}/brand/png/logo-full--black-on-transparent--256h.png" alt="Source Library"/><h1>${esc(displayTitle)}</h1>${displaySubtitle ? `<p class="subtitle">${esc(displaySubtitle)}</p>` : ''}${await orn('fleuron', 'fleuron small')}<p class="label">An essay with its sources</p><p class="label">${esc(post.date)}</p></div>`,
  },
  {
    title: 'Source Library', filename: 'source-library.xhtml', beforeToc: true,
    content: `<div class="front">${frontHead}<h2>${esc(purpose.title)}</h2>${purpose.paragraphs.map((t, i) => `<p${i ? '' : ' class="big"'}>${esc(t)}</p>`).join('')}<p>${esc(purpose.thisBook.replace('{n}', String(readingCount)))}</p><p class="closing">${esc(purpose.closing)} <a href="${SITE}">sourcelibrary.org</a></p></div>`,
  },
  ...(brief ? [{
    title: 'In brief', filename: 'in-brief.xhtml', beforeToc: true,
    content: `<div class="front">${frontHead}<h2>In brief</h2><p class="big">${esc(brief.tldr)}</p><p>${esc(brief.summary)}</p>${await orn('fleuron', 'fleuron')}</div>`,
  }] : []),
  ...essayChapters,
  ...(!readingCount ? [] : [{
    title: 'The Sources', filename: 'sources.xhtml',
    content: `${frontHead}<h1>The Sources</h1><p class="intro">The ${readingCount} pages the essay cites, book by book, each with its scan. A link in the essay opens its page here, at the words quoted, which are underlined. Each page ends with a link back to the essay.</p><div class="sources">${sourceList}</div>`,
  }]),
  ...sourceChapters,
  {
    title: 'Colophon', filename: 'colophon.xhtml',
    content: `<div class="colophon">${await orn('device', 'device', 'rust')}<p>${esc(displayTitle)}</p><p>Made for the reader by Source Library, Amsterdam, ${romanYear(+year)}.</p><p>Set in EB Garamond. The initials, headpieces and tailpieces are woodcuts from books in the library: ${usedSources.map(esc).join('; ')}.</p><p>Text and translations: CC BY-NC-SA 4.0.</p><p><a href="${SITE}/articles/${slug}">${SITE.replace('https://', '')}/articles/${slug}</a></p></div>`,
  },
];

// Every link inside the book lands somewhere: a dead one is silent on an e-reader (the tap does nothing).
{
  const ids = new Map(chapters.map((c) => [c.filename, new Set([...c.content.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]))]));
  const dead = chapters.flatMap((c) => [...c.content.matchAll(/href="([^"]+)"/g)].map((m) => m[1])
    .filter((h) => !/^(https?:|mailto:)/.test(h))
    .filter((h) => { const [file, id] = h.split('#'); const there = ids.get(file || c.filename); return !there || (!!id && !there.has(id)); })
    .map((h) => `${c.filename} -> ${h}`));
  if (dead.length) throw new Error(`links inside the book that land nowhere:\n${dead.join('\n')}`);
}

const epub = await new EPub(options, chapters).genEpub();
fs.writeFileSync(out, epub);
console.log(`${out}: ${readingCount} readings (${scans} scans, ${withheld} withheld), ${words} words of sources, ${(epub.length / 1e6).toFixed(1)} MB`);
