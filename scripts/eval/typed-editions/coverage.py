#!/usr/bin/env python3
"""#1030 step 3: coverage of our books by typed editions, per language x print/manuscript, ranked.

PRIOR ART: scripts/catalog-coverage/ (canon coverage of WORKS against outside lists, not typed
references of our books); build.py stats (per source, not per language). This is per cell.

    python3 -I coverage.py SCRATCH
Reads SCRATCH/books.jsonl.gz, matches.jsonl, matches-kanripo-workid.jsonl.gz, sources.json (precision).
Writes coverage.json (next to this file) and SCRATCH/coverage.md (the table posted on #1030).

Counting: books with pages (pages_count > 0); "live" = visible && pages_count > 0; held and hidden are
counted in the cell but also reported apart (visibility-and-stats.md). A book counts once per cell at
its best match over all sources: same-edition > same-work.

Value (the ranking): pages of books whose typed text is the SAME EDITION with page markers (alignable
page by page) + 0.25 x pages of same-work books (passage-level alignment, lower yield), each scaled by
the text-check precision of the source it came from (1.0 for rows already aligned), and doubled where
the language has no OCR router cell bound in the live table (ocr-routing-table.json router_cells, from
current.json); a language whose cells the router table builds but does not bind (Chinese, Tibetan, ...) is doubled too. The formula is a ranking aid, not a measurement.
"""
import gzip, json, os, re, sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '../../..'))
# #1028: the router cell column. Before, a hard-coded copy of the LIVE table's languages (current.json's router_cells,
# all European plus Sanskrit), so Chinese and Tibetan read "no" although the router table builds cells for them
# (rules.json: zh-paddle-dice-lt090, zh-lite, chinese-flash3, ..., tibetan-yigdzin). Their lanes run by hand on fixed
# book lists and no cell of theirs is bound in current.json, which is what "no" meant. Now: 'live' = an OCR cell of the
# language is bound in the live table (ocr-routing-table.json router_cells); 'built' = the router table has an OCR cell
# for it (rules.json cells, translation cells left out) that nothing binds; None = neither. The value still doubles where
# no cell is live, as before.
CELL_LANG = {'zh': 'Chinese', 'chinese': 'Chinese', 'tibetan': 'Tibetan', 'tengyur': 'Tibetan', 'middle-english': 'Middle English',
             'mhg': 'Middle High German', 'old-french': 'Old French', 'romanized-indic-series': None}


def cell_language(cid):
    """rules.json / router_cells cell id -> books.language: the id's first word, or a longer prefix in CELL_LANG."""
    for pre in sorted(CELL_LANG, key=len, reverse=True):
        if cid == pre or cid.startswith(pre + '-'):
            return CELL_LANG[pre]
    return cid.split('-')[0].capitalize()


def router_cells():
    rules = json.load(open(f'{REPO}/scripts/eval/estimator/router-table/rules.json'))
    live = {cell_language(c['cell'].split('/')[0]) for c in json.load(open(f'{REPO}/scripts/lib/ocr-routing-table.json'))['router_cells']}
    built = {cell_language(c['id']) for c in rules['cells'] if not re.search(r'(^|-)tr(-|$)', c['id'])}
    return {l: ('live' if l in live else 'built') for l in (live | built) if l}


CELLS = router_cells()


def main(scratch):
    prec = {}
    for s in json.load(open(f'{HERE}/sources.json'))['sources']:
        p = (s.get('text_check') or {}).get('precision')
        prec[s['id']] = p
    best = {}

    def take(r):
        if r.get('verified') == 'aligned':
            w = 1.0
        elif r.get('verified') == 'text-confirmed':
            w = 1.0
        elif r.get('verified') == 'text-not-found':
            return
        else:
            w = prec.get(r['source'])
            w = 0.5 if w is None else w  # unchecked source: count half
        kind = 'ed' if (r['confidence'] == 'same-edition' and r.get('page_alignment_feasible')) else ('ed_nomark' if r['confidence'] == 'same-edition' else 'work')
        rank = {'ed': 3, 'ed_nomark': 2, 'work': 1}[kind]
        o = best.get(r['book_id'])
        if not o or (rank, w) > (o[0], o[1]):
            best[r['book_id']] = (rank, w, kind, r['source'])

    for l in open(f'{HERE}/matches.jsonl'):
        take(json.loads(l))
    for l in gzip.open(f'{HERE}/matches-kanripo-workid.jsonl.gz', 'rt'):
        take(json.loads(l))

    cells = defaultdict(Counter)
    srcs = defaultdict(Counter)
    for l in gzip.open(f'{scratch}/books.jsonl.gz', 'rt'):
        b = json.loads(l)
        lang = b.get('language') or 'Unknown'
        key = (lang, 'manuscript' if b.get('ms') == 'manuscript' else 'print')
        c = cells[key]
        pg = b.get('pages_count') or 0
        st = 'live' if b.get('live') else ('held' if b.get('held') else 'hidden')
        c['books'] += 1
        c['pages'] += pg
        c[f'books_{st}'] += 1
        m = best.get(b['id']) or best.get(b['_id'])
        if not m:
            continue
        rank, w, kind, src = m
        c[f'{kind}_books'] += 1
        c[f'{kind}_pages'] += pg
        c[f'{kind}_books_{st}'] += 1
        c[f'{kind}_pages_w'] += pg * w
        srcs[key][src] += 1
    rows = []
    for (lang, form), c in cells.items():
        gt_pages = c['ed_pages_w'] + 0.25 * (c['work_pages_w'] + c['ed_nomark_pages_w'])
        value = gt_pages * (1 if CELLS.get(lang) == 'live' else 2)
        rows.append({
            'language': lang, 'form': form, 'books': c['books'], 'books_live': c['books_live'], 'books_held': c['books_held'], 'books_hidden': c['books_hidden'],
            'pages': c['pages'], 'same_edition_books': c['ed_books'] + c['ed_nomark_books'], 'same_edition_alignable_books': c['ed_books'],
            'same_edition_alignable_pages': c['ed_pages'], 'same_work_books': c['work_books'], 'same_work_pages': c['work_pages'],
            'same_edition_books_live': c['ed_books_live'] + c['ed_nomark_books_live'], 'same_work_books_live': c['work_books_live'],
            'share_pages_same_edition': round(c['ed_pages'] / c['pages'], 4) if c['pages'] else 0,
            'share_pages_any': round((c['ed_pages'] + c['ed_nomark_pages'] + c['work_pages']) / c['pages'], 4) if c['pages'] else 0,
            'router_cell': CELLS.get(lang), 'value': round(value), 'sources': dict(srcs[(lang, form)].most_common(4)),
        })
    rows.sort(key=lambda r: -r['value'])
    json.dump({'as_of': '2026-11-25', 'issue': '#1030', 'value_formula': __doc__.split('Value (the ranking): ')[1].split('\n"""')[0].strip(), 'cells': rows},
              open(f'{HERE}/coverage.json', 'w'), indent=1, ensure_ascii=False)
    tot = Counter()
    for r in rows:
        for k in ('books', 'pages', 'same_edition_books', 'same_edition_alignable_pages', 'same_work_books', 'same_work_pages'):
            tot[k] += r[k]
    L = ['| # | language | form | our books (live/held/hidden) | pages | same-ed books (alignable) | same-ed alignable pages | same-work books | same-work pages | share of pages: same-ed / any | router cell | main sources |',
         '|---|---|---|---|---|---|---|---|---|---|---|---|']
    for i, r in enumerate([r for r in rows if r['value'] > 0][:30], 1):
        L.append(f"| {i} | {r['language']} | {r['form']} | {r['books']:,} ({r['books_live']:,}/{r['books_held']:,}/{r['books_hidden']:,}) | {r['pages']:,} | "
                 f"{r['same_edition_books']:,} ({r['same_edition_alignable_books']:,}) | {r['same_edition_alignable_pages']:,} | {r['same_work_books']:,} | {r['same_work_pages']:,} | "
                 f"{r['share_pages_same_edition']:.1%} / {r['share_pages_any']:.1%} | {r['router_cell'] or '**no**'} | "
                 + ', '.join(f'{k} {v:,}' for k, v in r['sources'].items()) + ' |')
    L.append(f"| | **all** | | {tot['books']:,} | {tot['pages']:,} | {tot['same_edition_books']:,} | {tot['same_edition_alignable_pages']:,} | {tot['same_work_books']:,} | {tot['same_work_pages']:,} | "
             f"{tot['same_edition_alignable_pages'] / tot['pages']:.2%} / {(tot['same_edition_alignable_pages'] + tot['same_work_pages']) / tot['pages']:.1%} | | |")
    open(f'{scratch}/coverage.md', 'w').write('\n'.join(L) + '\n')
    print('\n'.join(L))


if __name__ == '__main__':
    main(sys.argv[1])
