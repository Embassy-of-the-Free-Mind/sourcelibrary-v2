#!/usr/bin/env python3
# PRIOR ART: evidence/derive_haiku_1397.py (B2, the 15-page test this enlarges: it could only enter latin-lite/unknown,
# having no per-page script type or defect classes) and derive_hydrogen_218.py (the per-page cut into by-script files).
# #1548 stores both per page, so this cuts the verdicts directly.
"""#1548 as router evidence. Stdlib only.

  python3 scripts/eval/estimator/router-table/evidence/derive_haiku_cell_1548.py   (repo root)

#1548 (job haiku-cell-1548, 2026-12-02): 120 print pages, one interior text page per book (latin-lite/print 32,
latin-flash3/print 28, english-lite/print 60; every page page-tagged print), each read fresh from the image by Gemini 4
Hydrogen Low inside its block of 4 consecutive scans, 4 pages a call (cli-ocr.mjs read --per-call=4, the re-read lane's
read) and by Haiku one page a call (claude-ocr.mjs, the production-pairs reader); one blind Opus stream judged both
(claude -p, image open; wrong-page 12/12 rejected, planted 12/12 caught, repeats 18/18 agree). A page an arm did not
read (Haiku: 2 reader failures) counts as not accepted, as a lane's unwritten page does. Both arms read every page, so
each cell enters PAIRED. Every page is print, so the by-script file holds |print only.

Writes evidence/haiku-cell-1548.score.json and evidence/by-script/haiku-cell-1548.score.json, and checks the totals
against the run's analysis.json.
"""
import collections, gzip, json, re

SRC = 'scripts/eval/route-judge-6740/results/haiku-cell-1548/'
E = 'scripts/eval/estimator/router-table/evidence/'
ROUTE = {'haiku': 'haiku-read@1', 'hydrogen': 'agy-h4-low@4-read'}
PAIR = 'haiku-read@1|agy-h4-low@4-read'
CELL = {'latin-lite/print': 'latin-lite-1548', 'latin-flash3/print': 'latin-flash3-1548', 'english-lite/print': 'english-lite-1548'}
LANG = {'latin-lite/print': 'Latin', 'latin-flash3/print': 'Latin', 'english-lite/print': 'English'}


def cls(d):
    m = re.match(r'^[IOTDE]\d+', str(d.get('class') or '').upper())
    return m.group(0) if m else 'E2'


def main():
    man = [json.loads(l) for l in open(SRC + 'manifest.jsonl') if l.strip()]
    key = json.load(open(SRC + 'key.json'))
    V = {}
    for line in gzip.open(SRC + 'verdicts-opus.jsonl.gz', 'rt'):
        r = json.loads(line)
        if r.get('verdict') and r['id'] not in V: V[r['id']] = r['verdict']
    item = {(k['page_id'], k['route']): k for k in key if k['kind'] == 'item'}
    A = json.load(open(SRC + 'analysis.json'))['cells']
    cells = {}
    for c, cid in CELL.items():
        pages = [m for m in man if m['cell'] == c]
        rows = {}
        for arm in ROUTE:
            rs = []
            for m in pages:
                k = item.get((m['page_id'], arm)); v = V.get(k['judged_as']) if k else None
                d = (v or {}).get('defects') or []
                rs.append(dict(book_id=m['book_id'], page_id=m['page_id'], accept=bool(v and v.get('accept')),
                               wrong_text=any(x.get('severity') == 'wrong_text' for x in d), classes={cls(x) for x in d}))
            rows[arm] = rs
            if f"{sum(r['accept'] for r in rs)}/{len(rs)}" != A[c]['arms'][arm]['accept']:
                raise SystemExit(f'{c}/{arm}: rows disagree with analysis.json')
        routes = {}
        for arm, rid in ROUTE.items():
            rs = rows[arm]; n = len(rs)
            cl = collections.Counter(x for r in rs for x in r['classes'])
            routes[rid] = dict(n=n, books=len({r['book_id'] for r in rs}), accept=f"{sum(r['accept'] for r in rs)}/{n}",
                               wrong_text_pages=f"{sum(r['wrong_text'] for r in rs)}/{n}", classes_k_of_n={x: f'{v}/{n}' for x, v in sorted(cl.items())})
        pc = collections.Counter()
        for a, b in zip(rows['haiku'], rows['hydrogen']):
            pc['both' if a['accept'] and b['accept'] else 'a_only' if a['accept'] else 'b_only' if b['accept'] else 'neither'] += 1
        cells[cid] = {'task': 'ocr', 'lang': LANG[c], 'routes': routes,
                      'paired': {PAIR: dict(n=len(pages), books=len(pages), both=pc['both'], a_only=pc['a_only'], b_only=pc['b_only'], neither=pc['neither'])}}
    about = ('#1548 (job haiku-cell-1548, 2026-12-02): print pages, one per book, Haiku 1 a call vs Gemini 4 Hydrogen Low 4 a call, '
             'fresh reads, one blind Opus stream (claude -p). From ' + SRC + ' by evidence/derive_haiku_cell_1548.py')
    json.dump({'generated_by': about, 'cells': cells}, open(E + 'haiku-cell-1548.score.json', 'w'), indent=1)
    json.dump({'generated_by': about + '; every page is page-tagged print', 'cells': {f'{k}|print': v for k, v in cells.items()}},
              open(E + 'by-script/haiku-cell-1548.score.json', 'w'), indent=1)
    for k, v in cells.items(): print(k, {r: x['accept'] for r, x in v['routes'].items()}, v['paired'][PAIR])
    # The per-1,000-word rates in the shape the experiment header's defect_rates check reads (cells → cell → route).
    rc = {}
    for c in CELL:
        rc[c] = {}
        for arm, rid in ROUTE.items():
            a = A[c]['arms'][arm]
            rc[c][rid] = dict(n=int(a['accept'].split('/')[1]), accept=a['accept'], wrong_text_pages=a['wrong_text_pages'],
                              fidelity_mean=a['fidelity_mean'], words=a['wrong_text_per_1000']['words'],
                              wrong_text_per_1k=a['wrong_text_per_1000']['rate'], wrong_text_per_1k_ci95=a['wrong_text_per_1000']['ci95'],
                              misleads_per_1k=a['misleads_or_worse_per_1000']['rate'], misleads_per_1k_ci95=a['misleads_or_worse_per_1000']['ci95'])
    json.dump({'generated_by': about + ' (misleads = misleads or worse; 95% intervals bootstrap over pages)', 'cells': rc},
              open(SRC + 'defect-rates.json', 'w'), indent=1)


if __name__ == '__main__':
    main()
