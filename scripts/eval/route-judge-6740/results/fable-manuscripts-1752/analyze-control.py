#!/usr/bin/env python3
# PRIOR ART: scripts/eval/route-judge-6740/paired-arm.mjs score — scores arms per judge against a baseline; it has no
# reference column. This reads the Set A control (build-control.py: key.json rows carry each output's CER against the
# expert transcription) and asks of each judge: does its Fable-vs-Opus preference follow the CER order, and does the
# judge of an arm's own model score that arm higher than the other judge does (the judge-family term)?
"""python3 analyze-control.py --dir <control dir> [--json out.json]"""
import argparse, collections, json, os, random, statistics

ap = argparse.ArgumentParser(); ap.add_argument('--dir', required=True); ap.add_argument('--json')
a = ap.parse_args()
key = json.load(open(os.path.join(a.dir, 'key.json')))
K = {k['id']: k for k in key}
V = {}
for j in ('fable', 'opus'):
    f = os.path.join(a.dir, f'verdicts-{j}.jsonl')
    V[j] = {}
    if os.path.exists(f):
        for l in open(f):
            r = json.loads(l)
            if r.get('verdict'):
                V[j][r['id']] = r['verdict']
random.seed(1752)


def boot(pairs, works, n=4000):
    """mean and 95% interval of per-page values, resampled by work"""
    if not pairs:
        return None
    by = collections.defaultdict(list)
    for v, w in zip(pairs, works):
        by[w].append(v)
    ws = list(by)
    m = statistics.mean(pairs)
    bs = []
    for _ in range(n):
        s = [x for w in random.choices(ws, k=len(ws)) for x in by[w]]
        bs.append(statistics.mean(s))
    bs.sort()
    return [round(m, 3), round(bs[int(.025 * n)], 3), round(bs[int(.975 * n)], 3), len(pairs)]


def spearman(x, y):
    def rank(v):
        o = sorted(range(len(v)), key=lambda i: v[i]); r = [0] * len(v); i = 0
        while i < len(o):
            j = i
            while j + 1 < len(o) and v[o[j + 1]] == v[o[i]]:
                j += 1
            for k in range(i, j + 1):
                r[o[k]] = (i + j) / 2
            i = j + 1
        return r
    rx, ry = rank(x), rank(y); mx, my = statistics.mean(rx), statistics.mean(ry)
    d = (sum((p - mx) ** 2 for p in rx) * sum((q - my) ** 2 for q in ry)) ** .5
    return round(sum((p - mx) * (q - my) for p, q in zip(rx, ry)) / d, 3) if d else None


page = collections.defaultdict(dict)
for k in key:
    page[k['page_id']][k['route']] = k
rep = {'judges': {}}
for j, v in V.items():
    J = rep['judges'][j] = {'n': len(v), 'arms': {}, 'pairs': {}}
    for arm in sorted({k['route'] for k in key}):
        ids = [k['id'] for k in key if k['route'] == arm and k['id'] in v]
        if ids:
            J['arms'][arm] = {'n': len(ids), 'accept': sum(v[i]['accept'] for i in ids), 'fidelity': round(statistics.mean(v[i]['fidelity'] for i in ids), 2),
                              'cer': round(statistics.mean(K[i]['cer'] for i in ids), 4)}
    ids = [i for i in v if K[i]['cer'] is not None]
    J['spearman_fidelity_vs_cer'] = spearman([v[i]['fidelity'] for i in ids], [-K[i]['cer'] for i in ids])
    for seat in ('CORR', 'READ'):
        fd, cd, ws, agree, tot = [], [], [], 0, 0
        for u, p in page.items():
            f, o = p.get(f'FABLE{seat}-d1'), p.get(f'OPUS{seat}-d1')
            if f and o and f['id'] in v and o['id'] in v:
                dfid = v[f['id']]['fidelity'] - v[o['id']]['fidelity']; dcer = f['cer'] - o['cer']
                fd.append(dfid); cd.append(dcer); ws.append(f['book_id'])
                if abs(dcer) >= 0.02 and dfid != 0:   # pages where the reference separates the two and the judge picks a side
                    tot += 1; agree += (dfid > 0) == (dcer < 0)
        J['pairs'][seat] = {'fidelity_fable_minus_opus': boot(fd, ws), 'cer_fable_minus_opus': boot(cd, ws),
                            'side_agrees_with_cer': [agree, tot], 'spearman_dfid_vs_dcer': spearman(fd, [-c for c in cd]) if len(fd) > 2 else None}
# judge-family term: (Fable judge - Opus judge) fidelity on Fable arms, minus the same on Opus arms
both = [i for i in V['fable'] if i in V['opus']]
d = {m: [(V['fable'][i]['fidelity'] - V['opus'][i]['fidelity'], K[i]['book_id'], K[i]['page_id']) for i in both if K[i]['route'].startswith(m)] for m in ('FABLE', 'OPUS')}
rep['family'] = {m: boot([x[0] for x in d[m]], [x[1] for x in d[m]]) for m in d}
pp = collections.defaultdict(lambda: collections.defaultdict(list))
for m in d:
    for x, w, u in d[m]:
        pp[u][m].append(x)
inter = [(statistics.mean(q['FABLE']) - statistics.mean(q['OPUS']), page[u]['FABLECORR-d1']['book_id']) for u, q in pp.items() if q['FABLE'] and q['OPUS']]
rep['family']['interaction_own_model_bonus'] = boot([x[0] for x in inter], [x[1] for x in inter])
rep['family']['accept_agree'] = [sum(V['fable'][i]['accept'] == V['opus'][i]['accept'] for i in both), len(both)]
print(json.dumps(rep, indent=1))
if a.json:
    json.dump(rep, open(a.json, 'w'), indent=1)
