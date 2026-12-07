#!/usr/bin/env python3
"""
Look Sanskrit titles up in Karl Potter's Bibliography of Indian Philosophies (the online edition, as archived by
the Wayback Machine in 2015-16; the live site at faculty.washington.edu/kpotter went offline by 2023), and report
for each title whether Potter lists it and what translations he records (English, partial, other languages).

PRIOR ART: scripts/analysis/sanskrit-census-1304/instrument-check.mjs (the web-search models; they may cite Potter
but cannot open it now it is offline) — this is the deterministic lookup beside them. No other Potter parser in the
repo (git grep -i potter).

Fetch (once, into an empty scratch dir):
  for f in txt1 txt2 txt3 txt4 txtdu txtadu; do curl -sL -o $f.htm \
    "https://web.archive.org/web/2016id_/http://faculty.washington.edu/kpotter/ckeyt/$f.htm"; done
  (txt1-4: texts whose authors can be dated, chronological; txtdu/txtadu: undated authors.)
Usage:
  python3 -I potter-lookup.py <dir with txt*.htm> <cards.json> <out.jsonl>
Matching folds diacritics and case, drops spaces and hyphens, and requires the whole title to match a Potter
title (Potter writes titles without diacritics). A title Potter lacks is "not listed": Potter covers philosophical
works (darsana), so most of the register (ritual, purana, kavya, medicine) is out of his scope by design.
"""
import html, json, re, sys, unicodedata, os

SRC, CARDS, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
OTHER = re.compile(r'\b(?:into|in)\s+(French|German|Italian|Russian|Japanese|Hindi|Bengali|Marathi|Gujarati|Tamil|Telugu|Kannada|'
                   r'Malayalam|Latin|Dutch|Spanish|Polish|Czech|Chinese|Tibetan|Sinhalese|Nepali|Oriya|Urdu|Punjabi|Hungarian)\b')

def fold(s):
    s = unicodedata.normalize('NFKD', s)
    s = ''.join(c for c in s if not unicodedata.combining(c)).lower()
    return re.sub(r'[^a-z]', '', s.replace('sh', 's').replace('ch', 'c'))

def parse(path):
    t = open(path, encoding='latin-1').read()
    paras = re.findall(r'<p[^>]*>(.*?)</p>', t, re.S)
    texts, cur, author = [], None, ''
    for p in paras:
        raw = p
        txt = re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', p))).strip()
        m_auth = re.match(r'^\d+\.\s*<b>(.*?)</b>', p.strip())
        m_text = re.match(r'^(?:&#160;|\s)*\d+\.\s*<i>(.*?)</i>', raw.strip())
        if m_auth:
            author = re.sub(r'<[^>]+>', '', html.unescape(m_auth.group(1))).strip()
        elif m_text:
            title = re.sub(r'<[^>]+>', '', html.unescape(m_text.group(1))).strip()
            cur = {'title': title, 'author': author, 'file': os.path.basename(path), 'items': []}
            texts.append(cur)
        elif cur is not None and re.match(r'^[\dI]+\.\d', txt):
            cur['items'].append(txt)
    return texts

def kinds(items):
    eng, part, other = [], [], []
    for it in items:
        if not re.search(r'[Tt]ranslat', it):
            continue
        o = OTHER.search(it)
        if o and re.search(r'[Tt]ranslated\s+(?:\w+\s+){0,3}(?:into|in)\s+' + o.group(1), it):
            other.append(o.group(1))
        elif re.search(r'[Ss]elections?|[Pp]artly|[Pp]artially|[Pp]ortions?|[Ee]xcerpts?|[Cc]hapters?\s+\d|[Vv]erses?\s+\d', it):
            part.append(it[:160])
        else:
            eng.append(it[:160])
    return eng, part, sorted(set(other))

texts = []
for f in sorted(os.listdir(SRC)):
    if re.match(r'txt.*\.htm$', f):
        texts += parse(os.path.join(SRC, f))
index = {}
for t in texts:
    index.setdefault(fold(t['title']), []).append(t)
print(f'potter: {len(texts)} text records, {len(index)} distinct folded titles', file=sys.stderr)

with open(OUT, 'w') as out:
    for w in json.load(open(CARDS))['works']:
        k = fold(w['iast'])
        hits = index.get(k) or index.get(k + 's') or []  # Potter often writes the plural: Yogasutras, Brahmasutras
        row = {'key': w['key'], 'iast': w['iast'], 'listed': bool(hits), 'n_records': len(hits),
               'authors': sorted({h['author'] for h in hits})[:6]}
        if hits:
            # a title can be several works (root texts and commentaries share names); prefer the author's record
            if w.get('author'):
                fa = fold(w['author'])[:6]
                own = [h for h in hits if fa and fa in fold(h['author'])]
                if own:
                    hits = own
                    row['matched_author'] = True
            eng, part, other = [], [], []
            for h in hits:
                e, p, o = kinds(h['items'])
                eng += e; part += p; other += o
            row.update(english=eng[:5], n_english=len(eng), partial=part[:3], other_languages=sorted(set(other)))
        out.write(json.dumps(row, ensure_ascii=False) + '\n')
