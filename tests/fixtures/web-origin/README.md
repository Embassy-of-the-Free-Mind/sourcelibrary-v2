# web-origin Worker fixtures

Real pages for `softError()` in `workers/web-origin/src/index.ts` (#904 review 914-4), read by
`tests/unit/web-origin-worker.test.ts`. They are production pages from the same Next app the
web boxes build, saved by earlier jobs; gzipped, unedited.

| File | Page | Saved | Shape | `softError()` |
|---|---|---|---|---|
| `landing-bailout-digest.html.gz` | `/book/historia-critica-philosophiae-brucker` (landing) | 2026-10-24, job triage-followup-1024 | healthy; two `<template data-dgst="BAILOUT_TO_CLIENT_SIDE_RENDERING">` | `null` (pass) |
| `landing-empty-digest.html.gz` | `/book/atalanta-fleeing-maier` (landing) | 2026-11-04, job spare-7720 | healthy; two `<template data-dgst="">` | `null` (pass) |
| `soft-404.html.gz` | `/ficino` embed on a preview host, a 200 whose body is a not-found | 2026-10-11, job spare-5075 | `<template data-dgst="NEXT_HTTP_ERROR_FALLBACK;404">` and RSC row `b:E{"digest":…}` | `digest` (fail) |

Of 37 saved production `/book` landing pages on the job box (2026-10-12 to 11-18), all 37
pass `softError()`; the first version's regex refused 19 of them. None is a page rendered by
a box: stage 0 checks that.
