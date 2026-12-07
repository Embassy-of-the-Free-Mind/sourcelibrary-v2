#!/usr/bin/env python3
"""The #832 pace restated in the paper's units, plus two sensitivities the hostile review asked for.

PRIOR ART: scripts/analysis/pace-supplement-estimate.mjs (#832) computes the rates and their bootstrap
intervals; this does NOT re-estimate them. It reads results-832.json and recapture-832.json and changes only
what the paper needs changed:
  1. Latin years-to-finish with the stock from the verdict chain the paper uses (Opus chain, new sample:
     results-832 ren_share.origin_N.new_only.works_ren_untranslated) instead of the §5 stock (105,616).
     The stock is fixed in #832's bootstrap, so the years interval is stock / the rate's interval.
  2. Vernacular years-to-finish in the unit the rate is in: non-issue graph works (#832's vernacular
     substrata are the #783 non-issue frames, and every vernacular recent has k = 1), minus #783's
     capture-adjusted N in graph works. #832 used 540,271 (all graph works, issues in, minus 8,607).
  3. Scenario years at +3% / +5% a year: T = ln(1 + g*S/r) / ln(1 + g).
  4. Weak-recent sensitivity (point only): remove named new-sample recents whose fit to "a published
     English translation of the work" a reader may dispute, and subtract their expansion-weighted units.
Output: eval-data/translation-gap-paper-954/pace-restated.json.
#1006: --results FILE --recap FILE --out FILE read another estimate (e.g. results-1006.json, the full second search)
and write elsewhere; with no flags it reads #832's files and writes the file above, unchanged.
"""
import json, math, os, sys

EV = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'eval-data')
def opt(k, d):
    return sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
R = json.load(open(opt('--results', os.path.join(EV, 'pace-supplement-832', 'results-832.json'))))
RC = json.load(open(opt('--recap', os.path.join(EV, 'pace-supplement-832', 'recapture-832.json'))))
YEARS = 46
WEAK = {
    'L0536': 'one-sheet riddle, translated inside a monograph (Schiltz 2015)',
    'L0615': "More's letter to Brixius, translated as an appendix (Yale CW 3/2, 1984)",
    'L1950': 'first-edition year not confirmed (1994 given; a 2011 reprint confirmed)',
    'ITS0039': 'libretto in a CD booklet, translator unnamed',
    # #1006: two of the five recents the full second search added (absent from results-832, so #832's output is unchanged)
    'L1112': 'Mass proper on a blog, translator unattributed (Rorate Caeli 2020)',
    'L1881': 'disputation translated in an online-only journal (Studium Journal 2010)',
}

def scen(S, r, g):
    return math.log(1 + g * S / r) / math.log(1 + g)

out = {'generated': '2026-11-25', 'issue': 954, 'about': __doc__.strip().split('\n')[0]}
lat = R['strata']['latin']['after']
S_lat = R['ren_share']['origin_N']['new_only']['works_ren_untranslated']
r, (lo, hi) = lat['per_year'], lat['per_year_ci']
out['latin_832'] = {
    'per_year': round(r, 1), 'per_year_ci': [round(lo, 1), round(hi, 1)],
    'stock_opus_chain': round(S_lat), 'stock_section5_used_by_832': lat['untranslated'],
    'years_to_finish': round(S_lat / r), 'years_to_finish_ci': [round(S_lat / hi), round(S_lat / lo)],
    'scenario_g3_years': round(scen(S_lat, r, 0.03)), 'scenario_g5_years': round(scen(S_lat, r, 0.05))}

ver = R['strata']['vernacular']['after']
vsubs = RC['strata']['vernacular']['substrata']
pool_nonissue = sum(s['pool'] for s in vsubs)
N_graph_783 = 8607  # #783 capture-adjusted five-language N, graph works (2026-11-23-vernacular-translation-share-n1000-783.md)
S_ver = pool_nonissue - N_graph_783
r, (lo, hi) = ver['per_year'], ver['per_year_ci']
out['vernacular_832'] = {
    'per_year': round(r, 1), 'per_year_ci': [round(lo, 1), round(hi, 1)],
    'nonissue_graph_frame': pool_nonissue, 'stock_nonissue_graph_works': S_ver,
    'stock_used_by_832': ver['untranslated'],
    'years_to_finish': round(S_ver / r), 'years_to_finish_ci': [round(S_ver / hi), round(S_ver / lo)]}

# weak-recent sensitivity
def drop(stratum, base):
    removed, minus = [], 0.0
    for s in RC['strata'][stratum]['substrata']:
        w = 1 if s.get('census') else s['pool'] / s['n']
        for u in s['units']:
            if u['key'] in WEAK and not u.get('in_E') and 1980 <= u['year'] <= 2025:
                minus += w * u['unit'] / YEARS
                removed.append({'key': u['key'], 'why': WEAK[u['key']], 'unit': round(u['unit'], 3),
                                'weight': round(w, 2), 'per_year': round(w * u['unit'] / YEARS, 2)})
    return {'removed': removed, 'per_year_without': round(base - minus, 1), 'per_year_with': round(base, 1)}
out['weak_recents_latin'] = drop('latin', lat['per_year'])
out['weak_recents_vernacular'] = drop('vernacular', ver['per_year'])
od = os.path.join(EV, 'translation-gap-paper-954')
json.dump(out, open(opt('--out', os.path.join(od, 'pace-restated.json')), 'w'), indent=1, ensure_ascii=False)
print(json.dumps(out, indent=1))
