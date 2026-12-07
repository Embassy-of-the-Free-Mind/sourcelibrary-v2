import json, gzip, os
EXP = '2026-11-24-cjk-gpu-cell-845'
D = 'scripts/eval/route-judge-6740/results/cjk-gpu-cell-845/'

def rows(repo):
    key = json.load(open(os.path.join(repo, D + 'key.json')))
    sample = json.load(open(os.path.join(repo, D + 'sample.json')))
    by = {}
    for e in key:
        if e['kind'] == 'item' and e['cell'] == 'jms':
            by.setdefault(e['judged_as'], []).append(e)
    sc = {}
    seen = set()
    for l in gzip.open(os.path.join(repo, D + 'verdicts-opus.jsonl.gz'), 'rt'):
        r = json.loads(l)
        v = r.get('verdict')
        if not isinstance(v, dict) or 'accept' not in v:
            continue
        for e in by.get(r['id'], []):
            if (e['page_id'], e['route']) in seen:
                continue
            seen.add((e['page_id'], e['route']))
            s = sc.setdefault(e['page_id'], {})
            s[e['route']] = 1 if v['accept'] else 0
            s[e['route'] + ':wrong'] = 1 if any(d.get('severity') == 'wrong_text' for d in v.get('defects', [])) else 0
    out = []
    for p in sample:
        if p['cell'] != 'jms':
            continue
        out.append(dict(experiment=EXP, issue=845, page_key=p['page_id'], language='ja', script='Jpan',
                        source='library', book_id=p['book_id'], page_num=p['page_number'], dataset=None,
                        shelfmark=None, evidence='judge', metric='accepted', scores=sc.get(p['page_id'], {}),
                        note='jms cell (Japanese manuscript, arm-n = NDL Koten OCR v3, no correction); leaf %s of a spread; host %s; %s (%s)%s' % (
                            p.get('side'), p.get('host'), p.get('title'), p.get('year'), '; reserve' if p.get('reserve') else '')))
    return out
