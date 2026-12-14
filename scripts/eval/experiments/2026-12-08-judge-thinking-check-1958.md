---
stage: translation
measure: none
languages: [la]
scripts: []
canons: []
n_books: 0
n_pages: 0
verdict: "Thinking could not be turned off for claude -p on CLI 2.1.316 (cloudlayer) or 2.1.319 (l7a). Haiku 5.5 still thought with --settings '{\"alwaysThinkingEnabled\":false}' (2,916 and 3,019 tokens on cloudlayer's first real page; 951 to 1,379 on a test prompt), with --effort low (0, 843, 937, 990), and with the setting, --effort low and MAX_THINKING_TOKENS=0 together (908 to 1,081). One 0 in 16 is adaptive skipping, not a switch. The planned judge thinking check (Opus thinking off against Opus as run) and the Haiku thinking-off arm were not run."
status: informational
decision: "Later judge runs stay as they are (thinking on); describe them as thinking, never as 'thinking off'. A thinking-off Claude arm needs a mechanism this CLI does not offer; not pursued on the paid API (outside this job's limits)."
feeds: [judge]
issue: [1958]
router_evidence: "none — a method check, not a route test"
defect_rates: "none — no output was judged; a CLI-setting check"
---
<!-- PRIOR ART: `2026-12-08-haiku-translation-1958.md` (the eval this was to follow up; its Run and Results sections first recorded that `MAX_THINKING_TOKENS=0` did not stop the judge thinking), #1958 issuecomment-7523861491 and -7524199549 (Derek's laptop and cloudlayer tests of `MAX_THINKING_TOKENS`), `2026-10-12-manuscripts-thinking-gemini-6544.md` (Gemini thinking, a different API). None tests the CLI's other switches. -->
## 2026-12-08 · Can `claude -p` run with thinking off? (post-hoc to v3#1958)

**Why.** Derek (inbox 2026-12-08 16:41Z, 17:04Z) asked for two post-hoc arms of #1958: Haiku as a writer with thinking really off, and a judge thinking check (40 already-judged items judged again by Opus with thinking off, beside a plain repeat). The rule was fixed beforehand: if thinking-off differs from as-run by no more than a repeat does, later judge runs go thinking-off. Both arms had a guard: the first call must report `usage.output_tokens_details.thinking_tokens` = 0, or the run stops.

**What happened.** The guard stopped the Haiku arm twice on cloudlayer (CLI 2.1.316), on its first page: 2,916 thinking tokens of 3,923 output, then 3,019 of 3,926, with `--settings '{"alwaysThinkingEnabled":false}'` passed. A laptop test on 2.1.339 had given 622 output tokens with that setting on one page; that single call is not a switch either (below).

**Test on l7a (CLI 2.1.319), Haiku 5.5, one 100-word Latin translation prompt, 4 calls per row, `CLAUDE_EFFORT` unset:**

| setting | thinking tokens (4 calls) |
|---|---|
| none | 1,025 · 1,190 · 1,197 · 1,537 |
| `--settings '{"alwaysThinkingEnabled":false}'` | 951 · 1,062 · 1,305 · 1,379 |
| `--effort low` | 0 · 843 · 937 · 990 |
| setting + `--effort low` + `MAX_THINKING_TOKENS=0` | 908 · 934 · 972 · 1,081 |

The same prompt with the production writer's flags (`--restricted --tools "" --strict-mcp-config --no-session-persistence`, allowlisted env) gave 967 with the setting and 670 with `--effort low`. Three single calls earlier that day read 0 (the setting with `CLAUDE_EFFORT` unset, `--effort low` for Haiku and for Opus). They did not reproduce, and an earlier commit on this branch (f804e6121) wrongly named `CLAUDE_EFFORT=medium` as the cause; adef5b0dd corrects it. **A single call reading 0 thinking tokens proves nothing: Haiku sometimes skips thinking on its own.** Any future "thinking off" guard should check several calls, not the first.

**Result.** No CLI switch tested turns thinking off. `--effort low` may reduce it a little (mean of the three non-zero calls 923, against 1,237 plain), n 4, not decided. The judge thinking check and the Haiku thinking-off arm were not run; the translator-wobble arm (thinking as run) was run instead, and its result is in the #1958 experiment file.

**Cost.** About 30 Haiku test calls on team@ (under a cent each, list) and the 2 stopped cloudlayer calls. No paid API.
