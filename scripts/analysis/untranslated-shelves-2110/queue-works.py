#!/usr/bin/env python3
"""Queue frame → works (#2110). Groups the digital records in digital.jsonl into works by author surname + the first
four content words of the title (lower-cased, accents folded), keeping every OCLC number and subject seen. Records
dated outside 1450–1800 or in English are dropped. Writes <out>/queue-works.jsonl.
PRIOR ART: the census clusters (surname + first six title words, docs/translation-gap-census-paper §2.4); four words
here because WorldCat digital titles are often truncated transcriptions.
Usage: queue-works.py <outdir>"""
import json, re, sys, unicodedata
out = sys.argv[1]
CORE = ['alchemy', 'hermetism', 'cabala', 'rosicrucians', 'magic', 'astrology']
STOP = set('de des du la le les et in ad ex cum per pro the of a an und der die das von vnd zu im il di della del e o sive seu hoc est id quae qui quod libri liber libro tractatus opus'.split())
def fold(s):
    s = unicodedata.normalize('NFKD', str(s or '')).encode('ascii', 'ignore').decode().lower()
    return re.sub(r'[^a-z0-9 ]', ' ', s.replace('ſ', 's'))
def year(s):
    m = re.search(r'1[4-8]\d\d', str(s or '')); return int(m.group(0)) if m else None
works = {}
for l in open(f'{out}/digital.jsonl'):
    r = json.loads(l)
    y = year(r.get('date'))
    if r.get('language') in ('eng', 'enm') or not y or not (1450 <= y <= 1800): continue
    sur = (fold(r.get('creator')).split() or [''])[-1]
    words = [w for w in fold(r.get('title')).split() if w not in STOP and len(w) > 2][:4]
    k = f"{sur}|{' '.join(words)}"
    w = works.setdefault(k, {'key': 'Q' + str(len(works)), 'title': r['title'], 'creator': r.get('creator') or '', 'date': r.get('date'), 'year': y,
                             'language': r.get('language'), 'subjects': [], 'oclcs': []})
    if r['subject'] not in w['subjects']: w['subjects'].append(r['subject'])
    w['oclcs'].append(r['oclc']); w['year'] = min(w['year'], y)
for w in works.values(): w['subjects'].sort(key=CORE.index)
with open(f'{out}/queue-works.jsonl', 'w') as f:
    for w in works.values(): f.write(json.dumps(w, ensure_ascii=False) + '\n')
print(len(works), 'works from', sum(len(w['oclcs']) for w in works.values()), 'records')
