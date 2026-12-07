---
stage: metadata
measure: preference
languages: [en, la, zh, de, fr, ru, nl, el, ko]
scripts: [Latn, Hani, Cyrl, Grek, Hang]
canons: []
n_books: 100
n_pages: 200
verdict: "A blind Opus judge preferred the agy-picked passage to the card's positional opening on 55 of 100 random live books (95% CI 45-64%), against the 65% the rule required. The pick lost on 16 and tied on 2. On 27 books the pick was the opening itself, which the rule counts as not a win. Where the pick differed it won 55 of 73 (75%, CI 64-84%). It won 30 of 33 changed translated books but only 25 of 40 changed English-printed ones. Controls held: same-arm pairs 25 of 25 ties, a confirmed Wikiquote passage beat a dull one 6 of 7 (1 tie, 0 losses), passage 1 chosen 71 times and passage 2 75 times."
status: rejected
decision: "Nothing ships. No model_pick entries were written, and the card still quotes evidenced passages and then position (#1189). The card wiring that would read stored picks is parked on branch wip/goodquotes-1196-card-picks."
feeds: "surface"
supersedes: []
superseded_by: null
issue: [1196]
router_evidence: "none — a front-page passage choice; no OCR or translation route was judged"
defect_rates: "none — a preference between two stored passages; no transcription or translation was judged for accuracy"
---
PRIOR ART: the `paired-arm-judge` recipe (`scripts/eval/route-judge-6740/judge.mjs`, `paired-arm.mjs`): one item per
book, blind arm names, randomised order, a positive control, a same-arm noise floor, pinned text hashes. Its packet
judges an output against its page image. This test is a pairwise preference between two stored passages, with no
image, so it has its own small driver (`scripts/eval/goodquotes-1196/run.mts`). Passage rules:
`src/lib/book-opening-passage.ts`, reused (#1189). Part of #1196.

## 2026-11-26 · Model-picked passages vs the positional opening on the book front page, judged blind (#1196)

### The question
#1189 puts evidenced passages first on the book front page: pages people land on from search, quote, share or find
on Wikiquote. Only 988 books have that evidence, and none of 300 random live books did. Every other card quotes the
first passage, by position. This test asks whether a model's pick would serve readers better than position.

### The arms
- **A (the card today):** the first passage `pickBookPassages` gives, from the pages `loadOpeningPassageCandidates`
  loads. No arm-A opening in the sample was evidenced.
- **B (the pick):** candidate #1 of the three that `gemini-3.8-flash-low` picked through agy (subscription). Candidates
  come from `bookCandidatePassages`: every run of whole paragraphs that the card's own rules accept, across the whole
  free preview. Someone else's front matter is left out. In English-printed books, pages flagged by #1188's detectors
  (long s, lost initial, clipped column) are left out too. When a book had more than 40 candidates, 40 were spread
  evenly through it. The model saw the title, the author, the front-page summary and the numbered candidates, and
  answered with three numbers only (`pickPrompt` in `scripts/lib/model-pick-passages.ts`). All 100 answers were
  valid on the first call, with a median of 18 s per call.

### The sample
The seed was 1196. Live books (`visible: true, pages_count > 0`, 71,548 of them) were shuffled, then walked in order
until 50 English-printed and 50 translated books each had at least 3 candidates and a card opening today. That took
2,210 books, of which 263 (11.9%) had 3 or more candidates. Scaled up, that is about 8,500 live books.

Languages of the 100: English 50, Latin 21, Chinese 8, German 8, French 3, Russian, Dutch and Greek 2 each, and one
each of Maya/French, Law French, Middle Dutch and Korean.

### The judge
Opus (`claude-opus-5-5` through `claude -p`, subscription) judged each pair once in each order, one pair per call. It
saw the title, the author and the two passages, with no arm names, and answered one question: "which passage would
make a reader want to open this book?" It could answer 1, 2, or "same" (only for identical passages, or when neither
was any better). A book counts as won by an arm when both orders chose it, or when one order chose it and the other
said same. The packet pins each text's hash, and every verdict was checked against those hashes when scored.

The scoring rule was written down before judging: B must win at least 65% of all 100 books. A pick identical to the
opening counts as not a win. B's lower 95% bound must also clear the upper bound of the same-arm spurious win rate,
and the positive control must win at least 5 of 7.

### Result

| | books | B wins | A wins | tie | pick = opening | B win share (95% CI) |
|---|---:|---:|---:|---:|---:|---|
| all | 100 | 55 | 16 | 2 | 27 | **55%** (45–64%) |
| English-printed | 50 | 25 | 13 | 2 | 10 | 50% (37–63%) |
| translated | 50 | 30 | 3 | 0 | 17 | 60% (46–72%) |
| only books where the pick differs | 73 | 55 | 16 | 2 | — | 75% (64–84%) |
| … English-printed | 40 | 25 | 13 | 2 | — | 62.5% (47–76%) |
| … translated | 33 | 30 | 3 | 0 | — | 91% (76–97%) |

**Controls**
- **Noise floor:** 25 books, arm A against a byte-identical copy of itself, both orders. All 25 were ties ("same"),
  so the spurious win rate was 0 of 25 (upper bound 13%).
- **Positive control:** 7 books. Each pairs a Wikiquote quotation confirmed by eye on the page image
  (`book_highlights`) with a dull candidate from the same book, chosen by hand in this job. The famous passage won
  6, tied 1 and lost 0. The tie was Boehme's *The Way to Christ*: the orders split, because the paragraph chosen as
  "dull" there was Boehme foretelling his own death, which is not dull. That was a poor choice of control on my part,
  not a fault of the judge.
- **Position bias:** across the 146 judged A-vs-B calls, passage 1 was chosen 71 times and passage 2 75 times.

**Decision: under the rule, B does not ship.** 55% is below 65%, and the interval (45–64%) does not reach 65%.

### Read by eye
I read 27 pairs in this job: all 16 losses and 11 of the wins. I agree with the judge on nearly all of them. Its
one-line reasons name what a reader would notice: "a dry list of geographic coordinates", "a vivid, self-contained
story".

The 16 losses fall into three groups:
- **4: the pick is the author's statement of purpose or plan.** "It is of practical importance … is the purpose of
  the present work" (*A History of Prices*); "I thought the best method would be …" (*Haut-Sénégal-Niger*); "The
  object of this study is …"; the Shakers' defence against "false reports". The prompt's criterion "shows what the
  book is about" pulls flash-low toward these.
- **6: dense or abstract argument** chosen over a concrete hook: Gregory of Nyssa on infinite intervals, Qing
  commentary against the hymn it explains, and others. One of these is an editor's memorial preface, picked over a
  description of a 5th-century Nicene Creed papyrus (*Oxyrhynchus Papyri* XVII). The book record names no editor,
  so the front-matter rule could not leave that preface out.
- **6: close calls between two good passages:** *Leaves of Grass*, Washington, Swedenborg, Cournot, Hall's *Wands
  and Serpents*, Marsden's *Sumatra*.

The wins are mostly a concrete image or story chosen over an opening address, a preface, or a list of names. They
are strongest on translated books, whose positional opening is often a dedication, a doxology or a catalogue entry.

### Why it failed the rule, and what would change the decision
1. **27 of 100 picks were the opening itself.** The rule counts those as no change, which caps B at 73%. On the books
   where it changes the card, B wins 75% and A 22%. That is a real gain, but the rule as written in #1196 does not
   ask about it. Changing the rule after seeing the data would make it meaningless, so the rule stands for this run.
2. **English-printed books gain little.** 13 of 50 would get a passage the judge liked less. Their opening is the
   author's own prose (no translator in between), and position does reasonably well there.
3. **The criterion "shows what the book is about"** draws statements of purpose. A re-test would drop that criterion
   or reword it ("a passage of the book itself, not a statement of its plan").

A re-test would need a fresh draw (new seed), the rule stated in advance on the books where the pick differs, and
probably the reworded criterion. That changes Derek's stated rule, so it is raised as a decision on #1196 rather than
run here.

### Ten example pairs
Links are `https://sourcelibrary.org/book/<book>/page/<page>`. "Judge" shows the verdict in each order.

| book | stratum | A, the opening today | B, the pick | judge |
|---|---|---|---|---|
| *Artis Cabalisticae* (Pistorius) | tr | [p.147](https://sourcelibrary.org/book/69b51e44768235dc6598e757/page/69b51e44768235dc6598e7ea) "The Truth is against me: 'and he who does not gather with me, scatters' …" | [p.180](https://sourcelibrary.org/book/69b51e44768235dc6598e757/page/69b51e44768235dc6598e80b) "I. Cabala is called that faculty which suggests the mysteries of divine and human things …" | B, B |
| Durkheim, *De la division du travail social* | tr | [p.23](https://sourcelibrary.org/book/69aea8871cbf28a363a4fecc/page/69aea8871cbf28a363a4fee3) "Although the division of labor does not date from yesterday …" | [p.21](https://sourcelibrary.org/book/69aea8871cbf28a363a4fecc/page/69aea8871cbf28a363a4fee1) "How is it that, while becoming more autonomous, the individual depends more closely on society?" | B, B |
| Ptolemy, *Tetrabiblos* | en | [p.29](https://sourcelibrary.org/book/69906057ef12272ffdc8ce25/page/69906057ef12272ffdc8ce42) "THE studies preliminary to astronomical prognostication, O Syrus! are two …" | [p.31](https://sourcelibrary.org/book/69906057ef12272ffdc8ce25/page/69906057ef12272ffdc8ce44) "The Moon, being of all the heavenly bodies the nearest to the Earth … the tides of the sea are ruled by her" | B, B |
| Morley, *A Primer of Mayan Hieroglyphics* | en | [p.9](https://sourcelibrary.org/book/6abfbf383c453a90d6663443/page/6abfbf383c453a90d666344c) "In the following pages I have endeavored with the greatest brevity …" | [p.22](https://sourcelibrary.org/book/6abfbf383c453a90d6663443/page/6abfbf383c453a90d6663459) "Was it history or was it prophecy? Or, passing beyond this world, was it astronomy?" | B, B |
| Herring, *Paper & Paper Making* | en | [p.19](https://sourcelibrary.org/book/69920a28edefb8c8e756f325/page/69920a28edefb8c8e756f338) "The present work is founded upon Lectures recently delivered …" | [p.20](https://sourcelibrary.org/book/69920a28edefb8c8e756f325/page/69920a28edefb8c8e756f339) "if printing had been invented in any of the earlier ages, it would have been comparatively thrown away" | B, B |
| *Christliches Dank-Gebet* (1796) | tr | [p.1](https://sourcelibrary.org/book/6adee1a5bf12d2ef2054841e/page/35c095dc31d5133d459b4a4f) "To be spoken after the morning sermon … Awake, my soul, I will praise the Lord" | [p.2](https://sourcelibrary.org/book/6adee1a5bf12d2ef2054841e/page/cc16cbd4ef63e08452598fc9) "It was no visible bulwark, no impassable mountain range … we could sleep securely, like a child upon its mother's lap" | B, B |
| Marsden, *The History of Sumatra* | en | [p.11](https://sourcelibrary.org/book/69ef284385daccce30f2c27b/page/69ef284385daccce30f2c286) "… lost to the world by their deaths. Other difficulties arise from the extraordinary diversity of national distinctions" | [p.18](https://sourcelibrary.org/book/69ef284385daccce30f2c27b/page/69ef284385daccce30f2c28d) "SUMATRA … is an extensive island in the East Indies … five degrees thirty-three minutes north" | A, A |
| *The Oxyrhynchus Papyri* XVII | en | [p.25](https://sourcelibrary.org/book/69b823e9116050f3ce4b39ee/page/69b823e9116050f3ce4b3a07) "Fol. 1 is occupied with a copy of the Nicene Creed … assigned to the fifth century" | [p.11](https://sourcelibrary.org/book/69b823e9116050f3ce4b39ee/page/69b823e9116050f3ce4b39f9) "marked by the sad death of my former colleague Professor Grenfell" (editor's preface) | A, A |
| Tooke, *A History of Prices* | en | [p.16](https://sourcelibrary.org/book/6a8f6299ddd2f57fe0f82c23/page/6a8f6299ddd2f57fe0f82c33) "But the theory of war-demand, as having raised prices … is now rarely advanced" | [p.18](https://sourcelibrary.org/book/6a8f6299ddd2f57fe0f82c23/page/6a8f6299ddd2f57fe0f82c35) "… is the purpose of the present work" | A, A |
| Delafosse, *Haut-Sénégal-Niger* vol. 2 | tr | [p.8](https://sourcelibrary.org/book/69908a6e93003de39c9655d3/page/69908a6e93003de39c9655db) "For the ages preceding the Christian era, it is a void" | [p.17](https://sourcelibrary.org/book/69908a6e93003de39c9655d3/page/69908a6e93003de39c9655e4) "It is materially impossible to present as a whole … the best method would be …" | A, A |

### Files
`scripts/eval/goodquotes-1196/results/2026-11-26/` holds:
- `draw.jsonl.gz` (the books, arm A, the shown candidates);
- `census.json.gz` (all 2,210 books drawn, with candidate counts);
- `picks.jsonl` (agy answers);
- `pairs.jsonl.gz` (exactly what the judge read) and `key.json` (arm per position);
- `verdicts-opus.jsonl`, `controls.json`, `score.json`.

To re-score, copy the directory, gunzip, and run `run.mts score --out=<copy>`.

Cost: 100 agy calls and 210 Opus calls, all on subscriptions, with no paid API.
