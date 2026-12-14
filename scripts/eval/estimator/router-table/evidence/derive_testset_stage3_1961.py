#!/usr/bin/env python3
# PRIOR ART: evidence/derive_haiku_cell_1548.py (the same two files from one run's packet, key and verdicts). It does not
# fit: the sealed test set keeps no packet in the repo, only one scored row per page (scores/<model>.jsonl), and one of
# its cells shares books with an earlier Sonnet source, which that script never had to handle.
"""The first scores of the sealed test set (#1961) as router evidence for the Sonnet read. Stdlib only.

  python3 scripts/eval/estimator/router-table/evidence/derive_testset_stage3_1961.py   (repo root)

Reads scripts/eval/dataset/test-set-264/{frame.jsonl,scores/claude-sonnet-5-5.jsonl}: one interior page per book, read
fresh from the image by Sonnet one page a call on the live OCR prompt (claude-ocr.mjs --model=sonnet), each output judged
blind by Opus against the image (route-judge prompt; wrong-page controls 24/24 caught). A page the reader failed on was
never judged and counts as not accepted. Every cell is cut by the script type it was drawn under (frame_cell).

Latin, German and Greek only, print and unknown script (Derek's decision of 2026-12-11 is about the print cells; the
unknown-script rows are the same run, recorded and not decided on). Left out: French (10 pages), Chinese and Tibetan
manuscript. `paired` holds Sonnet against the fresh Flash-Lite read of the same pages: a record here, because no cell
lists that read as a route (`lite` is the STORED text, another vintage).

books: 3 of latin-flash3/unknown's pages are in books the earlier Sonnet test (sonnet-router-7263) already judged, so
its `books` is 3 short of its pages and build.py scales the source by that (evidence rule 6: no book counts twice).
"""
import collections, json, re

S = 'scripts/eval/dataset/test-set-264/'
E = 'scripts/eval/estimator/router-table/evidence/'
BASES = {'latin-lite': 'Latin', 'latin-flash3': 'Latin', 'latin-blank': 'Latin', 'german-lite': 'German', 'german-flash3': 'German',
         'german-blank': 'German', 'greek-flash3': 'Greek'}
SCRIPTS = ('print', 'unknown')
ROUTE, BAR = 'sonnet-read', 'flash-lite-fresh'
# the final report on #1961 (2026-12-08): accepted k/n, Sonnet then Flash-Lite
PUBLISHED = {'latin-blank/print': ('75/89', '45/89'), 'latin-lite/print': ('69/88', '46/88'), 'latin-flash3/print': ('67/77', '39/77'),
             'latin-flash3/unknown': ('67/88', '35/88'), 'german-lite/print': ('84/90', '58/90'), 'german-blank/print': ('35/42', '20/42'),
             'german-flash3/unknown': ('43/54', '33/54'), 'german-flash3/print': ('8/10', '6/10'), 'greek-flash3/print': ('37/89', '21/89'),
             'greek-flash3/unknown': ('29/88', '24/88')}


def cls(d):
    m = re.match(r'^[IOTDE]\d+', str(d or '').upper())
    return m.group(0) if m else 'E2'


def stats(rs, books):
    n = len(rs); cl = collections.Counter(c for r in rs for c in {cls(x) for x in r['judged'].get('defect_classes') or []})
    return dict(n=n, books=books, accept=f"{sum(bool(r['judged']['accept']) for r in rs)}/{n}",
                wrong_text_pages=f"{sum((r['judged'].get('wrong_text') or 0) > 0 for r in rs)}/{n}",
                classes_k_of_n={c: f'{v}/{n}' for c, v in sorted(cl.items())},
                not_delivered=sum('not_judged' in r['judged'] for r in rs))


def main():
    frame = {r['row']: r for r in map(json.loads, open(S + 'frame.jsonl'))}
    load = lambda m: {r['row']: r for r in map(json.loads, open(f'{S}scores/{m}.jsonl')) if r.get('judged')}
    sonnet, lite = load('claude-sonnet-5-5'), load('gemini-3.1-flash-lite')
    earlier = json.load(open('scripts/eval/results/sonnet-router-7263/verdicts.json'))
    seen = {(c, p['script'], p['book_id']) for c, ps in earlier.items() for p in ps if c == 'latin-flash3'}   # its sonnet-read cell
    by = {}
    for base, lang in BASES.items():
        for s in SCRIPTS:
            rs = [r for r in sonnet.values() if r['frame_cell'] == f'{base}/{s}']
            if not rs: continue
            if any(frame[r['row']]['reserve'] for r in rs): raise SystemExit(f'{base}/{s}: a reserve row was scored')
            bk = {frame[r['row']]['book_id'] for r in rs}
            if len(bk) != len(rs): raise SystemExit(f'{base}/{s}: {len(rs)} pages in {len(bk)} books, expected one a book')
            fresh = {b for b in bk if (base, s, b) not in seen}
            bar = [lite[r['row']] for r in rs]
            pc = collections.Counter(('both' if b['judged']['accept'] else 'a_only') if a['judged']['accept'] else ('b_only' if b['judged']['accept'] else 'neither') for a, b in zip(rs, bar))
            routes = {ROUTE: stats(rs, len(fresh)), BAR: stats(bar, len(bk))}
            got = (routes[ROUTE]['accept'], routes[BAR]['accept'])
            if got != PUBLISHED[f'{base}/{s}']: raise SystemExit(f'{base}/{s}: {got} is not the published {PUBLISHED[f"{base}/{s}"]}')
            drawn = [r for r in rs if frame[r['row']]['origin'] == 'draw']
            by[f'{base}|{s}'] = {'task': 'ocr', 'lang': lang, 'routes': routes,
                                 'paired': {f'{ROUTE}|{BAR}': dict(n=len(rs), books=len(bk), **{k: pc[k] for k in ('both', 'a_only', 'b_only', 'neither')})},
                                 'fresh_draw_only': f"{sum(bool(r['judged']['accept']) for r in drawn)}/{len(drawn)}"}
    if set(by) != {k.replace('/', '|') for k in PUBLISHED}: raise SystemExit('cells differ from the published list')
    # the unsplit file: each base cell's script cuts added up, what build.py --no-script-split reads
    whole = {}
    for base, lang in BASES.items():
        parts = [by[f'{base}|{s}'] for s in SCRIPTS if f'{base}|{s}' in by]; R = {}
        for rid in (ROUTE, BAR):
            xs = [p['routes'][rid] for p in parts]; n = sum(x['n'] for x in xs); num = lambda v: int(v.split('/')[0])
            cl = collections.Counter()
            for x in xs: cl.update({c: num(v) for c, v in x['classes_k_of_n'].items()})
            R[rid] = dict(n=n, books=sum(x['books'] for x in xs), accept=f"{sum(num(x['accept']) for x in xs)}/{n}",
                          wrong_text_pages=f"{sum(num(x['wrong_text_pages']) for x in xs)}/{n}", classes_k_of_n={c: f'{v}/{n}' for c, v in sorted(cl.items())},
                          not_delivered=sum(x['not_delivered'] for x in xs))
        whole[base] = {'task': 'ocr', 'lang': lang, 'routes': R}
    about = ('#1961 (job testset-stage3-1961, 2026-12-08): the sealed test set of #264, one page per book, Sonnet one page a call on the live OCR prompt, '
             'blind Opus image judge. From ' + S + 'scores/ by evidence/derive_testset_stage3_1961.py')
    json.dump({'generated_by': about, 'cells': whole}, open(E + 'testset-stage3-1961.score.json', 'w'), indent=1)
    json.dump({'generated_by': about + '; cut by the script type each page was drawn under', 'cells': by}, open(E + 'by-script/testset-stage3-1961.score.json', 'w'), indent=1)
    for k, v in by.items(): print(k, {r: (x['accept'], 'wrong text', x['wrong_text_pages'], 'books', x['books']) for r, x in v['routes'].items()}, 'fresh draw', v['fresh_draw_only'])


if __name__ == '__main__':
    main()
