#!/usr/bin/env python3
# PRIOR ART: scripts/eval/estimator/router-table/build.py cer_rows / cer_pass (#1015): the edition floor, the excess and
# its book bootstrap are restated here line for line (same seed string, draws, p) so the gate can be read on the corrected
# CER too, which build.py has no field for; build.py stays the decider once the rows are written.
"""gate.py: the #1015 CER gate per score cell x route, on raw and on corrected CER (#1026).

  python3 gate.py --scores=scores.json [--corrected=span-score.json] [--out=gate.json]

Raw: build.py's rule on cer_fold. Corrected: the same rule on cer_corrected from span-judge.mjs score (the edition's own
departures from the print, as the image judge classed them, are not charged to the route). Pass: >= 10 floored pages from
>= 10 books, excess_up <= 0.02, no invented line."""
import json, random, sys

args = dict(a[2:].split('=', 1) for a in sys.argv[1:] if a.startswith('--') and '=' in a)
R = json.load(open('scripts/eval/estimator/router-table/rules.json'))
TE, SEED = R['typed_edition'], R['seed']
rows = json.load(open(args['scores']))
corr = {}
# --eye=FILE: invented lines read by eye against the image ({page_id, route, verdict}); a line the eye found printed (a
# margin note, a gloss, an entry the edition window lacks) or cut by the filter is not invented.
eye = {(e['page_id'], e['route']) for e in json.load(open(args['eye'])) if e['verdict'] in ('printed', 'cut')} if args.get('eye') else set()
if args.get('corrected'):
    for r in json.load(open(args['corrected']))['routes']: corr[(r['page_id'], r['route'])] = r['cer_corrected']


def q(xs, p):
    s = sorted(xs); return s[int(p * (len(s) - 1))]


def gate(field):
    pages = {}
    for s in rows:
        v = dict(s)
        if (s['page_id'], s['route']) in eye: v['invented_lines'] = 0
        if field == 'cer_corrected':
            if (s['page_id'], s['route']) not in corr: continue
            v['cer_fold'] = corr[(s['page_id'], s['route'])]
        pages.setdefault((s['cell'], s['page_id']), {})[s['route']] = v
    out = {}
    for cell in sorted({c for c, _ in pages}):
        for route in sorted({rt for (c, _), a in pages.items() if c == cell for rt in a}):
            cer, ex, books, inv = [], {}, set(), 0
            for (sc, pid), arms in sorted(pages.items()):
                if sc != cell or route not in arms: continue
                v = arms[route]; b = v.get('book_id') or pid
                cer.append(v['cer_fold']); books.add(b); inv += v.get('invented_lines') or 0
                if len(arms) >= 2:
                    fl = min(a['cer_fold'] for a in arms.values()); ex.setdefault(b, []).append(v['cer_fold'] - fl)
            st = dict(n=len(cer), books=len(books), floor_pages=sum(len(v) for v in ex.values()), floor_books=len(ex), median=round(q(cer, .5), 4),
                      mean=round(sum(cer) / len(cer), 4), invented_lines=inv, mean_excess=None, excess_up=None)
            if ex:
                bl = sorted(ex.values()); flat = [e for v in bl for e in v]
                rng = random.Random(f"{SEED}:{cell}:{route}:cer")
                def draw():
                    xs = [e for _ in bl for e in rng.choice(bl)]
                    return sum(xs) / len(xs)
                bs = sorted(draw() for _ in range(TE['draws']))
                st.update(mean_excess=round(sum(flat) / len(flat), 4), excess_up=round(bs[int(TE['p'] * (len(bs) - 1))], 4))
            st['decides'] = st['floor_pages'] >= TE['min_pages'] and st['floor_books'] >= TE['min_books']
            st['pass'] = st['decides'] and st['excess_up'] is not None and st['excess_up'] <= TE['margin'] and inv == 0
            out[f'{cell}|{route}'] = st
    return out


res = {'raw': gate('cer_fold')}
if corr: res['corrected'] = gate('cer_corrected')
for k, G in res.items():
    print(f'== {k}')
    for key, st in G.items():
        print(f"{key:52s} n {st['n']:3d} floored {st['floor_pages']:3d}/{st['floor_books']:3d}b median {st['median']:.4f} mean {st['mean']:.4f} "
              f"excess {st['mean_excess']} up {st['excess_up']} inv {st['invented_lines']} {'PASS' if st['pass'] else ('fail' if st['decides'] else 'n/a')}")
if args.get('out'): json.dump(res, open(args['out'], 'w'), indent=1)
