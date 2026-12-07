import json, gzip, os, re

EXP = '2026-12-03-route-korean-lite-manuscript-1409'
ISSUE = 1409
LANG = 'ko'
SCRIPT = 'Hani'
DIRNAME = 'route-korean-lite-manuscript-2026-12-03'


def _lines(path):
    with gzip.open(path, 'rt') as f:
        return [json.loads(l) for l in f if l.strip()]


def rows(repo):
    d = os.path.join(repo, 'scripts/eval/route-judge-6740/results', DIRNAME)
    key = json.load(open(os.path.join(d, 'key.json')))
    sample = json.load(open(os.path.join(d, 'sample.json')))
    verd = {}
    for x in _lines(os.path.join(d, 'verdicts-opus.jsonl.gz')):
        if x.get('verdict') is None:
            continue
        verd.setdefault(x['id'], x)  # first verdict per judged id
    pages = {}
    order = []
    for k in key:
        if k['kind'] != 'item':  # skip wrong_page controls and repeat duplicates
            continue
        pk = '%s:%s' % (k['book_id'], k['page_number'])
        if pk not in pages:
            pages[pk] = {'book_id': k['book_id'], 'page': k['page_number'], 'scores': {}, 'fid': {}}
            order.append(pk)
        v = verd.get(k['judged_as'])
        if v is None:
            continue
        vv = v['verdict']
        arm = k['route']
        if arm in pages[pk]['scores']:
            continue
        pages[pk]['scores'][arm] = 1 if vv.get('accept') else 0
        pages[pk]['scores'][arm + ':wrong'] = 1 if any(df.get('severity') == 'wrong_text' for df in vv.get('defects') or []) else 0
        pages[pk]['fid'][arm] = vv.get('fidelity')
    out = []
    for pk in order:
        p = pages[pk]
        out.append(dict(experiment=EXP, issue=ISSUE, page_key=pk, language=LANG, script=SCRIPT, source='library',
                        book_id=p['book_id'], page_num=p['page'], dataset=None, shelfmark=None, evidence='judge',
                        metric='accepted / wrong_text (Opus judge via agy, blind, image open; first verdict per page per arm)',
                        scores=p['scores'],
                        note='fidelity by arm: %s; script per page not stored (26 of 29 hanmun=Hani, 3 hangul=Kore)' % json.dumps(p['fid'])))
    return out
