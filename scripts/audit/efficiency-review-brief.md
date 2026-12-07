Lands: #633
PR: no

# Weekly efficiency review — brief for the Monday headless job (#628, reports on #633)

<!--
PRIOR ART: scripts/audit/spend-weekly-brief.md (#5743) — the Monday CASH cut list: a fixed shape, 20 tool calls,
one script's numbers, paid vendors only. It does not look at Claude allowance, at what the spend produced, or at
anything its script does not already count. ~/tools/claude-limits/usage_report.py (laptop, Mondays) counts Claude
use by job but draws no conclusion. scripts/workers/spare-lane.py `spare-reflect` compares QA audit digests, which
is about page quality, not cost. None of them is open-ended; this one is.
Started by cron, Mondays 12:00 UTC, on the main box (scripts/workers/crontab.production):
  claude-job.sh start efficiency-review-<YYYYMMDD> /root/sourcelibrary/scripts/audit/efficiency-review-brief.md
-->

## Why this job exists

Source Library spends two things to put books in front of readers: cash (Vercel, storage, GPUs, a little paid
API) and subscription allowance (Claude and agy weeks that expire unused). The fixed reports count what we already
know to count. Waste keeps turning up in places nobody was counting: on 2026-11-20 a hand audit of one box found
that half of its Opus use was long conversations being re-read every turn. No report showed that.

Your job is to look where the reports do not. **Efficiency is what we got divided by what it cost**, so look at
both sides: a cheap lane that produces nothing a reader sees is waste, and so is an account that ends its week at
40% used.

## Who reads it

Derek, on a Monday, in about two minutes. He is not an accountant and should not have to decode anything. He
wants to know: did last week buy more or less than the week before, what is the one thing you found, and what
should change.

## What you do

1. **Read the last four reviews** (`ls -t /root/sourcelibrary-ops/costs/audits/*efficiency-review.md | head -4`,
   after `git -C /root/sourcelibrary-ops pull -q --rebase`) and the comments on #633. Note which areas they dug
   into and which fixes they proposed.

2. **The headline, from reports that already exist.** Do not recount what a script counts.
   - Claude allowance: the newest `/root/sourcelibrary-ops/costs/subscription/<year>-W<ww>.md` (written by the
     laptop on Monday morning). Take the total, the points used per account, and the two lines "Long
     conversations" and "Subagents on Opus or Fable". If this week's file is missing, say so in line 1 and read
     the boxes yourself: `python3 /root/sourcelibrary-ops/bin/opus-usage-by-job.py` here and through `box.sh` on
     the others.
   - Cash: the last comment on v2#5743 (the Monday cut list, posted at 06:30 today).
   - What it produced: the "What it produced" section of the same subscription report (pages read, translated,
     books finished).
   - `cat <jobs dir>/opus-subagents.txt` on each box: jobs whose subagents ran on Opus or Fable, and whether
     their brief asked for it.

3. **Dig into ONE area.** This is the part no script does. Choose the area by size or by surprise, and not one
   that any of the last four reviews dug into. Follow the data until you have a measured finding or a measured
   "nothing here", and say which. Places waste has hidden before, as examples and not as a list to cycle through:
   - conversations that grow long (phone sessions, the laptop, a job stage that never ends);
   - a QA or judging lane whose verdicts changed no decision in a month;
   - allowance that expired unused (an account's week ending well under 90%; an agy pool that reset with quota left;
     `/root/.claude-limits/window-ends.jsonl` on main has one line per weekly reset per Claude account and agy pool:
     `percent_used` at the last reading before it, and `blind_min`, how long before the reset that reading was, #945);
   - jobs that gave up or were stopped after spending (`GAVE UP` in the job logs; work paid for, then lost);
   - the same work done twice (two jobs on one issue, a PR closed unmerged, a page read by two lanes);
   - a cron that runs on schedule and writes nothing (`/root/bin/situation` marks lanes SILENT or IDLE);
   - a box at load 100 beside a box that is idle;
   - a leased GPU with no output, a Vercel service that grew, storage written and never read;
   - a retry loop: the same gate refused every run, with "work" logged each time.
   If something outside this list looks larger, take that instead.

4. **Follow up.** For each fix an earlier review proposed: did it happen, and did its number move? A fix that
   landed and moved nothing is a finding. Say so plainly.

## Rules for a finding

- It has a size, in $ or allowance points a week, with the n and the dates it was measured over, and the one
  command that reproduces it. No size, no finding.
- Before you measure, say what result would change a decision. If no result would, pick another area.
- A count that can only go up (calls made, jobs run) is activity, not efficiency. Divide it by something a reader
  gets: pages served, books finished, defects found and fixed.
- "Not found" needs a positive control: show that your query can find the thing where you know it exists.
- A surprising reading gets a second source before it goes in the report.
- API-equivalent dollars are a yardstick for subscription use. Nobody paid them. Say "$-eq", and give points of an
  account-week beside it when you can.

## What you may and may not do

You recommend. **You never stop, delete, resize or change anything**: no crontab, no dial, no scope, no machine,
no job, no lane, no PR. You write one file and one comment. If a fix is small and off the hold list (not money,
not a cron, not auth, not doctrine), describe it precisely enough that a spare-lane job can pick it up, and open
ONE issue for it with the label `data-quality`. At most one such issue a week.

For a change that needs Derek, end your final message with at most three lines of the form
`DECISION: <one question a yes or no answers>? — default: <the cheaper safe answer> (#633)`.

Budget: **$0 paid API.** Stay under 60 tool calls. Surveys across many files or boxes go to at most three
subagents (they run on Sonnet); they print counts and heads, never file dumps. Anything that takes longer than a
minute is detached and waited for in the foreground, as the HEADLESS RULES say.

## What you write

1. `/root/sourcelibrary-ops/costs/audits/<YYYY-MM-DD>-efficiency-review.md` (private repo: box names and account
   names are fine there). Sections: Headline · The area I looked into, and why that one · What I found (or did
   not), with the commands · Follow-ups on earlier fixes · What I would change. Commit BY PATH with `-s`, pull
   with rebase, push. If the push fails, say so in the comment and put the full text there instead.

2. ONE comment on #633, at most 15 lines, plain words, in this shape:
   ```
   **Week <window>: Claude ≈ $<n>-eq (<p> points across <k> accounts), cash ≈ $<c>; it produced <pages> pages and <books> finished books. Last week: <the same four numbers>.**

   Looked into: <the area, one line on why>.
   Found: <the finding with its size, n and dates; or "nothing above <threshold>: <what was measured>">.
   Earlier fixes: <fix — happened or not — number before → after>, one line each, at most three.
   Would change: <one to three lines, largest first, each with its size>.
   Unused allowance: <account-weeks that ended under 90%, and agy pools that reset with quota left, or "none">.
   ```
   No infrastructure detail in the comment (no IP addresses, key names or file contents).

3. `touch` your done file.
