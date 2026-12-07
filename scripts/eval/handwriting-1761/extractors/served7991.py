import json, gzip, os

EXP = '2026-11-03-sanskrit-greek-served-quality-7991'
SERIOUS = ('misleads', 'wrong_text')


def _read(p):
    if os.path.exists(p):
        return open(p, encoding='utf8').read()
    return gzip.open(p + '.gz', 'rt', encoding='utf8').read()


def rows(repo):
    R = os.path.join(repo, 'scripts/eval/sa-gr-served-7991/results/run')
    sample = json.loads(_read(os.path.join(R, 'sample.json')))
    ocr = {}
    for l in _read(os.path.join(R, 'verdicts-ocr.jsonl')).split('\n'):
        if l.strip():
            x = json.loads(l)
            if x.get('verdict') and x['page_id'] not in ocr:
                ocr[x['page_id']] = x['verdict']
    sec = {v['claim_id']: v for v in json.loads(_read(os.path.join(R, 'second-verdicts.json')))}
    out = []
    for s in sample:
        if s['stratum'].split('|')[0] != 'manuscript':
            continue
        v = ocr.get(s['page_id'])
        if v is None:
            continue
        judged = conf = wrong_j = wrong_c = 0
        for i, d in enumerate(v.get('defects') or []):
            if d.get('severity') not in SERIOUS:
                continue
            judged += 1
            wrong_j += d['severity'] == 'wrong_text'
            sv = sec.get('%s:ocr:%d' % (s['page_id'], i))
            if sv is None or sv['verdict'] in ('confirmed', 'misclassified'):
                conf += 1
                wrong_c += d['severity'] == 'wrong_text'
        lang = 'sa' if s['language'] == 'Sanskrit' else 'grc'
        out.append(dict(experiment=EXP, issue=7991, page_key='%s:%s' % (s['book_id'], s['page_number']),
                        language=lang, script='Deva' if lang == 'sa' else 'Grek', source='library',
                        book_id=s['book_id'], page_num=s['page_number'], dataset=None, shelfmark=None, evidence='judge',
                        metric='served OCR text judged by Opus (#7866 judge): accepted, serious calls (misleads+wrong_text) before/after second reader',
                        scores={'accepted_judged': 1 if v.get('accept') else 0,
                                'wrong_text_judged': 1 if wrong_j else 0,
                                'wrong_text_confirmed': 1 if wrong_c else 0,
                                'sense_errors_judged': judged, 'sense_errors_confirmed': conf,
                                'fidelity_judged': v.get('fidelity')},
                        note='stratum %s; year %s; %s words; ocr model %s; one served page per book; script on Sanskrit pages varies (Devanagari 25/30, Newari, Bengali, Grantha/Tamil; not kept per page here)' % (
                            s['stratum'], s.get('year'), s.get('words'), s['prov'].get('ocr_model'))))
    return out
