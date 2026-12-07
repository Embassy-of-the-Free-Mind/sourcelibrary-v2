# PostHog history, kept as aggregates

PostHog (EU project 148667) is being removed from the site (#800). These files keep the
history we cannot rebuild from our own records. They were exported on **2026-11-23** and
cover **2026-03-01 to 2026-11-23** (November is a part month).

The findings drawn from the same data are in `.claude/docs/archive/2026-11-posthog-learnings.md`.

## What is here

Each file is one JSON object: `source`, `exported`, `range`, `note`, `query` (the exact HogQL), `row_count` and `rows`.
Months are `YYYY-MM` in the `ym` column.

| File | Rows | Grouped by |
|---|---|---|
| `country-month.json` | 1,124 | GeoIP country code × month |
| `path-pattern-month.json` | 942 | path pattern × month (207 patterns) |
| `book-month.json` | 2,578 | book id × month (500 books) |
| `referrer-domain-month.json` | 680 | referring domain × `utm_source` × month |
| `device-browser-month.json` | 270 | device type × browser × operating system × month |
| `host-month.json` | 44 | host × month (partner subdomains included) |
| `event-month.json` | 65 | event type × month |

Every file except `host-month` and `event-month` covers the main site only
(`sourcelibrary.org` and `www.sourcelibrary.org`).

## Second round (#822)

A second set of files was added on **2026-11-24** for the seven questions in #822. The findings
are in `.claude/docs/archive/2026-11-posthog-learnings-2.md`. These files are shaped by question,
not by month: each holds a `note`, the exact HogQL where one query made the table, and a Mongo
cross-check where our own records can answer the same question.

| File | What it holds |
|---|---|
| `returning-accepters.json` | Visitors who pressed Accept (15,605): share who came back, by device, month, first source and sign-in; days to the second visit; what a return visit opens |
| `book-engagement.json` | 390 books and 156 collections by engaged time, loads with a click, and next-page presses; the top 60 books by plain loads for contrast |
| `chatgpt-arrivals.json` | Loads that arrived with `utm_source=chatgpt.com`: by month, landing page type, book, control pressed, browser language and country |
| `language-engagement.json` | Browser language and country of loads; the language of the "Next page" label (which shows a browser translator at work); what members said they read; what the library serves |
| `device-viewport.json` | Viewport width and height, and browser, of loads with a click |
| `signup-giving-origins.json` | The controls and pages that came before sign-in and before the giving pages |

Two definitions are used throughout the second round. A **load** is one full page load and what
followed it until the next one. A **clicked load** is a load with at least one recorded click.
Automation does not click, so clicked loads are the closest count of real use PostHog offers.
`returning-accepters.json` is the one file that counts people, and only the people who pressed
Accept: their id was kept between visits. It says nothing about visitors who did not.

Two scripts read the private full export instead of the PostHog API, so they keep working after
the project is gone:

- `returning-readers.mjs` rebuilds `returning-accepters.json` from the raw event files.
- `replay-timeline.mjs` turns one session recording into a text timeline (pages, scrolls, taps and
  the control each tap hit, pauses). It prints the length of typed text, never the text.

## The private full export

Everything PostHog held was also downloaded on 2026-11-24, to the main box at
`/mnt/HC_Volume_105839809/posthog-export-2026-11/` (readable by root only): every event with all
its properties, persons, session recordings, and the saved insights, dashboard and cohort.
`MANIFEST.md` in that directory lists each file with its row count, size and sha256. It holds IP
addresses, typed text and person ids. **Nothing from it may be copied into this repo or onto
GitHub except as an aggregate.**

## How to read the counts

- **A pageview here is a full page load.** PostHog did not record a page turn made inside the
  reader without a reload, so these counts are lower than `analytics_pageviews` in Mongo for the
  same pages. Compare months with each other, not with Mongo totals.
- **Most desktop pageviews are automated.** Of 1.43 million main-site pageviews, 1.31 million are
  desktop, and nearly all of those have no referrer, a session length of zero and no clicks.
  Each file therefore carries a second count, `reader_like_pageviews`: pageviews from a phone,
  or with a referrer from another site. This is the `PH_READER` rule in
  `scripts/analytics/snapshot-metrics.mjs`. It still lets some phone-shaped automation through
  and drops real desktop readers who typed the address, so treat it as a floor for real reading,
  not a count of people.
- **No file counts people.** PostHog kept its visitor id in memory until a visitor pressed Accept on
  the cookie bar, so each page load before that was a new "person". Its person and session counts
  were never usable and are not archived.
- **Coverage is uneven.** March to May hold 2,737 pageviews in all (PostHog was barely installed).
  Real coverage starts in June 2026.

## What was left out, on purpose

- IP addresses, person ids, distinct ids, session ids and replay URLs. Every query groups by month
  and one public dimension.
- Referring domains seen fewer than 5 times, IP-address referrers, `localhost` and preview
  deployments: folded into `(other)`.
- Path patterns seen fewer than 10 times. The brief asked for the top 500; only 207 patterns reach
  10 pageviews, and the tail below that is mistyped addresses and vulnerability scanners.
- Session replays. They cannot be exported as aggregates. The first round did not use them; the
  second round read a sample as text timelines and reports behaviours only.

## Path patterns

Ids are collapsed so that one row is one kind of page:
`:loc` is a language prefix (`/es`, `/la`, ...), `:oid` a 24-character object id, `:id` a slug
under a known root (`/book/:id`, `/collections/:id`, ...), `:n` a number.
Individual books are in `book-month.json`, which counts a book's front page, reader pages and
`/read` together.

## Running it again

```
node --env-file=.env.production.local scripts/analytics/posthog-archive/export.mjs [file-name ...]
```

It only reads (`POST /api/projects/148667/query/`). It stops working when the PostHog project
or its key is removed, which is the point of keeping the output in the repo.
