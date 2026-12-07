---
stage: pipeline
measure: [judged]
feeds: surface
languages: []
scripts: []
canons: []
n_books: null
n_pages: null
verdict: "A second reader on agy (gemini-3.8-flash-medium, whole pages, no tools) rewrote all 16 stored Librarian answers, and a blind Opus judge ranked the rewrite above the first answer in 16 of 16, with 21 unsupported items against 86. It took 202 s at the median against about 20 s for the first answer. The size of the gain is overstated: reader and judge saw only the pages behind text sources, and 11 of the first answers' 65 page links point outside them."
status: undecided
decision: "No change to the Librarian. Owed (v3#1089): whether to build the second reader as a box worker that improves the stored thread page after the reader has left. Before that, a re-run with the packet widened to every page the first answer links to."
superseded_by: null
issue: [1089]
router_evidence: "none — the Librarian's answers; no OCR or translation route compared"
defect_rates: "none — answers judged against their source pages, not page reads"
---
PRIOR ART: `scripts/eval/librarian-grounding/replay.ts` (rebuilds a stored answer's pages and re-runs the quote check, no
model call; its page loader is reused in shape). `scripts/workers/librarian-citation-fixer.ts` (#6946: a later model
reads each stored answer against whole pages but only moves or drops page links; stage 2 was a no-go on 2026-10-27,
right on 11 of 20 moves by reading). `scripts/eval/agy-per-call-7503/judge.mjs` (the blind `claude -p` judge shape).
Harness: `scripts/eval/librarian-second-reader/run.ts`.

## 2026-11-26 · Would a slower second reader, given the whole pages, write a better Librarian answer? (v3#1089)

**Who it is for.** A reader who asks the Librarian a question and gets an answer in about 20 seconds, written from
search snippets and a few page reads. The same answer stays on a public thread page that other readers and search
engines find later. The question: if a second model reads the whole text of the pages that answer drew on, does it
catch the first answer's mistakes, and is the result worth the wait?

**What was done.** No paid API. Nothing written to any thread or page.
- **Sample.** 16 first-turn answers on public threads from the last 14 days, seeded draw: 10 in English, 6 in other
  languages (Russian, Arabic, Chinese among them). Each packet is the question, the stored answer and the full text
  (translation and original) of the pages in the answer's stored sources: 8 to 30 pages, 16K to 108K characters.
- **Second reader.** One `agy` call a packet on the subscription, `gemini-3.8-flash-medium`, no tools. It is told to use
  only the pages, to check every quotation and attribution, to keep quotations word for word, and to return a verdict
  (UNCHANGED or REVISED), the errors it found, what it added, and a whole answer.
- **Judge.** Opus through `claude -p`, no tools, blind. It sees the same pages and three answers under shuffled labels:
  the first answer, the second answer, and a control. It lists each answer's unsupported items and ranks the three.
- **Control.** The first answer with one block quote planted in it: real library text from a page of another packet,
  credited to this packet's first page.
- **Quote check.** `groundAnswer` (the check production runs) on every answer.
- **A second arm did not run.** `gemini-4-argon-low` was refused by the agy guard (Argon needs `AGY_ALLOW_HEAVY=<issue>`);
  the guard was left as it is.

## Results

`scripts/eval/librarian-second-reader/results-2026-11-26/` (`summary.json`, the 16 reads, the 16 judge verdicts).

| | first answer | second answer | control (planted quote) |
|---|---:|---:|---:|
| answers | 16 | 16 (16 REVISED, 0 UNCHANGED) | 16 |
| ranked above the first answer by the judge | | 16 of 16 | 0 of 16 |
| unsupported items listed by the judge | 86 (5.4 an answer) | 21 (1.3 an answer) | 102 |
| answers with none | 1 | 6 | 0 |
| "answers the question", mean of 0 to 2 | 1.31 | 1.88 | 1.25 |
| quotations the quote check could test | 50 | 120 | 66 |
| quotations it removed | 1 | 0 | 17 |
| length, median characters | 4,219 | 4,923 | 4,611 |

By language: English, 10 answers, 56 unsupported items in the first answers and 12 in the second; other languages,
6 answers, 30 and 9.

**The control worked.** The judge listed the planted quotation in 16 of 16 and ranked the control below the first
answer in 16 of 16. The quote check removed it in 16 of 16.

**Time.** A read took 95 to 323 seconds, 202 at the median, at two calls at a time. Most of it is thinking: 28,400
thinking tokens at the median, of 30,700 output tokens. The whole run used 867K tokens (360K in, 507K out), 54K a read.

**What the second reader fixes, read by hand.** Seven of its 56 listed errors were checked against the page text.
Five are right: three page numbers one page or more off in an answer about hypnosis (the words are on Deleuze p.151,
Binet and Féré p.158 and De Laurence p.15, not p.110, p.172 and p.16); an argument credited to Donnelly's charts that
the page gives to Scientific American; a claim about Donnelly and the Basques that is Blavatsky's. Two are wrong, both
about a picture: the reader called "Page 65" an error for Donnelly's map of Atlantis and said "Dolphin's Ridge" is not
in the source. The library's page 65 is that map, and its label reads "Dolphin's Ridge (ATLANTIS)". In an earlier read
(a Chinese answer) the three listed errors were quotations the first answer had translated and shown as the page's
words, which is the fault #1091 addresses.

## What this run cannot show

- **The judge shares the second reader's blind spot.** Both saw only the pages behind the answer's text sources. The
  first answer was written with tools and also draws on pictures and on pages it linked without storing them as a
  source: 11 of its 65 page links, in 7 of the 16 answers, point outside the packet, and 12 of the 16 carry pictures. An
  item supported by such a page is counted as unsupported here. The two wrong errors found by hand are of this kind,
  and the judge repeated both. So 86 is an upper bound for the first answers, and 16 of 16 is biased toward the answer
  that stays inside the packet. The direction is unlikely to turn (21 against 86), the size is not known.
- **Printed and library page numbers.** The reader took a printed page number in a list of illustrations (47) as the
  library's page number (65). The prompt does not tell it the two differ.
- **One model, one judge, 16 answers, one run.** Not replicated.
- **What it costs the OCR lanes.** The pool meter went from 88.98% to 87.48% of the week over the 28 minutes, but the
  box lanes were spending the pools at about 3 points an hour at the same time, so the run's own share cannot be read
  off the meter. The token counts above are the measure that holds.

## What carries over

- A second answer cannot arrive while the reader waits: 202 seconds against about 20, and 907 of 1,284 conversations
  are a single question. Its use, if any, is to improve the stored thread page afterwards. agy is a CLI with a login on
  a box, so that is a box worker, as `librarian-citation-fixer.ts` is, not part of the Vercel function.
- The next run, before anything is built: widen the packet to every page the first answer links to and the page behind
  each picture, tell the reader that printed and library page numbers differ, and try a lower thinking setting, since
  thinking is most of the wait.
