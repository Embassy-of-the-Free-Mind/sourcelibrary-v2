import json, os
EXP = '2026-10-04-coptic-ocr-and-english-vs-scriptorium-5778'
D = 'scripts/eval/results/coptic-5778/'

def rows(repo):
    samp = {}
    with open(os.path.join(repo, D, 'sample.jsonl'), encoding='utf-8') as fh:
        for l in fh:
            if l.strip():
                r = json.loads(l)
                samp[r['id']] = r
    sc = json.load(open(os.path.join(repo, D, 'scores.json'), encoding='utf-8'))
    names = {'stored': 'stored', 'lite': 'flash-lite', 'flash': 'flash'}
    out = []
    for p in sc['pages']:
        if p.get('stratum') != 'manuscript':
            continue
        s = samp.get(p['id'], {})
        pn = p.get('page_number')
        try:
            pn = int(pn)
        except (TypeError, ValueError):
            pn = None
        scores = {names.get(a, a): v['cer'] for a, v in p['arms'].items() if isinstance(v, dict) and v.get('cer') is not None}
        out.append(dict(experiment=EXP, issue=5778, page_key=p['id'], language='cop', script='Copt',
                        source='library', book_id=s.get('book_id'), page_num=pn, dataset=None, shelfmark=None,
                        evidence='edition', metric='cer', scores=scores,
                        note='%s; vs SCRIPTORIUM %s (%s); stored arm absent where the page has no stored OCR' % (
                            p.get('title'), p.get('corpus'), 'same witness' if p.get('same_edition') else 'other edition')))
    return out
