# Article EPUB: an essay with its sources at the back

`bash scripts/articles/article-epub/build.sh <slug>` builds the EPUB and puts it in R2 at
`article-epubs/<slug>-<hash>.epub` (EPUBs are never committed: .gitignore), printing its URL. `UPLOAD=0`
skips the upload; `OUT=<path>` keeps a copy. `STYLE=bw` is the e-ink edition (`article-epubs/<slug>-bw-<hash>.epub`): page scans 1-bit by an adaptive
threshold, figures grayscale (`pictures.ts`, which also crops every picture to its printed area).
Hyperborea: 4.3 MB, against 11 MB in colour. The EPUB is the article, then every library page it links to
(`/book/<slug>?page=N`), each as a full page of text, in the order the article first cites
them. The article's links to those pages go to the reading in the back; each reading links
back to the essay and to the page online. For a reader on a plane or a Kindle (Derek, 2026-11-11).

On a laptop: `ENV_FILE=<main checkout>/.env.production.local bash scripts/articles/article-epub/build.sh <slug>`
(the default is the job box's path).

1. `render.jsx` renders the article's page.tsx to static HTML with esbuild + react-dom/server,
   the site components swapped for the plain ones in `mocks/` (the live page is behind the
   crawler gate, so it cannot simply be fetched).
2. `fetch-pages.mjs` reads the cited pages from Mongo, read-only: the English translation, or
   the transcription for an English-language book.
3. `build.ts` assembles the EPUB with epub-gen-memory, using the site's `markdownToHtml`.
4. `upload.ts` puts it in R2 with `storagePut`.

Then set `epub: { colour: { href, mb }, eink: { href, mb } }` on the post in `src/app/articles/posts.ts`;
ArticleEnd shows the download link.

Anything on the page that only makes sense on the web (the "Read it offline: EPUB" links, related reading)
gets `data-epub-skip=""` on its `<aside>`, `<nav>` or `<div>`: `build.ts` drops it, so the book does not open
on a link to download itself (Sacred Baths, 2026-11-19).

`ArticleImage` (next/image) is set as a plain picture (`mocks/ArticleImage.jsx`); interactive pieces that cannot
run in a book (the harmony canvases, the Web Audio dissonance demo) render as nothing (`mocks/Interactive.jsx`):
each carries its own caption, so nothing is orphaned. An essay that cites no page (`/book/<slug>?page=N`) builds
without a sources section (The Nature of Harmony, 2026-11-19).

The key carries a content hash because the CDN keeps serving an old object at a reused key: every
rebuild gets a new URL, so update `epub` in posts.ts after one.

## From the essay to the source and back (2026-11-12)

The reason to carry the sources in the book is to check a quotation where it stands. So:

- **A citation lands on the words quoted.** Where the essay quotes a page (a `SourceQuote`, or link text in
  quotation marks), `quotes.ts` finds those words on the page and underlines them, and the link goes there
  rather than to the top of a full page. The match is letter for letter, in runs (the page carries note marks
  and headings the essay steps over); it never guesses. A link whose text is not a quotation lands at the top
  of the page.
- **Each source page ends with the way back**: a link to every place in the essay that cites it.
- **One file per book** (`source-01.xhtml` …), listed under "The Sources" in the contents and in the reader's
  own menu, so a reader can go straight to Ibn Battuta. `sources.xhtml` is the list of books and pages.
- **The build says what it found**: `citations: 45 (41 quotations: 41 underlined whole, 0 in part, 0 not found
  on the cited page)`, then one line per quotation the cited page does not carry whole. Such a line means the
  essay's wording differs from the page, or the page's text has changed since the essay was written: read both.
- **The build fails on a link inside the book that lands nowhere.** On an e-reader a dead link is silent.

`tests/unit/article-epub-quotes.test.ts` holds the shapes met on the first two articles.

## What the reading app is told (2026-11-13)

`build.ts` writes the package file (`content.opf`) itself, because epub-gen-memory's default got four things
wrong for a reader:

- **One identifier per article and edition**, made from the article's address, the same on every rebuild. The
  default minted a random one each time, so a rebuilt book arrived as a second copy and the place the reader
  had reached was lost. Colour and e-ink have different identifiers and can sit side by side.
- **The licence the site states** (`/terms`: CC BY-NC-SA 4.0), where the default said "All rights reserved".
- **A series**, "Source Library Essays", so the essays stand together on the shelf (Apple Books, Calibre,
  KOReader; Kindle ignores it).
- **Where reading starts**: the opening page (`source-library.xhtml`), named in the package's guide and in the
  contents file's landmarks. The default named the contents page.

Not checked on a device: whether a Kindle and Apple Books honour the start page and the series.

## The book's face (v2, 2026-11-12)

Order: cover, title page, **Source Library** (what the library is for: `briefs.json` `_source_library`, shared by
every article), **In brief** (`briefs.json`, per article; no entry, no page), contents, the essay, The Sources,
colophon. Public copy in `briefs.json` needs Derek's OK.

- **Ornaments are real woodcuts** from books in the library whose scans may be shared, chosen by eye
  (`ornaments.json`): Vesalius's 1555 initials (Fuchs for B, G, K, Z), Tycho Brahe's headpiece, tailpiece and
  fleuron, Bruno's headpiece for the front matter. `node ornaments.mjs` fetches the gallery crops, cuts each to
  its block and writes `ornaments/<name>.png` as an ink mask (black + alpha) plus `ornaments/contact.png` to
  check by eye; `build.ts` tints them (rust initials, gold ornaments; black on white for `STYLE=bw`). A letter
  with no cut (J, W, X, Y) gets a plain drop cap.
- **The printer's device** (`plates/device.mjs` → SVG → `plates/render.sh` → `ornaments/device.png`) is drawn,
  not a woodcut: the logo's rings in a laurel wreath over the motto AD FONTES. It closes the colophon.
- **Plates** (`plates.json`): per-article HTML fragments that close a named chapter. The Sea Road's two-sheet
  route map is drawn by `plates/sea-road-map.mjs` from `public/geo-countries-110m.json`; its numbered key is
  set in type so it stays readable on a phone. Re-render after a change:
  `node plates/sea-road-map.mjs && bash plates/render.sh plates/sea-road-west.svg plates/sea-road-west.png 1400 1300` (and east).
- **An interactive chart** in an article (the Hyperborea timeline) is set as a table of what it shows, read from
  the rendered HTML; no per-article work.
- **Type**: EB Garamond as static TTFs (`fonts/`, instanced from the site's woff2 at weight 400, so Kindle and
  Apple Books both load it), set explicitly on headings; rust headings and links (with
  `-webkit-text-fill-color`, or Apple Books paints links blue); italic only for titles and foreign words; no
  text under 0.9em except spaced capitals; text colour left to the reader's theme so night mode works.
