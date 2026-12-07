#!/usr/bin/env python3
# PRIOR ART: scripts/eval/route-judge-6740/results/typed-gt-845/bin/score.py (writes scores.json, the per-page shape this
# converts to; it scores its own spans and is not a converter); scripts/eval/ground-truth-5935/kanripo.mjs and cbeta.mjs
# (wrote the 5935 per-page file read here; they align and score, they do not key a page to a router cell); and
# scripts/eval/router-next-7263/split_evidence.py (cuts judge verdicts by script type, not CER). None writes typed-edition
# error in the shape build.py's typed_edition reads.
"""Typed-edition error already measured, in the per-page shape rules.json `typed_edition` reads (#1015 step 4). Stdlib only.

  python3 scripts/eval/estimator/router-table/typed_edition_sources.py   (repo root)

Writes evidence/typed-edition/<source>.json.gz beside this file: a list of {page_id, book_id, cell, route, cer_fold,
invented_lines}. `cell` is the source's own label for the pages (`<reference>|<script type>`), which rules.json rows map to a
router cell and route. invented_lines is None for the first two (neither counts invented lines, so their rows never decide a cell); kanripo-1028 and
derge-1028 (#1028) score every on-menu route on the same pages and count invented lines.

- ground-truth-5935 (v2#5935, scripts/eval/experiments/2026-10-06-typed-editions-ground-truth-chinese-pali-5935.md; per page
  scripts/eval/output/ground-truth-5935-2026-10-06.jsonl.gz): body CER after alignment, Han variants folded. Kanripo WYG
  against the raw PaddleOCR-VL read of the Siku manuscripts (one page a book), kept where the page's own #5600 screen Dice
  is under 0.90 (the frame of zh-paddle-dice-lt090); CBETA against Gemini 3.1 Flash-Lite and 3 Flash reads of the Chan
  texts (every scored page, 22 books). VRI (Pali) has no router cell and is left out. One arm a page: no edition floor.
- tibetan-30-derge (scripts/eval/experiments/2026-10-27-tibetan-router-30-6740.md; per page
  scripts/eval/route-judge-6740/results/tibetan-30-2026-10-27/derge-scores.json): 1 - syllable identity against the
  Esukhia Derge Kangyur (OpenPecha P000001), for the three tibetan-yigdzin routes on the router's own 30 folios, one a
  book. Script type: manuscript (29 of the 30 by the cell's by-script split, evidence/by-script/tibetan-30-2026-10-27--score.json).
- tcp-1043 (#1043, scripts/eval/experiments/2026-11-26-tcp-typed-refs-1043.md; per page
  scripts/eval/typed-refs-1043/results/scores.json.gz): folded letter CER (typed-refs-6012 foldLatin) of the stored read and,
  on a seeded draw of 3 pages a book, an agy gemini-3.8-flash-low read (cli-ocr.mjs read, the live OCR prompt), against the
  typed page itself (EEBO/ECCO/Evans-TCP, same edition, <pb> to <pb>). Cell = language + the page's stored draft;
  the language is the TYPED text's where it disagrees with books.language (5 English books labelled Latin).
- greek-cer-1026 (#1026, scripts/eval/experiments/2026-11-26-greek-print-cer-1026.md; per page
  scripts/eval/route-judge-6740/results/greek-cer-1026/scores.json.gz): Greek folded CER (accents and breathings folded)
  against Perseus, First1KGreek and el.wikisource spans, CORRECTED: a span where the edition departs from the print (an
  Opus image judge, span-judge.mjs) is not charged to the route. cer_fold here is that corrected value; the raw one stays
  in the score file. Invented lines after the by-eye check (eye-invented.json).
"""
import gzip, json, os
D = 'scripts/eval/estimator/router-table/'
OUT = D + 'evidence/typed-edition/'
SCRIPT = {'handwritten': 'manuscript', 'printed': 'print'}


def gt5935():
    rows = [json.loads(l) for l in gzip.open('scripts/eval/output/ground-truth-5935-2026-10-06.jsonl.gz', 'rt')]
    out = []
    for r in rows:
        if r.get('status') != 'scored' or r.get('cer') is None or r.get('kind') not in SCRIPT: continue
        sc = SCRIPT[r['kind']]
        if r['ref'] == 'kanripo-wyg' and r['engine'] == 'paddleocr-vl':
            if r.get('leaf') != 'own' or (r.get('match') or {}).get('dice', 1) >= 0.90: continue
            cell, route = f'kanripo-dice-lt090|{sc}', 'paddle'
        elif r['ref'] == 'cbeta' and 'flash-lite' in r['model']:
            cell, route = f'cbeta|{sc}', 'flash-lite'
        elif r['ref'] == 'cbeta' and r['model'].startswith('gemini-3-flash'):
            cell, route = f'cbeta|{sc}', '3flash'
        else:
            continue
        out.append(dict(page_id=r['page_id'], book_id=r['book_id'], cell=cell, route=route, cer_fold=r['cer'], invented_lines=None))
    return out


def tibetan30():
    d = json.load(open('scripts/eval/route-judge-6740/results/tibetan-30-2026-10-27/derge-scores.json'))
    return [dict(page_id=pid, book_id=None, cell='derge|manuscript', route=route, cer_fold=round(1 - v['identity'], 4), invented_lines=None)
            for pid, arms in sorted(d['pages'].items()) for route, v in arms.items() if v.get('identity') is not None]


def typed1028(f, cell):
    """#1028: every on-menu route scored on the same pages, with the invented-line count (score-zh.mjs, score_tib.py)."""
    rows = json.load(open('scripts/eval/route-judge-6740/results/typed-edition-1028/' + f))
    return [dict(page_id=r['page_id'], book_id=r['book_id'], cell=cell, route=r['route'], cer_fold=r['cer_fold'], invented_lines=r['invented_lines'])
            for r in rows if r['cer_fold'] is not None]


def tcp1043():
    """#1043: EEBO/ECCO/Evans-TCP same-edition pages (typed-refs-1043/score.mjs). The score cell is the page's language and
    its STORED draft (the router cells are drafted frames: latin-lite, latin-flash3, english-gpu-7263 = English lite), so
    both arms of a page carry the cell of the draft that is on it. Print only (TCP keys printed books)."""
    rows = json.load(gzip.open('scripts/eval/typed-refs-1043/results/scores.json.gz', 'rt'))
    stored = {}
    for r in rows: stored.setdefault(r['page_id'], r['route'])   # score.mjs writes the stored arm first
    out = []
    for r in rows:
        lang = r['cell'].split('-')[0]
        d = stored[r['page_id']].replace('stored:', '')
        out.append(dict(page_id=r['page_id'], book_id=r['book_id'], cell=f'{lang}-{d}|print', route=r['route'], cer_fold=r['cer_fold'], invented_lines=r['invented_lines'], status=r['status']))
    return out


def greek1026():
    """#1026: every route scored on the same Greek print pages; cer_fold = the corrected CER (the edition's own errors and
    variants out, as the image judge classed them), invented lines after the by-eye check."""
    rows = json.load(gzip.open('scripts/eval/route-judge-6740/results/greek-cer-1026/scores.json.gz', 'rt'))
    return [dict(page_id=r['page_id'], book_id=r['book_id'], cell=r['cell'], route=r['route'], cer_fold=r['cer_corrected'],
                 cer_raw=r['cer_fold'], invented_lines=r['invented_lines']) for r in rows if r['cer_corrected'] is not None]


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    for name, f in (('ground-truth-5935', gt5935), ('tibetan-30-derge', tibetan30),
                    ('kanripo-1028', lambda: typed1028('scores-zh.json', 'kanripo-dice-lt090|manuscript')),
                    ('derge-1028', lambda: typed1028('scores-tib.json', 'derge|manuscript')),
                    ('tcp-1043', tcp1043), ('greek-cer-1026', greek1026)):
        rows = f()
        with gzip.GzipFile(OUT + name + '.json.gz', 'wb', mtime=0) as fh:   # mtime 0: the same input writes the same bytes
            fh.write(json.dumps(rows, ensure_ascii=False).encode())
        by = {}
        for r in rows: by[(r['cell'], r['route'])] = by.get((r['cell'], r['route']), 0) + 1
        print(name, len(rows), by)
