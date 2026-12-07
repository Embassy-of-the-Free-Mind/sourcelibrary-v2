# ChatGPT plugin package (submitted for review 2026-11-18, not yet listed)

This folder is what gets zipped and uploaded to OpenAI to list Source Library in the
ChatGPT directory, so a ChatGPT user can add it from a listing instead of pasting a
server address. Tracking issue: #485.

It adds nothing to the server. The plugin points at the same remote MCP server every
other client uses, `https://sourcelibrary.org/api/mcp`, and ChatGPT reads the tool
list from it on connect.

## Status

**Version 1.0.0 was submitted for review on 2026-11-18** from the "Source Library"
organisation on the OpenAI Platform (Plugins); the portal lists it as "In review".
OpenAI's package checks pass on this folder as committed. Feedback from the review
team arrives by email to the publisher. What the upload form taught us:

- `mcp.json` must carry the `$schema` line. Without it the form answers "Plugin-level
  test_cases require exactly one MCP server", which reads like a different problem.
- `category` must be a title from ChatGPT's own directory. The titles there on
  2026-11-18: Business & Operations, Communication, Creativity, Data & Analytics,
  Developer Tools, Education & Research, Finance, Healthcare, Productivity, Sales,
  Scientific Research, Security, Small Business, Travel, Other. "Education" and
  "Research" are both refused.
- The description may not mention price. The word "free" drew "Remove pricing,
  subscription offers, and temporary promotions".
- OpenAI fetches the privacy policy with a non-browser client. Cloudflare challenged
  it until `/privacy` and `/connect` were added to the edge rule "Policy pages readable
  by any agent" (`.claude/docs/invariants/crawler-access-gate.md`).
- `supportURL` is `/connect`, the page with the connection steps and a contact
  address. `/support` on this site is the donations page.
- Re-uploading a ZIP with the same `version` replaces the draft.
- **Declare the authentication in `mcp.json` before the first Connect.** The first
  upload declared none, so the portal discovered our OAuth routes and connected as
  OAuth. That connection belongs to the plugin, not the draft: uploading
  `auth.type: "none"` afterwards changed the settings shown but Reconnect still ran
  OAuth, and deleting the draft and creating a new one kept it. Only a new plugin
  (new id, new domain token) would start clean.
- While the connection is OAuth the portal requires "Reviewer credentials" (a
  username and a password). Ours has no login, so the fields hold the placeholder
  `no-account-needed` and the sign-in steps say so: no account, no login screen, the
  authorization window closes by itself.
- The review-details form is a React form: text set from a script is shown but not
  saved. Type into the fields.

- https://developers.openai.com/plugins/deploy/submission
- https://developers.openai.com/apps-sdk/app-submission-guidelines
- https://developers.openai.com/plugins/deploy/app-review

## Files

| File | What it is |
|---|---|
| `plugin.json` | Name, listing copy, links, starter prompts, the eight review test cases, release notes |
| `mcp.json` | The one remote server, declared as needing no authentication |
| `skills/get-started/SKILL.md` | The onboarding skill OpenAI requires: which tool answers which question |
| `assets/logo.svg` | Square logo, the site mark on cream |

## What was checked on 2026-11-18

- All 22 tools on the live server carry `readOnlyHint`, `destructiveHint` and
  `openWorldHint` as booleans.
- The tool calls behind the five positive test cases return results on production
  (`search_library`, `search_translations`, `search_images`, `search_concept`,
  `get_book_text`). They were run as tool calls, not as prompts inside ChatGPT.
- `displayName` and `shortDescription` are 30 characters or fewer; each starter
  prompt is 128 or fewer.

## Done on 2026-11-18

- The publisher is verified on the OpenAI Platform as an Individual, in an organisation
  named "Source Library". Whether the directory then shows "Source Library" or the
  individual's name as the developer is not known yet; a Business verification is the
  other option on that page.
- The default project's residency is "Global", so the EU data-residency bar does not
  apply.
- The domain token from the portal is set as `OPENAI_APPS_CHALLENGE_TOKEN` in the Vercel
  project (production), and the portal shows "Domain verified".
- The server is connected (as OAuth, see above) and the scan found all 22 tools.
- Review details are saved: all countries, the eight test cases and the video from
  `plugin.json`, and the reviewer note described above.

## What the submission involved

1. **Submit for review: pressed by the publisher on 2026-11-18.** The dialog asks the
   publisher to confirm six statements (terms, law, no money movement, rights to the
   content, suitable for under-18s, not aimed at under-13s).
2. **One scan finding went in unresolved, not blocking**: `get_book_text` "needs
   further review before it can be published", no reason given. Its description lists
   the daily page budgets, "paid keys" among them (pinned by
   `tests/unit/api-limits-coherence.test.ts`). The first scan gave
   `start_review_shift` the same finding and the second did not. If the reviewers
   object to the wording, that sentence is the first place to look.
3. A tool description changed on the server is scanned again, so leave the tool
   descriptions alone while the review is open unless the reviewers ask.
4. **Test cases run in ChatGPT: done 2026-11-18** on a free ChatGPT account with the
   server added as a custom plugin. All five positive prompts called the plugin and the
   three negative ones did not. Two things learned: a prompt must name Source Library
   or ChatGPT answers from its own knowledge in a fresh chat, and one image search
   fills a free-plan conversation ("You've reached the maximum length for this
   conversation"), so each case was run in its own chat.
5. **Demo video: done.** `review.demo_recording_url` points at a 5.5-minute screen
   recording of the eight prompts, on Google Drive with link sharing.
6. **Read the privacy policy against OpenAI's list**: categories of personal data,
   purposes, recipients, retention, user controls. Reviewers reject tools that return
   undisclosed timestamps, internal ids or debug fields, so read one real result per
   tool with that in mind. Book ids are needed between calls and are public in every
   book URL.
7. **Countries**: `[]` means no restriction.

## Build the upload

    cd chatgpt-plugin && zip -r -D ../source-library-chatgpt-plugin.zip . -x README.md

## After it is listed

- Changing a tool's description, or adding a tool, ships from the server and goes
  through OpenAI's continuous review; it needs no new ZIP.
- Changing the listing text, the icon or a policy link needs a new `version` here and
  a fresh review.
- The MCP server's origin (scheme, host, port) cannot change.
- Add the listing's link as a button on `/connect`, and add this listing to
  `.claude/docs/mcp-registry-publish.md` beside the registry and the Claude directory.
