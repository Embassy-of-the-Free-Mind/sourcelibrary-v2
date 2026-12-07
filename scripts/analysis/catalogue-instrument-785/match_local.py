"""#785 instrument 3, step 2: match each sampled work against the catalogues held locally.

  - HathiTrust: the full hathifile (hathi_full_20261101), English records only, one per bib record (hathi-eng.jsonl.gz,
    built by streaming the public file through a filter; see the experiment note).
  - translation_catalogs (Mongo, read-only dump): Index Translationum, LoC/OL/Hathi Latin rows, series lists.
  - staged #7769 Wikidata P629 rows (wikidata.jsonl from earthai-l7a).
Candidate rule: the record's author heading carries the work's surname (or an LC variant of it, from harvest.py) with
a matching first initial when both have one; Chinese works by romanized title; anonymous works by every title word.
No model, no web. Output: one row per work with its local candidate records and their ids.

PRIOR ART: scripts/translation-layer/03-* (cluster-level title scorer against translation_catalogs) — Latin only and
no per-record ids for a judge; harvest.py in this directory covers the live APIs.

Usage: python3 -I match_local.py <sample-785.jsonl> <harvest.jsonl> <hathi-eng.jsonl.gz> <translation_catalogs.jsonl.gz> <wikidata.jsonl> <out.jsonl>
"""
import json, sys, gzip, re, unicodedata
from collections import defaultdict
SAMPLE, HARV, HATHI, TC, WD, OUT = sys.argv[1:7]

def fold(s):
    s = unicodedata.normalize('NFKD', s or '')
    return ''.join(c for c in s if not unicodedata.combining(c)).replace('ſ', 's').lower()
def toks(s): return re.findall(r'[a-z0-9]+', fold(s))
def head_surname(a):
    a = fold(a).strip()
    return re.split(r'[,(]', a)[0].strip() if a else ''

works = {}
for l in open(SAMPLE):
    w = json.loads(l); works[w['key']] = w
harv = {}
for l in open(HARV):
    r = json.loads(l); harv[r['key']] = r
targets = {}  # key -> dict(surnames=set, initial, kws, zh)
by_surname = defaultdict(set); zh_title = defaultdict(set); anon_kw = defaultdict(set)
for k, w in works.items():
    h = harv.get(k)
    if not h: continue
    zh = w['lang'] == 'chinese'
    sn = [fold(x).strip() for x in (h.get('surnames') or []) if x]
    fore = ''
    if not zh and ',' in (w.get('author') or ''): fore = fold(w['author'].split(',', 1)[1]).strip()
    kws = [fold(x) for x in (h.get('kws') or [])]
    t = {'surnames': set(sn), 'initial': fore[:1], 'kws': kws, 'zh': zh}
    targets[k] = t
    if zh:
        j = ''.join(kws)
        if len(j) >= 6: zh_title[j].add(k)
    elif sn:
        for s in sn: by_surname[s].add(k)
    elif len(kws) >= 2:
        anon_kw[kws[0]].add(k)

cands = defaultdict(list)
def add(k, rec):
    if len(cands[k]) < 400: cands[k].append(rec)

# HathiTrust
n = 0
with gzip.open(HATHI, 'rt') as f:
    for line in f:
        n += 1
        r = json.loads(line)
        a = r.get('author') or ''
        s = head_surname(a)
        hits = set()
        if s in by_surname:
            fi = fold(a.split(',', 1)[1]).strip()[:1] if ',' in a else ''
            for k in by_surname[s]:
                t = targets[k]
                if not t['initial'] or not fi or fi == t['initial']: hits.add(k)
        tt = toks(r.get('title') or '')
        if zh_title or anon_kw:
            ts = set(tt)
            for tok in ts:
                for k in zh_title.get(tok, ()): hits.add(k)
                for k in anon_kw.get(tok, ()):
                    if all(x in ts for x in targets[k]['kws']): hits.add(k)
        for k in hits:
            add(k, {'src': 'hathi', 'id': 'hathi:' + r['bib'], 'htid': r['htid'], 'oclc': r.get('oclc'), 'title': (r.get('title') or '')[:300],
                    'author': a[:160], 'imprint': (r.get('imprint') or '')[:160], 'year': r.get('year')})
print('hathi rows', n, file=sys.stderr)

# translation_catalogs
with gzip.open(TC, 'rt') as f:
    for line in f:
        r = json.loads(line)
        auth = ' '.join([r.get('author_normalized') or '', r.get('canonical_author_normalized') or '', fold(r.get('author') or '')])
        at = set(toks(auth))
        ot = set(toks(' '.join([r.get('original_title_normalized') or '', r.get('canonical_work_normalized') or ''])))
        hits = set()
        for s in at:
            for k in by_surname.get(s, ()): hits.add(k)
        for tok in ot:
            for k in anon_kw.get(tok, ()):
                if all(x in ot for x in targets[k]['kws']): hits.add(k)
            for k in zh_title.get(tok, ()): hits.add(k)
        for k in hits:
            add(k, {'src': 'tc:' + r['source'], 'id': 'tc:' + str(r['_id']), 'title': (r.get('english_title') or '')[:300],
                    'original_title': (r.get('original_title') or r.get('canonical_work') or '')[:200], 'author': (r.get('author') or r.get('canonical_author') or '')[:160],
                    'translator': r.get('translator'), 'publisher': r.get('publisher'), 'year': r.get('pub_year'), 'source_language': r.get('source_language')})

# staged Wikidata (#7769)
for line in open(WD):
    r = json.loads(line)
    at = set(toks(r.get('orig_author') or '')); ot = set(toks(r.get('orig_title') or ''))
    hits = set()
    for s in at:
        for k in by_surname.get(s, ()): hits.add(k)
    for tok in ot:
        for k in anon_kw.get(tok, ()):
            if all(x in ot for x in targets[k]['kws']): hits.add(k)
    for k in hits:
        add(k, {'src': 'wd', 'id': 'wd:' + r['source_id'], 'title': r.get('en_title'), 'original_title': r.get('orig_title'), 'author': r.get('orig_author'),
                'year': r.get('en_year'), 'orig_lang': r.get('orig_lang'), 'work_qid': r.get('work_qid')})

with open(OUT, 'w') as f:
    for k in works:
        if k in targets: f.write(json.dumps({'key': k, 'records': cands.get(k, [])}, ensure_ascii=False) + '\n')
print('works', len(targets), 'with local candidates', sum(1 for k in targets if cands.get(k)), file=sys.stderr)
