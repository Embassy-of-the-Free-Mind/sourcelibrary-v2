#!/usr/bin/env python3
"""Why did the Renaissance-composed Latin translated share fall from 6.7% (paper §5, June 1,000)
to 3.0% (#832, 2,000 new clusters)? Re-score the June rows step by step with the Opus reread
that #831 already ran on every June Latin positive, and compare with #832's new-sample figure.

PRIOR ART: scripts/analysis/gap-validation-counts.mjs (the §5 share; its T/G post-stratified
formula is repeated here and reproduces 0.0672), scripts/analysis/pace-supplement-estimate.mjs
(#832's share; it scores the June rows with the June consensus, not with Opus, so it cannot
answer this), scripts/analysis/translation-gap-g-831/ (the Opus reread of the June positives,
latin-origin-type.jsonl, used here as input; #831 used it for the N share on its own frame, not
for the §5 cluster share). none of them runs the step-by-step comparison.

Inputs (read-only, all on main): eval-data/gap-validation-n250-results.json (June rows, consensus,
era), eval-data/translation-gap-g-831/latin-origin-type.jsonl (Opus verdict, origin, era on the
June positives). Output: eval-data/translation-gap-paper-954/latin-share-reconcile.json (or --out PATH, #1006).
Cluster unit, window 1480-1620, T/G post-stratified, bootstrap 5,000 within strata (seed 954).
"""
import json, math, os, random, sys

HERE = os.path.dirname(os.path.abspath(__file__))
EVAL = os.path.join(HERE, '..', 'eval-data')
POP = {'T': 6744, 'G': 158737}
REN = 'renaissance_early_modern'

rows = json.load(open(os.path.join(EVAL, 'gap-validation-n250-results.json')))['rows']
opus = {}
for l in open(os.path.join(EVAL, 'translation-gap-g-831', 'latin-origin-type.jsonl')):
    r = json.loads(l)
    if not r.get('catalogue_added'):
        opus[r['key']] = r

wp = [r for r in rows if r['consensus'] in (True, False)]
for r in wp:
    r['s'] = r['key'][0]

def score(r, step):
    """Return (is_renaissance, is_translated) for one well-posed June row under a step."""
    ren, tr = r['era'] == REN, bool(r['consensus'])
    if step == 'paper':
        return ren, tr
    if step == 'strict':
        rel = {r.get('gemini_rel'), r.get('claude_rel')}
        # §5.6 strict: a translated verdict whose relationship is partial counts as untranslated
        if tr and 'partial' in rel and 'same_work' not in rel:
            tr = False
        return ren, tr
    o = opus.get(r['key'])
    if tr and o is None:
        raise SystemExit(f"June positive {r['key']} has no Opus row")
    if not tr:
        return ren, False
    ok = o['translation_verdict'] == 'translated'
    if step == 'opus_any':          # Opus confirms translated, any origin except X, June era
        return ren, ok and o['origin'] != 'X'
    if step == 'opus_N':            # + origin N only (English made from the Latin)
        return ren, ok and o['origin'] == 'N'
    if step == 'opus_N_opus_era':   # + Opus composition era decides Renaissance for the positives (#832's definition)
        return o['composition_era'] == REN, ok and o['origin'] == 'N'
    raise ValueError(step)

def share(sample, step):
    num = den = 0.0
    for s in 'TG':
        rs = [r for r in sample if r['s'] == s]
        n = len(rs)
        sc = [score(r, step) for r in rs]
        num += POP[s] * sum(1 for ren, tr in sc if ren and tr) / n
        den += POP[s] * sum(1 for ren, tr in sc if ren) / n
    return num / den

def cells(step):
    out = {}
    for s in 'TG':
        sc = [score(r, step) for r in wp if r['s'] == s]
        out[s] = {'well_posed': len(sc), 'renaissance': sum(1 for a, _ in sc if a),
                  'renaissance_translated': sum(1 for a, b in sc if a and b)}
    return out

rng = random.Random(954)
by = {s: [r for r in wp if r['s'] == s] for s in 'TG'}
STEPS = ['paper', 'strict', 'opus_any', 'opus_N', 'opus_N_opus_era']
res = {}
for st in STEPS:
    reps = []
    for _ in range(5000):
        smp = [rng.choice(by[s]) for s in 'TG' for _ in by[s]]
        reps.append(share(smp, st))
    reps.sort()
    res[st] = {'clusters': round(share(wp, st), 4), 'ci': [round(reps[124], 4), round(reps[4874], 4)], 'cells': cells(st)}

# what Opus said about the June gap-stratum Renaissance positives
g = [r for r in wp if r['s'] == 'G' and r['era'] == REN and r['consensus']]
fate, rejected = {}, []
for r in g:
    o = opus[r['key']]
    k = f"{o['translation_verdict']}/{o['origin']}/{o['composition_era']}"
    fate[k] = fate.get(k, 0) + 1
    if o['translation_verdict'] == 'untranslated':
        rejected.append({'key': r['key'], 'gemini': f"{r.get('gemini_v')}/{r.get('gemini_rel')}", 'claude': f"{r.get('claude_v')}/{r.get('claude_rel')}"})

out = {
    'generated': '2026-11-25', 'issue': 954,
    'about': 'June Latin 1,000 (§5) re-scored step by step; window 1480-1620, Renaissance-composed, cluster share, T/G post-stratified (T 6,744, G 158,737), bootstrap 5,000 within strata, seed 954.',
    'steps': res,
    'june_gap_renaissance_positives': len(g),
    'june_gap_renaissance_positives_opus_fate': fate,
    'june_gap_renaissance_opus_untranslated': rejected,
    'section5_strict_from_counts_json': 0.0462,
}
# #832's own Renaissance-share estimate, read from its results file (on main once PR #955 merges;
# --r832 PATH points at a copy before then). Nothing is typed in by hand.
R832 = os.path.join(EVAL, 'pace-supplement-832', 'results-832.json')
if '--r832' in sys.argv:
    R832 = sys.argv[sys.argv.index('--r832') + 1]
_rn = json.load(open(R832))['ren_share']['origin_N']['new_only']
out['new_sample_832_origin_N_new_only'] = {'clusters': round(_rn['clusters'], 4), 'ci': [round(x, 4) for x in _rn['clusters_ci']],
    'works': round(_rn['works'], 4), 'works_ci': [round(x, 4) for x in _rn['works_ci']],
    'works_ren_untranslated': round(_rn['works_ren_untranslated']),
    'source': f"scripts/analysis/eval-data/pace-supplement-832/{os.path.basename(R832)} ren_share.origin_N.new_only"}
# Optional: the #832 new sample's N share over ALL well-posed window clusters (the vernacular-style
# denominator), from its tarball: tar xzf eval-data/pace-supplement-832/sample-and-verdicts.tar.gz -C DIR
if '--t832' in sys.argv:
    d = sys.argv[sys.argv.index('--t832') + 1]
    def rd(p):
        m = {}
        for l in open(p):
            if l.strip():
                r = json.loads(l); m[r['key']] = r
        return m
    blind = json.load(open(os.path.join(d, 'frames', 'latin-blind.json')))['works']
    agy, op = rd(os.path.join(d, 'reads', 'latin-agy.jsonl')), rd(os.path.join(d, 'reads', 'latin-opus.jsonl'))
    aud = {}
    for l in open(os.path.join(d, 'reads', 'latin-cluster-audit.jsonl')):
        r = json.loads(l)
        if not r.get('fail'):
            aud[r['key']] = (1 + len(r.get('same_work_groups') or []), max(1, r.get('member_works') or 1))
    units = []  # (k, m, is_renaissance, is_N_translated) per well-posed new-sample cluster
    for w in blind:
        f = op.get(w['key']) or agy.get(w['key'])
        if not f or f.get('relationship') == 'container' or f.get('translation_verdict') not in ('translated', 'untranslated'):
            continue
        k, m = aud.get(w['key'], (1, 1))
        isren = f.get('composition_era') == REN
        units.append((k, m, isren, isren and f['translation_verdict'] == 'translated' and f.get('relationship') == 'same_work' and f.get('origin') == 'N'))
    def allshare(us):
        return sum(1 for u in us if u[3]) / len(us), sum(1 / u[0] for u in us if u[3]) / sum(u[1] / u[0] for u in us)
    wpn, ren_n, trn = len(units), sum(1 for u in units if u[2]), sum(1 for u in units if u[3])
    pc, pw = allshare(units)
    r2 = random.Random(9541); rc, rw = [], []
    for _ in range(5000):
        a, b = allshare([r2.choice(units) for _ in units]); rc.append(a); rw.append(b)
    rc.sort(); rw.sort()
    out['new_sample_832_all_clusters_denominator'] = {
        'well_posed': wpn, 'renaissance': ren_n, 'N_renaissance_translated': trn,
        'share_of_all_clusters': round(pc, 4), 'share_of_all_clusters_ci': [round(rc[124], 4), round(rc[4874], 4)],
        'share_of_all_works': round(pw, 4), 'share_of_all_works_ci': [round(rw[124], 4), round(rw[4874], 4)],
        'latin_works_1400_1700_section510': 266593,
        'N_works_1400_1700_extrapolated': round(266593 * pw), 'N_works_1400_1700_extrapolated_ci': [round(266593 * rw[124]), round(266593 * rw[4874])],
        'display': f"clusters {100 * pc:.2f}% [{100 * rc[124]:.2f}–{100 * rc[4874]:.2f}]; works {100 * pw:.2f}% [{100 * rw[124]:.2f}–{100 * rw[4874]:.2f}]; 1400-1700 {round(266593 * pw):,} [{round(266593 * rw[124]):,}–{round(266593 * rw[4874]):,}]",
        'note': 'N = translated, same_work, origin N, Opus era renaissance_early_modern; works = 1/k units over m/k (Sonnet cluster audit)'}
    # Single-reader sensitivity (Fable review, point 12). Sonnet re-read only agy's positives and a probe of
    # agy's negatives; the probe's finds are already in the count above. Scale the probe's find rate to the
    # unprobed negatives (each missed unit given the mean 1/k of the N positives) to show what a full second
    # read could add. Wilson 95% on the probe rate.
    st = json.load(open(R832))['status']['latin']
    neg, probed, found = st['agy_negatives'], st['probed_negatives_read'], st['confirmed_N_agy_missed_probe']
    zz = 1.96; ph = found / probed
    cen = (ph + zz * zz / (2 * probed)) / (1 + zz * zz / probed)
    hw = zz * math.sqrt(ph * (1 - ph) / probed + zz * zz / (4 * probed * probed)) / (1 + zz * zz / probed)
    unprobed = neg - probed
    meank = sum(1 / u[0] for u in units if u[3]) / trn
    denw = sum(u[1] / u[0] for u in units)
    def scaled(rate):
        return round(266593 * (sum(1 / u[0] for u in units if u[3]) + unprobed * rate * meank) / denw)
    out['new_sample_832_single_reader_sensitivity'] = {
        'agy_negatives': neg, 'probed': probed, 'N_found_in_probe': found, 'unprobed_negatives': unprobed,
        'probe_rate': round(ph, 4), 'probe_rate_wilson95': [round(cen - hw, 4), round(cen + hw, 4)],
        'expected_missed_N_clusters': round(unprobed * ph, 1),
        'expected_missed_N_clusters_95': [round(unprobed * (cen - hw), 1), round(unprobed * (cen + hw), 1)],
        'N_works_1400_1700_if_scaled': scaled(ph),
        'N_works_1400_1700_if_scaled_95': [scaled(cen - hw), scaled(cen + hw)],
        'display': f"{round(unprobed * ph, 1)} [{round(unprobed * (cen - hw), 1)}–{round(unprobed * (cen + hw), 1)}] missed clusters; {scaled(ph):,} [{scaled(cen - hw):,}–{scaled(cen + hw):,}] works",
        'note': 'not used in the headline; a sensitivity for the single full reader on the #832 Latin sample'}
    out['new_sample_832_latin_works_bootstrap_draws'] = [round(266593 * x) for x in rw]

od = os.path.join(EVAL, 'translation-gap-paper-954')
os.makedirs(od, exist_ok=True)
# --out PATH (#1006): write elsewhere, e.g. with --r832 results-1006.json --t832 <full second-search dir>
OUTF = sys.argv[sys.argv.index('--out') + 1] if '--out' in sys.argv else os.path.join(od, 'latin-share-reconcile.json')
json.dump(out, open(OUTF, 'w'), indent=1, ensure_ascii=False)
print(json.dumps(out, indent=1))
