import json, gzip, os, re

EXP = '2026-11-02-latin-strata-why-latin-struggles-7947'


def _j(path):
    if os.path.exists(path):
        return json.load(open(path))
    return json.load(gzip.open(path + '.gz'))


def class_of(e):
    m = re.match(r'^[IOTDE]\d+', str(e.get('class') or '').upper())
    if m:
        return m.group(0)
    return 'other:%s' % e['class'] if e.get('class') else 'none'


def claims_of(book_id, pg):
    out = []
    for lane, lst in (('ocr', pg.get('ocr_errors')), ('tr', pg.get('tr_errors')), ('other', pg.get('other'))):
        for i, e in enumerate(lst or []):
            out.append(('%s:%s:%s:%d' % (book_id, pg['page_number'], lane, i), lane, e))
    if pg.get('right_page') == 'no' and not any(e.get('severity') == 'serious' and re.match(r'^I[12]$', class_of(e)) for _, _, e in out):
        out.append(('%s:%s:leaf:0' % (book_id, pg['page_number']), 'other',
                    {'note': 'right_page: no', 'severity': 'serious', 'class': 'I1'}))
    return out


def rows(repo):
    R = os.path.join(repo, 'scripts/eval/results/latin-strata-7947')
    sample = _j(os.path.join(R, 'draw/sample.json'))
    forms = _j(os.path.join(R, 'form/forms-merged.json'))
    verdict = {v['claim_id']: v for v in _j(os.path.join(R, 'second/verdicts.json'))}
    rdir = os.path.join(R, 'first/reviews')
    reviews = {}
    for f in sorted(os.listdir(rdir)):
        if f.endswith('.json'):
            for r in _j(os.path.join(rdir, f)):
                reviews[r['book_id']] = r
    out = []
    for b in sample:
        fm = forms.get(b['book_id'], {}).get('form')
        form = 'manuscript' if fm == 'manuscript' else ('print' if fm in ('print', 'blockbook', 'mixed') else b.get('hand_drawn'))
        if form != 'manuscript':
            continue
        r = reviews.get(b['book_id'])
        if not r:
            continue
        for rp in r.get('pages') or []:
            dp = next((p for p in b['pages'] if p['page_number'] == rp['page_number']), None)
            ser = wr = 0
            for cid, lane, e in claims_of(b['book_id'], rp):
                if e.get('severity') != 'serious':
                    continue
                v = verdict.get(cid)
                if v is not None and v.get('verdict') not in ('confirmed', 'misclassified'):
                    continue
                cls = v['class'] if v and v.get('verdict') == 'misclassified' and v.get('class') else e.get('class')
                ser += 1
                if lane != 'tr' or re.match(r'^T(1|9|10|17)$', class_of({'class': cls})):
                    wr += 1
            out.append(dict(experiment=EXP, issue=7947, page_key='%s:%s' % (b['book_id'], rp['page_number']),
                            language='la', script='Latn', source='library', book_id=b['book_id'],
                            page_num=rp['page_number'], dataset=None, shelfmark=None, evidence='judge',
                            metric='confirmed sense-changing (serious) calls per page, OCR+translation lanes (Opus judge + Opus second reader); wrong_text = calls on text not on the leaf',
                            scores={'sense_errors': ser, 'wrong_text': wr, 'accepted': 0 if ser else 1},
                            note='cell %s|manuscript; form on image: %s; words %s; ocr model %s' % (
                                b.get('era'), fm, (dp or {}).get('words'), (dp or {}).get('ocr_model'))))
    return out
