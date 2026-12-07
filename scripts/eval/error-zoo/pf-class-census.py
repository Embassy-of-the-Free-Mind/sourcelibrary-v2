#!/usr/bin/env python3
# PRIOR ART: zoo-stats.py (cross-tabs of the 11-11 gather; no severity_v2, no uniform stratum) and pooled-defects.py
# (defects per 1,000 words for /quality). This reads pf-class-census.mjs output: sure-critical defects by zoo class,
# mechanism family, writing model and language, uniform stratum only, plus a keyword split of O6/T7/O1/O5.
# Usage (repo root): python3 -I scripts/eval/error-zoo/pf-class-census.py <pf.json>
import json, sys, re, random, collections as C

P = [x for x in json.load(open(sys.argv[1])) if x.get('stratum') == 'uniform']
ZOO = dict(re.findall(r'^### ([IOTDE]\d+) · (.+?)(?: —|$)', open('.claude/docs/page-error-taxonomy.md').read(), re.M))
crit = lambda d: d['sev'] == 'critical' and d.get('sure') is True
D = [(x, d) for x in P for d in x['defects']]
print(f"uniform pages {len(P)} in {len({x['book'] for x in P})} books; defects {len(D)}; zoo classes {len(ZOO)}")
print('codes outside the zoo:', sorted({d['cls'] for _, d in D if d['cls'] not in ZOO}))

cc = C.Counter(d['cls'] for _, d in D if crit(d)); tot = sum(cc.values())
print(f'\nsure-critical defects by class (n={tot}); layer split')
for k, v in cc.most_common(20):
    lay = C.Counter(d.get('layer') for _, d in D if crit(d) and d['cls'] == k)
    print(f'  {k:4} {ZOO.get(k, "?")[:44]:44} {v:6} {v / tot:5.1%} {dict(lay)}')
FAM = {'reads what it expects': 'O1 O3 O6 O7 O8 T7 T10', 'page unit': 'I1 I3 I4 I5 I6', 'furniture': 'O11 O12 O14 O17 T13',
       'seam': 'T4 T5 T6', 'two texts': 'T11 T12', 'self-tags / instruments': 'O16 I7 E2', 'display': 'D1 T3'}
fam = {c: f for f, cs in FAM.items() for c in cs.split()}
fc = C.Counter(fam.get(d['cls'], 'other (T1 T8 T9 O5 O4 ...)') for _, d in D if crit(d))
print('\nby mechanism family (page-error-taxonomy.md "The shape of the problem"):', {k: f'{v / tot:.0%}' for k, v in fc.most_common()})

n_crit = [sum(crit(d) for d in x['defects']) for x in P]
print(f'\npages with >=1 sure-critical {sum(c > 0 for c in n_crit) / len(P):.0%}; with >=5 {sum(c >= 5 for c in n_crit) / len(P):.0%}')

def per_page(key, minn=150):
    g = C.defaultdict(lambda: [0, 0])
    for x, c in zip(P, n_crit):
        g[x.get(key) or 'none'][0] += 1; g[x.get(key) or 'none'][1] += c
    print(f'\nsure-critical defects per page by {key} (n>={minn})')
    for k, (n, h) in sorted(g.items(), key=lambda t: -t[1][0]):
        if n >= minn: print(f'  {str(k)[:34]:34} n={n:6} {h / n:4.1f}')
for k in ('ocr_model', 'tr_model', 'lang'): per_page(k)

print('\ntranscription sure-critical per page, OCR model WITHIN language (n>=40)')
g = C.defaultdict(lambda: [0, 0])
for x in P:
    k = (x.get('lang'), x.get('ocr_model')); g[k][0] += 1
    g[k][1] += sum(crit(d) and d.get('layer') == 'transcription' for d in x['defects'])
for lang in ('Latin', 'German', 'Greek', 'French', 'Italian', 'Hebrew', 'Arabic', 'Dutch', 'English'):
    rows = sorted(((m, v) for (l, m), v in g.items() if l == lang and v[0] >= 40), key=lambda t: -t[1][0])
    print(f'  {lang:8}', '  '.join(f'{str(m)[:24]} {v[1] / v[0]:.1f} (n={v[0]})' for m, v in rows))

B = [('proper name / place', r'\b(name|place|person|author|city|surname|personal|toponym|king|saint)\b'),
     ('number / date / folio', r'\b(numeral|number|digit|date|year|folio|page number|dose|quantity|roman)\b|\d'),
     ('abbreviation', r'\b(abbreviat|contraction|suspension|tilde|macron|nomina sacra)'),
     ('character look-alike', r'(long s|ſ|ligature|look-alike|confus|mistak\w* for|instead of|read as|rendered as|transcribed as)'),
     ('word dropped / added', r'\b(omit|missing|dropped|left out|skipped|added|inserted)\b'),
     ('negation / sense', r'\b(negat|opposite|revers|invert|not\b)'),
     ('symbol', r'(symbol|sign|glyph|🜔|☉|☽|♀|♂)')]
def bucket(t):
    t = t.lower()
    return next((n for n, rx in B if re.search(rx, t)), 'other wrong word')
for cls in ('O6', 'T7', 'O1', 'O5', 'E2'):
    ds = [(x, d) for x, d in D if d['cls'] == cls and crit(d)]
    print(f'\n{cls} n={len(ds)}', [(k, f'{v / len(ds):.0%}') for k, v in C.Counter(bucket(d['what']) for _, d in ds).most_common()])
    random.seed(1)
    for x, d in random.sample(ds, min(5, len(ds))): print('   -', x.get('lang'), d.get('layer'), '|', d['what'][:140])

en = [x for x in P if any(d.get('layer') == 'english' and crit(d) for d in x['defects'])]
t7 = [x for x in P if any(d['cls'] == 'T7' and crit(d) for d in x['defects'])]
up = lambda xs: sum(any(d.get('layer') == 'transcription' and crit(d) for d in x['defects']) for x in xs) / len(xs)
print(f'\nEnglish downstream of the transcription: T7 pages {len(t7)}, {up(t7):.0%} also carry a sure-critical transcription'
      f' defect; all pages with a sure-critical English defect {len(en)}, {up(en):.0%}')
