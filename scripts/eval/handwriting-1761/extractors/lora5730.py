import json, gzip, os
EXP = '2026-10-23-greek-ms-lora-score-5730'
D = 'scripts/eval/greek-ms-lora-5730/'

def rows(repo):
    test = {}
    with gzip.open(os.path.join(repo, D, 'data/test.jsonl.gz'), 'rt', encoding='utf-8') as fh:
        for l in fh:
            if l.strip():
                r = json.loads(l)
                test[r['id']] = r
    pages = json.load(gzip.open(os.path.join(repo, D, 'results/results-pages.json.gz'), 'rt', encoding='utf-8'))
    names = {'F': 'F-glm-ocr-lora', 'G': 'G-stock-glm-ocr', 'S': 'S-served', 'L': 'L-flash-lite'}
    out = []
    for p in pages:
        t = test.get(p['id'], {})
        pn = t.get('page_number')
        try:
            pn = int(pn)
        except (TypeError, ValueError):
            pn = None
        sc = {names[a]: v['N'] for a, v in p['arms'].items() if v.get('N') is not None}
        out.append(dict(experiment=EXP, issue=5730, page_key=p['id'], language='grc', script='Grek',
                        source='library', book_id=t.get('book'), page_num=pn, dataset=None,
                        shelfmark=p.get('book'), evidence='edition', metric='cer', scores=sc,
                        note='%s; set %s; view N (Greek base letters) CER vs edition span; can exceed 1; CER 1.0 with 0 letters = empty read' % (p.get('book'), p['set'])))
    return out
