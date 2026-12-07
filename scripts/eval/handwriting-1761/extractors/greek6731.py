import json, os
EXP = '2026-10-15-gemini-4-argon-hard-hands-greek-ms-rashi-6731'
D = 'scripts/eval/results/hard-hands-6731/'
NAMES = {'G4L': 'G4L', 'C38L': 'C38L', 'OPUS': 'OPUS', 'PROD': 'production', 'KRAKEN': 'kraken-greek-cllg'}

def rows(repo):
    sc = json.load(open(os.path.join(repo, D, 'scored-greek.json'), encoding='utf-8'))
    pg = {p['uid']: p for p in json.load(open(os.path.join(repo, D, 'greek-pages.json'), encoding='utf-8'))}
    out = []
    for p in sc:
        scores = {NAMES.get(a, a): v['cer'] for a, v in p['cells'].items() if v.get('cer') is not None}
        fails = [a for a, v in p['cells'].items() if v.get('cer') is None]
        meta = pg.get(p['uid'], {})
        note = '%s; CER vs Schneider/Berthelot-Ruelle edition span (fitting alignment)' % p['work']
        if fails:
            note += '; failed (not scored): ' + ','.join('%s=%s' % (a, p['cells'][a].get('failure')) for a in fails)
        out.append(dict(experiment=EXP, issue=6731, page_key=p['uid'], language='grc', script='Grek',
                        source='library', book_id=p['book'], page_num=p.get('page'), dataset=None,
                        shelfmark=p['work'], evidence='edition', metric='cer', scores=scores, note=note))
    return out
