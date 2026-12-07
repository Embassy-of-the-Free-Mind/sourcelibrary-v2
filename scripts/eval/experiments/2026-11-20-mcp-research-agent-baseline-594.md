---
stage: pipeline
measure: [none]
languages: []
scripts: []
canons: []
n_books: 54
n_pages: 60
verdict: "Baseline on production MCP 4.13.0: a Sonnet research agent answering 8 literature-review questions cited 79 blockquotes; 78 (98.7%) are verbatim on the cited page, 53 of 53 cite the printed page where one is recorded, 0 of 61 URLs are dead, 1.14 MCP calls per cited quote. One run per question, questions written by the author."
status: informational
feeds: surface
decision: "None yet. This is the reference a change to the MCP server is compared against (re-run with --endpoint on a preview). Defect listed on #594: get_quote's verbatim text carries transcription markup on 54 of 60 cited pages."
issue: [594, 569]
---

PRIOR ART: `scripts/eval/experiments/2026-11-04-mcp-trigger-instructions-8154.md` measured whether Claude calls the connector at all, against a stub server; nothing measured whether its quotes and citations are right against the live server.

## 2026-11-20 · When a research agent quotes Source Library, are the quotes on the page it cites?

**Question.** Research agents are a real audience for the MCP server. When one writes a page-cited literature review, are its quotes verbatim on the cited page, does it cite the printed page, do its links work, and how many calls does a quote cost?

**Method.** `node scripts/eval/mcp-research-agent/run.mjs`: the eight questions in `questions.json` (two from #569, six across Kabbalah, alchemy, Islamic philosophy, Sanskrit, Stoic ethics, early modern medicine), each run once through `claude -p --model sonnet` on the subscription, in an empty directory, with only the production MCP server (`--strict-mcp-config`), concurrency 2. `score.mjs` makes no model calls: each blockquote and its `/q/` link is checked against `get_quote` (`context: true`) for that page, whitespace and curly quotes normalised, an ellipsis splitting a quote into parts that must each match. The server answered `initialize` as **4.13.0**, so PR #595 (citations on context pages, `locator` on hits) was not live. The negative control (`score.mjs --self-test`) plants a misquote, a scan-number citation and a dead link and passes one correct quote; it fails when the classifier is mutated to always pass.

**Result.** 8 runs, 0 failed, 31–64 s each.

| Measure | Value |
|---|---|
| Blockquotes scored | 79 (54 books, 60 pages) |
| Verbatim on the cited page | 78 / 79 (98.7%) |
| — of which matched only after served markup was stripped | 15 |
| Context page only / straddles / editorial notes only | 0 / 0 / 0 |
| Not found | 1 |
| Cites the printed page, where `citation.printed_page` exists | 53 / 53 (26 quotes had none recorded) |
| Cites the scan number instead | 0 |
| URLs checked / dead | 61 / 0 |
| MCP calls per cited quote | 1.14 (90 calls: get_quote 59, search_concept 11, search_translations 10, search_within_book 4, search_library 3, get_quotes 3) |

The one miss: Cicero, *Tusculanae* (Aldine 1523), scan 471 (https://sourcelibrary.org/q/BhIiAp9ke2BSFoSvnZX), where the agent wrote "verum" and the page prints "uerum". A normalisation by the agent, not an invention, but not verbatim.

**Surprises.**
- `get_quote` returns transcription markup inside the text it calls verbatim on 54 of 60 cited pages (`<term>`, `<header>`, `<page-num>`, `<margin>`, `<sig>`, …), sometimes mid-sentence (Seneca scan 82: "shatter the `<margin>35</margin>` solid bodies"). The agents stripped it correctly every time, but every client must know to.
- Delmedigo scan 23 is a two-page opening with no `printed_page`; the agent cited "f. 33" from the `<page-num>` tag.

**What this does not show.**
- **Variance.** One run per question; a re-run will move the counts by a few quotes.
- **Whether the quotes answer the question.** The scorer checks that the words are on the page, not that they support the claim made with them.
- **Other clients.** Claude Code on Sonnet only; Claude chat, ChatGPT and other agents were not run.
- **The questions.** Written by the author, not drawn from real research requests.

Re-run: `node scripts/eval/mcp-research-agent/run.mjs` (add `--endpoint https://<preview>/api/mcp` for a preview); re-score saved transcripts without model calls with `node scripts/eval/mcp-research-agent/score.mjs <dir>`.
