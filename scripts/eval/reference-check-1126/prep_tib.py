#!/usr/bin/env python3
# PRIOR ART: scripts/eval/typed-edition-1028/score_tib.py — the derge-1028 window (tib-derge.py window, vol, imgnum +- 2)
# and the read's syllables (tib-derge.py manuscript_syllables) are built exactly as it builds them, imported unchanged;
# this writes them as token lists for the #1126 check instead of scoring them.
"""python3 scripts/eval/reference-check-1126/prep_tib.py --p1 P1 --dir DIR --out FILE

DIR holds the #1028 Tibetan run's sample.json, packet.json, key.json, scores-tib.json
(main:/mnt/HC_Volume_105839809/jobs/kanripo-1028/tib). P1: a sparse checkout of OpenPecha-Data/P000001."""
import importlib.util, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('tib_derge', os.path.join(HERE, '..', 'route-judge-6740', 'tib-derge.py'))
td = importlib.util.module_from_spec(spec); spec.loader.exec_module(td)


def arg(n):
    return sys.argv[sys.argv.index(n) + 1]


def main():
    p1, d, out = arg('--p1'), arg('--dir'), arg('--out')
    J = lambda f: json.load(open(os.path.join(d, f)))
    cs = J('sample.json')['cells']['tib-kangyur']
    items = {i['id']: i for i in J('packet.json')['items']}
    key = [k for k in J('key.json') if k['kind'] == 'item' and k['cell'] == 'tib-kangyur']
    scores = {(r['page_id'], r['route']): r for r in J('scores-tib.json')}
    pages = []
    for sp in cs['pages']:
        win = td.window(p1, sp['derge_vol'], sp['derge_imgnum'])
        arms, url, drift = {}, None, []
        for k in key:
            if k['page_id'] != sp['page_id'] or k['judged_as'] not in items: continue
            it = items[k['judged_as']]; url = url or it.get('image_url')
            read = td.manuscript_syllables(it['text'])
            arms[k['route']] = [[x, x] for x in read]
            sc = scores.get((sp['page_id'], k['route']))
            ident = td.identity(read, win)
            if sc and ident is not None and abs(sc['cer_fold'] - (1 - ident)) > 0.0005: drift.append(f"{k['route']} {sc['cer_fold']}->{1 - ident:.4f}")
        if drift: print(sp['page_id'], 'drift', drift)
        pages.append(dict(source='derge-1028', page_id=sp['page_id'], book_id=sp['book_id'], score_cell='derge|manuscript', image_url=url, leaf=None,
                          script='tib', lang='Tibetan', ref=[[x, x] for x in win], ref_id=f"P000001 {sp['derge_vol']} imgnum {sp['derge_imgnum']} +-2", arms=arms))
    json.dump(pages, open(out, 'w'), ensure_ascii=False)
    print(len(pages), 'pages ->', out)


if __name__ == '__main__':
    main()
