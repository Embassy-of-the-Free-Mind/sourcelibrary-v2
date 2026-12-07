import json, gzip, os
EXP = '2026-11-25-persian-makhzan-851'
D = 'scripts/eval/route-judge-6740/results/persian-makhzan-851/'
CELL = 'manuscript'

def _jl(p):
    return [json.loads(l) for l in gzip.open(p, 'rt') if l.strip()]

def rows(repo):
    key = json.load(open(os.path.join(repo, D + 'key.json')))
    sample = json.load(open(os.path.join(repo, D + 'sample.json')))
    pages = sample['cells'][CELL]['pages']
    by = {}
    for e in key:
        if e['kind'] == 'item' and e['cell'] == CELL:
            by.setdefault(e['judged_as'], []).append(e)
    sc = {}
    for judge in ('opus', 'gemini'):
        seen = set()
        for r in _jl(os.path.join(repo, D + 'verdicts-%s.jsonl.gz' % judge)):
            v = r.get('verdict')
            if not isinstance(v, dict) or 'accept' not in v:
                continue
            for e in by.get(r['id'], []):
                kk = (e['page_id'], e['route'])
                if kk in seen:
                    continue
                seen.add(kk)
                s = sc.setdefault(e['page_id'], {})
                s['%s-judge:%s' % (judge, e['route'])] = 1 if v['accept'] else 0
                s['%s-judge:%s:wrong' % (judge, e['route'])] = 1 if any(
                    d.get('severity') == 'wrong_text' for d in v.get('defects', [])) else 0
    out = []
    for p in pages:
        out.append(dict(experiment=EXP, issue=851, page_key=p['page_id'], language='fa', script='Arab',
                        source='library', book_id=p['book_id'], page_num=p['page_number'], dataset=None,
                        shelfmark=None, evidence='judge', metric='accepted', scores=sc.get(p['page_id'], {}),
                        note='manuscript cell; title: %s; provider %s' % (p.get('title'), p.get('provider'))))
    return out
