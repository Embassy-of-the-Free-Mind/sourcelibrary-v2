import json, os
EXP = '2026-11-22-collate-734'
D = 'scripts/eval/route-judge-6740/results/collate-734/'

def _jl(p):
    return [json.loads(l) for l in open(p) if l.strip()]

def rows(repo):
    key = json.load(open(os.path.join(repo, D + 'key.json')))
    pp = json.load(open(os.path.join(repo, D + 'collate-score.json')))['per_page']
    byj = {}
    for e in key:
        if e['kind'] == 'item':
            byj.setdefault(e['judged_as'], []).append(e)
    sc = {}
    for fn, pre in (('verdicts-opus.jsonl', ''), ('verdicts-opus-noref.jsonl', 'noref:')):
        seen = set()
        for r in _jl(os.path.join(repo, D + fn)):
            v = r.get('verdict')
            if not isinstance(v, dict):
                continue
            for e in byj.get(r['id'], []):
                kk = (e['page_id'], e['route'])
                if kk in seen:
                    continue
                seen.add(kk)
                s = sc.setdefault(e['page_id'], {})
                s[pre + e['route']] = 1 if v.get('accept') else 0
                s[pre + e['route'] + ':wrong'] = 1 if v.get('invented_spans') else 0
    out = []
    for p in pp:
        out.append(dict(experiment=EXP, issue=734, page_key=p['page_id'], language='he', script='Hebr',
                        source='library', book_id=p['book_id'], page_num=None, dataset=None, shelfmark=None,
                        evidence='judge', metric='accepted', scores=sc.get(p['page_id'], {}),
                        note='hand type: %s (Opus triage by eye); wrong = judge listed invented_spans; '
                             'plain arm names = judge given the Sefaria edition as reference, noref: = re-judged without it; '
                             'collate-wrong only on 10 pages' % p['handRaw']))
    return out
