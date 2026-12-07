import json, os
EXP = '2026-10-04-hidden-flash-5795'
D = 'scripts/eval/results/hidden-flash-5795/'
LANG = {'fas': 'fa', 'san': 'sa', 'pli': 'pi', 'ara': 'ar', 'gez': 'gez'}

def _script(s):
    s = (s or '').lower()
    if s.startswith('sharada'): return 'Shrd'
    if s.startswith('sinhala'): return 'Sinh'
    if s.startswith('hebrew'): return 'Hebr'
    if s.startswith('devanagari'): return 'Deva'
    if s.startswith('ethiopic'): return 'Ethi'
    if 'syriac' in s: return 'Arab+Syrc'
    if s.startswith('arabic'): return 'Arab'
    return None

def rows(repo):
    labels = {}
    for l in open(os.path.join(repo, D + 'labels-pass1.jsonl')):
        x = json.loads(l)
        labels[x['slug']] = x
    res = json.load(open(os.path.join(repo, D + 'results.json')))['pages']
    out = []
    for p in res:
        lab = labels.get(p['slug'])
        if not lab or lab['manuscript_or_print'] != 'manuscript' or lab['page_class'] != 'text':
            continue
        sc = {}
        a = p.get('agreement_chars')
        if a is not None:
            sc['agreement_chars:flash-vs-lite'] = a
        for arm in ('lite', 'flash'):
            if arm in p['arms']:
                sc['catastrophic:' + arm] = 1 if p['arms'][arm].get('catastrophic') else 0
        if p['label_ok'] in ('yes', 'no'):
            sc['label_ok'] = 1 if p['label_ok'] == 'yes' else 0
        j = p.get('adjudication')
        if j:
            sc['eye:flash_wins'] = 1 if j['verdict'] == 'flash' else 0
            sc['eye:lite_wins'] = 1 if j['verdict'] == 'lite' else 0
            sc['flash_invented'] = 1 if j.get('flash_invented') else 0
            sc['lite_invented'] = 1 if j.get('lite_invented') else 0
        out.append(dict(experiment=EXP, issue=5795, page_key=p['slug'], language=LANG[p['family']],
                        script=_script(lab['observed_script']), source='library', book_id=p['book_id'],
                        page_num=p['page_number'], dataset=None, shelfmark=None, evidence='eye', metric='agreement_and_eye',
                        scores=sc,
                        note='family-label language; observed script "%s", observed language "%s"; page_class %s; '
                             'agreement = flash vs lite character agreement, no reference text; eye = blinded Claude adjudication on the 10 lowest-agreement pages of the family; '
                             'script from the first-pass label read' % (lab['observed_script'], lab['observed_language'], lab['page_class'])))
    return out
