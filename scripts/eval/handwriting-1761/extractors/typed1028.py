import json, os
EXP = '2026-11-26-typed-edition-decides-1028'
D = 'scripts/eval/route-judge-6740/results/typed-edition-1028/'

def _load(repo, f):
    with open(os.path.join(repo, D, f), encoding='utf-8') as fh:
        return json.load(fh)

def _arm(r):
    return r.get('router_route') or r['route'].replace('-correct', '')

def rows(repo):
    out = []
    for kind, lang, script, cell in (('zh', 'lzh', 'Hani', 'zh-dice'), ('tib', 'bo', 'Tibt', 'tib-kangyur')):
        samp = _load(repo, 'sample-%s.json' % kind)['cells'][cell]['pages']
        meta = {p['page_id']: p for p in samp}
        sc = {}
        for r in _load(repo, 'scores-%s.json' % kind):
            sc.setdefault(r['page_id'], {})[_arm(r)] = r['cer_fold']
        for pid, p in meta.items():
            note = ('Kanripo window CER (bodyCer, folded); Siku manuscript, Dice<0.90 frame' if kind == 'zh'
                    else 'Derge syllable error (1-identity), window imgnum+-2; Kangyur manuscript folio')
            out.append(dict(experiment=EXP, issue=1028, page_key=pid, language=lang, script=script,
                            source='library', book_id=p['book_id'], page_num=p.get('page_number'),
                            dataset=None, shelfmark=None, evidence='edition',
                            metric='cer' if kind == 'zh' else 'syllable_err',
                            scores=sc.get(pid, {}), note=note))
    return out
