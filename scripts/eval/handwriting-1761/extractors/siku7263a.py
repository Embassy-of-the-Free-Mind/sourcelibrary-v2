import json, gzip, os
EXP = '2026-11-03-zh-gemini-reocr-cell-7263'
D = 'scripts/eval/zh-gemini-reocr-7263/results/'
ARM = {'served': 'S', 'P': 'P', 'O': 'O'}

def _jl(p):
    return [json.loads(l) for l in gzip.open(p, 'rt') if l.strip()]

def rows(repo):
    plan = json.load(gzip.open(os.path.join(repo, D + 'plan-siku.json.gz'), 'rt'))
    sc = {}
    for r in _jl(os.path.join(repo, D + 'verdicts-siku.jsonl.gz')):
        if r.get('set') != 'abs' or not isinstance(r.get('verdict'), dict):
            continue
        v = r['verdict']
        wrong = 1 if any(d.get('severity') == 'wrong_text' for d in v.get('defects', [])) else 0
        for a in r['arms']:
            s = sc.setdefault(r['key'], {})
            n = ARM[a]
            if n in s:
                continue
            s[n] = 1 if v.get('accept') else 0
            s[n + ':wrong'] = wrong
    out = []
    for p in plan['selected']:
        out.append(dict(experiment=EXP, issue=7263, page_key=p['key'], language='zh', script='Hani',
                        source='library', book_id=p['book_id'], page_num=p['page_number'], dataset=None,
                        shelfmark=None, evidence='judge', metric='accepted', scores=sc.get(p['key'], {}),
                        note='Siku Quanshu (hand-copied cohort, #5600; page tagged %s by OCR); arms S stored, P Paddle whole-page lane, O Opus correction; '
                             'stored model %s; single Opus judge' % (p['script'].get('script_type'), p.get('stored_model'))))
    return out
