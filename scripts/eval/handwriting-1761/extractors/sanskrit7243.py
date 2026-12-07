import json, gzip, os
EXP = '2026-10-24-sanskrit-gex45-vs-flash-7243'
D = 'scripts/eval/sanskrit-gex45-7243/'

def rows(repo):
    r = json.load(gzip.open(os.path.join(repo, D + 'results.json.gz'), 'rt'))
    pg = json.load(open(os.path.join(repo, D + 'pages.json')))['pages']
    info = {p['slug']: p for p in pg}
    out = []
    for p in r['pages']:
        if p['kind'] != 'manuscript':
            continue
        i = info.get(p['slug'], {})
        obs = i.get('observed', {})
        cat = i.get('catalogue', {})
        scores = {a: v['N'] for a, v in p['arms'].items() if v.get('N') is not None}
        out.append(dict(experiment=EXP, issue=7243, page_key=p['slug'], language='sa',
                        script='Deva', source='library', book_id=i.get('book_id'),
                        page_num=i.get('page_number'), dataset=None, shelfmark=None,
                        evidence='model-key', metric='cer', scores=scores,
                        note='CER view N vs Opus-adjudicated reference (ref noise ~7%%); arms F,F2 Flash 3.8 low; S Surya2; C Chandra2; D dots.ocr; Q Qwen3-VL; P5 PP-OCRv5; PV PaddleOCR-VL; '
                             'observed script %s; %s; hard=%s' % (obs.get('script'), cat.get('title'), p.get('hard'))))
    return out
