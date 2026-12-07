#!/usr/bin/env python3
"""Are the six languages' denominators comparable? Share of each frame sample that is a translation INTO the
language, and share that is ephemeral, and the N share recomputed over originals and over original books (#1303).

PRIOR ART: combined-n.py (the headline N per language and the frame works it divides by: this keeps its counts,
split factors and Monte Carlo and only changes the denominator), split-factor-783.py (the m/k works factor over the
non-issue sampled works, reused here), latin-share-reconcile.py --t832 (the Latin #832 unit rule: k, m, N per
cluster, reused here). None of them tags the denominator works; scripts/analysis/gap-validation-*.mjs and
pace-supplement-*.mjs judge the numerator only.

Subcommands
  build    from the box: pulls the sample's USTC editions (Supabase ustc_editions, read only) unless
           $JOB_SCRATCH/editions.jsonl exists, and writes $JOB_SCRATCH/works.jsonl (titles, imprint, format,
           pagination, classes: stays on the box) plus the committed ID-only works file.
  analyze  reads only committed files (works.jsonl.gz + tags-*.jsonl[.gz] in the output directory) and writes
           tags-final.jsonl.gz, summary.json and table.md.

Frames: 'nov-783' the #783 vernacular n=1,000 per language (the headline), 'nov-832-latin' the #832 Latin 2,000
(the headline Latin), and two replications that do not enter the headline: 'june-latin' (#2684 T/G strata, weighted
T 6,744 / G 158,737) and 'nov-832-vern' (the #832 vernacular supplement). Newspaper issues are out, as in the paper.
"""
import gzip, json, math, os, random, subprocess, sys, tarfile, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
EV = os.path.join(HERE, '..', 'eval-data')
CD = os.path.join(EV, 'census-dataset-882')
OUT = os.path.join(EV, 'translation-gap-paper-954', 'denominator-composition')
SCR = os.environ.get('JOB_SCRATCH') or os.path.join(tempfile.gettempdir(), 'denominator-1303')
LANGS = ['german', 'french', 'italian', 'spanish', 'dutch', 'latin']
PRE = {'GE': 'german', 'FR': 'french', 'IT': 'italian', 'SP': 'spanish', 'DU': 'dutch'}
REN = 'renaissance_early_modern'
EPH_KINDS = ['broadsheet', 'under-8-leaves', 'thesis/disputation', 'funeral or occasional sermon',
             'ordinance/placard/edict', 'almanac', 'occasional verse', 'other']


def rjsonl(p):
    op = gzip.open if p.endswith('.gz') else open
    with op(p, 'rt') as f:
        return [json.loads(l) for l in f if l.strip()]


def latin_832_units(d):
    """The latin-share-reconcile.py --t832 rule, per key: (k, m, is_renaissance, is_N) for each well-posed cluster."""
    def rd(p):
        return {r['key']: r for r in rjsonl(p)}
    blind = json.load(open(os.path.join(d, 'frames', 'latin-blind.json')))['works']
    agy, op = rd(os.path.join(d, 'reads', 'latin-agy.jsonl')), rd(os.path.join(d, 'reads', 'latin-opus.jsonl'))
    aud = {}
    for r in rjsonl(os.path.join(d, 'reads', 'latin-cluster-audit.jsonl')):
        if not r.get('fail'):
            aud[r['key']] = (1 + len(r.get('same_work_groups') or []), max(1, r.get('member_works') or 1))
    units = {}
    for w in blind:
        f = op.get(w['key']) or agy.get(w['key'])
        if not f or f.get('relationship') == 'container' or f.get('translation_verdict') not in ('translated', 'untranslated'):
            continue
        k, m = aud.get(w['key'], (1, 1))
        isren = f.get('composition_era') == REN
        units[w['key']] = {'k': k, 'm': m, 'renaissance': isren,
                           'n_positive': isren and f['translation_verdict'] == 'translated' and f.get('relationship') == 'same_work' and f.get('origin') == 'N'}
    return units


def build():
    os.makedirs(SCR, exist_ok=True); os.makedirs(OUT, exist_ok=True)
    works = []
    for r in rjsonl(os.path.join(CD, 'vernacular-ustc-ids.jsonl.gz')):
        works.append({'key': r['key'], 'frame': 'nov-783', 'language': r['language'], 'newspaper': bool(r['newspaper']),
                      'ustc_sns': [x for x in (r['ustc_sns'] or []) if x]})
    for r in rjsonl(os.path.join(CD, 'vernacular-832-ustc-ids.jsonl.gz')):
        works.append({'key': r['key'], 'frame': 'nov-832-vern', 'language': r['language'], 'newspaper': False,
                      'ustc_sns': [x for x in (r['ustc_sns'] or []) if x]})
    for fn, fr in (('latin-ustc-sns.json', 'june-latin'), ('latin-832-ustc-sns.json', 'nov-832-latin')):
        for k, v in json.load(open(os.path.join(CD, fn)))['sns'].items():
            works.append({'key': k, 'frame': fr, 'language': 'latin', 'newspaper': False, 'ustc_sns': [x for x in v if x]})
    # N positives and work-split factors
    pos = {p['key']: p['origin'] for p in rjsonl(os.path.join(EV, 'translation-share-positives-783.jsonl'))}
    km = {}
    for lang in PRE.values():
        for r in rjsonl(os.path.join(EV, f'work-split-786-{lang}.jsonl')):
            km[r['key']] = (r.get('k') or 1, r.get('m') or 1, bool(r.get('periodical_issue')))
    t832 = os.path.join(SCR, 't832')
    if not os.path.isdir(os.path.join(t832, 'reads')):
        os.makedirs(t832, exist_ok=True)
        with tarfile.open(os.path.join(EV, 'pace-supplement-832', 'sample-and-verdicts.tar.gz')) as t:
            t.extractall(t832, filter='data')
    lu = latin_832_units(t832)
    june = {r['key']: r for r in json.load(open(os.path.join(EV, 'gap-validation-n250-results.json')))['rows']}
    for w in works:
        if w['frame'] == 'nov-783':
            k, m, iss = km[w['key']]
            if iss != w['newspaper']:
                sys.exit(f"newspaper flag disagrees with work-split-786 for {w['key']}")
            w.update(k=k, m=m, origin_783=pos.get(w['key']), n_positive=pos.get(w['key']) == 'N')
        elif w['frame'] == 'nov-832-latin':
            u = lu.get(w['key'])
            w.update(well_posed=u is not None, **({'k': u['k'], 'm': u['m'], 'renaissance': u['renaissance'], 'n_positive': u['n_positive']} if u else {}))
        elif w['frame'] == 'june-latin':
            j = june.get(w['key'])
            w.update(stratum=w['key'][0], era=j and j['era'], consensus=j and j['consensus'])
    # USTC editions
    ep = os.path.join(SCR, 'editions.jsonl')
    if not os.path.exists(ep):
        sns = sorted({s for w in works for s in w['ustc_sns']})
        open(os.path.join(SCR, 'sns.txt'), 'w').write('\n'.join(map(str, sns)))
        cols = ('sn,type,author_1,author_role_1,author_2,title,imprint,place,country,year,format,pagination,signatures,'
                'classification_1,classification_2,classification_3,classification_4,language_1,language_2,language_3,language_4')
        # one transaction: the pooler (transaction mode) keeps the temp table on one backend, and it drops at commit
        sql = (f"begin;\ncreate temp table s{os.getpid()}(sn int) on commit drop;\n\\copy s{os.getpid()} from '{SCR}/sns.txt'\n"
               f"\\copy (select row_to_json(t) from (select {', '.join('e.' + c for c in cols.split(','))} from ustc_editions e join s{os.getpid()} using(sn)) t) to '{ep}' with (format csv, quote e'\\x01', delimiter e'\\x02')\ncommit;\n")
        if subprocess.run(['psql', os.environ['SUPABASE_DB_URL'], '-q', '-v', 'ON_ERROR_STOP=1'], input=sql, text=True).returncode:
            sys.exit('psql failed (the URL is not printed)')
    ed = {e['sn']: e for e in rjsonl(ep)}
    miss = [s for w in works for s in w['ustc_sns'] if s not in ed]
    cov = {'editions': len(ed), 'missing_sns': len(miss),
           'format_filled': sum(1 for e in ed.values() if e.get('format')),
           'pagination_filled': sum(1 for e in ed.values() if (e.get('pagination') or '').strip())}
    for w in works:
        w['editions'] = [ed[s] for s in w['ustc_sns'] if s in ed]
    with open(os.path.join(SCR, 'works.jsonl'), 'w') as f:
        for w in works:
            f.write(json.dumps(w, ensure_ascii=False) + '\n')
    keep = ('key', 'frame', 'language', 'newspaper', 'ustc_sns', 'k', 'm', 'origin_783', 'n_positive', 'well_posed',
            'renaissance', 'stratum', 'era', 'consensus')
    with gzip.open(os.path.join(OUT, 'works.jsonl.gz'), 'wt') as f:
        for w in works:
            f.write(json.dumps({k: w[k] for k in keep if k in w}) + '\n')
    print(json.dumps(cov))
    json.dump(cov, open(os.path.join(SCR, 'coverage.json'), 'w'))


# ---------------------------------------------------------------- analyze
def wilson(x, n, z=1.96):
    if not n:
        return [None, None]
    p = x / n; d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d; h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return [round(c - h, 4), round(c + h, 4)]


def pct(xs, q):
    xs = sorted(xs)
    return xs[int(q * (len(xs) - 1))]


def analyze():
    works = {(w['frame'], w['key']): w for w in rjsonl(os.path.join(OUT, 'works.jsonl.gz'))}

    def tags(name):
        for p in (os.path.join(OUT, f'tags-{name}.jsonl'), os.path.join(OUT, f'tags-{name}.jsonl.gz')):
            if os.path.exists(p):
                return {(r['frame'], r['key']): r for r in rjsonl(p)}
        return {}
    FIRST = os.environ.get('FIRST_PASS', 'haiku')   # 'flash' when the agy Gemini pools allow it (denominator-tag.mjs)
    A, B, T, O = tags(f'{FIRST}-a'), tags(f'{FIRST}-b'), tags('sonnet-tiebreak'), tags('opus-check')
    yn = lambda v: v if v in ('yes', 'no', 'unclear') else 'unclear'

    final = {}
    for key, w in works.items():
        if w['newspaper']:
            continue
        a, b = A.get(key), B.get(key)
        if not a or not b:
            continue
        t = T.get(key, {})
        f = {}
        for tag in ('translation_into', 'ephemeral'):
            va, vb = yn(a[tag]), yn(b[tag])
            if va == vb:
                f[tag] = va
            else:
                f[tag] = yn(t.get(tag)) if t else 'unclear'
        f['ephemeral_kind'] = (a.get('ephemeral_kind') if a['ephemeral'] == f['ephemeral'] == 'yes' else
                               b.get('ephemeral_kind') if b['ephemeral'] == 'yes' == f['ephemeral'] else t.get('ephemeral_kind')) if f['ephemeral'] == 'yes' else None
        f['source_language'] = (a.get('source_language') or b.get('source_language') or t.get('source_language')) if f['translation_into'] == 'yes' else None
        final[key] = f
    with gzip.open(os.path.join(OUT, 'tags-final.jsonl.gz'), 'wt') as fo:
        for (fr, k), f in sorted(final.items()):
            fo.write(json.dumps({'frame': fr, 'key': k, **f}) + '\n')

    out = {'generated': '2026-11-28', 'issue': 1303, 'about': __doc__.strip().split('\n')[0], 'frames': {}}
    # agreement
    agr = {}
    for key, w in works.items():
        if key not in final:
            continue
        a, b = A[key], B[key]
        g = agr.setdefault(f"{w['frame']}:{w['language']}", {'n': 0, 'translation_into': 0, 'ephemeral': 0})
        g['n'] += 1
        for tag in ('translation_into', 'ephemeral'):
            g[tag] += yn(a[tag]) == yn(b[tag])
    for g in agr.values():
        for tag in ('translation_into', 'ephemeral'):
            g[tag + '_agree'] = round(g[tag] / g['n'], 3)
    out['first_pass_model'] = FIRST
    out['first_pass_agreement'] = agr
    out['sonnet_tiebreaks'] = len(T)

    # Opus spot check: the final first-pass tag (after the Sonnet tie-break) vs Opus (blind), per language and tag. 'unclear' from Flash counts as an error
    # when Opus says yes/no; an Opus 'unclear' is dropped from that tag's comparison.
    spot = {}
    for variant, src in (('final', final), ('pass_a', A), ('pass_b', B)):
        for key, o in O.items():
            if key not in final:
                continue
            lang = works[key]['language']
            s = spot.setdefault(variant, {}).setdefault(lang, {})
            for tag in ('translation_into', 'ephemeral'):
                ov = yn(o.get(tag))
                if ov == 'unclear':
                    continue
                c = s.setdefault(tag, {'n': 0, 'err': 0, 'model_yes_opus_no': 0, 'model_no_opus_yes': 0, 'model_unclear': 0})
                fv = yn(src[key][tag])
                c['n'] += 1
                if fv != ov:
                    c['err'] += 1
                    c['model_yes_opus_no' if fv == 'yes' else 'model_no_opus_yes' if fv == 'no' else 'model_unclear'] += 1
        for lang, s in spot.get(variant, {}).items():
            for tag in s:
                s[tag]['error_rate'] = round(s[tag]['err'] / s[tag]['n'], 3)
                s[tag]['error_rate_wilson95'] = wilson(s[tag]['err'], s[tag]['n'])
        # Opus's own shares on the spot sample, beside the final tags' shares on the same works
        for lang in list(spot.get(variant, {})):
            ks = [k for k in O if k in final and works[k]['language'] == lang]
            spot[variant][lang]['shares_on_spot_sample'] = {
                tag: {'opus': round(sum(1 for k in ks if O[k][tag] == 'yes') / len(ks), 3),
                      'model': round(sum(1 for k in ks if yn(src[k][tag]) == 'yes') / len(ks), 3)} for tag in ('translation_into', 'ephemeral')}
    out['opus_spot_check'] = spot

    # Composition per frame and language. Unweighted shares of sampled works (Wilson), and the m/k-weighted
    # share for the headline frames (the paper's works unit).
    rng = random.Random(1303)
    CN = json.load(open(os.path.join(EV, 'translation-gap-paper-954', 'combined-n.json')))
    SF = json.load(open(os.path.join(EV, 'translation-gap-paper-954', 'split-factor-783.json')))['langs']
    LRF = json.load(open(os.path.join(EV, 'translation-gap-paper-954', 'latin-share-reconcile.json')))
    ADJ = {'german': (2115, 668, 4453), 'french': (3548, 2281, 4815), 'italian': (1195, 633, 1757),
           'spanish': (929, 479, 1444), 'dutch': (820, 373, 1458)}   # combined-n.py
    FRAME_B = {'german': 152285, 'french': 106569, 'italian': 68818, 'spanish': 59577, 'dutch': 53420}
    LAT_FRAME = 266593
    for frame in ('nov-783', 'nov-832-latin', 'june-latin', 'nov-832-vern'):
        F = out['frames'][frame] = {}
        for lang in LANGS:
            rows = [(works[k], final[k]) for k in final if k[0] == frame and works[k]['language'] == lang]
            if frame == 'nov-832-latin':
                rows = [(w, f) for w, f in rows if w.get('well_posed')]
            if not rows:
                continue
            n = len(rows)
            if frame == 'june-latin':   # T/G strata, weighted to the June frame
                POP = {'T': 6744, 'G': 158737}
                def wshare(pred):
                    return sum(POP[s] * sum(1 for w, f in rows if w['stratum'] == s and pred(f)) / max(1, sum(1 for w, f in rows if w['stratum'] == s)) for s in POP) / sum(POP.values())
                L = {'n': n, 'translation_into_share_weighted': round(wshare(lambda f: f['translation_into'] == 'yes'), 4),
                     'ephemeral_share_weighted': round(wshare(lambda f: f['ephemeral'] == 'yes'), 4)}
                F[lang] = L
                continue
            L = {'n': n}
            for tag in ('translation_into', 'ephemeral'):
                x = sum(1 for _, f in rows if f[tag] == 'yes'); u = sum(1 for _, f in rows if f[tag] == 'unclear')
                L[tag] = {'yes': x, 'unclear': u, 'share': round(x / n, 4), 'wilson95': wilson(x, n),
                          'share_counting_unclear_as_yes': round((x + u) / n, 4)}
            both = sum(1 for _, f in rows if f['translation_into'] == 'yes' or f['ephemeral'] == 'yes')
            L['translation_or_ephemeral'] = {'yes': both, 'share': round(both / n, 4), 'wilson95': wilson(both, n)}
            kinds = {}
            for _, f in rows:
                if f['ephemeral'] == 'yes':
                    kinds[f['ephemeral_kind'] or 'other'] = kinds.get(f['ephemeral_kind'] or 'other', 0) + 1
            L['ephemeral_kinds'] = dict(sorted(kinds.items(), key=lambda kv: -kv[1]))
            srcs = {}
            for _, f in rows:
                if f['translation_into'] == 'yes':
                    s = (f['source_language'] or 'unknown').strip().lower()
                    srcs[s] = srcs.get(s, 0) + 1
            L['translation_sources'] = dict(sorted(srcs.items(), key=lambda kv: -kv[1]))
            npos = [(w, f) for w, f in rows if w.get('n_positive')]
            if npos:
                L['n_positives'] = {'n': len(npos), 'tagged_translation_into': [w['key'] for w, f in npos if f['translation_into'] == 'yes'],
                                    'tagged_ephemeral': [w['key'] for w, f in npos if f['ephemeral'] == 'yes'],
                                    'tagged_unclear': [w['key'] for w, f in npos if 'unclear' in (f['translation_into'], f['ephemeral'])]}
            if frame == 'nov-783':
                ve = [(w, f) for w, f in rows if w.get('origin_783') in ('V', 'E')]
                L['known_translations_recall'] = {'n': len(ve), 'tagged_yes': sum(1 for _, f in ve if f['translation_into'] == 'yes'),
                                                  'note': '#783 positives of origin V/E: the edition is itself a translation into the language'}
            F[lang] = L
            if frame not in ('nov-783', 'nov-832-latin'):
                continue
            # Recompute the N share with the headline numerator and a denominator restricted to originals (i)
            # and to original non-ephemeral works (ii). Units: m/k works over the sampled works (non-issue), the
            # numerator keeps its counts and is scaled by the share of N positives (1/k weighted) that stay in.
            # An N positive was judged composed in its language by the #783 / #832 chain (searched, Opus-verified),
            # so a tagger's 'translation into' on it is not allowed to remove it: (i) keeps every N positive.
            # Ephemerality is a property of the print, not of the verdict, so (ii) drops N positives tagged
            # ephemeral from the numerator as it drops ephemera from the denominator.
            def comp(rs):
                den_all = sum(w['m'] / w['k'] for w, _ in rs)
                den_i = sum(w['m'] / w['k'] for w, f in rs if f['translation_into'] != 'yes')
                den_ii = sum(w['m'] / w['k'] for w, f in rs if f['translation_into'] != 'yes' and f['ephemeral'] != 'yes')
                np_all = sum(1 / w['k'] for w, _ in rs if w.get('n_positive'))
                np_i = np_all
                np_ii = sum(1 / w['k'] for w, f in rs if w.get('n_positive') and f['ephemeral'] != 'yes')
                return den_all, den_i, den_ii, np_all, np_i, np_ii
            da, di, dii, na, ni, nii = comp(rows)
            fi, fii = di / da, dii / da
            ki, kii = (ni / na if na else 1.0), (nii / na if na else 1.0)
            if lang == 'latin':
                base_n, base_den = CN['latin']['N_works'], LAT_FRAME
                draws = LRF['new_sample_832_latin_works_bootstrap_draws']
            else:
                base_n, base_den = CN['langs'][lang]['N_works'], CN['langs'][lang]['frame_works']
            # bootstrap over sampled works for the composition, times the headline's own count uncertainty
            reps = {'all': [], 'i': [], 'ii': []}
            for _ in range(5000):
                smp = [rows[rng.randrange(n)] for _ in range(n)]
                ba, bi, bii, bna, bni, bnii = comp(smp)
                if lang == 'latin':   # the Latin numerator and denominator come from the same 832 sample
                    s_all = bna / ba
                    s_i, s_ii = bni / bi, bnii / bii
                else:
                    a, lo, hi = ADJ[lang]
                    z = rng.gauss(0, 1)
                    c = max(0.0, a + z * ((hi - a) if z > 0 else (a - lo)) / 1.96) * rng.choice(SF[lang]['N']['factor_bootstrap_draws'])
                    s_all = c / base_den
                    s_i = c * ((bni / bna) if bna else 1) / (base_den * bi / ba)
                    s_ii = c * ((bnii / bna) if bna else 1) / (base_den * bii / ba)
                reps['all'].append(s_all); reps['i'].append(s_i); reps['ii'].append(s_ii)
            if lang == 'latin':
                sh_all, sh_i, sh_ii = na / da, ni / di, nii / dii
            else:
                sh_all = base_n / base_den
                sh_i, sh_ii = base_n * ki / (base_den * fi), base_n * kii / (base_den * fii)
            L['n_share'] = {
                'headline': {'share': round(base_n / base_den, 4), 'source': 'combined-n.json'},
                'all_works_this_sample': {'share': round(sh_all, 4), 'ci95': [round(pct(reps['all'], .025), 4), round(pct(reps['all'], .975), 4)]},
                'originals_only': {'share': round(sh_i, 4), 'ci95': [round(pct(reps['i'], .025), 4), round(pct(reps['i'], .975), 4)],
                                   'denominator_kept': round(fi, 4), 'n_positives_kept': round(ki, 4), 'frame_works': round(base_den * fi)},
                'original_non_ephemeral': {'share': round(sh_ii, 4), 'ci95': [round(pct(reps['ii'], .025), 4), round(pct(reps['ii'], .975), 4)],
                                           'denominator_kept': round(fii, 4), 'n_positives_kept': round(kii, 4), 'frame_works': round(base_den * fii)},
                'interval_method': ('bootstrap 5,000 over the 832 well-posed clusters, numerator and denominator together; seed 1303' if lang == 'latin' else
                                    'bootstrap 5,000 over the sampled non-issue works for the kept shares, times a split-normal draw of the #783 capture-adjusted count and a split-factor bootstrap draw (combined-n.py); seed 1303')}
    # ranking and the German-French gap under each denominator
    hl = {l: out['frames']['nov-783' if l != 'latin' else 'nov-832-latin'].get(l, {}).get('n_share') for l in LANGS}
    rank = {}
    for v in ('headline', 'originals_only', 'original_non_ephemeral'):
        rank[v] = sorted([l for l in LANGS if hl.get(l)], key=lambda l: -hl[l][v]['share'])
    out['ranking'] = rank
    if hl.get('german') and hl.get('french'):
        out['french_over_german'] = {v: round(hl['french'][v]['share'] / hl['german'][v]['share'], 2) for v in ('headline', 'originals_only', 'original_non_ephemeral')}
    json.dump(out, open(os.path.join(OUT, 'summary.json'), 'w'), indent=1, ensure_ascii=False)
    # compact table
    lines = ['| Language | n | translations into | ephemeral | N share headline | over originals | over original non-ephemeral |', '|---|---|---|---|---|---|---|']
    for l in LANGS:
        fr = 'nov-832-latin' if l == 'latin' else 'nov-783'
        L = out['frames'][fr].get(l)
        if not L or 'n_share' not in L:
            continue
        ns = L['n_share']
        f = lambda d: f"{100 * d['share']:.1f}% [{100 * d['wilson95'][0]:.1f}–{100 * d['wilson95'][1]:.1f}]"
        g = lambda d: f"{100 * d['share']:.2f}% [{100 * d['ci95'][0]:.2f}–{100 * d['ci95'][1]:.2f}]"
        lines.append(f"| {l} | {L['n']} | {f(L['translation_into'])} | {f(L['ephemeral'])} | {100 * ns['headline']['share']:.2f}% | {g(ns['originals_only'])} | {g(ns['original_non_ephemeral'])} |")
    open(os.path.join(OUT, 'table.md'), 'w').write('\n'.join(lines) + '\n')
    print('\n'.join(lines))
    print(json.dumps({'ranking': out['ranking'], 'french_over_german': out.get('french_over_german'), 'agreement': agr, 'spot': spot}, indent=1))


if __name__ == '__main__':
    {'build': build, 'analyze': analyze}[sys.argv[1] if len(sys.argv) > 1 else 'analyze']()
