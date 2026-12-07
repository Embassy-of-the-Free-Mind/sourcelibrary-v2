import json, gzip, os, re, tarfile, hashlib
EXP = '2026-11-04-zh-siku-route-matrix-7263'
D = 'scripts/eval/zh-siku-route-matrix-7263/results/'
PLAN_A = 'scripts/eval/zh-gemini-reocr-7263/results/plan-siku.json.gz'
# text-file arm name -> reported arm name
FILEARM = {'served': 'S', 'P': 'P', 'F': 'F', 'PO': 'PO', 'O': 'O', 'FF': 'FF', 'PFL': 'PFL', 'SFL': 'SFL'}

def _sha(s):
    return hashlib.sha256(s.encode()).hexdigest()[:16]

def rows(repo):
    texts = {}
    t = tarfile.open(os.path.join(repo, D + 'texts.tar.gz'))
    for m in t.getmembers():
        mm = re.match(r'(setA|setB)/texts/(.+)\.([A-Za-z]+)\.txt$', m.name)
        if m.isfile() and mm and mm.group(3) in FILEARM:
            texts[(mm.group(1), mm.group(2), mm.group(3))] = t.extractfile(m).read().decode('utf8')
    # verdicts, keyed by (set, key, text sha); retest / matrix repeats (id has '#') skipped
    ver = {}
    for s in ('setA', 'setB'):
        for l in gzip.open(os.path.join(repo, D + 'verdicts-%s.jsonl.gz' % s), 'rt'):
            x = json.loads(l)
            if x.get('set') != 'abs' or not isinstance(x.get('verdict'), dict) or '#' in x['id']:
                continue
            ver.setdefault((s, x['key'], x['id'].split(':', 1)[1]), x['verdict'])
    cer = {}
    for r in json.load(open(os.path.join(repo, D + 'cer.json'))):
        cer[(r['set'], r['key'], r['arm'])] = r.get('cer_nomark')
    pagesA = {p['key']: p for p in json.load(gzip.open(os.path.join(repo, PLAN_A), 'rt'))['selected']}
    pagesB = {p['key']: p for p in json.load(open(os.path.join(repo, D + 'setB-draw.json')))['pages']}
    out = []
    for s, pages in (('setA', pagesA), ('setB', pagesB)):
        for key, p in pages.items():
            sc = {}
            for (st, k, fa), tx in texts.items():
                if st != s or k != key:
                    continue
                v = ver.get((s, key, _sha(tx)))
                if not v:
                    continue
                a = FILEARM[fa]
                sc[a] = 1 if v.get('accept') else 0
                sc[a + ':wrong'] = 1 if any(d.get('severity') == 'wrong_text' for d in v.get('defects', [])) else 0
            for a in ('S', 'P', 'F', 'PO', 'O', 'FF', 'PFL', 'SFL'):
                c = cer.get((s, key, a))
                if c is not None:
                    sc['cer_vs_kanripo:' + a] = c
            out.append(dict(experiment=EXP, issue=7263, page_key=key, language='zh', script='Hani',
                            source='library', book_id=p['book_id'], page_num=p['page_number'], dataset=None,
                            shelfmark=None, evidence='judge', metric='accepted', scores=sc,
                            note='Siku Quanshu hand-copied cohort, %s (%s); arms S stored, P Paddle, F Opus fresh, PO Paddle>Opus, O stored>Opus, FF Flash-low fresh, PFL Paddle>Flash-low, SFL stored>Flash-low; '
                                 'single Opus judge; cer_vs_kanripo = CER marks excluded where a Kanripo leaf was found (52 of 60 pages); mixed route M and English-translation arms not included' % (
                                     s, 'same 30 pages as 2026-11-03-zh-gemini-reocr-cell-7263' if s == 'setA' else 'new draw')))
    return out
