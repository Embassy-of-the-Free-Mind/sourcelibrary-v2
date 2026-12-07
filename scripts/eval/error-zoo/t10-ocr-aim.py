#!/usr/bin/env python3
"""How much serious T10 would "check the notes where the OCR is flagged" reach? (v3#44, Decision 6 (b), free half)

PRIOR ART: scripts/eval/error-zoo/pair-feature-lift.py — scores a T10 page model on page text, needs pages.jsonl
(not on this box); scripts/eval/error-zoo/t10-note-test/ — the suite-2 prompt rule, which found 9 of 11 serious
T10 reads also carry a serious OCR error, at n=40. This script measures that co-occurrence at scale from labels only.

Reads the weekly loop's labels.jsonl (labels.mjs output). No Mongo, no model, no writes.

Frame: paired-fifths book checks (method paired-fifths-check), fresh (stale false), English present at check.
Aim:   the page carries a serious OCR-stage finding (any O class), and separately a serious O6.
Bars, fixed before the first run:
  coverage = share of serious-T10 pages the aim reaches; worth a DECISION if >= 0.60 with book-bootstrap lower bound >= 0.50
  lift     = P(T10 | aim) / P(T10); must be >= 1.5
  both bars must hold in the uniform stratum (the unaimed one); risk is reported beside it.

Usage: python3 -I t10-ocr-aim.py LABELS.jsonl [--out result.json]
"""
import json, random, sys, collections

args = sys.argv[1:]
out = None
if '--out' in args:
    i = args.index('--out'); out = args[i + 1]; del args[i:i + 2]
LABELS = args[0]

BARS = {'coverage': 0.60, 'coverage_lo': 0.50, 'lift': 1.5}

pages = []  # (book, stratum, lang, t10, ocr_any, o6, t_other)
for line in open(LABELS):
    r = json.loads(line)
    if r.get('method') != 'paired-fifths-check' or r.get('stale') or not r.get('tr_model_at_check'):
        continue
    if r.get('book_stratum') not in ('uniform', 'risk'):
        continue
    errs = [e for e in (r.get('errors') or []) if e.get('severity') == 'serious']
    cls = {e.get('class') for e in errs}
    ocr_any = any((e.get('stage') == 'ocr') or str(e.get('class') or '').startswith('O') for e in errs)
    lang = (r.get('book_cell') or '?/?').split('/')[0]
    pages.append((r['book_id'], r['book_stratum'], lang, 'T10' in cls, ocr_any, 'O6' in cls))


def stats(rows):
    n = len(rows)
    t10 = sum(1 for p in rows if p[3])
    aim = sum(1 for p in rows if p[4])
    both = sum(1 for p in rows if p[3] and p[4])
    o6 = sum(1 for p in rows if p[5])
    both6 = sum(1 for p in rows if p[3] and p[5])
    s = {'pages': n, 't10_pages': t10, 'ocr_flag_pages': aim, 'o6_pages': o6,
         't10_rate': t10 / n if n else None,
         'ocr_flag_share': aim / n if n else None,
         'coverage_ocr': both / t10 if t10 else None,
         'coverage_o6': both6 / t10 if t10 else None,
         't10_given_ocr': both / aim if aim else None,
         't10_given_clean_ocr': (t10 - both) / (n - aim) if n - aim else None}
    s['lift_ocr'] = s['t10_given_ocr'] / s['t10_rate'] if s['t10_rate'] and s['t10_given_ocr'] is not None else None
    s['lift_o6'] = (both6 / o6) / s['t10_rate'] if o6 and s['t10_rate'] else None
    return s


def boot(rows, key, draws=1000, seed=8632):
    by = collections.defaultdict(list)
    for p in rows: by[p[0]].append(p)
    books = list(by)
    rnd = random.Random(seed); vals = []
    for _ in range(draws):
        smp = [p for b in (rnd.choice(books) for _ in books) for p in by[b]]
        v = stats(smp)[key]
        if v is not None: vals.append(v)
    vals.sort()
    return [round(vals[int(0.025 * len(vals))], 3), round(vals[int(0.975 * len(vals)) - 1], 3)]


res = {'bars': BARS, 'strata': {}}
for st in ('uniform', 'risk'):
    rows = [p for p in pages if p[1] == st]
    s = stats(rows)
    s['books'] = len({p[0] for p in rows})
    for k in ('coverage_ocr', 'coverage_o6', 'lift_ocr'):
        s[k + '_ci'] = boot(rows, k)
    res['strata'][st] = s

# per language, uniform stratum, 20+ T10 pages
u = [p for p in pages if p[1] == 'uniform']
langs = collections.Counter(p[2] for p in u if p[3])
res['by_language_uniform'] = {l: {k: (round(v, 3) if isinstance(v, float) else v) for k, v in stats([p for p in u if p[2] == l]).items()}
                              for l, c in langs.most_common() if c >= 20}

su = res['strata']['uniform']
res['verdict'] = {
    'coverage_bar': su['coverage_ocr'] >= BARS['coverage'] and su['coverage_ocr_ci'][0] >= BARS['coverage_lo'],
    'lift_bar': su['lift_ocr'] >= BARS['lift'],
}
res['verdict']['pass'] = res['verdict']['coverage_bar'] and res['verdict']['lift_bar']

txt = json.dumps(res, indent=1, default=lambda x: round(x, 4))
if out: open(out, 'w').write(txt + '\n')
print(txt)
