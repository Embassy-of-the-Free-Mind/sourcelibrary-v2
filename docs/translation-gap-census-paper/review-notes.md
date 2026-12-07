# Review notes for the translation-gap census paper

Moved out of `paper-draft.md` (where it was Appendix B in v1.1) on 2026-11-25. Section numbers refer to the draft.

One hostile review of the full draft (2026-11-25, Claude Fable, read-only, with the ledger and the experiment notes) raised 32 points. Each is answered below: changed in the text (**fixed**), stated as a limit (**stated**), or left with a reason.

| # | point | answer |
|---|---|---|
| 1 | Ledger failed at HEAD; #832 files not merged; the reconciliation hard-coded #832's share | **fixed**: #832 merged (PR #955); `latin-share-reconcile.py` reads `results-832.json`; ledger rebuilt |
| 2 | Slot H pending; Appendix B empty; dataset row count | **fixed**: §5 filled from #832; this appendix; §9 says what the export lacks |
| 3 | Latin n = 3,000 mixed the June consensus with the Opus chain | **fixed**: every Latin figure now uses the November sample alone (§4.2.2) |
| 4 | Latin years-to-finish used the §5 stock | **fixed**: Opus-chain stock 112,077; 7,506 years (`pace-restated.json`) |
| 5 | Vernacular stock included issues, against §2.3 | **fixed**: stock on the non-issue frame the rate uses; 13,534 years; unit stated |
| 6 | All-origins Latin (June panel, clusters) compared with N (Opus, works) | **fixed**: 13.75% against 4.03%, one sample, chain and unit (§4.2.2, §8) |
| 7 | Strict 4.62% not what the reconciliation computes | **fixed**: 4.65%, with §5.6's 4.62% noted |
| 8 | Spanish adjusted below raw; 79 against a union of 78 | **stated** (§3): stratum reweighting; the extra positive is untraced |
| 9 | Unsure relations dropped from the flow precision; negative lags | **fixed** (§6): unsure counts given; lag sentence rewritten |
| 10 | Ledger quotes that do not carry the claim | **fixed**: outputs carry display strings, quotes now contain the figure |
| 11 | Chinese 2.7 against 2.79; dates | **fixed**: 2.8% in the abstract |
| 12 | Latin is single-reader and not recall-adjusted | **stated** (§3, §4.2.1) with a probe-scaled sensitivity, 4,977 [4,377–8,291]; headline left unscaled because the scaling rests on one find |
| 13 | Split-factor uncertainty not propagated | **fixed**: Monte Carlo over count and factor; six-language interval now 7,011–11,351 |
| 14 | Works factor measured with issues, applied to an issue-free frame | **fixed**: non-issue m/k; frame 677,570 |
| 15 | Composite pace reuses the June units | **fixed**: composite dropped; #832 alone, 14.9 [7.4–24.2] |
| 16 | The 6.7→2.9 decomposition was asserted | **fixed**: 2.2 points attributed, 1.6 stated as unexplained, three candidate causes named, no test claimed |
| 17 | Era reassignment applied to positives only | **stated** (§7) with #831's 5 in 211 |
| 18 | Different judges for k across frames | **stated** (§2.4) |
| 19 | Capture–recapture independence; Chinese "none missed by both" | **fixed**: tautology removed; independence already stated in §3 and §7 |
| 20 | No human gold standard | **stated** in the abstract, §3, §7 and §8. Not done here: it needs human readers, and it is the first step before the figures are cited as final |
| 21 | N defined two ways | **fixed**: one definition, composed in the language, whatever route the English took (§1, §2.2, §4.2.1) |
| 22 | Headline tier does not match the reader's question; "substantial" undefined; Chinese threshold differs | **fixed/stated**: tier table with all three tiers (§4.4); what "substantial" admitted (§2.2); Chinese difference stated |
| 23 | Weak pace recents | **fixed**: inclusion rule stated; without three Latin units 10.5 a year (§5) |
| 24 | The blind-spot bound is outside the interval | **fixed**: abstract, §4.4 and §7 say the interval excludes it; the recall-test bound is given in works |
| 25 | "Renaissance" undated; Chinese by composition date | **fixed/stated**: the reader's 15th–17th-century rule quoted (§2.2); §7 |
| 26 | Containers leave the denominator | **stated** (§2.2) with counts; direction of the bias given, size unmeasured |
| 27 | Abstract: "composed in", readers, draws | **fixed** |
| 28 | "Pace since 1980 the highest" | **fixed**: claim withdrawn (§5) |
| 29 | Tier column in another unit | **fixed**: separate table |
| 30 | κ basis; citations; split factor as floor | **fixed**: κ on the 294 overlap; Shuger named, full citations pending; floor stated |
| 31 | Network weighting uses precision only | **stated** (§6) |
| 32 | Vernacular pace in graph works | **stated** (§5) |
