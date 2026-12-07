#!/usr/bin/env python3
# PRIOR ART: scripts/eval/route-judge-6740/tib-derge.py (the Derge window, the read's syllables and the identity this
# reuses unchanged; it has no invented-line count); scripts/eval/route-judge-6740/results/typed-gt-845/bin/score.py (the
# invented-line rule, ported here from letters to syllables).
"""#1028: the tibetan-yigdzin routes against the Esukhia Derge Kangyur, with an invented-line count.

  python3 scripts/eval/typed-edition-1028/score_tib.py --p1 P1 --out DIR

DIR holds judge.mjs's sample.json (cell tib-kangyur), packet.json and key.json. Writes DIR/scores-tib.json, one row per
(folio, route) in the per-page shape rules.json typed_edition reads.

cer_fold  = 1 - syllable identity against the folio's Derge window (vol, imgnum +- 2), as tib-derge.py score.
invented  = a line of the read (manuscript_syllables' line filter) with >= 6 syllables whose best fitting alignment
            anywhere in the window (free edges) has a syllable error of 0.5 or more, and fewer than half of whose syllables are in the window at all (a reordered
            line is not invented, #1028): the typed-gt-845 rule on syllables.
            The window (five Derge pages) stands for typed-gt-845's span +-200 letters.
"""
import json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'route-judge-6740'))
import importlib.util
spec = importlib.util.spec_from_file_location('tib_derge', os.path.join(HERE, '..', 'route-judge-6740', 'tib-derge.py'))
td = importlib.util.module_from_spec(spec); spec.loader.exec_module(td)


def arg(n, d=None):
    return sys.argv[sys.argv.index(n) + 1] if n in sys.argv else d


def fit_d(q, w):
    """Edit distance of the token list q fitted anywhere inside w (free start and end in w)."""
    n, m = len(q), len(w)
    prev = [0] * (m + 1)
    for i in range(1, n + 1):
        cur = [i] + [0] * m
        qi = q[i - 1]
        for j in range(1, m + 1):
            cur[j] = min(prev[j - 1] + (qi != w[j - 1]), prev[j] + 1, cur[j - 1] + 1)
        prev = cur
    return min(prev)


def bag_share(q, w):
    """Share of q's syllables found in w's multiset (#1028: a reordered line is not invented)."""
    from collections import Counter
    b = Counter(w); n = 0
    for x in q:
        if b[x] > 0: b[x] -= 1; n += 1
    return n / len(q)


def lines_of(text):
    keep = [l for l in text.split('\n') if l.strip() and td.TIB.search(l) and not re.fullmatch(r'<[\w-]+[^>]*/>', l.strip())
            and not re.fullmatch(r'<([\w-]+)[^>]*>.*</\1>', l.strip())]
    return [td.syllables(l) for l in keep]


def main():
    p1, out = arg('--p1'), arg('--out')
    J = lambda f: json.load(open(os.path.join(out, f)))
    cs = J('sample.json')['cells']['tib-kangyur']
    texts = {i['id']: i['text'] for i in J('packet.json')['items']}
    key = [k for k in J('key.json') if k['kind'] == 'item' and k['cell'] == 'tib-kangyur']
    rows = []
    for sp in cs['pages']:
        win = td.window(p1, sp['derge_vol'], sp['derge_imgnum'])
        for k in key:
            if k['page_id'] != sp['page_id'] or k['judged_as'] not in texts: continue
            t = texts[k['judged_as']]
            read = td.manuscript_syllables(t)
            ident = td.identity(read, win)
            inv = n = 0
            for ls in lines_of(t):
                if len(ls) < 6: continue
                n += 1
                if fit_d(ls, win) / len(ls) >= 0.5 and bag_share(ls, win) < 0.5: inv += 1
            route = {'yigdzin>opus-correct': 'yigdzin>opus'}.get(k['route'], k['route'])
            rows.append(dict(page_id=sp['page_id'], book_id=sp['book_id'], cell='derge|manuscript', route=k['route'], router_route=route,
                             cer_fold=None if ident is None else round(1 - ident, 4), invented_lines=inv, lines=n, syllables=len(read),
                             derge_vol=sp['derge_vol'], derge_imgnum=sp['derge_imgnum'], unchanged=bool(k.get('unchanged'))))
        print(sp['page_id'], [(r['route'], r['cer_fold'], r['invented_lines']) for r in rows if r['page_id'] == sp['page_id']], flush=True)
    json.dump(rows, open(os.path.join(out, 'scores-tib.json'), 'w'), ensure_ascii=False)
    by = {}
    for r in rows: by.setdefault(r['route'], []).append(r)
    for rt, rs in by.items():
        c = sorted(r['cer_fold'] for r in rs if r['cer_fold'] is not None)
        print(f"{rt}: n {len(rs)} median {c[len(c) // 2]} mean {sum(c) / len(c):.4f} invented {sum(r['invented_lines'] for r in rs)} on {sum(1 for r in rs if r['invented_lines'])} folios")


if __name__ == '__main__':
    main()
