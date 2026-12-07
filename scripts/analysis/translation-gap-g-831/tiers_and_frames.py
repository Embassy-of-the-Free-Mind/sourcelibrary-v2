"""#831 parts 2 and 3: the share of each literature in English, in three numerator tiers, under three periodical policies.

Tiers (the fullest English of each confirmed positive, from the Opus type read):
  any       any English the Opus check confirmed (complete, abridged or partial);
  complete  a complete translation exists (complete_modern or complete_pre1900; Chinese: complete_* types);
  modern    a complete translation published 1900 or later exists (complete_modern; Chinese: complete_* with best_year
            >= 1900), scholarly or not.
  any_opus  (Latin only) 'any' less the web positives the Opus type read could not confirm (X / uncertain).
Origin classes: N (composed in the language), NV (N + the edition translates a third-language work that exists in English),
all (N + V + E).

Periodical policies (vernaculars; Italian and Spanish have 1 and 5 issues, so they barely move):
  issue     the #783 frames: each newspaper issue is a work;
  title     (a) one work per periodical title: the issues leave the frame and their titles come in. Titles are counted
            over the whole work graph by periodical-titles.mjs under #783's title key (four content words; three words as a
            sensitivity check). Translated titles: the distinct translated titles seen in the sample, or the
            Horvitz-Thompson estimate (each sampled translated issue counts (issues / sampled issues) / its title's issue
            count), whichever is larger;
  excluded  (b) periodicals leave the frame.

Shares: raw k/n with a Wilson 95% interval, times the frame; capture-adjusted as #783's translation-share-two-instrument.mjs
(Chapman per stratum, issues and the rest, Sonnet's subsample read scaling Gemini's finds in the issue stratum, strata
weighted to the frame) with a bootstrap over works within strata (4,000 reps, seed 831).

PRIOR ART: scripts/analysis/translation-share-two-instrument.mjs (#783, PR #807): the capture adjustment ported line for
line (strat/capture/adj); it reads the per-work verdict files from scripts/output, which live only on the box that ran
#783, so this port reads its row dump (rows-783.jsonl, the #785 job) instead. Checked: the port reproduces #783's
published adjusted points (see the 'check_783' block in the output). scripts/analysis/siku-census-estimate.mjs (#784,
Chinese shares); scripts/analysis/catalogue-instrument-785/cr_fit.py (Latin strata and weights).

Usage: python3 -I tiers_and_frames.py --rows rows-783.jsonl --sample sample-785.jsonl --types <dir of <lang>-opus-type.jsonl>
         --titles periodical-titles.json --zh-types translation-types.json --zh-final siku-final-verdicts.jsonl
         [--latin latin-origin-type.jsonl --latin-works works.jsonl] --out tiers.json
"""
import json, sys, re, math, random, unicodedata
from collections import Counter, defaultdict

A = sys.argv
arg = lambda k, d=None: A[A.index('--' + k) + 1] if '--' + k in A else d
readj = lambda p: [json.loads(l) for l in open(p) if l.strip()]
FRAMES = {'german': (221931, 69646), 'french': (124168, 17599), 'italian': (68819, 1), 'spanish': (59582, 5), 'dutch': (74378, 20958)}
LANGS = list(FRAMES)
B = 4000
rng = random.Random(831)


def wilson(k, n, z=1.96):
    if not n: return None
    p = k / n; d = 1 + z * z / n; c = (p + z * z / (2 * n)) / d; h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return {'k': k, 'n': n, 'p': p, 'lo': max(0.0, c - h), 'hi': min(1.0, c + h)}


def q(xs, p):
    s = sorted(xs); return s[min(len(s) - 1, int(p * len(s)))]


def titlekey(t, n=4):  # #783 titleKey, ported
    t = unicodedata.normalize('NFD', str(t or '').lower()); t = ''.join(c for c in t if not unicodedata.combining(c))
    t = re.sub(r'[^a-z ]+', ' ', t)
    return ' '.join([x for x in t.split() if len(x) > 2 and not re.fullmatch(r'[ivxlcdm]+', x) and x not in ('num', 'nro', 'anno')][:n])


# ---------- vernaculars
S = {r['key']: r for r in readj(arg('sample'))}
rows = [r for r in readj(arg('rows'))]
TYPES = {}
for L in LANGS:
    for r in readj(f"{arg('types')}/{L}-opus-type.jsonl"):
        if r.get('translation_verdict') and r['translation_verdict'] != 'FAIL': TYPES[r['key']] = r
for r in rows:
    s = S[r['key']]; r['issue'] = bool(s.get('periodical_issue')); r['title'] = s.get('title')
# issues whose tag was propagated by title (#783 one rule per title) take the type of that title's typed issue
by_title = {}
for r in rows:
    if r['issue'] and r['final'] == 'translated' and r['key'] in TYPES: by_title[(r['lang'], titlekey(r['title']))] = TYPES[r['key']]
for r in rows:
    t = TYPES.get(r['key'])
    if t is None and r['issue'] and r['final'] == 'translated': t = by_title.get((r['lang'], titlekey(r['title'])))
    r['type'] = t

def tier_ok(r, tier):
    if r['final'] != 'translated' or not r['origin'] or r['origin'] == 'X': return False
    if tier == 'any': return True
    t = r['type'] or {}
    if t.get('translation_verdict') == 'untranslated': return False  # the type reader could not find the English again
    if tier == 'complete': return t.get('translation_type') in ('complete_modern', 'complete_pre1900')
    if tier == 'modern': return t.get('translation_type') == 'complete_modern'
CLS = {'N': lambda r: r['origin'] == 'N', 'NV': lambda r: r['origin'] in ('N', 'V'), 'all': lambda r: True}


def chapman(n1, n2, m): return (n1 + 1) * (n2 + 1) / (m + 1) - 1


def capture(rs, sel):
    P = [r for r in rs if sel(r)]
    n1 = sum(r['gemini'] == 'translated' for r in P); n2 = sum(r['sonnet'] == 'translated' for r in P)
    m = sum(r['gemini'] == 'translated' and r['sonnet'] == 'translated' for r in P)
    return len(P), chapman(n1, n2, m)


def strat(rs, sel):
    if not rs: return 0.0
    obs_c, nhat = capture([r for r in rs if r['sonnet']], sel)
    obs = sum(sel(r) for r in rs)
    return obs * (nhat / obs_c if obs_c else 1) / len(rs)


def resample(xs): return [xs[int(rng.random() * len(xs))] for _ in xs]


out = {'vernacular': {}, 'check_783': {}}
titles = json.load(open(arg('titles')))
for L in LANGS:
    POOL, ISS = FRAMES[L]
    wp = [r for r in rows if r['lang'] == L and r['final'] != 'unsure']
    wpx = [r for r in wp if not r['issue']]; wpi = [r for r in wp if r['issue']]
    wIss = ISS / POOL
    T4, T3 = titles[L]['titles_k4'], titles[L]['titles_k3']
    tsize = {t['key']: t['issues'] for t in titles[L]['top']}
    res = {'pool': POOL, 'issues': ISS, 'titles_k4': T4, 'titles_k3': T3, 'well_posed': len(wp), 'well_posed_non_issue': len(wpx),
           'issues_in_sample': len(wpi), 'untyped_positives': [r['key'] for r in wp if r['final'] == 'translated' and not r['type']],
           'type_reader_dissent': [r['key'] for r in wp if r['final'] == 'translated' and (r['type'] or {}).get('translation_verdict') == 'untranslated'],
           'cells': {}}
    for tier in ('any', 'complete', 'modern'):
        for c, cf in CLS.items():
            sel = lambda r, tier=tier, cf=cf: tier_ok(r, tier) and cf(r)
            k = sum(sel(r) for r in wp); kx = sum(sel(r) for r in wpx)
            raw = wilson(k, len(wp)); rawx = wilson(kx, len(wpx))
            adj = (1 - wIss) * strat(wpx, sel) + wIss * strat(wpi, sel); adjx = strat(wpx, sel)
            d, dx = [], []
            for _ in range(B):
                x, xi = resample(wpx), resample(wpi) if wpi else []
                sx = strat(x, sel); dx.append(sx); d.append((1 - wIss) * sx + wIss * strat(xi, sel))
            # (a) per title: translated titles seen in the sample, or Horvitz-Thompson, whichever is larger
            pos_iss = [r for r in wpi if sel(r)]
            seen = {titlekey(r['title']) for r in pos_iss}
            ht = sum((ISS / len(wpi)) / tsize.get(titlekey(r['title']), 1) for r in pos_iss) if wpi else 0.0
            tt = max(len(seen), ht)
            nonissue = POOL - ISS
            cell = {
                'issue': {'raw': raw, 'raw_works': [raw['p'] * POOL, raw['lo'] * POOL, raw['hi'] * POOL],
                          'adj': [adj, q(d, .025), q(d, .975)], 'adj_works': [adj * POOL, q(d, .025) * POOL, q(d, .975) * POOL]},
                'excluded': {'frame': nonissue, 'raw': rawx, 'raw_works': [rawx['p'] * nonissue, rawx['lo'] * nonissue, rawx['hi'] * nonissue],
                             'adj': [adjx, q(dx, .025), q(dx, .975)], 'adj_works': [adjx * nonissue, q(dx, .025) * nonissue, q(dx, .975) * nonissue]},
                'title': {'frame': nonissue + T4, 'frame_k3': nonissue + T3, 'translated_titles': tt, 'translated_titles_seen': sorted(seen),
                          'adj_works': [adjx * nonissue + tt, q(dx, .025) * nonissue + tt, q(dx, .975) * nonissue + tt]},
            }
            cell['title']['adj'] = [w / (nonissue + T4) for w in cell['title']['adj_works']]
            cell['title']['adj_k3'] = [w / (nonissue + T3) for w in cell['title']['adj_works']]
            res['cells'][f'{tier}/{c}'] = cell
    out['vernacular'][L] = res
    # the port must reproduce #783's adjusted points for any (all origins), NV and N
    out['check_783'][L] = {c: round(res['cells'][f'any/{c}']['issue']['adj'][0] * POOL) for c in CLS}
    print(L, 'check vs #783 (adj works):', out['check_783'][L], '| untyped', res['untyped_positives'], '| dissent', res['type_reader_dissent'])

# ---------- Chinese (#784): Zongmu frame 10,254; translated = complete or substantial, partial-only reported separately
ZH_FRAME = 10254
zt = {r['key']: r for r in json.load(open(arg('zh-types')))['rows']}
zf = readj(arg('zh-final'))
zwp = [r for r in zf if r['final'] in ('translated', 'not_found')]
def zsel(tier):
    def f(r):
        t = zt.get(r['key'])
        if tier == 'partial_or_more': return r['final'] == 'translated' or bool(t and t['tag'] == 'partial')
        if r['final'] != 'translated': return False
        if tier == 'any': return True
        ty = (t or {}).get('type', '')
        if tier == 'complete': return ty.startswith('complete')
        if tier == 'modern': return ty.startswith('complete') and ((t or {}).get('best_year') or 0) >= 1900
        return False
    return f
zh = {'frame': ZH_FRAME, 'well_posed': len(zwp), 'cells': {}}
for tier in ('any', 'complete', 'modern', 'partial_or_more'):
    sel = zsel(tier); k = sum(sel(r) for r in zwp); w = wilson(k, len(zwp))
    P = [r for r in zwp if sel(r) and r['final'] == 'translated']
    n1 = sum(r['agy'] == 'translated' for r in P); n2 = sum(r['sonnet'] == 'translated' for r in P); m = sum(r['agy'] == 'translated' and r['sonnet'] == 'translated' for r in P)
    scale = chapman(n1, n2, m) / len(P) if P and tier != 'partial_or_more' else 1.0
    zh['cells'][tier] = {'raw': w, 'raw_works': [w['p'] * ZH_FRAME, w['lo'] * ZH_FRAME, w['hi'] * ZH_FRAME], 'capture_scale': scale,
                         'adj_works': [w['p'] * ZH_FRAME * scale, w['lo'] * ZH_FRAME * scale, w['hi'] * ZH_FRAME * scale]}
out['chinese'] = zh

# ---------- Latin (n=1,000, two strata, pool-weighted; #831 Opus origin + type read)
if arg('latin'):
    LT = {r['key']: r for r in readj(arg('latin')) if r.get('translation_verdict') not in (None, 'FAIL')}
    LW = [r for r in readj(arg('latin-works')) if r['lang'] == 'latin' and r['final'] != 'unsure']
    POOLS = {'translated': 6744, 'gap': 158737}
    def lt_ok(r, tier, cls):
        if r['final'] != 'translated': return False
        t = LT.get(r['key'], {})
        # As the vernaculars: 'any' keeps the panel's final verdict and the build_works origin (Opus V/E wins, else the
        # era rule); an Opus X (the type reader could not find the English again) is a dissent, counted in 'any_opus'
        # and the typed tiers only.
        o = t.get('origin') if t.get('origin') in ('V', 'E') else r['origin']
        if cls == 'N' and o != 'N': return False        # Renaissance-composed, English made from this Latin
        if cls == 'NA' and o not in ('N', 'A'): return False  # all print, English made from this Latin
        if tier == 'any': return True
        if t.get('origin') == 'X': return False
        if tier == 'any_opus': return t.get('translation_verdict') == 'translated'
        if t.get('translation_verdict') != 'translated': return False
        ty = t.get('translation_type')
        if tier == 'complete': return ty in ('complete_modern', 'complete_pre1900')
        if tier == 'modern': return ty == 'complete_modern'
    lat = {'pools': POOLS, 'n': {s: sum(r['stratum'] == s for r in LW) for s in POOLS}, 'opus_read': len(LT),
           'opus_origin_on_web_positives': dict(Counter(LT[r['key']].get('origin') for r in LW if r['final'] == 'translated' and r['key'] in LT and not r.get('added_by'))),
           'opus_verdict_on_web_positives': dict(Counter(LT[r['key']].get('translation_verdict') for r in LW if r['final'] == 'translated' and r['key'] in LT and not r.get('added_by'))),
           'cells': {}}
    tot = sum(POOLS.values())
    def lshare(rs, sel):
        return sum(POOLS[s] / tot * (sum(sel(r) for r in rs if r['stratum'] == s) / max(1, sum(r['stratum'] == s for r in rs))) for s in POOLS)
    by_s = {s: [r for r in LW if r['stratum'] == s] for s in POOLS}
    for tier in ('any', 'any_opus', 'complete', 'modern'):
        for cls in ('N', 'NA', 'all'):
            sel = lambda r, tier=tier, cls=cls: lt_ok(r, tier, cls)
            p = lshare(LW, sel); d = []
            for _ in range(B):
                d.append(lshare([r for s in POOLS for r in resample(by_s[s])], sel))
            # two-source capture per stratum (A gemini, B claude), as cr_fit's Chapman column
            adj = 0.0
            for s in POOLS:
                rs = by_s[s]; P = [r for r in rs if sel(r)]
                n1 = sum(bool(r['A']) for r in P); n2 = sum(bool(r['B']) for r in P); m = sum(bool(r['A']) and bool(r['B']) for r in P)
                sc = chapman(n1, n2, m) / len(P) if P else 1.0
                adj += POOLS[s] / tot * len(P) / len(rs) * sc
            lat['cells'][f'{tier}/{cls}'] = {'k': {s: sum(sel(r) for r in by_s[s]) for s in POOLS}, 'share': [p, q(d, .025), q(d, .975)], 'chapman_share': adj}
    out['latin'] = lat
json.dump(out, open(arg('out'), 'w'), indent=1)
