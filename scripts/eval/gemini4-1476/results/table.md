
### Page read (CER vs typed reference, 57 pages)

| arm | usable | Wilson 95% | vs flash-low (arm only / flash only, p) | share of a week per call (pool root, provisional) | per item | usable per pool-week | $ per 1,000 usable | median tokens in / out / thinking |
|---|---|---|---|---|---|---|---|---|
| Flash 3.8 low (#1380, stored) | 40/57 (70%) | 57–80% | — | 5.0e-6–9.6e-6 per request | 5.4e-6–1.0e-5 | 67K–129K | 0.36–0.69 | — |
| Neon Low | 43/57 (75%) | 63–85% | 5 / 2, p = 0.453 | 4.9e-5 | 4.9e-5 | 15K | 3.00 | 9863 / 2086 / 1496 |
| Neon Medium | 40/57 (70%) | 57–80% | 4 / 4, p = 1 | 3.9e-5 | 3.9e-5 | 18K | 2.59 | 9995 / 4496 / 3810 |
| Carbon Low | 40/57 (70%) | 57–80% | 4 / 4, p = 1 | 3.6e-5 | 3.6e-5 | 19K | 2.39 | 9653 / 694 / 0 |
| Hydrogen Low | 43/57 (75%) | 63–85% | 4 / 1, p = 0.375 | 5.3e-6 | 5.3e-6 | 144K | 0.32 | 10520 / 1539 / 827 |

Paired against Hydrogen Low (other arm only / Hydrogen only): Neon Low 2 / 2, p = 1; Neon Medium 0 / 3, p = 0.25; Carbon Low 0 / 3, p = 0.25.

By script (usable k/n; flash-low / Neon Low / Neon Medium / Carbon Low / Hydrogen Low): Latin 22/24/24/25/25 of 28; other print 12/13/13/13/13 of 14; Chinese 6/6/3/2/5 of 15. Median CER: flash-low 0.0986, Neon Low 0.0816, Neon Medium 0.0816, Carbon Low 0.0816, Hydrogen Low 0.0821.

### Translation (blind Opus judge, 70 pages)

| arm | usable | Wilson 95% | vs flash-low (arm only / flash only, p) | share of a week per call (pool root, provisional) | per item | usable per pool-week | $ per 1,000 usable | median tokens in / out / thinking |
|---|---|---|---|---|---|---|---|---|
| Flash 3.8 low (#1380, stored) | 55/70 (79%) | 68–87% | — | 5.0e-6–9.6e-6 per request | 5.0e-6–9.6e-6 | 82K–157K | 0.29–0.56 | — |
| Neon Low | 58/70 (83%) | 72–90% | 7 / 4, p = 0.549 | 2.7e-5 | 2.7e-5 | 31K | 1.51 | 6073 / 2399 / 1663 |
| Neon Medium | 60/70 (86%) | 76–92% | 7 / 2, p = 0.18 | 4.6e-5 | 4.6e-5 | 18K | 2.50 | 6072 / 4055 / 3386 |
| Carbon Low | 55/70 (79%) | 68–87% | 7 / 7, p = 1 | 6.2e-6 | 6.2e-6 | 126K | 0.37 | 6077 / 839 / 0 |
| Hydrogen Low | 59/70 (84%) | 74–91% | 6 / 2, p = 0.289 | 1.4e-5 | 1.4e-5 | 60K | 0.77 | 6588 / 1536 / 1036 |

Paired against Hydrogen Low (other arm only / Hydrogen only): Neon Low 3 / 4, p = 1; Neon Medium 4 / 3, p = 1; Carbon Low 2 / 6, p = 0.289.

Invented text judged misleading or wrong (T7/T10/O1; pages with one, defects; mean fidelity 1-5): Flash 3.8 low (#1380, stored) 18 pages, 27 (11/15/1), fidelity 4.03; Neon Low 15 pages, 23 (4/17/2), fidelity 4.23; Neon Medium 16 pages, 26 (8/16/2), fidelity 4.29; Carbon Low 32 pages, 53 (5/46/2), fidelity 4; Hydrogen Low 11 pages, 18 (11/6/1), fidelity 4.14.
By language (usable k/n; flash-low / Neon Low / Neon Medium / Carbon Low / Hydrogen Low): French 10/10/10/8/9 of 10; German 11/13/14/13/14 of 15; Greek 2/4/2/3/3 of 5; Italian 10/8/9/9/10 of 10; Latin 11/12/14/11/12 of 15; Pali 7/7/7/7/7 of 10; Spanish 4/4/4/4/4 of 5.
Controls: wrong-page caught 15/15; repeats agree 8/8; unjudged 0. flash-low re-judged today vs its #1380 verdicts: 60/70 same (accepted 49 then, 55 now).

### Picture record (blind Opus judge, 80 pictures)

| arm | usable | Wilson 95% | vs flash-low (arm only / flash only, p) | share of a week per call (pool root, provisional) | per item | usable per pool-week | $ per 1,000 usable | median tokens in / out / thinking |
|---|---|---|---|---|---|---|---|---|
| Flash 3.8 low (#1380, stored) | 53/80 (66%) | 55–76% | — | 5.0e-6–9.6e-6 per request | 5.0e-6–9.6e-6 | 69K–132K | 0.35–0.67 | — |
| Neon Low | 65/80 (81%) | 71–88% | 20 / 8, p = 0.036 | 1.7e-5 | 1.7e-5 | 47K | 0.98 | 9002 / 1702 / 1152 |
| Neon Medium | 70/80 (88%) | 78–93% | 22 / 5, p = 0.002 | pool busy | pool busy | — | — | 9015 / 3399 / 2745 |
| Carbon Low | 59/80 (74%) | 63–82% | 15 / 9, p = 0.307 | pool busy | pool busy | — | — | 8908 / 559 / 0 |
| Hydrogen Low | 50/80 (63%) | 52–72% | 11 / 14, p = 0.69 | pool busy | pool busy | — | — | 10214 / 953 / 563 |

Paired against Hydrogen Low (other arm only / Hydrogen only): Neon Low 18 / 3, p = 0.001; Neon Medium 22 / 2, p < 0.001; Carbon Low 16 / 7, p = 0.093.

Invented (judge's `invented` non-empty), per arm: Flash 3.8 low (#1380, stored) 8, Neon Medium 1, Neon Low 6, Carbon Low 11, Hydrogen Low 9.
Controls: wrong-context caught 50/50; repeats agree 5/6; unjudged 0. flash-low re-judged today vs its #1380 verdicts: 77/80 same (usable 50 then, 53 now).

### Meter check — DISCARDED (production lanes resumed on milo during the block; not a cost figure)

| arm | task | calls ok | share of a week per call | writers chain (pool root) per item | settled |
|---|---|---|---|---|---|
| Neon Low | page read | 19/19 | 2.9e-4 | 4.9e-5 | yes |
