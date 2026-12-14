# Source Library

**[sourcelibrary.org](https://sourcelibrary.org)** is a digital library of historical primary
sources: alchemy, the Hermetica, Kabbalah, Rosicrucianism, early modern science and the
traditions around them. Each book is a scan of a real copy; we transcribe every page and
translate it into English, so a reader can open the original page and quote it with a
stable link.

This repository is the code that runs the site. It is published under the
[GNU Affero General Public License v3.0 or later](./LICENSE); see [LICENSING.md](./LICENSING.md)
for what is covered and what is not (the transcriptions and translations have their own
licence).

## What is in here

- **The reader**: book pages, the page viewer with original and translation side by side,
  quotes and shortlinks (`/book/...`, `/q/...`).
- **Discovery**: search across titles and full text, collections, the image gallery,
  timelines and author pages.
- **The pipeline**: importing scans from public archives, OCR, translation, summaries and
  image extraction. Most bulk work runs as scripts and workers outside the web app.
- **Partner reading rooms**: curated subsets of the library served on partner subdomains.
- **A public API and an MCP server** (`mcp-server/`) for citing the library from other tools.

[ARCHITECTURE.md](./ARCHITECTURE.md) explains how these fit together, and how a book moves
from scan to readable page.

## Running it locally

You need Node.js 20 or later and access to a MongoDB database with the catalogue in it.

```bash
npm install
cp .env.example .env.local   # then fill in at least MONGODB_URI
npm run dev                  # http://localhost:3000
```

`.env.example` lists every setting the app reads, grouped by feature. Features whose keys are
empty switch themselves off.

## Tests

```bash
npm run test:unit         # fast unit tests (Vitest)
npm test                  # unit + integration
npm run test:e2e          # browser tests (Playwright)
npx tsc --noEmit          # type check
```

## Built with

Next.js and React, MongoDB for the catalogue and page text, Postgres (Supabase) for search
and embeddings, Cloudflare R2 for page images, and Gemini and Claude models for OCR and
translation.

## Contributing

Read [CONTRIBUTING.md](./CONTRIBUTING.md) first. In short: work on a branch, open a pull
request, and keep each pull request to one change. Every commit needs a DCO sign-off
(`git commit -s`).

Questions and corrections about a book are welcome through the feedback button on any page
of [sourcelibrary.org](https://sourcelibrary.org).
