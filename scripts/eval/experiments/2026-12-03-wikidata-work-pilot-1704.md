---
stage: metadata
measure: [judged]
languages: [la]
scripts: []
canons: []
n_books: null
n_pages: null
verdict: "Author-anchored Wikidata work matching is low-yield and not precise enough to write unreviewed. Of 1,000 uniformly drawn Latin local: works whose author has a Wikidata id, 47 (4.7% [3.6–6.2]) get a HIGH match and 57 (5.7%) HIGH or MEDIUM; for 704 (70.4%) the author has no work item on Wikidata at all. On the 13,406-cluster census, a blind Opus judge finds HIGH right (same work or translation) for 101/150 = 67.3% [59.5–74.3], and MEDIUM for 18/50 = 36%. The gate (HIGH lower bound >= 95%, negative control clean) FAILS on precision; the negative control itself is clean (20/13,406 = 0.15%)."
status: informational
feeds: guard
decision: "Do not auto-write. HIGH matches can go to a review lane (about 726 Latin clusters, about 490 correct). Before a full run: treat volumes and parts as their own outcome (28 of the 49 wrong HIGHs), require two shared title tokens, drop matches on author-name tokens and on non-work P31 classes (argument, chronology, oration-by-name)."
superseded_by: null
issue: [1704, 1689]
router_evidence: "none — a catalogue-identity measurement, no OCR or translation route"
---
## 2026-12-03 · Can we match our Latin works to Wikidata work items through their authors? (#1704)
<!-- PRIOR ART: scripts/analysis/resolve-work-ids-wikidata.mjs (per-book matcher, books with no work_id only: it had never seen this population; its tokeniser is reused verbatim in scripts/lib/wikidata-work-match.mjs); scripts/eval/work-recall/judge.mjs + title-judge.mjs (catalogue-only Sonnet judges; this one is Opus and reads title-page OCR); scripts/audit/work-id-qid-class.mjs (work vs edition class sets, reused). -->

**Question.** #1689 wants to give `local:` works a Wikidata work QID. For Latin works whose author already has a Wikidata id, how many have a matching Wikidata *work* item (yield), and how often is the match right (precision)?

**Design.** $0, read-only on production. Wikidata API and SPARQL at most 1 request a second, with backoff; no batch failed (fetch failures 0 of 13,406). Unit = work cluster (one row per `work_id`). Candidate titles = the cluster's `work_title` plus its books' titles.

- **Population.** 26,800 Latin `local:` clusters; 13,413 have an author QID; 6 author QIDs have no P31 (bad anchors, `author-anchor-validity.mjs --qids-file`), dropping 7 clusters → **13,406 clusters, 17,358 books, 4,070 authors**.
- **Frame.** Uniform draw of 1,000 with seed 1704 (`wikidata-pilot-frame.mjs`; `wikidata-pilot-1704/frame-pilot.jsonl`). The full 13,406 were also run as a census, because the 1,000 hold only 47 HIGH and the judge needs 150.
- **Matcher** (`scripts/lib/wikidata-work-match.mjs`): every P50 item of the author, minus edition-class items (`work-id-qid-class.mjs` sets). HIGH/MEDIUM/LOW from token overlap with the item's names. Name arms added one at a time: English label → + Latin label → + aliases → + P1476 title. HIGH2 (HIGH with ≥ 2 shared tokens) was fixed **before** the judge ran, after the negative control showed one-token HIGHs.
- **Controls.** Negative: each cluster's titles matched against a *different, shuffled* author's works; any HIGH is a false match by construction. "Clean" = ≤ 5 per 1,000 (0.5%), fixed before results. Positive: 397 clusters that already carry a QID (19 withheld QIDs from `src/lib/work-qid-withheld.json` excluded), matched on book titles only. Planted wrong: 40 pairs of the same author, a different work, that the judge must reject.
- **Judge** (`wikidata-judge.mjs`): Opus 5.5 on the subscription CLI, thinking off, 6 pairs a call. It is blind: it sees no score, tier or stratum. It reads our title-page OCR, catalogue fields and books against the Wikidata item (label, Latin label, aliases, P1476, author, date, description, P31, part-of). Labels follow `work-identity-gold-rubric.md`: same_work / translation / part / volume / different / unsure. **Correct = same_work or translation**; volumes are "different" under the decided policy. Sample: 150 HIGH + 50 MEDIUM from the census (arm en+la+alias+p1476), 40 planted wrong, 20 known right. 260/260 answered.

**Result: yield (pilot 1,000 / census 13,406).**

| arm | HIGH (1,000) | HIGH+MED (1,000) | negative HIGH (1,000) | HIGH (census) | HIGH+MED (census) | negative HIGH (census) |
|---|---|---|---|---|---|---|
| en | 30 (3.0%) | 37 | 1 | 441 (3.3%) | 542 | 10 |
| + la | 37 (3.7%) | 47 | 3 | 610 (4.6%) | 748 | 15 |
| + alias | 47 (4.7%) | 57 | 3 | 712 (5.3%) | 864 | 20 |
| + P1476 | 47 (4.7%) [3.6–6.2] | 57 (5.7%) [4.4–7.3] | 3 | 726 (5.4%) [5.0–5.8] | 894 (6.7%) | 20 |

Each name added yield and some negative-control HIGHs: Latin labels +7 HIGH on the pilot (+169 census) for +2 negative (+5); aliases +10 (+102) for +0 (+5); P1476 +0 (+14) for +0 (+0). **The ceiling is Wikidata, not the matcher:** for 704/1,000 clusters (census 9,045/13,406 = 67.5%) the author has no work item at all (665 have no P50 items; 39 only edition items).

**Result: precision (judge, census sample).**

| stratum | n | correct | rate [Wilson 95%] | exact lower | same / transl / part / volume / different / unsure |
|---|---|---|---|---|---|
| HIGH | 150 | 101 | 67.3% [59.5–74.3] | 59.2% | 90 / 11 / 15 / 13 / 11 / 10 |
| MEDIUM | 50 | 18 | 36.0% [24.1–49.9] | 22.9% | 16 / 2 / 4 / 0 / 23 / 5 |
| planted wrong | 40 | 1 accepted | 2.5% [0.4–12.9] | | 0 / 1 / 7 / 0 / 31 / 1 |
| known right | 20 | 16 | 80.0% [58.4–91.9] | | 15 / 1 / 4 / 0 / 0 / 0 |

HIGH precision is flat across arms (en 57/85 = 67.1%, + aliases 99/148 = 66.9%): the added names do not dilute it. HIGH2 is 70/101 = 69.3% against one-token HIGH 31/49 = 63.3%, so it barely helps. The 4 known-right "part" verdicts are our own clusters holding collections (Loeb *Acharnians, Knights, Clouds, Wasps* under *The Clouds*), not judge errors.

**What the wrong HIGHs are (49).** 15 part (an anthology, a *Pars secunda*, *Summa* Prima secundae), 13 volume (*Kabbala Denudata* vol. 1, CSEL Jerome Epistulae II, *Herbarium Amboinense* vol. 5), 10 unsure, and 11 different. The 11 different are real false matches, mostly one shared token: "Tullius" (author's name) → the oration *For Marcus Tullius* twice; "motu" → *prime mover argument*; *De anima* → *De potentia*; *Breviarium de Asse* → *De asse*. Read by eye, most unsures are right (*Ars maior*, Sallust *Historiae*, *De vita solitaria*, *Politica*) but the title-page OCR was a binding or a repository card, so the judge declined. Post hoc only, not a gate number: dropping clusters whose titles carry a vol./tomus/pars/liber marker leaves 91/124 = 73.4%, still far from 95%.

**Controls.** Negative: 20/13,406 = 0.15% HIGH (pilot 3/1,000), clean, all one-token labels (*Ars brevis* → "brevis", *95 Theses* → "theses"); HIGH2 cuts it to 1. Positive: of 392 known-QID clusters whose author has works, 314 found (80.1% [75.9–83.8]; 82.2% of the 382 where the QID is among the author's P50 items); precision on them 314/325 = 96.6% [94.0–98.1]. The wrong ones are mostly multi-work volumes, and one QID we already carry is itself wrong (Q136682428, Crates, on our Diogenes Laertius *Lives*). Planted wrong: judge accepted 1/40 as same work or translation, so its "correct" verdicts are trustworthy; 7/40 were called "part" (counted as rejected).

**would_merge.** 188 census HIGH+MEDIUM targets (160 HIGH) are a QID already carried by another of our clusters (pilot: 13, 10 HIGH); 420 target QIDs are proposed by two or more census clusters; `work_id_splits` refuses 3. Top targets: *De legibus*, *Parallel Lives*, *Organon*, *Moralia*, *De officiis*, *Adagia*, *Summa Theologica*, Livy *History of Rome*, *De architectura*, *Historia Plantarum*, *Epistulae ad familiares*, *Progymnasmata*, *Hippocratic Corpus*, *De re militari*, Valla *Elegantiae*, Fludd *Utriusque cosmi*, Terence *Comoediae* (full list: `score-population.txt`). Several are collections (*Moralia*, *Corpus Hippocraticum*, *Organon*): merging into them would fold parts into wholes.

**Gate (fixed before judging).** HIGH 95% lower bound ≥ 95% (Wilson and exact) and negative control clean. Wilson 59.5%, exact 59.2%; negative clean → **FAIL. Nothing is auto-writable.** Counting volumes as right (they are not, per the rubric) gives 114/150 = 76%, still a fail.

**Projection.** Latin census: HIGH 726 [676–779], of which ≈ 489 correct [402–579]; HIGH or MEDIUM 894. All 21,535 anchored local works, *if the Latin rates held* (untested outside Latin): HIGH ≈ 1,166 [1,086–1,252], ≈ 785 correct [646–930].

**My reading of 20 judged pairs** (title-page OCR and catalogue against the Wikidata item; I agree on 18):

| pair | ours → Wikidata | judge | me |
|---|---|---|---|
| P002 | Boyle *Sceptical Chymist* (EN + Latin) → Q60161 | same_work | same_work |
| P004 | Scopoli *Entomologia Carniolica* 1763 → Q3055121 | same_work | same_work |
| P006 | Estienne *De dissectione* 1545 → Q3208306 | same_work | same_work |
| P008 | Statius *Thebais* (Loeb 2 vols) → Q2708117 | same_work | same_work |
| P009 | *Kabbala Denudata* vol. 1 → Q28051283 | volume | volume |
| P010 | Terence *Comoediae sex* → Q136389046 (MED) | same_work | same_work |
| P011 | Italian *Epistole famigliari* → Q428132 | translation | translation |
| P012 | Schott *Physica curiosa* → *Joco-seriorum* (MED) | different | different |
| P015 | Cicero *Philippicae* 1562 → Q604091 | same_work | same_work |
| P020 | Pliny *Epistolae* 1508 (author: Suetonius) → *De viris illustribus* | unsure | different |
| P022 | Cicero *Opera* t. V, orations → *For Marcus Tullius* | different | different |
| P026 | *Doctrinale. Pars secunda* → Q3712458 | part | part |
| P039 | Aquinas *De universalibus* → *prime mover argument* | different | different |
| P041 | CSEL Jerome *Epistulae* pars II → Q110890140 | volume | volume |
| P044 | Cicero *De officiis* → *For Marcus Tullius* | different | different |
| P048 | Ovid *De arte amandi et de remedio* → *Ars amatoria* | part | part |
| P050 | Loeb Aristophanes 4 plays → *Clouds* (known right) | part | part |
| P080 | Composite MS (Topica, Macrobius…) → *Somnium Scipionis* | part | part |
| P101 | Voragine *Sermones de sanctis* → *Sermons* (alias *de tempore*) | unsure | different |
| P120 | Vincent *Speculum naturale*, prima pars → Q65346456 | volume | volume |

P020 also shows a bad author anchor: Pliny's letters filed under Suetonius.

**What to change before a full run.** (1) Detect volume/part clusters (title markers, `n_books`, page counts) and route them to "part of QID" rather than "is QID". (2) Never match on a token from the author's own name, and require ≥ 2 shared non-generic tokens for HIGH. (3) Drop targets whose P31 is not a work class (argument, chronology). (4) Give the judge a real title page: 10 of 150 HIGH were unsure because the "title page" was a binding or a repository card. (5) would_merge targets that are collections need their own rule. (6) For the 67.5% whose author has no work item, the lever is not this matcher.

**Out of scope.** No writes anywhere. The old per-book resolver (`resolve-work-ids-wikidata.mjs`) is not switched to the shared matcher. Only Latin was measured.

Data: `scripts/eval/work-recall/wikidata-pilot-1704/` (frame, proposals, positive control, `score-population.json`/`.txt`). The judge's packets, key and verdicts carry title-page text, so they are in `scripts/eval/results/wikidata-work-pilot-1704/`, which the public mirror leaves out (#7822); pass that directory to `wikidata-pilot-score.mjs` as the judge directory. The proposals are a dry-run output at 67% judged precision for HIGH: not a write list.
