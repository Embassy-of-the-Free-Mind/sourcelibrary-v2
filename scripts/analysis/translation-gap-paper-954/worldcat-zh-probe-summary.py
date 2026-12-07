#!/usr/bin/env python3
"""The WorldCat probe of the Chinese (Siku Zongmu) frame, unblinded (#1304, step C).

300 works the Siku census called untranslated and 25 it found in English were searched in WorldCat (worldcat-api-zh/,
2,164 queries), every returned record was screened blind with its full catalogue entry (worldcat-screen-v2.mjs
--frame zh --engine claude: Sonnet), and Opus with web tools verified every work with a screened record. This file
reads the answer key and reports:
  1. WorldCat's recall on the 25 controls, overall and by form (S: a publication of its own; C: printed inside
     another work), with Jeffreys intervals.
  2. The hidden finds among the 300 negatives (origin N: written in Chinese), the raw rate with a Wilson interval.
  3. The rate corrected by control recall: each find divided by its form's recall; interval from a Monte Carlo over
     Jeffreys posteriors (seed 954), as worldcat-recall-by-form.py does for the six European languages.
  4. The census English share (27 of 995) adjusted by the corrected hidden rate.

PRIOR ART: scripts/analysis/translation-gap-paper-954/worldcat-recall-by-form.py — the counting rules (a find is an
Opus "translated" verdict on a negative, origin N; uncertain is not found) and the Monte Carlo are its; it is
hard-wired to the six languages' 1,310 works and their language weights, so this is a sibling. The 2-control C cell
of this probe cannot carry a recall, so the paper's correction pools the C cell with the waves' 31 C controls
(worldcat-recall-by-form-union/summary.json); the Chinese-only cells are reported beside it.

Inputs: worldcat-api-zh/{works,answer-key,controls}.json; worldcat-screen-zh/verify-v2.jsonl and adjudication.json
(the by-eye reading of every find, every uncertain verdict and every control miss against the full record).
Usage: python3 scripts/analysis/translation-gap-paper-954/worldcat-zh-probe-summary.py
Writes worldcat-screen-zh/summary.json and tables.md. Calls no model and no network.
"""
import json, math, os, random
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
EV = os.path.join(REPO, 'scripts', 'analysis', 'eval-data', 'translation-gap-paper-954')
ZH, OUT = os.path.join(EV, 'worldcat-api-zh'), os.path.join(EV, 'worldcat-screen-zh')
DRAWS, SEED = 200_000, 954
CENSUS_K, CENSUS_N = 27, 995           # paper §4.3: complete or substantial English, decidable works

def readj(p):
    return [json.loads(l) for l in open(p, encoding='utf-8') if l.strip()] if os.path.exists(p) else []

works = json.load(open(os.path.join(ZH, 'works.json')))
key = json.load(open(os.path.join(ZH, 'answer-key.json')))
controls_meta = {c['key']: c for c in json.load(open(os.path.join(ZH, 'controls.json')))}
adj = json.load(open(os.path.join(OUT, 'adjudication.json')))
ver = {}
for r in readj(os.path.join(OUT, 'verify-v2.jsonl')):
    if r.get('verdict') and r['verdict'] != 'FAIL':
        ver[r['key']] = r                # last good row wins
screen_rows = readj(os.path.join(OUT, 'screen-v2.jsonl'))
screened = {r['key'] for r in screen_rows if r.get('hits')}
screen_calls = {'ok': sum(1 for r in screen_rows if not r.get('fail')), 'failed_then_rerun': sum(1 for r in screen_rows if r.get('fail'))}

rows = []
for w in works:
    k = w['key']; v = ver.get(k, {}); a = adj['works'].get(k, {})
    verdict = a.get('verdict') or v.get('verdict', 'not_translated')
    rows.append({'key': k, 'title': w['title'], 'author': w['author'], 'role': key[k], 'screened': k in screened,
                 'opus': v.get('verdict'), 'verdict': verdict, 'extent': a.get('extent', v.get('extent')),
                 'form': a.get('form'), 'origin': a.get('origin'), 'citation': a.get('citation'), 'year': a.get('year'),
                 'note': a.get('note')})
controls = [r for r in rows if r['role'] == 'control']
negs = [r for r in rows if r['role'] == 'negative']
assert len(controls) == 25 and len(negs) == 300, (len(controls), len(negs))
cform = {k: v['form'] for k, v in adj['control_forms'].items()}
assert set(cform) == {r['key'] for r in controls}, 'every control needs a form'
found = lambda r: r['verdict'] == 'translated'
isN = lambda r: found(r) and r['origin'] == 'N'
isNsub = lambda r: isN(r) and r['extent'] in ('complete', 'substantial')

# --- exact beta quantiles (Jeffreys) and Wilson ---
def betacf(a, b, x):
    qab, qap, qam = a + b, a + 1, a - 1
    c, d = 1.0, 1 - qab * x / qap
    d = 1 / (d if abs(d) > 1e-300 else 1e-300); h = d
    for m in range(1, 300):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1 + aa * d; d = 1 / (d if abs(d) > 1e-300 else 1e-300); c = 1 + aa / c if abs(c) > 1e-300 else 1 + aa / 1e-300
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1 + aa * d; d = 1 / (d if abs(d) > 1e-300 else 1e-300); c = 1 + aa / c if abs(c) > 1e-300 else 1 + aa / 1e-300
        de = d * c; h *= de
        if abs(de - 1) < 1e-12: break
    return h
def ibeta(a, b, x):
    if x <= 0: return 0.0
    if x >= 1: return 1.0
    bt = math.exp(math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b) + a * math.log(x) + b * math.log(1 - x))
    return bt * betacf(a, b, x) / a if x < (a + 1) / (a + b + 2) else 1 - bt * betacf(b, a, 1 - x) / b
def betaq(p, a, b):
    lo, hi = 0.0, 1.0
    for _ in range(100):
        mid = (lo + hi) / 2
        if ibeta(a, b, mid) < p: lo = mid
        else: hi = mid
    return (lo + hi) / 2
def jeffreys(k, n):
    return (0.0 if k == 0 else betaq(0.025, k + 0.5, n - k + 0.5), 1.0 if k == n else betaq(0.975, k + 0.5, n - k + 0.5))
def wilson(k, n, z=1.959964):
    p = k / n; d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d; h = z * ((p * (1 - p) / n + z * z / (4 * n * n)) ** 0.5) / d
    return max(0.0, c - h), min(1.0, c + h)

# --- recall cells ---
def cell(rs):
    return (sum(map(found, rs)), len(rs))
rc = {'all': cell(controls), 'S': cell([r for r in controls if cform[r['key']] == 'S']),
      'C': cell([r for r in controls if cform[r['key']] == 'C']),
      'catalogued': cell([r for r in controls if not adj['control_forms'][r['key']].get('not_catalogued')])}
waves = json.load(open(os.path.join(EV, 'worldcat-recall-by-form-union', 'summary.json')))['recall_cells']
wC = (waves['all|C']['found'], waves['all|C']['n']); wS = (waves['all|S']['found'], waves['all|S']['n'])
rc['C_pooled_with_waves'] = (rc['C'][0] + wC[0], rc['C'][1] + wC[1])

def estimate(pred, cells, seed=SEED, by_form=True):
    """cells: {'S': (k, n), 'C': (k, n)} or {'all': (k, n)}. Returns the hidden rate among the 300 and the census share
    adjusted by it (s + (1 - s) * h, s drawn from Jeffreys on 27 of 995)."""
    F = [r for r in negs if pred(r)]; n = len(negs); k = len(F)
    kC = sum(1 for r in F if r['form'] == 'C'); kS = k - kC
    if by_form:
        point = sum(1 / (cells[r['form']][0] / cells[r['form']][1]) for r in F) / n
    else:
        point = k / n / (cells['all'][0] / cells['all'][1])
    rng = random.Random(seed); hs, adjd = [], []
    for _ in range(DRAWS):
        p = rng.betavariate(k + 0.5, n - k + 0.5)
        if by_form:
            qC = rng.betavariate(kC + 0.5, kS + 0.5)
            rC = rng.betavariate(cells['C'][0] + 0.5, cells['C'][1] - cells['C'][0] + 0.5)
            rS = rng.betavariate(cells['S'][0] + 0.5, cells['S'][1] - cells['S'][0] + 0.5)
            h = p * (qC / rC + (1 - qC) / rS)
        else:
            h = p / rng.betavariate(cells['all'][0] + 0.5, cells['all'][1] - cells['all'][0] + 0.5)
        h = min(h, 1.0)
        s = rng.betavariate(CENSUS_K + 0.5, CENSUS_N - CENSUS_K + 0.5)
        hs.append(h); adjd.append(s + (1 - s) * h)
    hs.sort(); adjd.sort()
    q = lambda xs, x: xs[int(x * (DRAWS - 1))]
    s0 = CENSUS_K / CENSUS_N
    return {'finds': k, 'finds_C': kC, 'finds_S': kS, 'point': point, 'median': q(hs, .5), 'lo95': q(hs, .025), 'hi95': q(hs, .975),
            'share_point': s0 + (1 - s0) * point, 'share_median': q(adjd, .5), 'share_lo95': q(adjd, .025), 'share_hi95': q(adjd, .975)}

S_zh, C_pool, C_zh = rc['S'], rc['C_pooled_with_waves'], rc['C']
scen = {
    'pooled_zh_recall': estimate(isN, {'all': rc['all']}, by_form=False),
    'by_form_zh_cells': estimate(isN, {'S': S_zh, 'C': C_zh}),
    'by_form_C_pooled_with_waves': estimate(isN, {'S': S_zh, 'C': C_pool}),
}
sens = {
    'complete_or_substantial_only': estimate(isNsub, {'S': S_zh, 'C': C_pool}),
    'waves_recall_both_forms': estimate(isN, {'S': wS, 'C': wC}),
}
# Uncertain verdicts counted as finds, each taken as C (the form with the lower recall): the cautious reading.
for r in negs:
    if r['verdict'] == 'uncertain' and not r['form']:
        r['form'] = 'C'
sens['uncertain_counted_as_C_finds'] = estimate(lambda r: isN(r) or r['verdict'] == 'uncertain', {'S': S_zh, 'C': C_pool})
PAPER = 'by_form_C_pooled_with_waves'
# The census's 2.7% counts complete or substantial English only (excerpts are a separate tier, paper §4.3), so the share
# is adjusted by the complete-or-substantial finds; the any-extent rate is the one comparable with the European waves.
SHARE = 'complete_or_substantial_only'

kN = sum(map(isN, negs))
summary = {
    'issue': 1304, 'draws': DRAWS, 'seed': SEED, 'census': {'k': CENSUS_K, 'n': CENSUS_N},
    'screen_calls': screen_calls, 'screened_works': len(screened), 'verified_works': len(ver),
    'verdicts_negatives': {v: sum(1 for r in negs if r['verdict'] == v) for v in ('translated', 'uncertain', 'not_translated')},
    'recall_cells': {c: {'found': k, 'n': n, 'recall': k / n if n else None, 'jeffreys': jeffreys(k, n) if n else None} for c, (k, n) in rc.items()},
    'waves_cells': {'S': wS, 'C': wC},
    'raw_rate': {'k': kN, 'n': len(negs), 'rate': kN / len(negs), 'wilson': wilson(kN, len(negs))},
    'scenarios': scen, 'sensitivities': sens, 'paper_uses': PAPER, 'share_uses': SHARE,
    'controls': [{k: r[k] for k in ('key', 'title', 'verdict', 'note')} | {'form': cform[r['key']], 'tier': controls_meta[r['key']]['tier']} for r in controls],
    'finds': [r for r in negs if r['verdict'] in ('translated', 'uncertain') or r['opus'] in ('translated', 'uncertain')],
}
json.dump(summary, open(os.path.join(OUT, 'summary.json'), 'w'), indent=1, ensure_ascii=False)

pc = lambda x, d=2: f'{100 * x:.{d}f}%'
def rrow(c, label):
    k, n = rc[c]; lo, hi = jeffreys(k, n)
    return f'| {label} | {k} of {n} | {pc(k / n, 1)} [{100 * lo:.1f}–{100 * hi:.1f}] |'
def srow(label, s):
    return f'| {label} | {s["finds"]} ({s["finds_C"]} C) | {pc(s["point"])} | {pc(s["lo95"])}–{pc(s["hi95"])} | {pc(s["share_point"])} [{pc(s["share_lo95"])}–{pc(s["share_hi95"])}] |'
lo, hi = wilson(kN, len(negs))
md = [
    '### WorldCat probe of the Chinese frame, unblinded (#1304)', '',
    f'325 Siku *Zongmu* works (300 the census called untranslated, 25 it found in English), 2,164 WorldCat queries, every record screened blind with its full catalogue entry by Sonnet; Opus with web tools verified the {len(ver)} works with a screened record. Adjudication by eye against the full records: `adjudication.json`.', '',
    '**WorldCat recall on the 25 known translations** (Jeffreys 95% interval)', '',
    '| cell | found | recall |', '|---|---|---|',
    rrow('all', 'all 25'), rrow('catalogued', 'leaving out the two not expected in a catalogue (a blog, a 2024 ebook)'),
    rrow('S', 'own publication (S)'), rrow('C', 'inside another work (C)'),
    rrow('C_pooled_with_waves', f'C, pooled with the six-language waves ({wC[0]} of {wC[1]})'), '',
    '| control | form | tier | WorldCat | note |', '|---|---|---|---|---|',
    *[f'| {r["key"]} {r["title"]} | {cform[r["key"]]} | {controls_meta[r["key"]]["tier"]} | {"found" if found(r) else "missed"} | {r["note"] or ""} |' for r in controls], '',
    f'**Negatives.** Opus verdicts after adjudication: {summary["verdicts_negatives"]["translated"]} translated, {summary["verdicts_negatives"]["uncertain"]} uncertain, {summary["verdicts_negatives"]["not_translated"]} not translated or not screened. Origin-N finds: **{kN} of 300 ({pc(kN / 300)} [{pc(lo)}–{pc(hi)}], Wilson)**.', '',
    '| work | Opus | final | extent | form | origin | English | note |', '|---|---|---|---|---|---|---|---|',
    *[f'| {r["key"]} {r["title"]} ({r["author"]}) | {r["opus"]} | {r["verdict"]} | {r["extent"] or ""} | {r["form"] or ""} | {r["origin"] or ""} | {r["citation"] or ""}{f" ({r["year"]})" if r["year"] else ""} | {r["note"] or ""} |' for r in summary['finds']], '',
    f'**Corrected hidden rate and the adjusted census share.** Each find divided by its form\'s recall; interval: 2.5th–97.5th percentile of {DRAWS:,} draws from Jeffreys posteriors (rate among the 300; C share among finds; each recall cell), seed {SEED}. Adjusted share = s + (1 − s) × h, with s drawn from Jeffreys on {CENSUS_K} of {CENSUS_N}.', '',
    '| recall used | origin-N finds | corrected point | 95% interval | census share adjusted [95%] |', '|---|---|---|---|---|',
    srow('pooled, Chinese controls', scen['pooled_zh_recall']),
    srow('by form, Chinese cells only', scen['by_form_zh_cells']),
    srow('by form, C cell pooled with the waves (paper uses)', scen[PAPER]),
    srow("complete or substantial finds only: the census's 2.7% tier (paper adjusts the share by this row)", sens['complete_or_substantial_only']),
    srow("sensitivity: the waves' recall for both forms", sens['waves_recall_both_forms']),
    srow('sensitivity: every uncertain verdict a C find', sens['uncertain_counted_as_C_finds']), '',
    f'Unadjusted census share: {pc(CENSUS_K / CENSUS_N)} ({CENSUS_K} of {CENSUS_N}). The census share counts complete or substantial English only, so it is adjusted by the complete-or-substantial row; the any-extent rows are comparable with the six-language waves, whose finds include excerpts. Screen: {screen_calls["ok"]} Sonnet calls, {screen_calls["failed_then_rerun"]} failed attempts rerun.', '',
]
open(os.path.join(OUT, 'tables.md'), 'w').write('\n'.join(md))
print('\n'.join(md))
