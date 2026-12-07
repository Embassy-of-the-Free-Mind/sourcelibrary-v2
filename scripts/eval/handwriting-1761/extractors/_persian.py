import json, os
SAMPLE = 'scripts/eval/results/persian-ganjoor-2026-10-01/sample.jsonl'
STRATA = 'scripts/eval/persian-ganjoor/strata.json'

def jl(p):
    with open(p, encoding='utf-8') as fh:
        return [json.loads(l) for l in fh if l.strip()]

def manuscripts(repo):
    strata = json.load(open(os.path.join(repo, STRATA), encoding='utf-8'))
    samp = jl(os.path.join(repo, SAMPLE))
    return [s for s in samp if strata.get(s['id'], {}).get('stratum') == 'manuscript']

def base(experiment, s, scores, note):
    try:
        pn = int(s.get('page_number'))
    except (TypeError, ValueError):
        pn = None
    return dict(experiment=experiment, issue=5525, page_key=s['id'], language='fa', script='Arab',
                source='library', book_id=s.get('book_id'), page_num=pn, dataset=None, shelfmark=None,
                evidence='edition', metric='seq_acc', scores=scores, note=note)
