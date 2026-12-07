import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _persian as P
EXP = '2026-10-01-persian-manuscript-ocr-flash-vs-kraken-5525'
B = 'scripts/eval/results/persian-ganjoor-2026-10-01-stage1b/'
ARMS = [('served', 'served'), ('flash-prod', 'flash'), ('flash-couplet', 'flash+couplet'),
        ('kraken-ppocrv6_medium', 'kraken-ppocrv6-medium'), ('kraken-persian_best', 'kraken-openiti-printed-persian'),
        ('kraken-all_arabic_scripts', 'kraken-openiti-arabic-script'), ('kraken-ms_mellon_print_trans', 'kraken-openiti-ms-mellon'),
        ('kraken-ms_pretrained_trans', 'kraken-openiti-ms-pretrained')]

def rows(repo):
    per = {}
    for f, name in ARMS:
        for r in P.jl(os.path.join(repo, B, f + '-folded.jsonl')):
            per.setdefault(r['id'], {})[name] = r
    out = []
    for s in P.manuscripts(repo):
        arms = per.get(s['id'], {})
        scores = {n: r['acc'] for n, r in arms.items() if r.get('status') == 'scored' and r.get('acc') is not None}
        lg = {n: r['line_global'] for n, r in arms.items() if r.get('line_global') is not None}
        note = 'sequence accuracy vs Ganjoor, folded (higher is better); arms missing = page not located (unlocatable or weak)'
        if lg:
            note += '; line_global by arm: ' + ', '.join('%s %s' % (n, v) for n, v in lg.items())
        out.append(P.base(EXP, s, scores, note))
    return out
