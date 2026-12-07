#!/usr/bin/env python3
"""The WorldCat blind-spot correction (#954, #1217) redone with WorldCat's recall measured where the hidden translations
are, not pooled over every known translation.

Two things the pooled correction (worldcat-pooled-summary.mjs) assumes, each measured here on the same 110 controls:
  1. FORM. A known translation is either a publication of its own (S) or printed inside another work: a compilation,
     collected works, a documents volume, a periodical, a study of the author (C). A catalogue describes a book by its
     own title, so it should find C less often. Four of the five origin-N finds are C.
  2. LANGUAGE. Latin is 39% of the frame's untranslated works, and WorldCat's recall on the Latin controls is the lowest.
     The pooled correction weights the rate by language but not the recall.
The correction is then Horvitz-Thompson by form: each find is divided by the recall of its own form (and language
group), so a C find counts for more than an S find. Its interval is a Monte Carlo over Jeffreys posteriors for the
per-language rate, the form share among finds (pooled over languages: five finds), and each recall cell.

PRIOR ART: scripts/analysis/translation-gap-paper-954/worldcat-pooled-summary.mjs — the counting rules (a find = an
Opus "translated" verdict; origin from finds-origin.json; uncertain = not found; the frame's language weights from
combined-n.json) are its rules, and it writes the figures the paper used until this file; it pools the recall, so this
is a sibling, not an edit. Its closed-form bound (rate upper / recall lower) is reported beside the Monte Carlo one.

Inputs: both waves' answer-key.json, sample.jsonl, verify.jsonl, finds-origin.json; combined-n.json; and
worldcat-recall-by-form/forms.json (the form of each control's known translation and of each find, two labelers).
Usage: python3 scripts/analysis/translation-gap-paper-954/worldcat-recall-by-form.py [--union]
Writes worldcat-recall-by-form/summary.json and tables.md. Calls no model and no network.
--union: each work's verdict is the union of both screens (worldcat-screen-v2/verdicts-union.json, written by
worldcat-screen-v2-summary.py); finds the second screen added take their origin and form from
worldcat-screen-v2/finds-v2.json. Writes worldcat-recall-by-form-union/ instead, leaving the v1.6 figures in place.
"""
import json, os, random, sys
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
EV = os.path.join(REPO, 'scripts', 'analysis', 'eval-data', 'translation-gap-paper-954')
FORMS_DIR = os.path.join(EV, 'worldcat-recall-by-form')
UNION = '--union' in sys.argv
OUT = os.path.join(EV, 'worldcat-recall-by-form-union') if UNION else FORMS_DIR
os.makedirs(OUT, exist_ok=True)
V2 = os.path.join(EV, 'worldcat-screen-v2')
union = json.load(open(os.path.join(V2, 'verdicts-union.json'))) if UNION else {}
finds_v2 = {k: v for k, v in json.load(open(os.path.join(V2, 'finds-v2.json'))).items() if isinstance(v, dict)} if UNION else {}
FRAME = ['latin', 'german', 'french', 'italian', 'dutch', 'spanish']
DRAWS = 200_000

def readj(p):
    return [json.loads(l) for l in open(p, encoding='utf-8') if l.strip()]

def wave(d):
    key = json.load(open(os.path.join(d, 'answer-key.json')))
    sample = readj(os.path.join(d, 'sample.jsonl'))
    ver = {}
    for r in readj(os.path.join(d, 'verify.jsonl')):
        if r.get('verdict') and r['verdict'] != 'FAIL':
            ver[r['key']] = r          # last good row wins, as in the pooled counter
    origin = json.load(open(os.path.join(d, 'finds-origin.json')))
    rows = []
    for w in sample:
        if w['lang'] not in FRAME:
            continue
        v = union[w['key']] if UNION else ver.get(w['key'], {})
        verdict = finds_v2.get(w['key'], {}).get('override_verdict') or v.get('verdict', 'not_translated')
        o = origin.get(w['key']) or finds_v2.get(w['key']) or {}
        rows.append({'key': w['key'], 'lang': w['lang'], 'role': key[w['key']], 'verdict': verdict, 'extent': v.get('extent'),
                     'origin': o.get('origin') if verdict == 'translated' and key[w['key']] == 'negative' else None})
    return rows

works = wave(os.path.join(EV, 'worldcat-api')) + wave(os.path.join(EV, 'worldcat-api-wave2'))
forms = json.load(open(os.path.join(FORMS_DIR, 'forms.json')))
for k, v in finds_v2.items():
    if 'form' in v and k not in forms['finds']:
        forms['finds'][k] = {'form': v['form'], 'note': 'second screen (finds-v2.json)'}
C = json.load(open(os.path.join(EV, 'combined-n.json')))
untr = {L: (C['latin'] if L == 'latin' else C['langs'][L])['frame_works'] - (C['latin'] if L == 'latin' else C['langs'][L])['N_works'] for L in FRAME}
U = sum(untr.values()); W = {L: untr[L] / U for L in FRAME}

controls = [w for w in works if w['role'] == 'control']
negs = [w for w in works if w['role'] == 'negative']
assert len(controls) == 110 and len(negs) == 1200, (len(controls), len(negs))
missing = [w['key'] for w in controls if w['key'] not in forms['controls']]
assert not missing, f'no form for {missing}'
grp = lambda L: 'latin' if L == 'latin' else 'other'
found = lambda w: w['verdict'] == 'translated'

def form_of(w, labels='final'):
    return forms['controls'][w['key']][labels]

# Recall cells: (language group or 'all', form or 'all') -> (found, n). U-form controls (no citation) sit only in 'all'.
def cells(labels='final'):
    out = {}
    for g in ('all', 'latin', 'other'):
        for f in ('all', 'S', 'C'):
            ws = [w for w in controls if (g == 'all' or grp(w['lang']) == g) and (f == 'all' or form_of(w, labels) == f)]
            out[(g, f)] = (sum(map(found, ws)), len(ws))
    return out

def finds(pred):
    """Origin-N finds by language and form. pred picks which negatives count."""
    return [w for w in negs if pred(w)]
isN = lambda w: found(w) and w['origin'] == 'N'
isNsub = lambda w: isN(w) and w['extent'] in ('complete', 'substantial')
isNorU = lambda w: isN(w) or w['verdict'] == 'uncertain'
def find_form(w):
    return forms['finds'][w['key']]['form']

def wilson(k, n, z=1.959964):
    p = k / n; d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d; h = z * ((p * (1 - p) / n + z * z / (4 * n * n)) ** 0.5) / d
    return max(0.0, c - h), min(1.0, c + h)

def estimate(pred, by_lang, by_form, labels='final', seed=954):
    rc = cells(labels)
    F = finds(pred)
    nL = {L: sum(1 for w in negs if w['lang'] == L) for L in FRAME}
    kL = {L: sum(1 for w in F if w['lang'] == L) for L in FRAME}
    kC = sum(1 for w in F if find_form(w) == 'C'); kS = len(F) - kC
    # A cell is named by its (group, form); one recall draw per cell per Monte Carlo draw. Keyed by name, not by its
    # (found, n) counts, so two cells that happen to have equal counts still get independent draws.
    def cname(L, f):
        return (grp(L) if by_lang else 'all', f if by_form else 'all')
    def cell(L, f):
        return rc[cname(L, f)]
    # Plug-in point: each find divided by the recall of its own cell.
    point = 0.0
    for w in F:
        k, n = cell(w['lang'], find_form(w))
        point += W[w['lang']] / nL[w['lang']] / (k / n)
    rng = random.Random(seed)
    draws = []
    for _ in range(DRAWS):
        qC = rng.betavariate(kC + 0.5, kS + 0.5) if by_form else None
        r = {}
        tot = 0.0
        for L in FRAME:
            p = rng.betavariate(kL[L] + 0.5, nL[L] - kL[L] + 0.5)
            if by_form:
                inv = 0.0
                for f, q in (('C', qC), ('S', 1 - qC)):
                    name = cname(L, f)
                    if name not in r:
                        k, n = rc[name]
                        r[name] = rng.betavariate(k + 0.5, n - k + 0.5)
                    inv += q / r[name]
            else:
                name = cname(L, 'all')
                if name not in r:
                    k, n = rc[name]
                    r[name] = rng.betavariate(k + 0.5, n - k + 0.5)
                inv = 1 / r[name]
            tot += W[L] * p * inv
        draws.append(tot)
    draws.sort()
    q = lambda x: draws[int(x * (DRAWS - 1))]
    return {'finds': len(F), 'finds_C': kC, 'finds_S': kS, 'point': point, 'median': q(0.5), 'lo95': q(0.025), 'hi95': q(0.975)}

# Agreement of the two labelers on the controls' forms.
pairs = [(v['a'], v['b']) for v in forms['controls'].values()]
agree = sum(a == b for a, b in pairs) / len(pairs)
cats = sorted({x for p in pairs for x in p})
pe = sum((sum(a == c for a, _ in pairs) / len(pairs)) * (sum(b == c for _, b in pairs) / len(pairs)) for c in cats)
kappa = (agree - pe) / (1 - pe)
disagree = {k: v for k, v in forms['controls'].items() if v['a'] != v['b']}

rc = cells()
scen = {
    'A_pooled': estimate(isN, False, False),
    'B_by_language': estimate(isN, True, False),
    'C_by_form': estimate(isN, False, True),
    'D_by_form_and_language': estimate(isN, True, True),
}
sens = {
    'D_complete_or_substantial_only': estimate(isNsub, True, True),
    'D_uncertain_counted_as_finds_all_contained': None,
    'D_labeler_A_forms': estimate(isN, True, True, labels='a'),
    'D_labeler_B_forms': estimate(isN, True, True, labels='b'),
}
# Uncertain verdicts have no settled form; counted as finds they are all taken as contained (the form with the lower
# recall), which is the cautious reading.
for w in negs:
    if w['verdict'] == 'uncertain' and w['key'] not in forms['finds']:
        forms['finds'][w['key']] = {'form': 'C', 'note': 'uncertain verdict; taken as contained for this sensitivity'}
sens['D_uncertain_counted_as_finds_all_contained'] = estimate(isNorU, True, True)

pooled_recall = rc[('all', 'all')]
k_all = sum(1 for w in negs if isN(w))
# The pooled counter's closed form, for continuity: weighted rate's Wilson upper on Kish's n_eff / recall's Wilson lower.
inv = sum(W[L] ** 2 / sum(1 for w in negs if w['lang'] == L) for L in FRAME); neff = 1 / inv
pw = sum(W[L] * sum(1 for w in negs if w['lang'] == L and isN(w)) / sum(1 for w in negs if w['lang'] == L) for L in FRAME)
closed = {'weighted_rate': pw, 'n_eff': neff, 'point': pw / (pooled_recall[0] / pooled_recall[1]),
          'upper': wilson(pw * neff, neff)[1] / wilson(*pooled_recall)[0]}

summary = {
    'issue': [954, 1217], 'draws': DRAWS, 'seed': 954, 'weights': W,
    'recall_cells': {f'{g}|{f}': {'found': k, 'n': n, 'recall': k / n if n else None, 'wilson': wilson(k, n) if n else None} for (g, f), (k, n) in rc.items()},
    'labelers': {'agreement': agree, 'kappa': kappa, 'n': len(pairs), 'disagreements': disagree},
    'finds_forms': {w['key']: find_form(w) for w in negs if isN(w)},
    'pooled_closed_form': closed,
    'scenarios': scen, 'sensitivities': sens, 'paper_uses': 'D_by_form_and_language',
}
json.dump(summary, open(os.path.join(OUT, 'summary.json'), 'w'), indent=1, ensure_ascii=False)

pc = lambda x, d=2: f'{100 * x:.{d}f}%'
def rrow(g, f, label):
    k, n = rc[(g, f)]; lo, hi = wilson(k, n)
    return f'| {label} | {k} of {n} | {pc(k / n, 1)} [{100 * lo:.1f}–{100 * hi:.1f}] |'
def srow(label, s):
    return f'| {label} | {pc(s["point"])} | {pc(s["median"])} | {pc(s["lo95"])}–{pc(s["hi95"])} |'
md = [
    '### WorldCat recall by form and language, and the blind-spot correction redone (#954, #1217)',
    '',
    'Same 110 known translations (controls) and 1,200 works every instrument called untranslated as the pooled count in `../worldcat-api-wave2/tables.md`, frame languages only. '
    'Each control\'s known English translation is labelled S, a publication of its own, or C, printed inside another work (a compilation, collected works, a documents volume, a periodical, a study of the author); '
    f'two controls have no citation and sit only in the pooled cells. Labeler A (the session) saw WorldCat\'s verdicts while labelling; labeler B (a Sonnet agent) labelled blind from the citations alone. They agreed on {round(agree * len(pairs))} of {len(pairs)} (kappa {kappa:.2f}); the final label is A\'s where they agree and an adjudicated one, with its reason, where they do not (`forms.json`).',
    '',
    '**WorldCat\'s recall on known translations**',
    '',
    '| cell | found | recall [95% Wilson] |', '|---|---|---|',
    rrow('all', 'all', 'all'), rrow('all', 'S', 'own publication (S)'), rrow('all', 'C', 'inside another work (C)'),
    rrow('latin', 'all', 'Latin'), rrow('other', 'all', 'the five vernaculars'),
    rrow('latin', 'S', 'Latin, S'), rrow('latin', 'C', 'Latin, C'), rrow('other', 'S', 'vernaculars, S'), rrow('other', 'C', 'vernaculars, C'),
    '',
    f'**The finds.** Of the {k_all} origin-N finds, {sum(1 for v in summary["finds_forms"].values() if v == "C")} are C ({", ".join(k for k, v in summary["finds_forms"].items() if v == "C")}) and {sum(1 for v in summary["finds_forms"].values() if v == "S")} is S ({", ".join(k for k, v in summary["finds_forms"].items() if v == "S")}). '
    'The controls are mostly S; the hidden translations are mostly C, the form WorldCat finds least often. '
    f'Uncertain verdicts among the 1,200: {sum(1 for w in negs if w["verdict"] == "uncertain")}.',
    '',
    '**Corrected hidden rate** (share of the works every instrument called untranslated, weighted by the frame\'s language shares). Point: each find divided by its cell\'s recall. Interval: 2.5th–97.5th percentile of '
    f'{DRAWS:,} draws from Jeffreys posteriors (per-language rate; form share among finds, pooled; each recall cell).',
    '',
    '| recall used | point | median | 95% interval |', '|---|---|---|---|',
    srow('A. pooled (as in v1.5)', scen['A_pooled']),
    srow('B. by language group (Latin / vernaculars)', scen['B_by_language']),
    srow('C. by form (S / C)', scen['C_by_form']),
    srow('D. by form and language group (paper uses)', scen['D_by_form_and_language']),
    '',
    f'Uncorrected, the origin-N rate weighted by the frame\'s language shares is {pc(closed["weighted_rate"])}. '
    f'For continuity, v1.5\'s closed form (weighted rate\'s Wilson upper on Kish\'s n_eff {closed["n_eff"]:.0f}, over the pooled recall\'s Wilson lower) gives point {pc(closed["point"])} and bound {pc(closed["upper"])}; the Monte Carlo on the same assumptions (row A) gives the bound {pc(scen["A_pooled"]["hi95"])}.',
    '',
    'Sensitivities on D:',
    '',
    '| | point | median | 95% interval |', '|---|---|---|---|',
    srow('complete or substantial finds only', sens['D_complete_or_substantial_only']),
    srow('every uncertain verdict a find, all taken as C', sens['D_uncertain_counted_as_finds_all_contained']),
    srow("labeler A's forms", sens['D_labeler_A_forms']),
    srow("labeler B's forms (blind)", sens['D_labeler_B_forms']),
    '',
    f'Unrounded, for headline-scenarios.py: by-form-and-language corrected point {100 * scen["D_by_form_and_language"]["point"]:.4f}%, upper bound {100 * scen["D_by_form_and_language"]["hi95"]:.4f}%.',
    '',
    'What D still assumes: within a form and language group, WorldCat finds a hidden translation as often as a known one. The known C translations are the ones the web searches had found; a hidden C translation, by definition missed by them, may be harder still, so D is not a ceiling. '
    f'The form share among hidden translations is estimated from {k_all} finds.',
    '',
]
open(os.path.join(OUT, 'tables.md'), 'w').write('\n'.join(md))
print('\n'.join(md))
