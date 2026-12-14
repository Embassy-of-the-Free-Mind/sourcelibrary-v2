# Step 4c of #2111: the aggregate series behind the /articles/what-has-reached-english chart (moved from english-translation-over-time in #2119).
# PRIOR ART: estimate.py (this job) makes est.json; this only reshapes it into decade x group rows. Aggregates only
# (no WorldCat records), so it may live in the public repo (OCLC terms).
#
# editions[g]: est.json decades[d].lang.editions[g] (the estimator's own split).
# first[g]:    the decade's first-English total, split across languages in proportion to works[g] x the era's
#              first-English share for g (era 'all' when that cell has n < 8), rescaled to the decade total; the
#              Bible gets none (its first English predates print, and the estimator leaves it out of 'first'). The
#              estimator's own per-language 'first' uses one pooled ratio for every language; this split lets Greek
#              (mostly re-translations) and Arabic (mostly new) differ, while the decade total stays the estimator's.
# ours:        our live works by source language (ours.json, 2026-12-10); first = works x (1 - any English share) from
#              #2094's weighted.json (languages it did not sample use its 'Other' row).
# Usage: python3 -I chart-data.py <job_scratch_dir> <out.json>
import json, sys
B, OUT = sys.argv[1], sys.argv[2]
est = json.load(open(f'{B}/est.json'))
ours = json.load(open(f'{B}/ours.json'))
w = json.load(open(f'{B}/ops/weighted.json'))['res']
# #2119: Latin uses #2121's two samples combined (40 of 265 with any English), as Derek asked on #2119,
# in place of #2094's first sample alone (14 of 115).
w['Latin'] = [40 / 265, 27 / 265, 265]

LANG_GROUPS = [  # chart series, in fixed colour order; 'oth' is the gray remainder
    ('la', 'Latin', ['la']), ('grc', 'Greek', ['grc']), ('fr', 'French', ['fr']), ('de', 'German', ['de']),
    ('it', 'Italian', ['it']), ('es', 'Spanish', ['es']),
    ('east', 'Arabic, Hebrew, Chinese, Sanskrit', ['ar', 'he', 'zh', 'sa']),
    ('oth', 'Other (and the Bible)', ['oth', 'bible']),
]
SUBJ_GROUPS = [
    ('rel', 'Religion', ['rel']), ('cls', 'Greek and Latin classics', ['cls']), ('occ', 'Esoteric and occult', ['occ']),
    ('sci', 'Science and medicine', ['sci']), ('phi', 'Philosophy', ['phi']), ('lit', 'Literature', ['lit']),
    ('his', 'History and travel', ['his']), ('oth', 'Other', ['oth']),
]
def era(d):
    return 'pre-1700' if d < 1700 else '1700-1849' if d < 1850 else '1850-1949' if d < 1950 else '1950-2029'
FS = est['first_share_of_works']
def share(d, key):
    c = FS.get(f'{era(d)}|{key}')
    if not c or c['n'] < 8: c = FS[f'{era(d)}|all']
    return c['share']

def split(dec, kind, groups, prefix=''):
    x = dec[kind]
    ed = {g: sum(x['editions'].get(m, 0) for m in ms) for g, _, ms in groups}
    raw = {g: sum(x['works'].get(m, 0) * share(int(d), prefix + m) for m in ms if m != 'bible') for g, _, ms in groups}
    s = sum(raw.values()) or 1
    ft = x['first']['_total'][0]
    fi = {g: round(raw[g] / s * ft) for g in raw}
    return ed, fi

decades = []
for d, dec in est['decades'].items():
    led, lfi = split(dec, 'lang', LANG_GROUPS)
    sed, sfi = split(dec, 'subj', SUBJ_GROUPS, 's:')
    decades.append({
        'decade': int(d),
        'editions': {'total': dec['lang']['editions']['_total'], 'lang': led, 'subj': sed},
        'first': {'total': dec['lang']['first']['_total'], 'lang': lfi, 'subj': sfi},
        'n_sample': dec['n_sample'], 'n_translations': dec['n_A'], 'n_first_judged': dec['n_first_judged'],
    })

OURS_MAP = {'Latin': 'la', 'Greek': 'grc', 'Ancient Greek': 'grc', 'French': 'fr', 'German': 'de', 'Italian': 'it',
            'Spanish': 'es', 'Arabic': 'east', 'Hebrew': 'east', 'Chinese': 'east', 'Classical Chinese': 'east',
            'Sanskrit': 'east'}
W_MAP = {'Latin': 'Latin', 'German': 'German', 'Chinese': 'Chinese', 'Classical Chinese': 'Chinese', 'French': 'French',
         'Greek': 'Greek', 'Ancient Greek': 'Greek', 'Tibetan': 'Tibetan', 'Dutch': 'Dutch', 'Italian': 'Italian'}
o_w = {g: 0 for g, _, _ in LANG_GROUPS}; o_f = {g: 0.0 for g, _, _ in LANG_GROUPS}
for lang, n in ours['by_lang'].items():
    g = OURS_MAP.get(lang, 'oth')
    anyen = w[W_MAP.get(lang, 'Other')][0]
    o_w[g] += n; o_f[g] += n * (1 - anyen)
o_f = {g: round(v) for g, v in o_f.items()}

json.dump({
    'at': est['at'], 'source': 'WorldCat Search API v2 (brief bibs), sampled per decade and judged; #2111',
    'groups': {'lang': [[g, l] for g, l, _ in LANG_GROUPS], 'subj': [[g, l] for g, l, _ in SUBJ_GROUPS]},
    'decades': decades,
    'ours': {'label': 'Source Library, 2024 to 2026', 'works': sum(o_w.values()), 'first': sum(o_f.values()),
             'lang_works': o_w, 'lang_first': o_f},
}, open(OUT, 'w'), indent=1)
print('ours', sum(o_w.values()), sum(o_f.values()), o_f)
for r in decades[::5]: print(r['decade'], r['editions']['total'][0], r['first']['total'][0], r['first']['lang'])
