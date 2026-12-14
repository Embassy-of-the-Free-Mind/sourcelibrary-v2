#!/usr/bin/env python3
"""Judge packets for the English check (#2110). For each work, the English candidates from WorldCat (en-wc.jsonl) and
Open Library (en-ol.jsonl), titles de-duplicated (lower-cased first 70 characters, earliest date kept), ranked and capped at 12.
Works with no candidate at all are written to auto-none.json and not judged. Packets go to <out>/packets/pNN.txt.
PRIOR ART: scripts/analysis/translation-gap-paper-954/worldcat-screen-v2.mjs screens records one by one with a model;
here one reader sees all candidates for a work at once, as the #2094 run did.
Usage: build-packets.py <works.jsonl> <en-wc.jsonl> <en-ol.jsonl> <outdir> [chars_per_packet]"""
import json, sys, os, re
works_f, wc_f, ol_f, out = sys.argv[1:5]
budget = int(sys.argv[5]) if len(sys.argv) > 5 else 45000
load = lambda f: {json.loads(l)['key']: json.loads(l) for l in open(f)} if os.path.exists(f) else {}
works = [json.loads(l) for l in open(works_f)]
wc, ol = load(wc_f), load(ol_f)
os.makedirs(f'{out}/packets', exist_ok=True)
def yr(s):
    m = re.search(r'1[4-9]\d\d|20\d\d', str(s or '')); return int(m.group(0)) if m else 9999
CAP = 12
import unicodedata
def fold(x): return re.sub(r'[^a-z0-9 ]', ' ', unicodedata.normalize('NFKD', str(x or '')).encode('ascii', 'ignore').decode().lower())
blocks, auto_none, missing = [], [], []
for w in works:
    k = w['key']
    if k not in wc or k not in ol: missing.append(k); continue
    seen = {}
    for r in wc[k]['res']:
        for b in r['records']:
            t = re.sub(r'\s+', ' ', b.get('title') or '').strip()
            key = t.lower()[:70]
            if key not in seen or yr(b.get('date')) < yr(seen[key][2]):
                seen[key] = ('WC', t[:110], b.get('date'), b.get('creator') or '')
    for r in ol[k]['res']:
        for d in r.get('docs', []):
            t = re.sub(r'\s+', ' ', d.get('title') or '').strip(); key = t.lower()[:70]
            if key not in seen: seen[key] = ('OL', t[:110], d.get('year'), (d.get('author') or '')[:60])
    # Rank, then cap at CAP: shared 4-letter title stems (cognates survive: 'herm', 'triu', 'magi'), translation words,
    # Open Library hits (one per work, already author-matched), earlier dates. A full list ran to 4.6 MB for 1,280 works.
    stems = {t[:4] for t in fold(w['title']).split() if len(t) > 3}
    def score(c):
        ts = fold(c[1]).split()
        return -(3 * len(stems & {t[:4] for t in ts if len(t) > 3}) + 2 * bool(re.search(r'transl|english|englished|done into|rendred|rendered', c[1], re.I))
                 + (1 if c[0] == 'OL' else 0)), yr(c[2])
    cands = sorted(seen.values(), key=score)[:CAP]
    if not cands: auto_none.append(k); continue
    txt = f"### {k}\nWORK: {w['title'][:300]}\nAUTHOR: {w.get('creator') or '(none)'} | PRINTED: {w.get('date')} | LANGUAGE: {w.get('language')}\nENGLISH CANDIDATES:\n" + \
        '\n'.join(f"- [{s}] {t} ({d}) — {a}" for s, t, d, a in cands) + '\n'
    blocks.append(txt)
n, cur, size = 0, [], 0
for b in blocks + [None]:
    if b is None or (size + len(b) > budget and cur):
        if cur:
            open(f'{out}/packets/p{n:02d}.txt', 'w').write('\n'.join(cur)); n += 1
        cur, size = [], 0
    if b: cur.append(b); size += len(b)
json.dump(auto_none, open(f'{out}/auto-none.json', 'w'))
print(f'{len(works)} works: {len(blocks)} with candidates in {n} packets, {len(auto_none)} with none, {len(missing)} not yet fetched')
