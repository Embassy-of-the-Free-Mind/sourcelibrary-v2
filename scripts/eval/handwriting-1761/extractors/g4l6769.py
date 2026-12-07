import json, os

EXP = '2026-10-16-gemini-4-argon-low-reread-pilot-greek-ms-rashi-6769'


def rows(repo):
    d = os.path.join(repo, 'scripts/eval/results/g4-reread-pilot-6769')
    key = json.load(open(os.path.join(d, 'key-greek.json')))
    sc = json.load(open(os.path.join(d, 'score-greek.json')))['greek']
    book = key['book']
    out, seen = [], set()
    for p in sc['pages']:
        if p.get('kind') != 'sample':  # controls (planted-error copies) skipped
            continue
        k = key['key'][p['uid']]
        pk = '%s:%s' % (k['book_id'], k['page_number'])
        if pk in seen:
            continue
        seen.add(pk)
        res = p.get('result')
        scores = {}
        if res in ('better', 'same', 'worse'):
            scores = {'g4l_better_than_served': 1 if res == 'better' else 0,
                      'served_better_than_g4l': 1 if res == 'worse' else 0}
        out.append(dict(experiment=EXP, issue=6769, page_key=pk, language='grc', script='Grek', source='library',
                        book_id=k['book_id'], page_num=k['page_number'], dataset=None, shelfmark='Grec 1841 (Proclus, In Timaeum)',
                        evidence='judge', metric='blind A/B preference (Opus judge vs image): G4L re-read better/same/worse than served text; not an accept/CER score',
                        scores=scores,
                        note='result=%s, confidence=%s; served model %s; page records are whole spreads; column order G4L=%s served=%s' % (
                            res, p.get('confidence'), k.get('served_model'), p.get('order_g4l'), p.get('order_served'))))
    return out
