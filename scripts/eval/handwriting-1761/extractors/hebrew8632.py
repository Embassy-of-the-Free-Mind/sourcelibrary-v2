import json, os
EXP = '2026-11-13-hebrew-mss-cell-8632'
D = 'scripts/eval/route-judge-6740/results/hebrew-mss-cell-8632/'

def _jl(p):
    return [json.loads(l) for l in open(p) if l.strip()]

def rows(repo):
    key = json.load(open(os.path.join(repo, D + 'key.json')))
    sample = json.load(open(os.path.join(repo, D + 'sample.json')))
    pages = sample['cells']['hebrew-flash3-manuscript']['pages']
    pinfo = {p['page_id']: p for p in pages}
    # judged_as -> list of key entries (identical text shares one verdict)
    by = {}
    for e in key:
        if e['kind'] == 'item':
            by.setdefault(e['judged_as'], []).append(e)
    out = {}
    for judge in ('opus', 'gemini'):
        seen = set()
        for r in _jl(os.path.join(repo, D + 'verdicts-%s.jsonl' % judge)):
            v = r.get('verdict')
            if not isinstance(v, dict) or 'accept' not in v:
                continue
            for e in by.get(r['id'], []):
                kk = (e['page_id'], e['route'])
                if kk in seen:
                    continue
                seen.add(kk)
                s = out.setdefault(e['page_id'], {})
                s['%s-judge:%s' % (judge, e['route'])] = 1 if v['accept'] else 0
                s['%s-judge:%s:wrong' % (judge, e['route'])] = 1 if any(
                    d.get('severity') == 'wrong_text' for d in v.get('defects', [])) else 0
    res = []
    for p in pages:
        e = next(x for x in key if x['page_id'] == p['page_id'])
        res.append(dict(experiment=EXP, issue=8632, page_key=p['page_id'], language='he', script='Hebr',
                        source='library', book_id=p['book_id'], page_num=p['page_number'], dataset=None,
                        shelfmark=None, evidence='judge', metric='accepted',
                        scores=out.get(p['page_id'], {}),
                        note='router script class %s (basis %s); hand type not stored' % (p.get('script'), p.get('script_basis'))))
    return res
