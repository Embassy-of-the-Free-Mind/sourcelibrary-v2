#!/usr/bin/env python3
"""Six-language count of works composed in the language and published in English (origin N),
in one unit: split-corrected works, periodical issues out of the frames.

PRIOR ART: the combined table of scripts/eval/experiments/2026-11-23-vernacular-translation-share-n1000-783.md
(sums capture-adjusted vernacular counts that are NOT split-corrected with a Latin count that IS, and
Latin from §5 before the Opus chain). This restates it with: vernacular N capture-adjusted (#783) x the
split factor measured on #783's own positives (split-factor-783.json); frames with periodical issues
excluded (#831 policy (b)) x the works factor m/k; Latin N from the #832 Opus-checked sample
(latin-share-reconcile.json, extrapolated to 1400-1700 as §5.7 does). Intervals: vernacular endpoints are the
#783 adjusted interval x the factor point, summed in quadrature as #783 did ('interval_point_factor').
The reported interval ('interval') also propagates the split factor: 20,000 Monte Carlo draws, each taking
a vernacular capture-adjusted count from a split normal fitted to #783's interval, times a draw from the
factor's bootstrap (split-factor-783.json), plus a draw from the Latin works bootstrap
(latin-share-reconcile.json). Count and factor are drawn independently, which slightly widens it.
Frames use the works factor over the non-issue sampled works, since issues are out of the frames.
"""
import json, os, math, random
EV = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'eval-data')
SF = json.load(open(os.path.join(EV, 'translation-gap-paper-954', 'split-factor-783.json')))['langs']
LRF = json.load(open(os.path.join(EV, 'translation-gap-paper-954', 'latin-share-reconcile.json')))
LR = LRF['new_sample_832_all_clusters_denominator']
LDRAWS = LRF['new_sample_832_latin_works_bootstrap_draws']
# #783 capture-adjusted N [interval] (2026-11-23-vernacular-translation-share-n1000-783.md, combined table)
ADJ = {'german': (2115, 668, 4453), 'french': (3548, 2281, 4815), 'italian': (1195, 633, 1757),
       'spanish': (929, 479, 1444), 'dutch': (820, 373, 1458)}
# #831 tables.md §3, (b) periodicals excluded
FRAME_B = {'german': 152285, 'french': 106569, 'italian': 68818, 'spanish': 59577, 'dutch': 53420}
out = {'generated': '2026-11-25', 'issue': 954, 'langs': {}}
pt = lo2 = hi2 = fr = 0.0
for l, (a, lo, hi) in ADJ.items():
    f = SF[l]['N']['translated_factor']; wf = SF[l]['works_factor_m_over_k_nonissue']
    c, clo, chi = a * f, lo * f, hi * f
    den = FRAME_B[l] * wf
    out['langs'][l] = {'N_adjusted': a, 'split_factor': f, 'split_factor_ci': SF[l]['N']['translated_factor_ci'],
                       'N_works': round(c), 'N_works_interval': [round(clo), round(chi)],
                       'frame_works': round(den), 'share': round(c / den, 4)}
    pt += c; lo2 += (c - clo) ** 2; hi2 += (chi - c) ** 2; fr += den
v = {'N_works': round(pt), 'interval': [round(pt - math.sqrt(lo2)), round(pt + math.sqrt(hi2))], 'frame_works': round(fr), 'share': round(pt / fr, 4)}
out['five_vernaculars'] = v
lat = LR['N_works_1400_1700_extrapolated']; llo, lhi = LR['N_works_1400_1700_extrapolated_ci']
out['latin'] = {'N_works': lat, 'interval': [llo, lhi], 'frame_works': 266593, 'share': round(lat / 266593, 4)}
t = pt + lat
out['six_languages'] = {'N_works': round(t), 'interval': [round(t - math.sqrt(lo2 + (lat - llo) ** 2)), round(t + math.sqrt(hi2 + (lhi - lat) ** 2))],
                        'frame_works': round(fr + 266593), 'share': round(t / (fr + 266593), 4)}
rng = random.Random(954)
def pct(xs, q):
    return xs[int(q * (len(xs) - 1))]
def draw_count(a, lo, hi):
    z = rng.gauss(0, 1)
    return max(0.0, a + z * ((hi - a) if z > 0 else (a - lo)) / 1.96)
five, six, per = [], [], {l: [] for l in ADJ}
for _ in range(20000):
    tot = 0.0
    for l, (a, lo, hi) in ADJ.items():
        x = draw_count(a, lo, hi) * rng.choice(SF[l]['N']['factor_bootstrap_draws'])
        per[l].append(x); tot += x
    five.append(tot); six.append(tot + rng.choice(LDRAWS))
for xs in [five, six] + list(per.values()):
    xs.sort()
for l in ADJ:
    out['langs'][l]['N_works_interval_point_factor'] = out['langs'][l]['N_works_interval']
    out['langs'][l]['N_works_interval'] = [round(pct(per[l], .025)), round(pct(per[l], .975))]
out['five_vernaculars']['interval_point_factor'] = out['five_vernaculars']['interval']
out['five_vernaculars']['interval'] = [round(pct(five, .025)), round(pct(five, .975))]
out['six_languages']['interval_point_factor'] = out['six_languages']['interval']
out['six_languages']['interval'] = [round(pct(six, .025)), round(pct(six, .975))]
def disp(n, iv):
    return f"{n:,} [{iv[0]:,}–{iv[1]:,}]"
for l in ADJ:
    L = out['langs'][l]; L['display'] = f"{disp(L['N_works'], L['N_works_interval'])} of {L['frame_works']:,} = {100 * L['share']:.2f}%"
for k in ('five_vernaculars', 'six_languages'):
    V = out[k]; V['display'] = f"{disp(V['N_works'], V['interval'])} of {V['frame_works']:,} = {100 * V['share']:.2f}%"
out['latin']['display'] = f"{disp(out['latin']['N_works'], out['latin']['interval'])} of 266,593 = {100 * out['latin']['share']:.2f}%"
out['interval_method'] = 'Monte Carlo 20,000: split-normal count x bootstrap factor (vernaculars) + bootstrap draw (Latin); seed 954'
json.dump(out, open(os.path.join(EV, 'translation-gap-paper-954', 'combined-n.json'), 'w'), indent=1, ensure_ascii=False)
print(json.dumps(out, indent=1))
