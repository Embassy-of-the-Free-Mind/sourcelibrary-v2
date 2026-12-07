import json, os
EXP = '2026-11-22-collate-write-744'
D = 'scripts/eval/route-judge-6740/results/collate-write-744/'

def rows(repo):
    key = json.load(open(os.path.join(repo, D + 'key.json')))
    byj = {e['judged_as']: e for e in key}
    out = []
    seen = set()
    for l in open(os.path.join(repo, D + 'verdicts-opus.jsonl')):
        r = json.loads(l)
        e = byj.get(r['id'])
        v = r.get('verdict')
        if not e or e['kind'] != 'item' or not isinstance(v, dict):
            continue
        if e['page_id'] in seen:
            continue
        seen.add(e['page_id'])
        wrong = any(d.get('severity') == 'wrong_text' for d in v.get('defects', []))
        out.append(dict(experiment=EXP, issue=744, page_key=e['page_id'], language='he', script='Hebr',
                        source='library', book_id=e['book_id'], page_num=e['page_number'], dataset=None,
                        shelfmark=None, evidence='judge', metric='accepted',
                        scores={'collate': 1 if v.get('accept') else 0, 'collate:wrong': 1 if wrong else 0},
                        note='book %s; Hebrew/Aramaic mix (Zohar/Targum), language recorded as he; '
                             'fidelity %s; written-vs-kept-out gate status per page not stored' % (e.get('short'), v.get('fidelity'))))
    return out
