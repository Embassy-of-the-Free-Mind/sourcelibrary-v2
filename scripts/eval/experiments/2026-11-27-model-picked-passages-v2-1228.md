---
stage: metadata
measure: preference
languages: [en, la, de, zh, fr, sa, ko, ru, el, pro, he]
scripts: [Latn, Hani, Deva, Hang, Cyrl, Grek, Hebr]
canons: []
n_books: 100
n_pages: 176
verdict: "With the pick criterion reworded (v2: a taste of the book's substance, not a statement of what the book will do), a blind Opus judge preferred the agy-picked passage to the card's positional opening on 76 of the 88 fresh random live books where the pick differs (86%, 95% CI 78-92%). The opening won 7 and 5 were ties. English-printed: 40 of 47 (85%). Translated: 36 of 41 (88%). The pick was the opening itself on 12 of 100 books, down from 27. Controls held: same-arm pairs 25 of 25 ties, a confirmed Wikiquote passage beat a dull one 6 of 7 (1 tie, 0 losses), passage 1 was chosen 89 times and passage 2 87 times."
status: adopted
decision: "Ships. The book front page quotes stored model picks after any evidenced passage and before position (#1228). The picks live as model_pick entries in book_highlights, inside the free sample only. They are never evidence, never open a page, and carry no note."
feeds: "surface"
landed: "src/lib/book-opening-passage.ts"
supersedes: []
superseded_by: null
issue: [1228, 1196]
router_evidence: "none — a front-page passage choice; no OCR or translation route was judged"
defect_rates: "none — a preference between two stored passages; no transcription or translation was judged for accuracy"
---
PRIOR ART: `scripts/eval/experiments/2026-11-26-model-picked-passages-1196.md` (the first test, rejected) and its driver
`scripts/eval/goodquotes-1196/run.mts`, reused here with three additions: `--exclude` (no book the first test drew),
`--prompt=v2`, and `--rule=v2` (the rule below). The candidates, the prompt and the agy call are
`scripts/lib/model-pick-passages.ts`; the rollout (`scripts/maintenance/model-pick-passages.mts`) calls the same code.

## 2026-11-27 · Model-picked passages vs the positional opening, re-tested with a reworded criterion (#1228)

### Why a re-test
The first test (#1196) missed its 65% bar: 55 of 100. 27 picks were the opening itself and counted as non-wins.
Where the pick differed it won 55 of 73, but only 25 of 40 on English-printed books.

### What the reword targets
Before changing the prompt I read 13 English-printed losses from the first run, all of them. Two shapes:
- **A statement of purpose, subject or method (5).** Bishop: "The object of this study is to teach each person…".
  The Shakers' *Brief Exposition*: "With a view to correct these erroneous opinions…". Tooke: "…is the purpose of
  the present work". Marsden: "SUMATRA, the subject of the present work, is an extensive island…". The
  *Oxyrhynchus Papyri* editor's preface. The criterion "shows what the book is about" draws these, because each one
  literally says what the book is about.
- **Abstract exposition picked over a concrete hook (6).** Cournot's argument over his landless-rich shepherd. Hall's
  doctrine over the Devil as "man's most constant companion". An argument about intervals over a portrait of
  Gregory of Nyssa. Cocroft's instruction over her "eastern windows of the morning". Swedenborg's correspondences over
  "I have often talked with angels". Knight's general case over his find of a living cult of Priapus.

Two were close calls (Whitman, Washington). So v2 replaces the one bullet with two (`PICK_CRITERION` in
`scripts/lib/model-pick-passages.ts`):
- "gives a taste of the book's substance: an argument made, a scene, a story, a claim or an observation, in concrete terms;"
- "is NOT a statement of what the book will do (its purpose, plan, subject or method), an apology to the reader, or a preface about the book's making;"

The other three bullets, the model, the candidates and the judge are unchanged.

### The rule, fixed before the draw
Committed as a42aaceab before any book was drawn. Counted only on books where B differs from A:
- B wins at least 65%, and its lower 95% bound clears the upper bound of the same-arm spurious win rate;
- B wins at least 55% within each of English-printed and translated;
- the positive control passes: the famous passage wins at least 70%.

### The arms, the sample, the judge
- **A** is the card's positional opening today (`pickBookPassages`; no arm-A opening was evidenced).
- **B** is pick #1 of agy `gemini-3.8-flash-low` with prompt v2, from up to 40 candidates spread through the free
  sample (`bookCandidatePassages`). All 100 answers were three valid numbers on the first call.
- **The sample**: seed 1228. Every one of the 2,210 books the first test walked was excluded, kept or not. Live books
  were shuffled and walked until 50 English-printed and 50 translated books each had at least 3 candidates and a
  positional opening. That took 2,445 books. Languages: English 50, Latin 21, German 14, Chinese 5, French 4, and one
  each of Sanskrit, Korean, Russian, Greek, Provençal and Hebrew.
- **The judge**: Opus (`claude-opus-5-5`, `claude -p`, subscription), blind, one pair per call, both orders, the same
  prompt as the first test: "which passage would make a reader want to open this book?" A book counts as won when
  both orders choose that arm, or when one does and the other says same. Text hashes are pinned in the packet and
  were checked when scored. 240 calls, 0 unparsed.

### Result

| | books where the pick differs | B wins | A wins | tie | B win share (95% CI) |
|---|---:|---:|---:|---:|---|
| all | 88 | 76 | 7 | 5 | **86%** (78–92%) |
| English-printed | 47 | 40 | 4 | 3 | 85% (72–93%) |
| translated | 41 | 36 | 3 | 2 | 88% (74–95%) |

**The pick equals the opening on 12 of 100 books (12%):** 3 English-printed, 9 translated. In the first test it was
27. Counted the first test's way, over all 100 books, B wins 76% (67–83%). By stratum that is 80% English-printed
and 72% translated. That would have passed the first rule too.

**Controls.**
- Same-arm pairs: 25 of 25 ties. The spurious win rate is 0, with an upper bound of 13%.
- Positive control: the 7 confirmed Wikiquote passages from the first test, each against the same dull candidate.
  Famous won 6, with 1 tie (Boehme, as before) and 0 losses.
- Position bias: passage 1 was chosen 89 times and passage 2 87 times, out of 176 judged item pairs.

**Rule: PASSES.** 86% ≥ 65%, and 78% is above 13%. 85% and 88% are both ≥ 55%. The control is 6 of 7.

### Checks on the result
- **Length.** B's median is 120 words, A's is 96. B won 50 of the 55 books where it was longer, and 26 of the 33
  where it was shorter or the same length (79%, still above the bar). Length helps, but it does not carry the result.
- **Depth.** B sits on a later page than A in 76 of 88 books. It is still always inside the free sample (the
  candidates come from nowhere else), so the card still never links past it.
- **By eye.** I read all 12 books the pick did not win, and 12 wins. The 7 losses are mostly strong openings: Hartmann's
  first-person Alpine opening, Merlin raising Stonehenge, Queen Elizabeth questioning the boy Bacon. In *The
  All-Seeing Eye*, the judge preferred the series introduction ("the most remarkable woman of the modern world") to
  Blavatsky's dates. That is a statement of purpose, and the judge liked it. The wins mostly replace a licence, a
  thank-you note, a table of contents or a preface with substance: Boltzmann's molecules flying "like fired musket
  balls", Condillac's "each party always gives a lesser value for a greater one".

### Ten example pairs
Both orders' verdicts are shown.

| book | stratum | A, the opening today | B, the pick | judge |
|---|---|---|---|---|
| Combasson, *Vera et Dilucida Explicatio* | tr | [p.7](https://sourcelibrary.org/book/6a42a1a9dec0f9e2ecca0b8c/page/6a42a1a9dec0f9e2ecca0b93) "We, the undersigned professed friars … have noted nothing in it contrary … to faith" | [p.9](https://sourcelibrary.org/book/6a42a1a9dec0f9e2ecca0b8c/page/6a42a1a9dec0f9e2ecca0b95) "so great and diverse a multitude of families … that they seem to be several orders within one" | B, B |
| Boltzmann, *Vorlesungen über Gastheorie* I | tr | [p.13](https://sourcelibrary.org/book/6990540438e1fdee57b364df/page/6990540438e1fdee57b364ec) "Even Clausius made a strict distinction between the general mechanical theory of heat …" | [p.20](https://sourcelibrary.org/book/6990540438e1fdee57b364df/page/6990540438e1fdee57b364f3) "they fly … like fired musket balls in straight-line paths with constant velocity" | B, B |
| Condillac, *Le Commerce et le Gouvernement* | tr | [p.16](https://sourcelibrary.org/book/6991dc6b569478bd6c9d488e/page/6991dc6c569478bd6c9d489e) "In the first, I provide elementary notions regarding Commerce …" | [p.69](https://sourcelibrary.org/book/6991dc6b569478bd6c9d488e/page/6991dc6c569478bd6c9d48d3) "What, then, do we owe to Merchants? … each of the contracting parties always gives a lesser value for a greater one" | B, B |
| Arundale, *Nirvana* | en | [p.7](https://sourcelibrary.org/book/6a1aa827c8638d1ea5c81282/page/6a1aa827c8638d1ea5c81289) "So let us unite in outpouring our heartfelt gratitude for this rare book …" | [p.43](https://sourcelibrary.org/book/6a1aa827c8638d1ea5c81282/page/6a1aa827c8638d1ea5c812ad) "Bathed in the Lightning-standing-still which is Nirvana, I perceive the imprisoned lightnings in all things" | B, B |
| Erman, *The Literature of the Ancient Egyptians* | en | [p.11](https://sourcelibrary.org/book/69a5530e0aade5c1d01fec31/page/69a5530e0aade5c1d01fec3c) "MY object in writing this book has been to make accessible …" | [p.27](https://sourcelibrary.org/book/69a5530e0aade5c1d01fec31/page/69a5530e0aade5c1d01fec4c) "THE Egyptian people became known to our European world only in their dotage …" | B, B |
| Atkinson, *Thought-Force in Business* | en | [p.8](https://sourcelibrary.org/book/6991bc8cdbc9a79256550c12/page/6991bc8ddbc9a79256550c1a) "In justice to myself, I think it well to state that this work has been somewhat hastily prepared …" | [p.16](https://sourcelibrary.org/book/6991bc8cdbc9a79256550c12/page/6991bc8ddbc9a79256550c22) "Every thought created by us … sends out its vibratory waves" | B, B |
| *Leonardo da Vinci: der Denker, Forscher und Poet* | tr | [p.15](https://sourcelibrary.org/book/6991eb0d2f801130a473f42a/page/6991eb0d2f801130a473f439) "LEONARDO da Vinci is as sharply distinguished from his contemporaries by his mysteriously determined fate …" | [p.85](https://sourcelibrary.org/book/6991eb0d2f801130a473f42a/page/6991eb0d2f801130a473f47f) "This short obituary, which Leonardo so casually dedicates to his own fortune …" | A, A |
| Hartmann, *An Adventure among the Rosicrucians* | en | [p.10](https://sourcelibrary.org/book/6ab229fb277b509c83e8fd55/page/6ab229fb277b509c83e8fd5f) "I AM penning these lines in a little village in the Alpine mountains …" | [p.41](https://sourcelibrary.org/book/6ab229fb277b509c83e8fd55/page/6ab229fb277b509c83e8fd7e) "\"Do you see yonder cloud …\" continued the Adept" | A, A |
| Smith, *Choir Gaur … Stonehenge* | en | [p.9](https://sourcelibrary.org/book/69ee47246dd925d126f4173f/page/69ee47246dd925d126f41748) "JEFFERY of Monmouth tells us, that Stonehenge was a monument erected … by Ambrose Merlin" | [p.17](https://sourcelibrary.org/book/69ee47246dd925d126f4173f/page/69ee47246dd925d126f41750) "The parallel stones … are four feet broad, and three feet thick" | A, A |
| Hall, *The All-Seeing Eye* 3.15 | en | [p.1](https://sourcelibrary.org/book/6a35341cc8ce407afbe051ce/page/6a35341cc8ce407afbe051cf) "It is our intention to publish during the next seven weeks …" | [p.1](https://sourcelibrary.org/book/6a35341cc8ce407afbe051ce/page/6a35341cc8ce407afbe051cf) "Madam Blavatsky was born in Ekaterinoslav, Russia, in July, 1831" | A, A |

### Files
`scripts/eval/goodquotes-1196/results/2026-11-27-v2/` holds:
- `draw.jsonl.gz`, `census.json.gz` (all 2,445 books walked);
- `picks.jsonl`;
- `pairs.jsonl.gz` and `key.json`;
- `verdicts-opus.jsonl`, `controls.json`, `score.json`.

To re-score, gunzip a copy and run `run.mts score --out=<copy> --rule=v2`.

Cost: 100 agy calls and 240 Opus calls, all on subscriptions.
