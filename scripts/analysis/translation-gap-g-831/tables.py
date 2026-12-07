"""#831: the result tables (markdown) for the experiment note and the issue, read from the output files only.

PRIOR ART: none for the tables themselves — the numbers come from tiers_and_frames.py (parts 2, 3), cr_fit.py of
scripts/analysis/catalogue-instrument-785 (part 1) and offline-probe.mjs (part 4); this only lays them out.

Usage: python3 -I tables.py --tiers tiers.json --cr-orig cr-N.json --cr-fix1 cr-N.json --cr-fix2 cr-N.json
         --works works.jsonl --sample sample-785.jsonl --probe <probe dir> --control <control probe dir> > tables.md
"""
import json, sys, math
from collections import Counter

A = sys.argv
arg = lambda k: A[A.index('--' + k) + 1]
import os
readj = lambda p: [json.loads(l) for l in open(p) if l.strip()] if os.path.exists(p) else []
pct = lambda x: f'{100 * x:.2f}%'
ci = lambda t: f'{pct(t[0])} [{100 * t[1]:.2f}–{100 * t[2]:.2f}]'
num = lambda x: f'{x:,.0f}'


def wilson(k, n, z=1.96):
    p = k / n; d = 1 + z * z / n; c = (p + z * z / (2 * n)) / d; h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return p, max(0.0, c - h), min(1.0, c + h)


T = json.load(open(arg('tiers')))
out = []
P = out.append

# ---- part 1
P('### 1. Latin origin (N = composed in Latin in the Renaissance/early modern period, English made from it), pool-weighted\n')
P('| run | observed | Chapman A×B | 3-source |\n|---|---|---|---|')
for name, f in (('#785 as merged', 'cr-orig'), ('fix: catalogue additions take Opus V/E', 'cr-fix1'), ('fix + web positives take Opus V/E', 'cr-fix2')):
    c = json.load(open(arg(f)))['per_language']['latin']['combined']
    row = [c['share_observed'], c['share_chapman_AB'], c['share_3source']]
    hi_s = lambda h: 'inf' if h == float('inf') else f'{100 * h:.2f}'
    P(f'| {name} | ' + ' | '.join(f"{pct(x['p'])} [{100 * x['lo']:.2f}–{hi_s(x['hi'])}]" for x in row) + ' |')
lat = T['latin']
P(f"\nOpus origin on the Latin web positives (n read {sum(lat['opus_origin_on_web_positives'].values())}): {lat['opus_origin_on_web_positives']}; verdicts {lat['opus_verdict_on_web_positives']}.\n")

# ---- part 2
P('### 2. Three numerator tiers (capture-adjusted share, 95% interval; vernaculars on the #783 issue frame)\n')
for cls, label in (('N', 'N (composed in the language)'), ('all', 'all origins')):
    P(f'**{label}**\n\n| language | frame | any English | complete | modern complete (1900+) |\n|---|---|---|---|---|')
    for L, v in T['vernacular'].items():
        P(f"| {L} | {num(v['pool'])} | " + ' | '.join(ci(v['cells'][f'{t}/{cls}']['issue']['adj']) for t in ('any', 'complete', 'modern')) + ' |')
    z = T['chinese']
    if cls == 'N':
        P(f"| chinese (Zongmu; raw Wilson × capture) | {num(z['frame'])} | " + ' | '.join(
            ci([x * z['cells'][t]['capture_scale'] for x in (z['cells'][t]['raw']['p'], z['cells'][t]['raw']['lo'], z['cells'][t]['raw']['hi'])])
            for t in ('any', 'complete', 'modern')) + ' |')
    lc = 'N' if cls == 'N' else 'all'
    P(f"| latin (pool-weighted, bootstrap; Chapman in brackets) | {num(sum(lat['pools'].values()))} | " + ' | '.join(
        f"{ci(lat['cells'][f'{t}/{lc}']['share'])} ({pct(lat['cells'][f'{t}/{lc}']['chapman_share'])})" for t in ('any', 'complete', 'modern')) + ' |')
    P('')
P('Latin rows with the web positives the Opus reread could not confirm removed (`any_opus`): ' + '; '.join(
    f"{c}: {ci(lat['cells'][f'any_opus/{c}']['share'])}" for c in ('N', 'NA', 'all')) + '.\n')
P(f"Chinese partial-or-more (any English text incl. partial): {ci((T['chinese']['cells']['partial_or_more']['raw']['p'], T['chinese']['cells']['partial_or_more']['raw']['lo'], T['chinese']['cells']['partial_or_more']['raw']['hi']))}.\n")

# ---- part 3
P('### 3. Periodical policy (any English; adjusted translated works, share of frame)\n')
P('| language | class | issue frame | (a) one work per title | (b) periodicals excluded |\n|---|---|---|---|---|')
tot = {p: [0, 0] for p in ('issue', 'title', 'excluded')}
for L, v in T['vernacular'].items():
    for cls in ('N', 'all'):
        c = v['cells'][f'any/{cls}']
        fr = {'issue': v['pool'], 'title': c['title']['frame'], 'excluded': c['excluded']['frame']}
        cells = []
        for p in ('issue', 'title', 'excluded'):
            w = c[p]['adj_works'][0]; cells.append(f"{num(w)} / {num(fr[p])} = {pct(w / fr[p])}")
            if cls == 'all': tot[p][0] += w; tot[p][1] += fr[p]
        P(f'| {L} | {cls} | ' + ' | '.join(cells) + ' |')
P('| **all five** | all | ' + ' | '.join(f"{num(tot[p][0])} / {num(tot[p][1])}; untranslated stock {num(tot[p][1] - tot[p][0])}" for p in ('issue', 'title', 'excluded')) + ' |\n')
P('Periodical titles (title key, 4 words / 3 words): ' + '; '.join(f"{L} {num(v['titles_k4'])} / {num(v['titles_k3'])} from {num(v['issues'])} issues" for L, v in T['vernacular'].items() if v['issues'] > 100) + '.\n')

# ---- part 4
W = {r['key']: r for r in readj(arg('works'))}
S = {r['key']: r for r in readj(arg('sample'))}


def probe(d):
    sm = readj(d + '/sample.jsonl'); V = {}
    for r in readj(d + '/verify.jsonl'):
        if r.get('verdict') and r['verdict'] != 'FAIL': V[r['key']] = r
    sc = {}
    for r in readj(d + '/screen.jsonl'):
        if not r.get('fail'): sc[r['key']] = r
    return sm, V, sc


sm, V, sc = probe(arg('probe'))
cs, cV, csc = probe(arg('control'))
P('### 4. The shared blind spot: English translations not visible to any instrument\n')
P('Probe: works every instrument called untranslated; OpenAlex autocomplete and Crossref by name/title variants; a Sonnet screen; Opus opens every screened record.\n')
P('| language | probed | screened candidates | confirmed hidden | unresolved (paywalled) | hidden rate, 95% Wilson | eligible E | found K (same sample) | blind spot / found, upper bound |\n|---|---|---|---|---|---|---|---|---|')
langs = list(dict.fromkeys(w['lang'] for w in sm))
tk = tu = tn = 0; rows4 = {}
for L in langs:
    ws = [w for w in sm if w['lang'] == L]; n = len(ws); E = ws[0]['pool']
    k = sum(V.get(w['key'], {}).get('verdict') == 'translated' for w in ws)
    u = sum(V.get(w['key'], {}).get('verdict') == 'uncertain' for w in ws)
    nh = sum(bool(sc.get(w['key'], {}).get('hits')) for w in ws)
    K = sum(1 for r in W.values() if r['lang'] == L and r['final'] == 'translated' and not S[r['key']].get('periodical_issue') and (L != 'latin' or r.get('stratum') == 'gap'))
    p, lo, hi = wilson(k, n)
    rows4[L] = (n, E, K)
    tk += k; tu += u; tn += n
    P(f'| {L}{" (gap stratum)" if L == "latin" else ""} | {n} | {nh} | {k} | {u} | {pct(p)} [{100 * lo:.1f}–{100 * hi:.1f}] | {E} | {K} | {pct(hi * E / K)} |')
p, lo, hi = wilson(tk, tn); pu, _, hu = wilson(tk + tu, tn)
P(f'| **all** | {tn} | | {tk} | {tu} | {pct(p)} [{100 * lo:.1f}–{100 * hi:.1f}] | | | |\n')
P(f'Pooled rate if the {tu} unresolved were all translations: {pct(pu)} (Wilson upper {100 * hu:.1f}%).\n')
P('Blind spot / found with the pooled rate applied to every language (confirmed upper bound; unresolved-as-hidden point):\n')
P('| language | E/K | pooled upper × E/K | unresolved-as-hidden × E/K |\n|---|---|---|---|')
for L, (n, E, K) in rows4.items():
    P(f'| {L} | {E / K:.1f} | {pct(hi * E / K)} | {pct(pu * E / K)} |')
# control: recall of the probe on known translations
P('\n**Positive control** (works the panel confirmed translated, origin N, same strata; same stages):\n')
P('| language | n | screen kept a candidate | Opus confirmed a translation among them | hidden-form (thesis/article/appendix) |\n|---|---|---|---|---|')
ck = cn = 0
for L in dict.fromkeys(w['lang'] for w in cs):
    ws = [w for w in cs if w['lang'] == L]
    nh = sum(bool(csc.get(w['key'], {}).get('hits')) for w in ws)
    k = sum(cV.get(w['key'], {}).get('verdict') == 'translated' for w in ws)
    hf = sum(cV.get(w['key'], {}).get('verdict') == 'translated' and cV[w['key']].get('form') in ('thesis', 'article', 'appendix') for w in ws)
    ck += k; cn += len(ws)
    P(f'| {L} | {len(ws)} | {nh} | {k} | {hf} |')
r, rlo, rhi = wilson(ck, cn)
P(f'| **all** | {cn} | | {ck} | |\n')
P(f'Probe recall on known translations: {pct(r)} [{100 * rlo:.1f}–{100 * rhi:.1f}].')
if ck:
    P(f' Hidden rate corrected for recall (confirmed upper bound / recall lower bound): {pct(min(1, hi / rlo)) if rlo else "unbounded"}.')
print('\n'.join(out))
if ck:
    print('\nBlind spot / found, corrected for the probe\'s recall (rate ÷ recall; confirmed: pooled Wilson upper ÷ recall lower; '
          'unresolved-as-hidden: point ÷ point):\n')
    print('| language | E/K | confirmed, 95% bound | unresolved-as-hidden, point |\n|---|---|---|---|')
    for L, (n, E, K) in rows4.items():
        print(f'| {L} | {E / K:.1f} | {pct(min(1, hi / rlo) * E / K)} | {pct(pu / r * E / K)} |')
