---
stage: metadata
measure: preference
languages: [en, la, de, fr, nl, el, es, hi, ru]
scripts: [Latn, Grek, Deva, Cyrl]
canons: []
n_books: 100
n_pages: 48
verdict: "Pick prompt v3 adds a search criterion to v2: name the book's subject, people, places or key terms as a reader would type them. On 100 random sitemap-900 books, both prompts ran on Claude Sonnet. v3's first pick differed from v2's on 24 books. A blind Opus judge asked 'which better matches what someone might search for to find this book?' preferred v3 on 19 of those 24 (79%, 95% CI 60-91%), v2 on 4, with 1 tie. Asked separately 'which would make a reader want to open this book?', it preferred v2 on 11, v3 on 10, with 3 ties. That is a net loss of 4%, inside the 13% noise bound. Controls held: same-arm pairs gave 25 of 25 ties on both questions, and the famous passage beat a dull one 7 of 7 (open) and 6 of 7 (search)."
status: adopted
decision: "v3 ships on Claude Sonnet: the rule fixed before the draw passed on all three checks. Watch item: on English-printed books v2 won the open question 6 of 9 (n too small to act on)."
feeds: "surface"
landed: "scripts/lib/model-pick-passages.ts"
supersedes: []
superseded_by: null
issue: [1949, 1228, 1196]
router_evidence: "none — a front-page passage choice; no OCR or translation route was judged"
defect_rates: "none — a preference between two stored passages; no transcription or translation was judged for accuracy"
---
PRIOR ART: `scripts/eval/experiments/2026-11-27-model-picked-passages-v2-1228.md` (the v2 test, adopted) and its driver
`scripts/eval/goodquotes-1196/run.mts`. This test reuses that driver, with these additions:
- `draw --books --exclude-picked --total` (the sitemap-900 population, no stratum quota);
- `pick --backend=claude --file`;
- `packet --a-picks --b-picks` (both arms are picks);
- `judge --question=open|search`, with separate calls and separate files;
- `score --rule=v3`.

## 2026-12-08 · Pick prompt v3 (a search criterion) against v2, both on Claude (#1949)

The judge call moved to `claudeCall` (`scripts/lib/claude-cli.mjs`): the same Opus model with no session preamble. The noise floor and the controls were measured again in this run on that call.

### Why
Derek, 8 Dec: the front-page quotes should be good for search. The quote text sits in the server HTML and in the
JSON-LD as `Quotation` items (#1329), so the passage a front page shows is text a search engine can index. v2 chose for
a reader. v3 asks the picker to also prefer a passage that carries the words a searcher would type.

### The prompt change
v3 keeps every v2 bullet and adds one (`PICK_CRITERION.v3` in `scripts/lib/model-pick-passages.ts`):
> - names the book's subject, its people, places or key terms in the words a reader would type into a search engine to
>   find a book like this (for example "the archeus", "the philosopher's stone", "Hermes Trismegistus"), while it still
>   makes sense on its own and is worth reading;

The model still returns three candidate numbers and writes no text.

The pick call also moved from agy to Claude. Bulk agy is off (#182: Google accounts suspended 3-5 Dec). The Claude call
is Sonnet (`claude-sonnet-5-5`) through `claudeCall`, with no tools and a one-line system prompt. agy stays available as
`--backend=agy`.

### The rule, fixed before the draw
It was committed in 035c65d06, before any book was drawn (`scoreV3` in `run.mts`). It counts only books where v3's
first pick differs from v2's:
- **search**: v3 wins at least 60% of them;
- **open**: v3 does not lose beyond the noise floor. (v2 wins − v3 wins) / n must be at most the upper 95% bound of
  the same-arm spurious win rate on this question;
- **validity**: the open question's positive control passes (the famous passage wins at least 70%).

If any check failed, v2 would roll out on Claude instead.

### The sample, the arms, the judge
- **Sample.** Seed 1949, drawn from the 5,000 books in `sitemap-900.xml` (fetched 8 Dec). Excluded: every book
  already carrying a `model_pick` (500 corpus-wide, 114 of them in the sitemap). Kept: books with a positional
  card opening and at least 3 candidates. Reaching 100 took 311 books. Of the 100, 39 are English-printed and 61
  translated. Languages: English 39, Latin 34, German 9, French 7, Dutch 5, Greek 3, and one each of Spanish/French,
  Hindi and Russian.
- **Arms.** A is v2's first pick and B is v3's first pick, both from Claude Sonnet over the same shown candidates (up to 40).
  All 200 answers were three valid numbers on the first call.
- **Judge.** Opus (`claude-opus-5-5`), blind: the pair file holds no arm names, and the run order is shuffled. Each pair
  is judged in both orders. The two questions are asked in separate calls:
  - (a) open: "Which passage would make a reader want to open this book?"
  - (b) search: "Which better matches what someone might type into a search engine to find this book?"

  A book's verdict needs both orders to agree (or one order plus a "same"). Anything else is a tie, and ties count
  against v3.
- **Controls.** The noise floor is 25 books with the same passage judged against itself. The positive control is the
  7 confirmed Wikiquote passages against a dull passage from the same book (`controls.json`, as in #1228).

### Results

| | books | v3 wins | v2 wins | tie | v3 win rate (95% CI) |
|---|---|---|---|---|---|
| search, all | 24 | 19 | 4 | 1 | 79% (60-91%) |
| search, English-printed | 9 | 7 | 2 | 0 | |
| search, translated | 15 | 12 | 2 | 1 | |
| open, all | 24 | 10 | 11 | 3 | 42% (24-61%) |
| open, English-printed | 9 | 3 | 6 | 0 | |
| open, translated | 15 | 7 | 5 | 3 | |

- The first pick was the same under both prompts on 76 of 100 books (English-printed 30 of 39, translated 46 of 61).
  Those 76 change nothing.
- Noise floor: 25 of 25 ties on both questions. The spurious win rate is 0, upper bound 13%. The open net loss is
  (11 − 10) / 24 = 4%.
- Positive control: famous beat dull 7 of 7 on open and 6 of 7 on search.
- Position bias on item pairs: passage 1 was chosen 23 of 48 times (open) and 25 of 48 (search).
- **Decision: v3 ships.** It passed all three checks.

**Watch item.** On English-printed books, v2 won the open question 6 of 9. Nine books is too few to act on. If a later
look at front pages finds v3's English-printed picks reading flatter, this is where to start.

### Example pairs (v2 first pick → v3 first pick; verdicts open / search)
- Deusing, *De vero systemate mundi* (1643, Latin). Its record is titled "De Motu Cordis et Sanguinis"; that title
  is wrong, and the title page reads *De vero systemate mundi*. v2: "Let Z be the center of the annual orbit of the
  Earth in the attached diagram…". v3: "The equant circle of Copernicus having been rejected…". Verdicts: v3 / v3.
- *Practical Psychomancy and Crystal Gazing*. v2: "PASSING to the actual practice…". v3: "By means of these Astral
  Senses, one may sense outside objects…". Verdicts: v3 / v3.
- Ausonius, *Opuscula*. v2: a dedicatory letter, "My love for you and the admiration of your wit…". v3: "Ausonius, in
  order to avoid the crowds of Burdigala…". Verdicts: v2 / v3.
- *The Seven Sisters of Sleep*. v2: Napoleon's failed attempt at smoking. v3: "Sleep had seven sisters. Envious of her
  throne…". Verdicts: v2 / v3.
- Theodore Gaza, *Greek Grammar*. Both picks are grammar rules, and v2 won both questions. The criterion has little to
  work with in a grammar.

### Skill rules (paired-arm-judge)
- R1, one item per book: met.
- R2, blind arms: met. The pair file holds no arm names.
- R3, the wrong-page control: replaced. This is a preference between two passages of one book, with no image, so the
  control is the positive control above, as in #1228.
- R4, noise floor: met with 25 repeats.
- R5: one pair per call.
- R6: does not apply.

The recipe's `paired-arm.mjs` scorer reads image-judgment verdicts (accept, fidelity), so the driver's own `scoreV3`
scored this test, as it did for #1228.

### Files
`scripts/eval/goodquotes-1196/results/2026-12-08-v3/` holds:
- `draw.jsonl.gz`, `census.json.gz` (all 311 books walked);
- `picks-v2.jsonl`, `picks-v3.jsonl` (with token usage);
- `pairs.jsonl.gz`, `key.json`;
- `verdicts-opus.jsonl` (open), `verdicts-opus-search.jsonl`;
- `controls.json`, `score.json`.

To re-score, gunzip a copy and run `run.mts score --out=<copy> --rule=v3`.

Cost, all on subscriptions:
- 200 Sonnet pick calls, about 1.18M tokens (about 5,900 a call, nearly all prompt);
- 224 Opus judge calls, about 0.30M tokens.
