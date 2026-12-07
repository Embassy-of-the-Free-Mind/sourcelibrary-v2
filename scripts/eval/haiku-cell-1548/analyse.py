#!/usr/bin/env python3
"""v3#1548: score and price the Haiku vs Hydrogen print test. Stdlib only, no model calls, no database.

  python3 scripts/eval/haiku-cell-1548/analyse.py FINALDIR OUT.json

Per cell (and Latin pooled), per arm, over EVERY drawn page (a page an arm failed to read is not usable):
  - accept k/n with Wilson 95%; pages with wrong text (any defect of severity wrong_text);
  - defects per 1,000 words of the arm's text: wrong_text, and misleads + wrong_text, with a by-book bootstrap 95%;
  - the paired outcome on the same pages (both, only Hydrogen, only Haiku, neither) and #1525's paired posterior
    (build.py paired_draws: Dirichlet(1 + counts), d = acc_haiku - acc_hydrogen): P(d >= -0.05), the rule's
    "within 5 points or better", and P(d > 0);
  - price from the tokens of these same calls. Hydrogen: every call that read a drawn page's 4-page block (retries and
    refused blocks included), total tokens / pages read, at #1514's 6 h interim flat rate (0.0744% of an
    account-week per 1M tokens; its final 24 h figure was not posted when this ran). Haiku: every call for a drawn
    page (failed ones included), list dollars a page from claude -p's total_cost_usd, at #1397's $8.19 of list calls a
    weekly point (range $8.08 to $9.76). Plan fee $46.15 an account-week (#1380). A usable page costs the page price
    divided by the acceptance rate.
PRIOR ART: route-judge-6740/paired-arm.mjs score (accept and wrong-text k/n per arm on judged items, a sign test; it
  does not count an unread page as not usable, price, or draw the #1525 posterior), estimator/router-table/build.py
  paired_draws (the posterior, re-implemented here in ten lines so this file stays importable without the build),
  haiku-uses-1397/ (B2's per-page prices, by hand in its write-up).
"""
import json, math, random, sys, collections

F, OUT = sys.argv[1], sys.argv[2]
H_RATE = 0.0744e-2 / 1e6          # share of an account-week per token, Hydrogen (#1514, 6 h interim, flat)
WEEK_USD = 46.15                  # plan fee per account-week (#1380)
HAIKU_PT = {'central': 8.19, 'low': 8.08, 'high': 9.76}   # list $ of Haiku calls per weekly point (#1397)
ARMS = ('hydrogen', 'haiku')
rng = random.Random(1548)

man = [json.loads(l) for l in open(f'{F}/manifest.jsonl') if l.strip()]
key = json.load(open(f'{F}/key.json'))
pk = {it['id']: it for it in json.load(open(f'{F}/packet.json'))['items']}
V = {}
for l in open(f'{F}/verdicts-opus.jsonl'):
    if l.strip():
        r = json.loads(l)
        if r.get('verdict') and r['id'] not in V: V[r['id']] = r['verdict']
words = lambda t: len(str(t or '').split())

def wilson(k, n, z=1.96):
    if not n: return None
    p = k / n; d = 1 + z * z / n; c = p + z * z / (2 * n); h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return [round((c - h) / d, 3), round((c + h) / d, 3)]

# One row per (page, arm): accepted, wrong text, defect counts, words. Unread or unjudged = not usable.
item = {(k['page_id'], k['route']): k for k in key if k['kind'] == 'item'}
rows = {}
for m in man:
    for a in ARMS:
        k = item.get((m['page_id'], a)); v = V.get(k['judged_as']) if k else None
        d = (v or {}).get('defects') or []
        rows[(m['page_id'], a)] = dict(cell=m['cell'], book=m['book_id'], read=bool(k), judged=bool(v), accept=bool(v and v.get('accept')),
            wrong_text=any(x.get('severity') == 'wrong_text' for x in d), wt_n=sum(x.get('severity') == 'wrong_text' for x in d),
            ml_n=sum(x.get('severity') == 'misleads' for x in d), words=words(pk[k['judged_as']]['text']) if k else 0,
            fidelity=(v or {}).get('fidelity'), classes=sorted({x.get('class') or x.get('code') or '?' for x in d if x.get('severity') in ('misleads', 'wrong_text')}))

def boot_rate(rs, f, B=2000):
    """Per-1,000-word rate with a by-book bootstrap (one page per book, so pages are resampled)."""
    W = sum(r['words'] for r in rs)
    if not W: return None
    pt = 1000 * sum(f(r) for r in rs) / W
    bs = []
    for _ in range(B):
        s = [rs[rng.randrange(len(rs))] for _ in rs]; w = sum(r['words'] for r in s)
        if w: bs.append(1000 * sum(f(r) for r in s) / w)
    bs.sort()
    return dict(rate=round(pt, 3), ci95=[round(bs[int(0.025 * len(bs))], 3), round(bs[int(0.975 * len(bs)) - 1], 3)], words=W)

def paired_post(c, N=20000):
    al = [1 + c[k] for k in ('both', 'hyd_only', 'haiku_only', 'neither')]
    ds = []
    for _ in range(N):
        g = [rng.gammavariate(a, 1) for a in al]; s = sum(g); ds.append((g[2] - g[1]) / s)
    ds.sort()
    return dict(p_within_5_or_better=round(sum(d >= -0.05 for d in ds) / N, 3), p_haiku_better=round(sum(d > 0 for d in ds) / N, 3),
                d_median=round(ds[N // 2], 3), d_ci95=[round(ds[int(0.025 * N)], 3), round(ds[int(0.975 * N)], 3)])

def sign_p(a, b):
    n = a + b
    if not n: return 1.0
    k = min(a, b)
    return round(min(1.0, 2 * sum(math.comb(n, i) for i in range(k + 1)) / 2 ** n), 4)

# ---- price ----
hcalls = [json.loads(l) for l in open(f'{F}/calls-hydrogen.jsonl') if l.strip()]
kcalls = [json.loads(l) for l in open(f'{F}/calls-haiku.jsonl') if l.strip()]
def htok(c):
    us = c.get('usage') or []
    g = lambda f: sum((u or {}).get(f) or 0 for u in us)
    return dict(input=g('input'), cached=g('cache_read'), output=g('output'), thinking=g('thinking'), total=g('total'))
def price(cell_pages):
    blocks = {pid for m in cell_pages for pid in m['block']}
    hc = [c for c in hcalls if c.get('page_ids') and set(c['page_ids']) & blocks and c.get('usage')]
    ht = collections.Counter()
    for c in hc: ht.update(htok(c))
    npages_h = len(blocks)
    want = {(m['book_id'], m['page_number']) for m in cell_pages}
    kc = [c for c in kcalls if (c.get('book_id'), (c.get('pages') or [None])[0]) in want]
    kt = collections.Counter()
    for c in kc:
        u = c.get('usage') or {}
        kt.update(dict(input=u.get('input') or 0, cached=(u.get('cache_read') or 0), cache_write=u.get('cache_creation') or 0, output=u.get('output') or 0))
    kusd = sum((c.get('usage') or {}).get('list_cost_usd') or 0 for c in kc)
    h_share = ht['total'] * H_RATE / npages_h           # share of an account-week per page read
    k_usd = kusd / len(cell_pages)
    k_share = {b: k_usd / v / 100 for b, v in HAIKU_PT.items()}   # a weekly point is 1% of the week
    return dict(
        hydrogen=dict(calls=len(hc), pages_read=npages_h, tokens_per_page={k: round(v / npages_h) for k, v in ht.items()}, tokens_per_call=round(ht['total'] / max(1, len(hc))),
                      week_share_per_page=h_share, fee_per_1000_pages=round(1000 * h_share * WEEK_USD, 3), pages_per_week=round(1 / h_share) if h_share else None),
        haiku=dict(calls=len(kc), pages_read=len(cell_pages), tokens_per_page={k: round(v / len(cell_pages)) for k, v in kt.items()}, thinking='not reported by claude -p (in output if any)',
                   list_usd_per_page=round(k_usd, 6), points_per_1000_pages={b: round(1000 * k_usd / v, 4) for b, v in HAIKU_PT.items()},
                   week_share_per_page=k_share['central'], fee_per_1000_pages={b: round(1000 * s * WEEK_USD, 3) for b, s in k_share.items()},
                   pages_per_week={b: round(1 / s) for b, s in k_share.items()}))

def cell_report(name, pages):
    out = dict(pages=len(pages), arms={})
    for a in ARMS:
        rs = [rows[(m['page_id'], a)] for m in pages]
        k = sum(r['accept'] for r in rs); n = len(rs)
        out['arms'][a] = dict(accept=f'{k}/{n}', accept_rate=round(k / n, 3), accept_wilson=wilson(k, n), read=sum(r['read'] for r in rs), judged=sum(r['judged'] for r in rs),
            wrong_text_pages=f"{sum(r['wrong_text'] for r in rs)}/{n}", wrong_text_per_1000=boot_rate([r for r in rs if r['read']], lambda r: r['wt_n']),
            misleads_or_worse_per_1000=boot_rate([r for r in rs if r['read']], lambda r: r['wt_n'] + r['ml_n']),
            fidelity_mean=round(sum(r['fidelity'] or 0 for r in rs if r['judged']) / max(1, sum(r['judged'] for r in rs)), 2),
            classes=dict(collections.Counter(c for r in rs for c in r['classes']).most_common()))
    c = collections.Counter()
    for m in pages:
        h, q = rows[(m['page_id'], 'hydrogen')]['accept'], rows[(m['page_id'], 'haiku')]['accept']
        c['both' if h and q else 'hyd_only' if h else 'haiku_only' if q else 'neither'] += 1
    out['paired'] = dict(counts=dict(c), sign_p=sign_p(c['hyd_only'], c['haiku_only']), posterior_1525=paired_post(c),
                         wrong_text_only_haiku=sum(rows[(m['page_id'], 'haiku')]['wrong_text'] and not rows[(m['page_id'], 'hydrogen')]['wrong_text'] for m in pages),
                         wrong_text_only_hydrogen=sum(rows[(m['page_id'], 'hydrogen')]['wrong_text'] and not rows[(m['page_id'], 'haiku')]['wrong_text'] for m in pages))
    p = price(pages); out['price'] = p
    ah, ak = out['arms']['hydrogen']['accept_rate'], out['arms']['haiku']['accept_rate']
    hf = p['hydrogen']['fee_per_1000_pages'] / ah if ah else None
    kf = {b: v / ak if ak else None for b, v in p['haiku']['fee_per_1000_pages'].items()}
    out['usable'] = dict(
        hydrogen=dict(fee_per_1000_usable=round(hf, 3) if hf else None, usable_pages_per_week=round(ah * p['hydrogen']['pages_per_week']) if ah else 0),
        haiku=dict(fee_per_1000_usable={b: round(v, 3) if v else None for b, v in kf.items()}, usable_pages_per_week={b: round(ak * v) for b, v in p['haiku']['pages_per_week'].items()}),
        haiku_to_hydrogen={b: round(v / hf, 2) if v and hf else None for b, v in kf.items()})
    # The #1548 rule: acceptance not more than 5 points lower (point estimate and the posterior), wrong text not above
    # the bar's (Hydrogen's) by more than 0.15 per 1,000 words, and at least a third cheaper per usable page.
    wk, wh = out['arms']['haiku']['wrong_text_per_1000'], out['arms']['hydrogen']['wrong_text_per_1000']
    out['rule'] = dict(acceptance_within_5=ak >= ah - 0.05, p_within_5_or_better=out['paired']['posterior_1525']['p_within_5_or_better'],
                       wrong_text_within_015=(wk['rate'] - wh['rate'] <= 0.15) if wk and wh else None,
                       a_third_cheaper=(kf['central'] <= hf * 2 / 3) if kf['central'] and hf else False)
    out['rule']['passes'] = all(out['rule'][k] for k in ('acceptance_within_5', 'wrong_text_within_015', 'a_third_cheaper'))
    return out

cells = collections.OrderedDict()
for c in ('latin-lite/print', 'latin-flash3/print', 'english-lite/print'):
    cells[c] = cell_report(c, [m for m in man if m['cell'] == c])
cells['latin/print (both Latin cells)'] = cell_report('latin', [m for m in man if m['cell'].startswith('latin-')])
cells['all 120'] = cell_report('all', man)

# controls and repeat noise, per arm
ctl = collections.defaultdict(lambda: collections.Counter())
for k in key:
    if k['kind'] == 'item': continue
    v = V.get(k['judged_as'])
    if not v: ctl[k['route']][f"{k['kind']}_unjudged"] += 1; continue
    if k['kind'] == 'wrong_page': ctl[k['route']]['wrong_page_rejected' if not v.get('accept') else 'wrong_page_ACCEPTED'] += 1
    elif k['kind'] == 'planted':
        hit = not v.get('accept') or any(x.get('severity') in ('misleads', 'wrong_text') for x in v.get('defects') or [])
        ctl[k['route']]['planted_caught' if hit else 'planted_missed'] += 1
    elif k['kind'] == 'repeat':
        o = V.get(k['of'])
        ctl[k['route']]['repeat_same' if o and bool(o.get('accept')) == bool(v.get('accept')) else 'repeat_flipped'] += 1
judge_usd = sum(json.loads(l).get('list_usd') or 0 for l in open(f'{F}/verdicts-opus.jsonl') if l.strip())
res = dict(generated_by='scripts/eval/haiku-cell-1548/analyse.py (#1548)', rates=dict(hydrogen_share_per_1M_tokens=0.0744, hydrogen_rate_source='#1514 6 h interim, flat (final 24 h figure not posted at run time)', haiku_list_usd_per_point=HAIKU_PT, plan_fee_week_usd=WEEK_USD),
           cells=cells, controls={a: dict(c) for a, c in ctl.items()}, judge=dict(verdicts=len(V), list_usd=round(judge_usd, 2)))
json.dump(res, open(OUT, 'w'), indent=1)
for c, r in cells.items():
    a = r['arms']; u = r['usable']
    print(f"{c:32s} hyd {a['hydrogen']['accept']:6s} wt {a['hydrogen']['wrong_text_pages']:6s} | haiku {a['haiku']['accept']:6s} wt {a['haiku']['wrong_text_pages']:6s} | paired {r['paired']['counts']} P(within5)={r['paired']['posterior_1525']['p_within_5_or_better']} | $/1k usable hyd {u['hydrogen']['fee_per_1000_usable']} haiku {u['haiku']['fee_per_1000_usable']['central']} ratio {u['haiku_to_hydrogen']} | rule {r['rule']['passes']}")
print('controls', res['controls'], 'judge', res['judge'])
