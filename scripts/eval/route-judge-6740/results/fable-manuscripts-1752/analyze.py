#!/usr/bin/env python3
# PRIOR ART: scripts/eval/route-judge-6740/paired-arm.mjs score — per judge and cell: accept k/n, controls, noise floor,
# each arm against ONE recipe.baseline. It does not fit three needs of #1752: the baseline differs by cell (3flash, lite),
# the question is arm against arm (Fable correction vs the Opus correction the row names), and the report is by HAND
# (sample.json `hand`, labelled by eye) across cells. This reads the same key.json / verdicts-<judge>.jsonl and adds those.
"""python3 analyze.py --dir <run dir> [--json analysis.json]"""
import argparse, collections, json, math, os, random, statistics

ap = argparse.ArgumentParser(); ap.add_argument('--dir', required=True); ap.add_argument('--json')
a = ap.parse_args()
key = json.load(open(os.path.join(a.dir, 'key.json')))
sample = json.load(open(os.path.join(a.dir, 'sample.json')))['cells']
HAND = {p['page_id']: p.get('hand') for c in sample.values() for p in c['pages']}
random.seed(1752)


def verdicts(j):
    f = os.path.join(a.dir, f'verdicts-{j}.jsonl'); v = {}
    if os.path.exists(f):
        for l in open(f):
            r = json.loads(l)
            if r.get('verdict'):
                v[r['id']] = r['verdict']
    return v


def wrong(v):
    return any(d.get('severity') == 'wrong_text' for d in v.get('defects') or [])


def wilson(k, n):
    if not n:
        return None
    z = 1.96; p = k / n; d = 1 + z * z / n; c = p + z * z / (2 * n); h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return [round((c - h) / d, 3), round((c + h) / d, 3)]


def boot(x, n=4000):
    if len(x) < 2:
        return None
    bs = sorted(statistics.mean(random.choices(x, k=len(x))) for _ in range(n))
    return [round(statistics.mean(x), 3), round(bs[int(.025 * n)], 3), round(bs[int(.975 * n)], 3)]


def sign_p(g, l):
    n = g + l
    if not n:
        return None
    k = min(g, l)
    return round(min(1.0, 2 * sum(math.comb(n, i) for i in range(k + 1)) / 2 ** n), 4)


def arm_kind(route):
    return 'stored' if '>' not in route and route != 'fable-read' else 'opus-correct' if 'opus' in route else 'fable-correct' if 'fable-correct' in route else 'fable-read'


def summarise(rows, v):
    """rows: key rows of kind item for one arm"""
    got = [(k, v[k['judged_as']]) for k in rows if k['judged_as'] in v]
    n = len(got)
    if not n:
        return {'n': 0}
    acc = sum(x['accept'] for _, x in got); wt = sum(wrong(x) for _, x in got)
    clean = sum(x['accept'] and not wrong(x) for _, x in got)
    return {'n': n, 'accept': acc, 'accept_ci': wilson(acc, n), 'wrong_text': wt, 'accept_no_wrong_text': clean, 'clean_ci': wilson(clean, n),
            'fidelity': round(statistics.mean(x['fidelity'] for _, x in got), 2)}


def paired(rows_a, rows_b, v):
    """a against b on shared pages: accept gained/lost by a, fidelity difference a - b"""
    A = {k['page_id']: v[k['judged_as']] for k in rows_a if k['judged_as'] in v}
    B = {k['page_id']: v[k['judged_as']] for k in rows_b if k['judged_as'] in v}
    pp = [p for p in A if p in B]
    if not pp:
        return {'n': 0}
    g = sum(A[p]['accept'] and not B[p]['accept'] for p in pp); l = sum(B[p]['accept'] and not A[p]['accept'] for p in pp)
    d = [A[p]['fidelity'] - B[p]['fidelity'] for p in pp]
    return {'n': len(pp), 'accept_gained': g, 'accept_lost': l, 'sign_p': sign_p(g, l), 'fidelity_diff': boot(d),
            'better': sum(x > 0 for x in d), 'worse': sum(x < 0 for x in d)}


PAIRS = [('opus-correct', 'stored'), ('fable-correct', 'stored'), ('fable-read', 'stored'), ('fable-correct', 'opus-correct'),
         ('fable-read', 'opus-correct'), ('fable-read', 'fable-correct')]
rep = {'judges': {}}
items = [k for k in key if k['kind'] == 'item']
cells = sorted({k['cell'] for k in key})
for j in ('opus', 'fable'):
    v = verdicts(j)
    if not v:
        continue
    J = rep['judges'][j] = {'verdicts': len(v), 'cells': {}, 'hands': {}, 'all': {}}
    def block(rows):
        by = collections.defaultdict(list)
        for k in rows:
            by[arm_kind(k['route'])].append(k)
        return {'arms': {m: summarise(r, v) for m, r in by.items()}, 'pairs': {f'{x} vs {y}': paired(by[x], by[y], v) for x, y in PAIRS}}
    for c in cells:
        C = J['cells'][c] = block([k for k in items if k['cell'] == c])
        wp = [k for k in key if k['cell'] == c and k['kind'] == 'wrong_page' and k['judged_as'] in v]
        C['wrong_page_controls'] = {'n': len(wp), 'rejected': sum(not v[k['judged_as']]['accept'] for k in wp),
                                    'fidelity_le_2': sum(v[k['judged_as']]['fidelity'] <= 2 for k in wp)}
        rp = [k for k in key if k['cell'] == c and k['kind'] == 'repeat' and k['judged_as'] in v]
        first = {(k['page_id'], k['route']): k for k in items if k['cell'] == c}
        prs = [(v[k['judged_as']], v[first[(k['page_id'], k['route'])]['judged_as']]) for k in rp if first[(k['page_id'], k['route'])]['judged_as'] in v]
        C['repeats'] = {'n': len(prs), 'accept_flips': sum(x['accept'] != y['accept'] for x, y in prs),
                        'mean_abs_fidelity_change': round(statistics.mean(abs(x['fidelity'] - y['fidelity']) for x, y in prs), 2) if prs else None}
    for h in sorted({HAND.get(k['page_id']) or '?' for k in items}):
        J['hands'][h] = block([k for k in items if (HAND.get(k['page_id']) or '?') == h])
    J['all'] = block(items)
    rp = [k for k in key if k['kind'] == 'repeat' and k['judged_as'] in v]
    first = {(k['page_id'], k['route']): k for k in items}
    prs = [(v[k['judged_as']], v[first[(k['page_id'], k['route'])]['judged_as']]) for k in rp if first[(k['page_id'], k['route'])]['judged_as'] in v]
    J['noise_floor'] = {'n': len(prs), 'accept_flips': sum(x['accept'] != y['accept'] for x, y in prs),
                        'mean_abs_fidelity_change': round(statistics.mean(abs(x['fidelity'] - y['fidelity']) for x, y in prs), 2) if prs else None}
# the two judges on the same items: agreement, and the own-model term (Fable judge - Opus judge, Fable arms minus the Opus arm)
vo, vf = verdicts('opus'), verdicts('fable')
both = [k for k in items if k['judged_as'] in vo and k['judged_as'] in vf]
if both:
    d = collections.defaultdict(list)
    for k in both:
        d[arm_kind(k['route'])].append(vf[k['judged_as']]['fidelity'] - vo[k['judged_as']]['fidelity'])
    rep['judge_pair'] = {'items': len(both), 'accept_agree': sum(vf[k['judged_as']]['accept'] == vo[k['judged_as']]['accept'] for k in both),
                         'fable_judge_minus_opus_judge_fidelity': {m: boot(x) for m, x in d.items()}}


def line(m, s):
    return f"    {m:14s} n={s['n']:3d} accept {s.get('accept')}/{s['n']} {s.get('accept_ci')} wrong-text {s.get('wrong_text')} clean {s.get('accept_no_wrong_text')} fid {s.get('fidelity')}" if s['n'] else f'    {m:14s} n=0'


for j, J in rep['judges'].items():
    print(f"== judge {j} ({J['verdicts']} verdicts) noise floor {J['noise_floor']}")
    for name, grp in (('cells', J['cells']), ('hands', J['hands']), ('all', {'all': J['all']})):
        for c, C in grp.items():
            print(f"  {c}" + (f"  controls {C['wrong_page_controls']} repeats {C['repeats']}" if 'repeats' in C else ''))
            for m in ('stored', 'opus-correct', 'fable-correct', 'fable-read'):
                if m in C['arms']:
                    print(line(m, C['arms'][m]))
            for p, s in C['pairs'].items():
                if s['n']:
                    print(f"      {p:30s} n={s['n']:3d} accept +{s['accept_gained']} -{s['accept_lost']} p={s['sign_p']} fid {s['fidelity_diff']} better {s['better']} worse {s['worse']}")
print(json.dumps(rep.get('judge_pair')))
if a.json:
    json.dump(rep, open(a.json, 'w'), indent=1)
