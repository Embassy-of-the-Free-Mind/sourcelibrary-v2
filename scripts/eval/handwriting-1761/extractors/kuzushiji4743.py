import json, os
EXP = '2026-09-15-does-any-current-specialist-ocr-engine-beat-flash-lite-4743'
R = 'scripts/eval/results/benchmark/'
B = 'scripts/eval/benchmark/'

def rows(repo):
    out = []
    for f in ('japanese', 'japanese-ext'):
        res = json.load(open(os.path.join(repo, R + f + '-2026-09-16.json')))
        reg = json.load(open(os.path.join(repo, B + f + '.json')))
        meta = {p['slug']: p for p in reg['pages']}
        for x in res['pages']:
            if 'cursive' not in x['script_class']:
                continue
            m = meta.get(x['slug'], {})
            sc = {}
            for e, v in x['engines'].items():
                if v.get('cer') is not None:
                    sc['cer_vs_lite:' + e] = v['cer']
                if 'loop' in v:
                    sc['loop:' + e] = 1 if v['loop'] else 0
            out.append(dict(experiment=EXP, issue=4743, page_key=x['slug'], language='ja', script='Jpan',
                            source='library', book_id=m.get('book_id'), page_num=m.get('page_number'),
                            dataset=None, shelfmark=None, evidence='model-key', metric='proxy_cer_vs_lite',
                            scores=sc,
                            note='agreement only, no reference text: cer_vs_lite = distance of each engine to gemini-3.1-flash-lite output (lite itself has none); '
                                 'script class %s (%s; woodblock-cursive = printed cursive, manuscript-cursive = handwritten); %s (%s)' % (
                                     x['script_class'], x['substratum'], x.get('title'), x.get('year'))))
    return out
