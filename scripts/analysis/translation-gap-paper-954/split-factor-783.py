#!/usr/bin/env python3
"""Work-split factor for the #783 vernacular positives (n=1,000 per language).

#786 measured k (how many phase-11 works one real work is spread over) for all 1,000 sampled works
per language, but applied it to October's n=300 verdicts; its note asks for a rerun on #783's
n=1,000 finals. This does that rerun with the §5.10 arithmetic: a translated work counts 1/k, every
work m/k. Factor = corrected / raw for the translated count.

PRIOR ART: scripts/analysis/work-split-estimate.mjs (#786; needs the job-scratch packet dir and
the October finals, neither on main), scripts/analysis/gap-validation-counts.mjs (§5.10 m/k for Latin).
This reads only committed files: eval-data/work-split-786-<lang>.jsonl and
eval-data/translation-share-positives-783.jsonl. Output: eval-data/translation-gap-paper-954/split-factor-783.json.
Well-posed n per language is #783's (de 998, fr 990, it 979, es 994, nl 995); all 1,000 sampled works
enter the m/k mean; the non-issue mean (issues are k=m=1) is the one the issue-excluded frames use.
The factor's bootstrap draws are kept so combined-n.py can propagate them. Bootstrap 2,000 over the 1,000 works, seed 954.
"""
import json, os, random

EVAL = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'eval-data')
LANGS = {'german': 'GE', 'french': 'FR', 'italian': 'IT', 'spanish': 'SP', 'dutch': 'DU'}
FRAME = {'german': 221931, 'french': 124168, 'italian': 68819, 'spanish': 59582, 'dutch': 74378}
NWP = {'german': 998, 'french': 990, 'italian': 979, 'spanish': 994, 'dutch': 995}
pos = [json.loads(l) for l in open(os.path.join(EVAL, 'translation-share-positives-783.jsonl'))]
rng = random.Random(954)
out = {'generated': '2026-11-25', 'issue': 954, 'about': __doc__.strip().split('\n')[0], 'langs': {}}
for lang, pre in LANGS.items():
    ks = {}
    for l in open(os.path.join(EVAL, f'work-split-786-{lang}.jsonl')):
        r = json.loads(l); ks[r['key']] = (r.get('k') or 1, r.get('m') or 1, bool(r.get('periodical_issue')))
    P = {p['key']: p['origin'] for p in pos if p['key'].startswith(pre)}
    missing = [k for k in P if k not in ks]
    rows = [(key, k, m, P.get(key)) for key, (k, m, _) in ks.items()]
    # the frames the paper uses exclude periodical issues (#831 (b)), so the works factor for the
    # denominator is the m/k mean over the non-issue sampled works only (Fable review, point 14)
    mk_nonissue = sum(m / k for key, (k, m, iss) in ks.items() if not iss) / sum(1 for v in ks.values() if not v[2])
    def stat(rs):
        mk = sum(m / k for _, k, m, _ in rs) / len(rs)
        res = {}
        for cls, ok in (('N', {'N'}), ('NV', {'N', 'V'})):
            raw = sum(1 for *_, o in rs if o in ok)
            cor = sum(1 / k for _, k, _, o in rs if o in ok)
            res[cls] = (raw, cor)
        return mk, res
    mk, res = stat(rows)
    reps = {c: [] for c in ('N', 'NV')}
    for _ in range(2000):
        smp = [rng.choice(rows) for _ in rows]
        _, rr = stat(smp)
        for c in reps:
            if rr[c][0]:
                reps[c].append(rr[c][1] / rr[c][0])
    L = {'works_factor_m_over_k': round(mk, 3), 'works_factor_m_over_k_nonissue': round(mk_nonissue, 3),
         'periodical_issues_in_sample': sum(1 for v in ks.values() if v[2]), 'positives_without_k': missing}
    for c, (raw, cor) in res.items():
        rp = sorted(reps[c])
        L[c] = {'positives': raw, 'sum_1_over_k': round(cor, 2), 'translated_factor': round(cor / raw, 3) if raw else None,
                'translated_factor_ci': [round(rp[int(.025 * len(rp))], 3), round(rp[int(.975 * len(rp)) - 1], 3)],
                'raw_works': round(raw * FRAME[lang] / NWP[lang]), 'corrected_works': round(cor * FRAME[lang] / NWP[lang]),
                'share_of_corrected_frame': round((cor / NWP[lang]) / mk, 4),
                'display': f"{cor / raw:.3f} [{rp[int(.025 * len(rp))]:.3f}–{rp[int(.975 * len(rp)) - 1]:.3f}] on {raw} positives" if raw else None,
                'factor_bootstrap_draws': [round(x, 4) for x in reps[c]]}
    out['langs'][lang] = L
od = os.path.join(EVAL, 'translation-gap-paper-954'); os.makedirs(od, exist_ok=True)
json.dump(out, open(os.path.join(od, 'split-factor-783.json'), 'w'), indent=1, ensure_ascii=False)
print(json.dumps(out, indent=1))
