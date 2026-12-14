# Step 2c of #2111: per-decade series of English translations of pre-1800 works, by source language and subject,
# as records, editions, works and FIRST English translations, with bootstrap CIs.
# PRIOR ART: the 2026-12-10 first pass (ops research/translation-coverage-2026-12/: decade counts x a century share from
# universe-sample.json) — this replaces its share with a per-decade judged sample of the same signal, divides by the
# signal's measured recall, and adds the edition/work/first-English weights from first-english.mjs + the Opus judge.
#
# Estimator, per decade d (N = signal records in d, n = sampled records, each drawn uniformly at random):
#   records[g] = N/n * sum_i I(A_i, g_i = g) / recall(era)
#   editions[g] = records[g] * mean_F(1/d_i)    works[g] = records[g] * mean_F(1/k_i)
#   first[g]   = records[g] * mean_F(is_first_i / k_i)   (Bible excluded: its first English predates print)
# where F = the judged subsample of A rows in d (k = signal records of that work in d, d = in the record's year).
# Shares and ratios are pooled over a 3-decade window (d-10..d+10; ~150 records, ~35 judged works) and over languages;
# the decade's own N sets the level. Per-language first-English SHARES are reported by era, where n allows. Bootstrap: slots and F resampled within decade, recall drawn from its Beta.
# Usage: python3 -I estimate.py <job_scratch_dir> <out.json>
import json, sys, glob, random, os, re, collections
B, OUT = sys.argv[1], sys.argv[2]
REPS = 2000
rng = random.Random(2111)
LANGS = ['la', 'grc', 'bible', 'fr', 'de', 'it', 'es', 'ar', 'he', 'zh', 'sa', 'oth']
SUBJ = ['rel', 'cls', 'occ', 'sci', 'phi', 'lit', 'his', 'oth']
def lg(x): return x if x in LANGS else 'oth'
def sj(x): return x if x in SUBJ else 'oth'
# Recall of kw:translated on the author frame (step 1, 146 true translations judged by Opus), pooled by era.
RECALL = [(1700, 21, 33), (1850, 31, 40), (1950, 32, 40), (9999, 20, 33)]
def era_rec(d):
    for hi, k, n in RECALL:
        if d < hi: return k, n
def era(d):
    return 'pre-1700' if d < 1700 else '1700-1849' if d < 1850 else '1850-1949' if d < 1950 else '1950-2029'
counts = json.load(open(f'{B}/sample/counts.json'))
slots = collections.defaultdict(list)
for l in open(f'{B}/sample/sample-editions.jsonl'):
    r = json.loads(l); slots[r['decade']].append(r['slot'])
cls = {}
for f in sorted(glob.glob(f'{B}/cls/out-*.jsonl')):
    for l in open(f):
        if l.strip(): r = json.loads(l); cls.setdefault(r['id'], r)
first = {}
for l in open(f'{B}/first.jsonl'):
    r = json.loads(l); first[r['id']] = r
judge = {}
for f in sorted(glob.glob(f'{B}/judge/out-*.jsonl')):
    for l in open(f):
        if l.strip(): r = json.loads(l); judge[r['id']] = r
def yr(s):
    m = re.search(r'1[4-9]\d\d|20[0-2]\d', str(s or '')); return int(m.group()) if m else None
# F rows: judged, ok, k >= 1
F = collections.defaultdict(list); drop = collections.Counter()
for i, r in first.items():
    j = judge.get(i)
    if not r.get('q'): drop['no_query'] += 1; continue
    if not r.get('k'): drop['k0'] += 1; continue
    if not j: drop['unjudged'] += 1; continue
    if not j.get('ok'): drop['not_ok'] += 1; continue
    d = r['decade']; fy = j.get('first_year')
    if fy is None: drop['no_year'] += 1; continue
    isf = 1 if fy >= d else 0   # first English in this decade (or later: the record IS the earliest)
    dd = r.get('d') or r['k']   # no year on the record: fall back to the decade count (conservative)
    # 'first' (headline) also drops a row whose judge names an earlier printed English the WorldCat list missed (169 of
    # 561 judged rows; 14 of 14 spot-checked claims were real: Ogilby 1649 Virgil, B.R. Herodotus 1584, Rowland's
    # Lazarillo 1576...). 'first_list' trusts the list alone and is an upper bound.
    isf_s = isf if not j.get('known_earlier') else 0
    F[d].append({'w': 1 / r['k'], 'e': 1 / max(1, dd), 'f': isf / r['k'], 'fs': isf_s / r['k'], 'isf': isf, 'lang': lg(cls[i].get('lang')), 'subj': sj(cls[i].get('subj'))})
decades = sorted(int(d) for d in counts if int(d) in slots and all(x in cls for x in slots[int(d)]))   # fully classified only
def point_and_ci(fn):
    pt = fn(None); bs = sorted(fn(True) for _ in range(REPS))
    return pt, bs[int(.025 * REPS)], bs[int(.975 * REPS)]
WIN = int(os.environ.get('WIN', 10))   # pool shares and ratios over decades d-WIN..d+WIN (10 = a 3-decade window)
def series(d, key, groups, boot):
    N = counts[str(d)]['ed']; W = [x for x in decades if abs(x - d) <= WIN]
    S = [(x, s) for x in W for s in slots[x] if s in cls]; Fd = [f for x in W for f in F.get(x, [])]
    Rk = {hi: (k, m) for hi, k, m in RECALL}
    if boot:
        S = [rng.choice(S) for _ in S]; Fd = [rng.choice(Fd) for _ in Fd] if Fd else Fd
        Rb = {hi: rng.betavariate(k + .5, m - k + .5) for hi, (k, m) in Rk.items()}
    else: Rb = {hi: k / m for hi, (k, m) in Rk.items()}
    def R(x): return next(Rb[hi] for hi, _, _ in RECALL if x < hi)
    mean = lambda key2: sum(f[key2] for f in Fd) / len(Fd) if Fd else None
    rat = {'records': 1, 'editions': mean('e'), 'works': mean('w'), 'first_list': mean('f'), 'first': mean('fs')}
    out = {}
    for unit, ratio in rat.items():
        if ratio is None: out[unit] = None; continue
        c = collections.Counter()
        for x, sl in S:
            r = cls[sl]
            if r.get('t') != 'A': continue
            if unit.startswith('first') and r.get('lang') == 'bible': continue   # the English Bible's first translation predates 1500
            g = lg(r.get('lang')) if key == 'lang' else (sj(r.get('subj')) if r.get('lang') != 'bible' else 'rel')
            c[g] += 1 / R(x)
        out[unit] = {g: N / len(S) * c[g] * ratio for g in groups}
    return out
res = {'at': '2026-12-10', 'reps': REPS, 'window_decades': WIN // 10, 'recall': RECALL, 'dropped_first_rows': dict(drop), 'decades': {}}
for d in decades:
    row = {'N_signal_records': counts[str(d)]['ed'], 'n_sample': len([s for s in slots[d] if s in cls]), 'n_A': sum(1 for s in slots[d] if cls.get(s, {}).get('t') == 'A'),
           'n_first_judged': len(F.get(d, [])), 'n_first_is_first': sum(x['isf'] for x in F.get(d, []))}
    for key, groups in (('lang', LANGS), ('subj', SUBJ)):
        pts = series(d, key, groups, False); bs = [series(d, key, groups, True) for _ in range(REPS)]
        row[key] = {}
        for unit in ('records', 'editions', 'works', 'first_list', 'first'):
            if pts[unit] is None: row[key][unit] = None; continue
            tot = [sum(b[unit].values()) for b in bs if b[unit]]; tot.sort()
            row[key][unit] = {g: round(pts[unit][g]) for g in groups}
            row[key][unit]['_total'] = [round(sum(pts[unit].values())), round(tot[int(.025 * len(tot))]), round(tot[int(.975 * len(tot)) - 1])]
            if key == 'lang':
                for g in groups:
                    v = sorted(b[unit][g] for b in bs if b[unit]); row[key][unit + '_ci'] = row[key].get(unit + '_ci', {})
                    row[key][unit + '_ci'][g] = [round(v[int(.025 * len(v))]), round(v[int(.975 * len(v)) - 1])]
    res['decades'][d] = row
# First-English share of works (weighted 1/k: a share of WORKS, not of records), by era and language; bootstrap CI.
grp = collections.defaultdict(list)
for d, rows in F.items():
    for x in rows:
        grp[(era(d), 'all')].append(x); grp[(era(d), x['lang'])].append(x); grp[(era(d), 's:' + x['subj'])].append(x)
def wshare(rows, key): return sum(x[key] for x in rows) / sum(x['w'] for x in rows)
res['first_share_of_works'] = {}
for (e, g), rows in sorted(grp.items()):
    bs = sorted(wshare([rng.choice(rows) for _ in rows], 'fs') for _ in range(REPS))
    res['first_share_of_works'][f'{e}|{g}'] = {'n': len(rows), 'share': round(wshare(rows, 'fs'), 3), 'ci95': [round(bs[int(.025 * REPS)], 3), round(bs[int(.975 * REPS) - 1], 3)],
                                              'share_list_upper': round(wshare(rows, 'f'), 3)}
json.dump(res, open(OUT, 'w'), indent=1)
print('decades', len(decades), 'dropped', dict(drop))
