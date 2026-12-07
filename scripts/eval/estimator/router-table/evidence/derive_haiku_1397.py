#!/usr/bin/env python3
# PRIOR ART: evidence/derive_gemini4_1476.py (same PR; it cuts per-page verdicts) and derive_hydrogen_218.py. #1397's
# per-page verdicts are not in the repo (they stayed on the job's box), so this one reads the committed paired-arm.mjs
# score (scripts/eval/haiku-uses-1397/results/b2-paired-score.json) instead, and can cut nothing by script type.
"""#1397 part B2 as router evidence (#1525). Stdlib only.

  python3 scripts/eval/estimator/router-table/evidence/derive_haiku_1397.py   (repo root)

B2: one interior page each of 15 visible Latin books (stored OCR >= 400 chars, manuscripts excluded by title), read
fresh from the image one page a call by Haiku (claude-ocr.mjs --model=haiku) and by agy Flash low (cli-ocr.mjs); both
judged in one blind Opus stream with wrong-page controls and 6 repeats (0 flips). Paired on the 14 pages both arms
wrote: agy accepted 3 pages Haiku did not, Haiku none that agy did not, so the paired counts follow from the score's
own totals (agy 13/14, Haiku 11/15 with 1 of its 11 on the page agy did not write).

What the score cannot give, and how it is entered:
- script type per page: not stored, so the source enters the cell's /unknown variant only (the by-script file below
  holds it under |unknown), never /print, as build.py does for any source it cannot cut.
- defect classes: not stored, so classes_k_of_n is empty. The hard floor then reads the route as unmeasured (never
  blocked), which is what it is: Haiku wrote wrong text on 4/15 pages, and wrong_text_pages carries that.
C1 (correction of the stored read) is not entered: its drafts are of mixed engines, not stored per page, and the
router's correction cells are keyed by the draft engine.
"""
import json

E = 'scripts/eval/estimator/router-table/evidence/'
SRC = 'scripts/eval/haiku-uses-1397/results/b2-paired-score.json'
CELL = 'latin-b2-1397'
ROUTE = {'haiku': 'haiku-read@1', 'agy': 'agy-flash-low-read'}
PAIR = 'haiku-read@1|agy-flash-low-read'


def main():
    S = json.load(open(SRC))['judges']['opus']['cells']['latin-print']
    routes = {}
    for arm, rid in ROUTE.items():
        x = S['routes'][arm]
        routes[rid] = dict(n=x['n'], books=x['books'], accept=x['accept'], wrong_text_pages=x['wrong_text_pages'], classes_k_of_n={})
    ab = S['against_baseline']['agy -> haiku']
    n = ab['shared_pages']; ka = int(S['routes']['agy']['accept'].split('/')[0])
    if int(S['routes']['agy']['accept'].split('/')[1]) != n: raise SystemExit('agy did not write every shared page: the pairing is not recoverable')
    both = ka - ab['accept_lost']
    pr = dict(n=n, books=n, both=both, a_only=ab['accept_gained'], b_only=ab['accept_lost'], neither=n - both - ab['accept_gained'] - ab['accept_lost'])
    about = ('#1397 B2 (job haiku-uses-1397, 2026-11-30): Latin print fresh reads, one page per book, Haiku vs agy Flash low, one '
             'page a call, one blind Opus stream (paired-arm.mjs). From ' + SRC + ' by evidence/derive_haiku_1397.py')
    cell = {'task': 'ocr', 'lang': 'Latin', 'routes': routes, 'paired': {PAIR: pr}}
    json.dump({'generated_by': about, 'cells': {CELL: cell}}, open(E + 'haiku-1397.score.json', 'w'), indent=1)
    json.dump({'generated_by': about + '; no per-page script type stored: the whole source under |unknown', 'cells': {f'{CELL}|unknown': cell}},
              open(E + 'by-script/haiku-1397.score.json', 'w'), indent=1)
    print(CELL, {r: v['accept'] for r, v in routes.items()}, pr)


if __name__ == '__main__':
    main()
