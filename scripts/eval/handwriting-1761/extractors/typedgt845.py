import csv, json, os
EXP = '2026-11-25-typed-gt-845'
D = 'scripts/eval/route-judge-6740/results/typed-gt-845/'
CELLS = {'manuscript': ('fa', 'Arab'), 'jms': ('ja', 'Jpan')}

def rows(repo):
    with open(os.path.join(repo, D, 'candidates.tsv'), encoding='utf-8', newline='') as fh:
        cands = [r for r in csv.DictReader(fh, delimiter='\t') if r['cell'] in CELLS]
    sc = {}
    for r in json.load(open(os.path.join(repo, D, 'scores.json'), encoding='utf-8')):
        if r['cell'] in CELLS and r.get('cer_fold') is not None:
            sc.setdefault(r['page_id'], {})[r['route']] = r['cer_fold']
    out = []
    for c in cands:
        lang, script = CELLS[c['cell']]
        try:
            pn = int(c['page'])
        except (TypeError, ValueError):
            pn = None
        scores = sc.get(c['page_id'], {})
        note = '%s cell, %s; folded CER vs typed edition span' % (c['cell'], 'Persian manuscript' if lang == 'fa' else 'Japanese manuscript')
        note += '; title %s; edition status: %s' % (c['title'], c['status'] or 'n/a')
        if c['draw']:
            note += '; ' + c['draw'] + ' page'
        if not scores:
            note += '; NOT scored (no matched edition span)'
        out.append(dict(experiment=EXP, issue=845, page_key=c['page_id'], language=lang, script=script,
                        source='library', book_id=c['book_id'], page_num=pn, dataset=None, shelfmark=None,
                        evidence='edition', metric='cer', scores=scores, note=note[:400]))
    return out
