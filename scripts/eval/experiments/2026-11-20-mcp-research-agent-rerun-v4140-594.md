---
stage: pipeline
measure: [none]
languages: []
scripts: []
canons: []
n_books: 55
n_pages: 64
verdict: "Re-run on production MCP 4.14.0 (PR #595 live): 84 blockquotes, 81 (96.4%) verbatim on the cited page, 60 of 60 cite the printed page where one is recorded, 0 of 64 URLs dead, 0.98 MCP calls per cited quote. Within one-run noise of the 4.13.0 baseline (78/79, 1.14). Two of the three misses are the server's: a translator's gloss still inside the text get_quote serves."
status: informational
feeds: surface
decision: "None from the totals. The misses name the next fix on #594: get_quote text must not carry a model's <gloss> (standalone, or nested inside a <term>)."
issue: [594, 569]
---

PRIOR ART: `scripts/eval/experiments/2026-11-20-mcp-research-agent-baseline-594.md` is the same run on server 4.13.0, before PR #595; this is its first repeat, on the server with #595 released.

## 2026-11-20 · The same eight questions on MCP 4.14.0

**Question.** PR #595 (a citation on each context page, a page reference on every search hit, `diversity`) is live. Did the scored run move, and what do the quotes that fail look like now?

**Method.** `node scripts/eval/mcp-research-agent/run.mjs`, unchanged: the eight questions, one `claude -p --model sonnet` run each on the subscription, only the production MCP server, internal key, concurrency 2, run on l7a at 13:57Z. The server answered `initialize` as **4.14.0**. Result file: `scripts/eval/results/mcp-research-agent/2026-11-20/1357-v4.14.0.json`.

**Result.** 8 runs, 0 failed, 33–65 s each.

| Measure | 4.13.0 (10:12Z) | 4.14.0 (13:57Z) |
|---|---|---|
| Blockquotes scored | 79 (54 books, 60 pages) | 84 (55 books, 64 pages) |
| Verbatim on the cited page | 78 / 79 (98.7%) | 81 / 84 (96.4%) |
| — matched only after served markup was stripped | 15 | 22 |
| Context page only / straddles / editorial notes only | 0 / 0 / 0 | 0 / 0 / 0 |
| Not found | 1 | 3 |
| Cites the printed page, where one is recorded | 53 / 53 | 60 / 60 |
| Cites the scan number instead | 0 | 0 |
| URLs checked / dead | 61 / 0 | 64 / 0 |
| MCP calls per cited quote | 1.14 (90 calls) | 0.98 (82 calls) |
| Blockquotes with no `/q/` link | 0 | 1 |

One run per question on each side, so a difference of two quotes or 0.16 calls is inside what a repeat moves. Nothing here shows #595 helping or hurting these totals. The baseline already had no scan-number citations and no context-page misses to remove; what #595 fixed was seen by hand on #569.

**The three misses, each read against the served page.**

| Quote | What the page serves | Whose error |
|---|---|---|
| Galatinus, *De arcanis* (1550), p. 41 [scan 71], https://sourcelibrary.org/q/BfectTtR8tLF4KRNIvv | `שמע <gloss>original Hebrew: Shema, meaning "Hear"</gloss>, that is: gather, O Israel` | Ours. The gloss is the translator's, and it is inside the quotable text. The agent left it out, correctly. |
| Paracelsus, *Metamorphosis* (1584), fol. 10r [scan 50], https://sourcelibrary.org/q/Bg1GgT2OK55IYjJZpYo | `the <term>spirit<gloss>Latin: spiritus.</gloss></term>; the Sulfur is the <term>soul<gloss>Latin: anima.</gloss></term>` | Ours, the same way: three glosses nested inside term chips. |
| Arcangelo da Borgonovo (1557), scan 217, https://sourcelibrary.org/q/BfnjEVtrdm8KtlQTqQb | `Vav ו <gloss>יהו</gloss> signify three midot` | The agent's. The transcription of the leaf carries the same `<gloss>יהו</gloss>`, so the Hebrew is on the page, and the agent dropped it without an ellipsis. Not checked against the image. |

`get_quote` already lifts a translator's `<note>`s and term definitions out of the text into `editorial_notes` (v2#8567). These two shapes get past it: a `<gloss>` that does not follow a `<term>`, and a `<gloss>` inside one. The scorer cannot tell such a miss from an invented quote, because it strips tags and keeps what they hold.

**What this does not show.**
- **Variance.** One run per question; the two columns differ by less than a repeat would.
- **Whether agents used the new fields.** The result file keeps tool names, not arguments, so calls with `diversity` or `context` were not counted.
- **How often the two gloss shapes occur.** Three pages in 64 here; not measured on the corpus.
- The limits listed in the baseline note (the questions, one client, relevance of a quote to its claim) all still hold.

Re-run: `node scripts/eval/mcp-research-agent/run.mjs`.
