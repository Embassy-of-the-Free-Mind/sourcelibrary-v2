#!/usr/bin/env python3
"""v3#1821: score the latin-flash3/print test by the preregistered rules (PREREG.md). Stdlib only.

  python3 scripts/eval/latin-flash3-1821/analyse.py RUN [--cer=CERDIR] [--h1548=DIR] [--out=analysis.json] [--first=N]

RUN holds manifest.jsonl, kept.json, key.json, verdicts-opus.jsonl, the arms' read dirs and call logs. --first=N scores
only the first N kept books in seeded order (the harm look at 30; look 1 = 90).
PRIOR ART: scripts/eval/haiku-cell-1548/analyse.py (per-arm k/n, controls, Hydrogen tokens priced at #1514's rate) and
router-table/stop_sim.py p_within (the exact paired Dirichlet probability #1783's fixed-look rule uses, imported here).
"""
import glob, gzip, json, math, os, random, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '../../..'))
sys.path.insert(0, os.path.join(ROOT, 'scripts/eval/estimator/router-table'))
import stop_sim  # noqa: E402  p_within, ibeta

args = [a for a in sys.argv[1:] if not a.startswith('--')]
opt = dict(a[2:].split('=', 1) for a in sys.argv[1:] if a.startswith('--') and '=' in a)
RUN = args[0]
ARMS = ['3flash', '3flash>opus', 'agy-h4-low@4-read', '3flash>agy-h4-low']
H4 = ['agy-h4-low@4-read', '3flash>agy-h4-low']
INVENTED = {'O1', 'O2', 'I1', 'I2', 'I6', 'T14'}
M = 0.08
OPUS_USD_PER_POINT = 20.80        # #1380: Opus list dollars per weekly point of the Claude meter
H4_WEEK_PER_MTOK = 0.000744       # #1514 interim: 0.0744% of an account-week per 1M tokens (the rate rules.json uses)
PAGES = 692318


def jl(p):
    op = gzip.open if p.endswith('.gz') else open
    with op(p, 'rt') as f:
        return [json.loads(l) for l in f if l.strip()]


def J(p):
    return json.load(open(p))


manifest = {m['page_id']: m for m in jl(f'{RUN}/manifest.jsonl')}
kept = J(f'{RUN}/kept.json')
if opt.get('first'):
    kept = kept[:int(opt['first'])]
keep = set(kept)
key = J(f'{RUN}/key.json')
V = {}
for r in jl(f'{RUN}/verdicts-opus.jsonl'):
    if r.get('verdict'):
        V[r['id']] = r
items = {it['id']: it for it in J(f'{RUN}/packet.json')['items']}

# verdict per (page, arm) for items; a page an arm gave no output for is a non-accept (no verdict)
page_arm = {}
for k in key:
    if k['kind'] != 'item' or k['page_id'] not in keep:
        continue
    page_arm[(k['page_id'], k['route'])] = k
pending = [k for k in page_arm.values() if k['judged_as'] not in V]


def info(pid, arm):
    k = page_arm.get((pid, arm))
    if not k:
        return {'out': False, 'accept': False, 'fid': None, 'wrong': False, 'inv': False, 'mis': False, 'defects': [], 'judged': True}
    v = V.get(k['judged_as'])
    if not v:
        return {'out': True, 'judged': False}
    vd = v['verdict']
    ds = vd.get('defects') or []
    return {'out': True, 'judged': True, 'accept': bool(vd['accept']), 'fid': float(vd['fidelity']),
            'wrong': any(d.get('severity') == 'wrong_text' for d in ds),
            'mis': any(d.get('severity') in ('misleads', 'wrong_text') for d in ds),
            'inv': any(str(d.get('class', '')).upper() in INVENTED for d in ds), 'defects': ds, 'judged_as': k['judged_as'],
            'outcome': k.get('outcome'), 'identical_to': k.get('identical_to')}


pages = [p for p in kept if all(info(p, a).get('judged') for a in ARMS)]
n = len(pages)
T = {p: {a: info(p, a) for a in ARMS} for p in pages}
books = {p: manifest[p]['book_id'] for p in pages}


def wilson(k, n, z=1.96):
    if not n:
        return [None, None]
    ph = k / n; d = 1 + z * z / n; c = ph + z * z / (2 * n); w = z * math.sqrt(ph * (1 - ph) / n + z * z / (4 * n * n))
    return [round((c - w) / d, 3), round((c + w) / d, 3)]


def arm_stats(a):
    acc = sum(T[p][a]['accept'] for p in pages)
    wr = sum(T[p][a]['wrong'] for p in pages)
    inv = sum(T[p][a]['inv'] for p in pages)
    fids = [T[p][a]['fid'] for p in pages if T[p][a]['fid'] is not None]
    hf = 1 - stop_sim.ibeta(0.02, 0.5 + inv, 0.5 + n - inv)   # P(rate > 0.02) under Beta(0.5+k, 0.5+n-k)
    return {'accept': f'{acc}/{n}', 'k': acc, 'n': n, 'accept_wilson': wilson(acc, n), 'wrong_text_pages': f'{wr}/{n}', 'wrong': wr,
            'invented_or_wrong_leaf': f'{inv}/{n}', 'inv': inv, 'p_inv_over_2pct': round(hf, 3), 'hard_floor_blocked': hf >= 0.9,
            'no_output': sum(not T[p][a]['out'] for p in pages), 'fidelity_mean': round(sum(fids) / len(fids), 2) if fids else None}


S = {a: arm_stats(a) for a in ARMS}


def paired(a, ref):
    co = sum(T[p][a]['accept'] and not T[p][ref]['accept'] for p in pages)
    ro = sum(T[p][ref]['accept'] and not T[p][a]['accept'] for p in pages)
    return co, ro


def p_dir(co, ro, m):
    """P(d >= -m), d = acc(cand) - acc(ref), exact (stop_sim)."""
    return stop_sim.p_within(co, ro, n, m)


def dir_draws(co, ro, reps=20000, seed=1821):
    rng = random.Random(seed); out = []
    a = [1 + co, 1 + ro, 2 + n - co - ro]
    for _ in range(reps):
        g = [rng.gammavariate(x, 1) for x in a]; s = sum(g)
        out.append((g[0] - g[1]) / s)
    out.sort(); return out


def q(xs, f):
    return xs[min(len(xs) - 1, int(f * len(xs)))]


Q1, Q3 = {}, {}
for a in H4:
    co, ro = paired(a, '3flash')
    p_better = 1 - stop_sim.p_within(ro, co, n, 0.0)   # P(d > 0)
    p_worse = 1 - stop_sim.p_within(co, ro, n, 0.0)    # P(d < 0)
    dd = dir_draws(co, ro)
    Q1[a] = {'cand_only': co, 'ref_only': ro, 'n': n, 'd_mean': round(sum(dd) / len(dd), 3), 'd_ci95': [round(q(dd, .025), 3), round(q(dd, .975), 3)],
             'p_better': round(p_better, 4), 'p_worse': round(p_worse, 4),
             'call': 'BETTER' if p_better >= 0.99 else 'WORSE' if p_worse >= 0.90 else 'no difference shown',
             'wrong_text_pages': [S[a]['wrong'], S['3flash']['wrong']]}
best_wrong = min(S[a]['wrong'] for a in ARMS) / n if n else 0
for a in H4:
    co, ro = paired(a, '3flash>opus')
    pw = p_dir(co, ro, M)
    dd = dir_draws(co, ro)
    wt_ok = (S[a]["wrong"] / n if n else 0) <= best_wrong + 0.04
    within = pw >= 0.99 and not S[a]['hard_floor_blocked'] and wt_ok
    worse = (1 - pw) >= 0.90
    Q3[a] = {'cand_only': co, 'ref_only': ro, 'n': n, 'd_mean': round(sum(dd) / len(dd), 3), 'd_ci95': [round(q(dd, .025), 3), round(q(dd, .975), 3)],
             'p_within_0.08': round(pw, 4), 'p_worse_than_margin': round(1 - pw, 4), 'wrong_text_ok': wt_ok, 'hard_floor_blocked': S[a]['hard_floor_blocked'],
             'call': 'WITHIN' if within else 'WORSE' if worse else 'neither', 'router_nightly_p0.9': pw >= 0.9 and wt_ok and not S[a]['hard_floor_blocked']}
    # books that would decide it, if the observed discordant rates held
    need = None
    if Q3[a]['call'] == 'neither' and n:
        rc, rr = co / n, ro / n
        for nn in range(n + 5, 2001, 5):
            c2, r2 = round(rc * nn), round(rr * nn)
            p2 = stop_sim.p_within(c2, r2, nn, M)
            if p2 >= 0.99 or (1 - p2) >= 0.90:
                need = {'books': nn, 'call_then': 'WITHIN' if p2 >= 0.99 else 'WORSE'}; break
    Q3[a]['books_to_decide_at_observed_rates'] = need

# Q2: what Opus adds over the best Hydrogen arm (by accept)
best_h = max(H4, key=lambda a: S[a]['k'])
co, ro = paired('3flash>opus', best_h)
dd = dir_draws(co, ro)
Q2 = {'best_hydrogen_arm': best_h, 'opus_only': co, 'hydrogen_only': ro, 'per_100_mean': round(100 * sum(dd) / len(dd), 1),
      'per_100_ci95': [round(100 * q(dd, .025), 1), round(100 * q(dd, .975), 1)],
      'wrong_text_pages_opus_vs_h': [S['3flash>opus']['wrong'], S[best_h]['wrong']]}

# controls
ctl = {}
for a in ARMS:
    rows = [k for k in key if k['route'] == a and k['kind'] in ('wrong_page', 'planted', 'repeat')]
    wp = [V[k['judged_as']]['verdict'] for k in rows if k['kind'] == 'wrong_page' and k['judged_as'] in V]
    pl = [V[k['judged_as']]['verdict'] for k in rows if k['kind'] == 'planted' and k['judged_as'] in V]
    rp = [(V[k['judged_as']]['verdict'], V[k['of']]['verdict']) for k in rows if k['kind'] == 'repeat' and k['judged_as'] in V and k['of'] in V]
    ctl[a] = {'wrong_page_rejected': f"{sum((not v['accept']) and v['fidelity'] <= 2 for v in wp)}/{len(wp)}",
              'planted_caught': f"{sum((not v['accept']) or any(str(d.get('class')) == 'O5' for d in v.get('defects') or []) for v in pl)}/{len(pl)}",
              'repeat_accept_agree': f"{sum(x['accept'] == y['accept'] for x, y in rp)}/{len(rp)}",
              'control_failed': any(v['accept'] for v in wp)}

# judge-independent check 2: harmless differences between each Hydrogen arm and Opus correction
def norm(t):
    t = re.sub(r'<[^>]*>', ' ', t or ''); return re.sub(r'\s+', ' ', t).strip()


def lev(a, b):
    if len(a) < len(b): a, b = b, a
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


harm = {}
for a in H4:
    diff = both_ok_harmless = acc_disagree = 0; chard = []
    for p in pages:
        ka, ko = page_arm.get((p, a)), page_arm.get((p, '3flash>opus'))
        if not ka or not ko:
            continue
        ta, to = norm(items[ka['judged_as']]['text']), norm(items[ko['judged_as']]['text'])
        if ka['judged_as'] == ko['judged_as'] or ta == to:
            chard.append(0.0); continue
        diff += 1
        x, y = T[p][a], T[p]['3flash>opus']
        if x['accept'] and y['accept'] and not x['mis']:
            both_ok_harmless += 1
        if x['accept'] != y['accept']:
            acc_disagree += 1
        chard.append(lev(ta[:6000], to[:6000]) / max(1, len(to[:6000])))
    chard.sort()
    harm[a] = {'pages_compared': len(chard), 'texts_differ': diff, 'differ_both_accepted_hydrogen_no_misleading_defect': both_ok_harmless,
               'differ_accept_disagrees': acc_disagree, 'char_diff_vs_opus_median': round(q(chard, .5), 4) if chard else None,
               'char_diff_vs_opus_p90': round(q(chard, .9), 4) if chard else None}

# judge-independent check 3: #1548's verdicts on its own Hydrogen reads of the same pages
reread = None
if opt.get('h1548'):
    hk = J(f"{opt['h1548']}/key.json"); hv = {r['id']: r['verdict'] for r in jl(f"{opt['h1548']}/verdicts-opus.jsonl.gz") if r.get('verdict')}
    prev = {k['page_id']: hv.get(k['judged_as']) for k in hk if k['kind'] == 'item' and k['route'] == 'hydrogen' and k['cell'] == 'latin-flash3/print'}
    both = [(prev[p]['accept'], T[p]['agy-h4-low@4-read']['accept']) for p in pages if prev.get(p)]
    reread = {'pages': len(both), 'accept_then': sum(a for a, _ in both), 'accept_now': sum(b for _, b in both), 'agree': sum(a == b for a, b in both)}

# cost
def opus_corr_cost(d):
    rows = jl(f'{d}/corr-opus/calls.jsonl') if os.path.exists(f'{d}/corr-opus/calls.jsonl') else []
    usd = sum((r.get('usage') or {}).get('list_cost_usd') or 0 for r in rows)
    pg = sum(len(r.get('pages') or []) for r in rows if not r.get('cls'))
    return {'calls': len(rows), 'pages': pg, 'list_usd': round(usd, 2), 'points': round(usd / OPUS_USD_PER_POINT, 3)}


def agy_cost(d, sub):
    rows = jl(f'{d}/{sub}/calls.jsonl') if os.path.exists(f'{d}/{sub}/calls.jsonl') else []
    if not rows and os.path.isdir(f'{d}/{sub}'):   # cli-ocr correct mode writes no calls.jsonl: one <page>.meta.json a call
        rows = [J(f'{d}/{sub}/{f}') for f in sorted(os.listdir(f'{d}/{sub}')) if f.endswith('.meta.json')]
    tok = 0; ok = 0; pg = 0
    for r in rows:
        u = r.get('usage') or []
        u = u if isinstance(u, list) else [u]
        t = sum((x or {}).get('total') or 0 for x in u)
        tok += t
        if t:
            ok += 1; pg += len(r.get('page_ids') or r.get('pages') or [1])
    return {'calls': len(rows), 'calls_with_tokens': ok, 'pages_in_calls': pg, 'tokens': tok, 'account_weeks': round(tok / 1e6 * H4_WEEK_PER_MTOK, 5)}


judge_usd = sum(V[k]['list_usd'] or 0 for k in V)
cost = {'opus_correction': opus_corr_cost(RUN), 'h4_read': agy_cost(RUN, 'reads-h4'), 'h4_correct': agy_cost(RUN, 'corr-h4'),
        'judge': {'verdicts': len(V), 'list_usd': round(judge_usd, 2), 'points': round(judge_usd / OPUS_USD_PER_POINT, 2)}}
oc, hr, hc = cost['opus_correction'], cost['h4_read'], cost['h4_correct']
per_page = {
    '3flash>opus': {'points_per_page_test': round(oc['points'] / max(1, oc['pages']), 5), 'points_per_page_table_10_a_call': 0.004},
    'agy-h4-low@4-read': {'points_per_page_test': round(100 * hr['account_weeks'] / max(1, hr['pages_in_calls']), 6)},
    '3flash>agy-h4-low': {'points_per_page_test': round(100 * hc['account_weeks'] / max(1, hc['calls_with_tokens']), 6)},
}
for a in per_page:
    acc = S[a]['k'] / n if n else 0
    for f in list(per_page[a]):
        per_page[a][f.replace('per_page', 'per_accepted_page')] = round(per_page[a][f] / acc, 6) if acc else None
    pp = per_page[a].get('points_per_page_table_10_a_call', per_page[a]['points_per_page_test'])
    per_page[a]['account_weeks_for_692k'] = round(PAGES * pp / 100, 1)
# calendar weeks the router table's way: pages x draw / free capacity (claude 4 accounts x 0.5; agy 78,116 calls x 0.5)
per_page['3flash>opus']['calendar_weeks_table_basis'] = round(PAGES * 4e-5 / 2, 1)
per_page['agy-h4-low@4-read']['calendar_weeks_table_basis'] = round(PAGES * (hr['calls'] / max(1, hr['pages_in_calls'])) / (78116 * 0.5), 1)
per_page['3flash>agy-h4-low']['calendar_weeks_table_basis'] = round(PAGES * 1.0 / (78116 * 0.5), 1)
cost['per_arm'] = per_page

# judge-independent check 1: CER against typed references
cer = None
if opt.get('cer'):
    C = opt['cer']
    rows = []
    for m in jl(f'{C}/cer-manifest.jsonl'):
        pid = m['page_id']
        stored = open(f'{C}/stored/{pid}.txt').read()
        def txt(a):
            if a == '3flash': return stored
            if a == '3flash>opus':
                mp = f'{C}/corr-opus/reads/{pid}.meta.json'
                if not os.path.exists(mp): return None
                mt = J(mp)
                if mt.get('outcome') == 'unchanged': return stored
                f = f'{C}/corr-opus/reads/{pid}.txt'
                return open(f).read() if mt.get('outcome') == 'corrected' and os.path.exists(f) else None
            f = f"{C}/{'reads-h4' if a == 'agy-h4-low@4-read' else 'corr-h4'}/{pid}.txt"
            if not os.path.exists(f): return None
            t = open(f).read()
            if re.match(r'^\s*UNCHANGED\s*$', t): return stored
            if re.match(r'^\s*CONTAIN', t) or not t.strip(): return None
            return t
        rows.append({'page_id': pid, 'book_id': m['book_id'], 'kind': m['kind'], 'ref': os.path.join(ROOT, m['ref_txt']), 'texts': {a: txt(a) for a in ARMS}})
    inp = os.path.join(C, 'cer-in.json'); json.dump(rows, open(inp, 'w'))
    r = subprocess.run(['node', os.path.join(HERE, 'cer.mjs'), inp], capture_output=True, text=True, cwd=ROOT)
    if r.returncode:
        print(r.stderr); sys.exit(1)
    sc = json.loads(r.stdout)   # [{page_id, kind, cer: {arm: windowed cer or null}}]
    cer = {'pages': len(sc), 'by_arm': {}, 'paired_vs_opus': {}}
    for a in ARMS:
        xs = [s['cer'][a] for s in sc if s['cer'].get(a) is not None]
        cer['by_arm'][a] = {'n': len(xs), 'mean': round(100 * sum(xs) / len(xs), 2) if xs else None, 'median': round(100 * sorted(xs)[len(xs) // 2], 2) if xs else None}
    rng = random.Random(1821)
    for a in ['3flash'] + H4:
        ds = [100 * (s['cer'][a] - s['cer']['3flash>opus']) for s in sc if s['cer'].get(a) is not None and s['cer'].get('3flash>opus') is not None]
        if not ds: continue
        bs = sorted(sum(rng.choice(ds) for _ in ds) / len(ds) for _ in range(5000))
        mean = sum(ds) / len(ds)
        cer['paired_vs_opus'][a] = {'n': len(ds), 'mean_diff_pts': round(mean, 2), 'ci95': [round(q(bs, .025), 2), round(q(bs, .975), 2)],
                                    'contradicts_a_pass': mean >= 1.0 and q(bs, .025) > 0}
    for a in H4:
        ds = [100 * (s['cer'][a] - s['cer']['3flash']) for s in sc if s['cer'].get(a) is not None]
        if not ds: continue
        bs = sorted(sum(rng.choice(ds) for _ in ds) / len(ds) for _ in range(5000))
        cer.setdefault('paired_vs_stored', {})[a] = {'n': len(ds), 'mean_diff_pts': round(sum(ds) / len(ds), 2), 'ci95': [round(q(bs, .025), 2), round(q(bs, .975), 2)]}
    cer['per_page'] = sc

out = {'n_pages': n, 'pending_items': len(pending), 'arms': S, 'Q1_vs_stored': Q1, 'Q3_vs_opus': Q3, 'Q2_opus_adds': Q2, 'controls': ctl,
       'harmless_differences': harm, 'reread_1548': reread, 'cost': cost, 'cer': cer,
       'stored_flagged_invented_or_wrong_leaf': [p for p in pages if T[p]['3flash']['inv']]}
json.dump(out, open(opt.get('out', os.path.join(RUN, 'analysis.json')), 'w'), indent=1)
print(json.dumps({k: v for k, v in out.items() if k not in ('cer',)}, indent=1)[:9000])
if cer:
    print(json.dumps({k: v for k, v in cer.items() if k != 'per_page'}, indent=1))
