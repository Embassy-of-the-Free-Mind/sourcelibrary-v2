Lands: #593
PR: yes
Route: none — no OCR or translation; writes public update-log entries
Cost: 3% week
Force-claim: this lane owns the update log on #593; cron starts it weekly whoever last commented there

# update-log weekly: write the What's new entries for the past week, and merge them

PRIOR ART: scripts/maintenance/gpu-steward-brief.md (a committed brief a cron script starts as a claude-job). Started
by scripts/maintenance/update-log-weekly.sh from cron on cloudlayer, Monday 04:00 UTC, at most once a week. The rule
it keeps is in `.claude/docs/invariants/update-log.md` (if not on main yet: issue #593, "Parts").

WHO READS THIS: a returning reader, or a partner who makes tutorial videos, opens https://sourcelibrary.org/updates on
Monday and asks "what changed, and where is it?". Every entry is public copy, published by your merge. Derek delegated
public copy (2026-10-15) and said yes to this lane (2026-12-09), so you write, review and merge it yourself.

Report ONLY by ONE comment on #593 at the end, and on your PR. No SendMessage, no ops repo. Use
`node --env-file=/root/sourcelibrary/.env.production.local` for anything that needs secrets. $0: no paid API.

## 1. What is missing

    node scripts/audit/update-log-missing.mjs --days 14 > $JOB_SCRATCH/missing.txt; echo "exit $?"

Fourteen days, not seven: a PR already accounted for drops out, so the overlap costs nothing and a missed week is
caught by the next. Exit 2 (`COULD NOT READ GITHUB`) means nothing is known: retry twice, five minutes apart; if it
still fails, comment that on #593 and stop (done file). Exit 0: comment "nothing missing" on #593 and stop.
Also run it with `--all` and read the titles marked `internal`: a reader-facing change the classifier missed gets an
entry too (say so in the PR, so the classifier can be fixed).

## 2. Read each missing PR, and decide

For each PR: `gh pr view N --json title,body,files,mergedAt` and `gh pr diff N`. Read what a reader actually sees.
Decide one of:
- **An entry.** Several PRs about one feature are ONE entry: the entry's `pr` names the main one, and each other PR
  gets a ledger line `{ "entry": "<entry id>" }`.
- **Not news for readers** (the doc's "What is NOT an entry": plumbing, admin, analytics, access or metering rules a
  reader only meets at a limit, a flag that is off, SEO, a change too small to notice): a ledger line
  `{ "skip": "<why, a few words>" }`.

The ledger is `scripts/audit/update-log-reviewed.json`, keys are PR numbers as strings, kept in numeric order.

## 3. Write the entries

One file per entry in `src/content/updates/<date>-<slug>.json`; the contract is `checkEntry` in
`src/lib/site-updates.ts`. Read the entries already there first: they are the style guide. Plain, factual sentences
saying what a reader can now do, or what was wrong and is right; no issue numbers, file names, code words, names of
readers or em dashes. `date` is the UTC day the PR merged. A fix is never a highlight.

**Check every number and label against the code on main** (`git show origin/main:<path>`): a count, a limit, a button's
words, a menu name, a route. A PR description can be out of date by its own last commit. `href` must be a real page.

**Highlights: at most five a week** (Monday to Sunday, by entry date; the test counts what is already there). Pick the
changes a returning reader would most want to open: a new page, map, article or tool before an improvement. Each
highlight needs an `href` and `linkLabel`.

## 4. Pictures for the highlights

Only when BOTH hold: `SL_EDGE_OPERATOR_PASS` is in `/root/sourcelibrary/.env.production.local` (production pages
sit behind Cloudflare bot rules; send it as the `X-SL-Operator-Pass` header, only to sourcelibrary.org, never print
it), and a Playwright Chromium starts on this box (`npx playwright --version`, then a one-page test). If either is
missing, the highlights ship without pictures and the PR says why in one line. Never install a browser, copy a secret
from elsewhere, or use a paid screenshot service.

When they hold, for each highlight: Playwright, desktop Chrome profile, viewport 1440x756, open the `href` on
https://sourcelibrary.org, wait for the network to settle, scroll to the visual part of the page (the map, the
article's opening picture, the gallery), screenshot the viewport, resize to 1200x630 with `sharp`, JPEG quality ~82,
under ~160 KB. Save as `public/updates/<entry id>.jpg`, set `image` to `/updates/<entry id>.jpg` and write an
`imageAlt` that says what the picture shows. **Open each picture and look at it** (Read the file): a page that is
mostly text, a loading spinner, a cookie bar or a challenge page gets NO picture rather than a dull or broken one.

## 4b. The week's numbers

`git fetch origin main`, then `node --env-file=/root/sourcelibrary/.env.production.local
scripts/maintenance/update-log-stats.mjs`. On this box it adds the finished week's commits, books and collections to
`src/content/update-stats.json` (a read-only database query) and keeps the stored sessions, prompts and hours (those
are read from Derek's laptop transcripts, which this box does not have). Commit the file with the entries.

## 5. Check, PR, review, merge

1. `npx vitest run tests/unit/site-updates.test.ts tests/unit/update-log-missing.test.ts` and `sl-tsc` (never a bare
   `npx tsc`). Both must pass.
2. `node scripts/audit/update-log-missing.mjs --days 14` must now print nothing and exit 0.
3. `git commit -s`, push, `gh pr create --base main` titled `What's new: entries for <first day> to <last day>`. The
   body lists each entry (title, kind, highlight or not, its PRs), each skip with its reason, and anything the
   classifier missed. Stop before merging if the run's brief says FIRST RUN.
4. Review: run `/review` on your own diff, then read every entry once more as a reader who has never seen the code:
   is it true, plain, and does the link open the thing it describes? Fix what you find.
5. The PR is `tier:hold` (public copy). This is review-and-take: write a packet file (each entry's text, the PR it
   rests on, the code lines its numbers come from; undo = revert the PR, the next release removes the entries) and run
   `claude-job.sh reader <packet-file>` once (Bash timeout 600000). Head each item `## ITEM <n>` and end the packet
   with: "Answer each item on its own line as `ITEM <n>: BLOCK` or `ITEM <n>: NO BLOCKING OBJECTION`, the number only,
   nothing between it and the colon." The wrapper's parse fails on `ITEM 1 (name):` and reports READ FAILED, even
   when every verdict is clear (both reads on #2075). `READ FAILED` = do not merge: leave the PR open,
   say so on #593. An objection: fix it, or drop that entry (ledger `skip` with the reason) and merge the rest.
6. Wait for CI (`gh pr checks N`, polling in the foreground, each call under 10 minutes). If a check fails, read the
   log, fix, re-push. You never wait on a person. Merge with `scripts/maintenance/safe-merge.sh N`. A merge after the
   07:00 UTC release ships at 13:00; that is fine. Never release by hand for this.
7. One comment on #593: the PR, how many entries (highlights), how many PRs skipped, and the check's output after the
   merge (`--days 14`, which must be empty).

## Never
- Change the entry contract, `tests/unit/site-updates.test.ts`, or any entry you did not write this run.
- Translate entries, add RSS or email, or write an entry about new books (`/new-in-english` lists them).
- Merge with a failing check, or with more than five highlights in a week.
- Start another update-log job.

Done = the PR merged and the #593 comment posted (or the "nothing missing" / "could not read GitHub" comment). Record
the job's token total in the #593 comment. Then write the done file.
