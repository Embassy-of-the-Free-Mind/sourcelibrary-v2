#!/usr/bin/env python3
"""
PRIOR ART: none — the one-line glue between segment.py's per-page JSON and train_reader.py's row list (looked in
scripts/eval/mongol-*-5664, which build their eval lists inside build_train.py).

  python3 -I make_rows.py --seg <segment.py out dir> --out <rows.jsonl> [--lang fas]
Writes one {id: <page_id>_<n>, image: <abs crop>, lang, page_id, n} row per kraken line, pages sorted, lines in
kraken's reading order.
"""
import argparse, glob, json, os

ap = argparse.ArgumentParser()
ap.add_argument('--seg', required=True)
ap.add_argument('--out', required=True)
ap.add_argument('--lang', default='fas')
a = ap.parse_args()
n = 0
with open(a.out, 'w', encoding='utf8') as fo:
    for f in sorted(glob.glob(os.path.join(a.seg, '*.json'))):
        p = json.load(open(f))
        for l in p['lines']:
            fo.write(json.dumps({'id': f"{p['page_id']}_{l['n']:03d}", 'image': os.path.abspath(os.path.join(a.seg, l['crop'])),
                                 'lang': a.lang, 'page_id': p['page_id'], 'n': l['n']}) + '\n')
            n += 1
print(n)
