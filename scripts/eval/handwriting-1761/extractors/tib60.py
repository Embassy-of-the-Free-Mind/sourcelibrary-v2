import json, os
EXP = '2026-11-12-tibetan-half-leaf-read-60'
F = 'scripts/eval/results/tibetan-half-leaf-60/per-page-scores.jsonl'
ARMS = ('A', 'A2', 'W', 'B', 'C', 'C3')

def rows(repo):
    out = []
    with open(os.path.join(repo, F), encoding='utf-8') as fh:
        for line in fh:
            if not line.strip():
                continue
            d = json.loads(line)
            sc = {}
            for a in ARMS:
                v = d.get(a)
                if isinstance(v, dict) and v.get('identity') is not None:
                    sc[a] = v['identity']
            out.append(dict(experiment=EXP, issue=60, page_key=d['id'], language='bo', script='Tibt',
                            source='library', book_id=d['book_id'], page_num=d.get('page_number'),
                            dataset=None, shelfmark=None, evidence='edition', metric='identity',
                            scores=sc,
                            note='syllable identity (higher is better) to printed e-text; %s, %s; arm A=production per-leaf read, C=halves, C3=thirds, W=whole frame, B=downscaled (EAP310 only)' % (d.get('collection'), d.get('set'))))
    return out
