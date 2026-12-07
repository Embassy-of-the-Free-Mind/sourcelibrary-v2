#!/usr/bin/env python3
# PRIOR ART: scripts/eval/estimator/pooled-quality/fit.py build_table (#6557) maps book_checks/lane rows to one serious
# outcome with no route, judge or repeat facet; route-evidence.mjs routerKey maps rows to rules.json cells and drops the
# unmapped and the repeats. This frame keeps both, and labels every row with an analysis cell instead.
"""router-noise (#1782): label every judged item with source family, analysis cell, route and script; write frame.jsonl.gz.
Outcomes are carried but not summarised here (the `counts` subcommand prints facet counts only).
  python3 scripts/eval/router-noise-1782/frame.py [counts]
"""
import gzip, json, os, re, sys, collections as C

S = os.path.join(os.environ.get('JOB_SCRATCH', '/tmp'), 'router-noise')
EXP = os.path.join(os.environ.get('JOB_SCRATCH', '/tmp'), 'export')
rd = lambda p: [json.loads(l) for l in gzip.open(p) if l.strip()]


def family(r):
    s = r['test'] or r['lane'] or ''
    if s.startswith('qa:paired-fifths-check'):
        m = re.search(r'-(uniform|risk|repeat)$', s)
        return 'qa-pfc-' + (m.group(1) if m else 'other')
    if s.startswith('qa:'): return 'qa-other'
    if r['origin'] == 'live': return 'live-sampler'
    return 'router-test'


# One engine, one name (#1806 read): the served-router mapping, its unmapped reasons and the page stamp name the same
# engine three ways, so without this a page "read under two routes" is often one text under two labels.
ALIAS = {'gemini-3-flash-preview': '3flash', 'flash3': '3flash', 'gemini-3.1-flash-lite-preview': 'lite', 'gemini-3.1-flash-lite': 'lite',
         'flash-lite': 'lite', 'claude-opus-5-5': 'opus', 'bdrc-yigdzin-v1': 'yigdzin', 'ndl-koten/v3': 'ndl-koten',
         'ndl-koten-2026-09': 'ndl-koten', 'paddle-zh-2026-10': 'paddle', 'paddle-print-2026-10': 'paddle'}


def canon(route):
    if not route: return route
    r = route[6:] if route.startswith('model:') else route
    if r.startswith('PaddleOCR-VL'): return 'paddle'
    return ALIAS.get(r, r)


SCRIPT = {'printed': 'print', 'print': 'print', 'typescript': 'print', 'handwritten': 'manuscript', 'manuscript': 'manuscript'}


def ocr_route(r, pg):
    """The route that wrote the judged OCR text: the row's own route (tests, sampler), else the served-router mapping
    route-evidence.mjs stored (#1354), else its unmapped reason reduced to an engine."""
    if family(r) in ('router-test', 'live-sampler'): return r['rroute'] or r['route'], 'row'
    v = r.get('srv') or {}
    if v.get('route'): return v['route'], 'served_router'
    u = v.get('unmapped') or ''
    m = re.match(r'no cell \S+-(flash3|lite)$', u)
    if m: return {'flash3': '3flash', 'lite': 'lite'}[m.group(1)], 'served_router reason'
    m = re.match(r'model (\S+), no lane', u) or re.match(r'lane (\S+)', u) or re.match(r'(\S+): year', u)
    if m: return m.group(1).rstrip(','), 'served_router reason'
    if pg and pg.get('ocr_model'): return 'model:' + pg['ocr_model'], 'page stamp now'
    return None, 'none'


def tr_route(r, pg):
    if family(r) in ('router-test', 'live-sampler'): return r['rroute'] or r['route'], 'row'
    if not pg or not pg.get('tr_model'): return None, 'none'
    if pg.get('tr_at') and r.get('at') and str(pg['tr_at']) > str(r['at']): return None, 'english rewritten since the check'
    return 'model:' + pg['tr_model'], 'page stamp'


def build():
    rows = rd(f'{S}/rows.jsonl.gz')
    pages = {p['page']: p for p in rd(f'{S}/pages.jsonl.gz')}
    books = {b['book']: b for b in rd(f'{S}/books.jsonl.gz')}
    words = {}
    for f in ('rows', 'served-rows'):
        p = f'{EXP}/{f}.jsonl.gz'
        if os.path.exists(p):
            for x in rd(p):
                if x.get('words'): words[(x['page_id'], x['task'])] = x['words']
                if x.get('script') in ('print', 'manuscript'): words.setdefault(('script', x['page_id']), x['script'])
    out, why = [], C.Counter()
    for r in rows:
        if r['kind'] not in (None, 'item'): why['control row (wrong_page, planted, draft)'] += 1; continue
        if r['accept'] is None: why['no accept on the route-judge scale (Step T)'] += 1; continue
        if r['selection'] not in (None, 'random'): why['not a random draw'] += 1; continue
        if (r.get('draw') or {}).get('stratum') == 'flagged': why["not a random draw (the sampler's flagged stratum)"] += 1; continue
        pg, bk = pages.get(r['page']), books.get(r['book'])
        task = r['task'] or 'ocr'
        route, basis = (tr_route if task == 'translation' else ocr_route)(r, pg)
        route = canon(route)
        lang = (bk or {}).get('language') or r['lang'] or 'unknown'
        script = SCRIPT.get(r['script'] or '') or words.get(('script', r['page'])) or SCRIPT.get((pg or {}).get('script') or '') or 'unknown'
        fam = family(r)
        out.append(dict(id=r['id'], fam=fam, origin=r['origin'], task=task, lang=lang, script=script, route=route, route_basis=basis,
                        cell=f"{task}|{lang}|{script}|{route}", test=r['test'] or r['lane'], arm=r['arm'], book=r['book'], page=r['page'],
                        text=r['text'], judge=norm_judge(r['judge']), instrument=r['instrument'], run=r['test'] or r['run'] or r['lane'],
                        at=r['at'], y=int(r['accept']), wsev=r['wsev'], wt=int(r['wt']), words=words.get((r['page'], task)),
                        book_pages=(bk or {}).get('pages')))
    with gzip.open(f'{S}/frame.jsonl.gz', 'wt') as g:
        for x in out: g.write(json.dumps(x) + '\n')
    return out, why


def norm_judge(j):
    j = (j or '').lower()
    if 'high' in j: return 'opus-agy-high'
    if 'fable' in j: return 'fable'
    if 'opus' in j: return 'opus'
    return j or 'unknown'


if __name__ == '__main__':
    out, why = build()
    print('excluded', dict(why))
    print('items in frame', len(out))
    t = C.Counter((x['fam'], x['task']) for x in out)
    for k in sorted(t): print(' ', k, t[k], 'books', len({x['book'] for x in out if (x['fam'], x['task']) == k}))
    print('route basis', C.Counter((x['task'], x['route_basis']) for x in out).most_common())
    print('script', C.Counter((x['task'], x['script']) for x in out).most_common())
    print('judge', C.Counter(x['judge'] for x in out))
    print('words present', sum(1 for x in out if x['words']), 'of', len(out))
    # structure counts only (no outcomes)
    g = C.defaultdict(list)
    for x in out:
        if x['text']: g[(x['page'], x['text'], x['task'], x['route'])].append(x)
    rep = [v for v in g.values() if len(v) > 1]
    print('page-text groups', len(g), 'judged more than once', len(rep), 'by same judge', sum(1 for v in rep if len({x["judge"] for x in v}) == 1),
          'by two judges', sum(1 for v in rep if len({x["judge"] for x in v}) > 1))
    pr = C.defaultdict(set)
    for x in out:
        if x['route']: pr[(x['page'], x['task'])].add(x['route'])
    pp = {k for k, v in pr.items() if len(v) >= 2}
    print('pages judged under >=2 routes', len(pp), 'books', len({b for b in {x['book'] for x in out if (x['page'], x['task']) in pp}}))
    bc = C.defaultdict(set)
    for x in out:
        if x['route']: bc[(x['book'], x['task'], x['route'])].add(x['page'])
    for k in (2, 4, 6):
        print(f'book-route groups with >= {k} judged pages', sum(1 for v in bc.values() if len(v) >= k))
    br = C.defaultdict(lambda: C.Counter())
    for (b, t, r), v in bc.items(): br[(b, t)][r] = len(v)
    for k in (2, 4, 6):
        print(f'book-tasks with >=2 routes each >= {k} pages', sum(1 for c in br.values() if sum(1 for n in c.values() if n >= k) >= 2))
