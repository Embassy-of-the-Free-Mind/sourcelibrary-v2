import json, gzip, os, re

EXP = '2026-11-03-latin-manuscript-reader-test-7947'
ARMS = {'stored': 'S', 'agyread': 'A', 'armc': 'B', 'opus': 'C'}
WRONG_KINDS = {'invented text', 'invented margin', 'wrong leaf', 'strip of several openings: described or invented, not read'}


def _j(path):
    if os.path.exists(path):
        return json.load(open(path))
    return json.load(gzip.open(path + '.gz'))


def class_of(e):
    c = str(e.get('class') or '').upper()
    m = re.match(r'^[IOTDE]\d+', c)
    if m:
        return m.group(0)
    return 'other:%s' % e['class'] if e.get('class') else 'none'


def kind_of(e, lane):
    c = class_of(e)
    t = ' '.join(str(e.get(k) or '') for k in ('problem', 'note', 'ocr', 'image', 'source'))
    if re.match(r'^I[57]$', c) or c == 'O14' or re.search(r'microfilm|contact[- ]?strip|strip of (five|six|\d) openings|openings in one strip', t, re.I | re.A):
        return 'strip of several openings: described or invented, not read'
    if re.match(r'^I[12]$', c) or re.search(r'wrong leaf|another leaf|different leaf|printed pages away|next leaf', t, re.I | re.A):
        return 'wrong leaf'
    if re.match(r'^I[34]$', c) or re.search(r'facing (page|leaf)|neighbou?r(ing)? (page|leaf)|unsplit spread|full opening', t, re.I | re.A):
        return 'facing page read into this one'
    if lane == 'tr':
        return 'tr'
    if re.search(r'long[- ]s|\bſ\b|ſ|\bs/f\b|\bf/s\b|\bf for s\b|\bs for f\b', t, re.I | re.A):
        return 'long s / f'
    img = str(e.get('image') or '')
    if re.search(r'abbrev|suspension|contraction|macron|tilde|nomen sacrum|brevigraph|ꝑ|ꝓ|ꝗ|ꝯ|q̄|p̄|⁊|expan', t, re.I | re.A) \
            or re.search(r'[^\W\d_]\[[a-z]{1,6}\]|[̃̄̅]|[õũĩẽñ]', img):
        return 'abbreviation'
    if c == 'O7' or re.search(r'numer|digit|date|year|citation|chapter|verse|folio|roman numeral|number', t, re.I | re.A):
        return 'numerals'
    if c in ('O12', 'O13') or re.search(r'margin|gloss|annotation|later hand', t, re.I | re.A):
        return 'invented margin' if re.search(r'invent|not on|absent|fabricat', t, re.I | re.A) else 'margin mishandled'
    if re.match(r'^O(1|2|3)$', c) or re.search(r'invent|fabricat|not on the (page|leaf|image)|confabul|hallucin', t, re.I | re.A):
        return 'invented text'
    return 'other'


def claims_of(book_id, pg):
    out = []
    for lane, lst in (('ocr', pg.get('ocr_errors')), ('tr', pg.get('tr_errors')), ('other', pg.get('other'))):
        for i, e in enumerate(lst or []):
            out.append(('%s:%s:%s:%d' % (book_id, pg['page_number'], lane, i), lane, e))
    if pg.get('right_page') == 'no' and not any(e.get('severity') == 'serious' and re.match(r'^I[12]$', class_of(e)) for _, _, e in out):
        out.append(('%s:%s:leaf:0' % (book_id, pg['page_number']), 'other',
                    {'note': 'right_page: no - the image is not the leaf of this text', 'severity': 'serious', 'class': 'I1'}))
    return out


def rows(repo):
    base = os.path.join(repo, 'scripts/eval/results/latin-ms-reader-7947/run')
    D = os.path.join(base, 'judge/ms')
    sset = _j(os.path.join(base, 'sets/ms.json'))
    key = _j(os.path.join(D, 'key.json'))
    second = _j(os.path.join(D, 'second/verdicts.json'))
    verdict = {v['claim_id']: v for v in second}
    rdir = os.path.join(D, 'first/reviews')
    reviews = []
    for f in sorted(os.listdir(rdir)):
        if f.endswith('.json'):
            reviews.extend(_j(os.path.join(rdir, f)))
    meta = {(p['book_id'], p['page_number']): p for p in sset}
    per = {}  # (book,page) -> {arm: (accept, wrong)}
    for r in reviews:
        k = key.get(r['book_id'])
        if not k or k['arm'] not in ARMS:
            continue
        for rp in r.get('pages') or []:
            if (k['book_id'], rp['page_number']) not in meta:
                continue
            ser = wr = 0
            for cid, lane, e in claims_of(r['book_id'], rp):
                if lane == 'tr' or e.get('severity') != 'serious':
                    continue
                v = verdict.get(cid)
                cls = v['class'] if v and v.get('verdict') == 'misclassified' and v.get('class') else e.get('class')
                e2 = dict(e); e2['class'] = cls
                wrong = bool(re.match(r'^(I1|I2|O1|O2|O3)$', class_of(e2))) or kind_of(e2, lane) in WRONG_KINDS
                if v and v.get('verdict') in ('confirmed', 'misclassified'):
                    ser += 1
                    wr += 1 if wrong else 0
            per.setdefault((k['book_id'], rp['page_number']), {})[ARMS[k['arm']]] = (0 if ser else 1, 1 if wr else 0)
    out = []
    for (bid, pn), arms in per.items():
        m = meta[(bid, pn)]
        sc = {}
        for a, (acc, w) in arms.items():
            sc[a] = acc
            sc[a + ':wrong'] = w
        out.append(dict(experiment=EXP, issue=7947, page_key='%s:%s' % (bid, pn), language='la', script='Latn',
                        source='library', book_id=bid, page_num=pn, dataset=None, shelfmark=None, evidence='judge',
                        metric='accepted (no confirmed serious OCR/page call; Opus judge + Opus second reader)',
                        scores=sc, note='manuscript set ms (lite-read, strips out); %s; %s words; arms S stored, A agy flash-low@4, B PERO>agy, C Opus reader' % (m.get('published'), m.get('words'))))
    out.sort(key=lambda r: r['page_key'])
    return out
