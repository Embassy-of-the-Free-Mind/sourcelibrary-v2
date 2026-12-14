#!/usr/bin/env python3
"""Free-scan filter for the #2110 queue. Reads queue-notheld.jsonl + queue-bibs.jsonl (freehost.mjs) and writes
queue-free.jsonl: works with at least one digital copy at a free host, with the best URI chosen.
- HathiTrust links in WorldCat name Hathi's own OCN in the URI; full view is checked with that OCN (Hathi bib API).
- Google Books: the keyless volumes API was over its daily quota on 2026-12-10, so a Google link is kept as
  `google books (view not checked)` and ranked after verified hosts; the precision sample checks some by eye.
- Hosts beyond the brief's list that serve public-domain scans free (met in the data) are accepted and named.
PRIOR ART: freehost.mjs classifies hosts while fetching; this re-classifies from the stored URIs so the host list can
change without new WorldCat calls.
Usage: queue-free.py <JOB_SCRATCH>"""
import json, re, sys, time, urllib.request
from urllib.parse import urlparse
D = sys.argv[1]
BRIEF = [('archive.org', r'(^|\.)archive\.org$'), ('hathitrust', r'hathitrust\.org$'), ('gallica', r'gallica\.bnf\.fr$|(^|\.)bnf\.fr$'),
         ('mdz/bsb', r'digitale-sammlungen\.de$|mdz-nbn-resolving\.de$|bsb-muenchen\.de$'), ('e-rara', r'e-rara\.ch$'),
         ('slub', r'slub-dresden\.de$'), ('onb', r'onb\.ac\.at$|obvsg\.at$'), ('wellcome', r'wellcome(collection|library)\.org$'),
         ('kb/delpher', r'delpher\.nl$|(^|\.)kb\.nl$'), ('google books', r'books\.google\.')]
EXTRA = [('nlm', r'nlm\.nih\.gov$'), ('science history inst.', r'sciencehistory\.org$'), ('heidelberg', r'uni-heidelberg\.de$'),
         ('gdz göttingen', r'sub\.uni-goettingen\.de$'), ('bhl', r'biodiversitylibrary\.org$'), ('ddb', r'deutsche-digitale-bibliothek\.de$'),
         ('bne', r'bdh(-rd)?\.bne\.es$'), ('internetculturale', r'internetculturale\.it$'), ('e-manuscripta', r'e-manuscripta\.ch$|e-codices'),
         ('hab wolfenbüttel', r'hab\.de$'), ('ulb halle', r'uni-halle\.de$'), ('urn:nbn resolver', r'nbn-resolving\.(de|org)$'),
         ('dfg viewer', r'dfg-viewer\.de$'), ('polona', r'polona\.pl$'), ('bvpb', r'bvpb\.mcu\.es$'),
         ('ub frankfurt', r'sammlungen\.ub\.uni-frankfurt\.de$'), ('ucm madrid', r'patrimoniodigital\.ucm\.es$'),
         ('sbb berlin', r'staatsbibliothek-berlin\.de$'), ('sub hamburg', r'sub\.uni-hamburg\.de$'), ('hebrewbooks', r'hebrewbooks\.org$'),
         ('open library', r'openlibrary\.org$'), ('cjh', r'digital\.cjh\.org$'), ('strasbourg', r'u-strasbg\.fr$|unistra\.fr$'),
         ('ulb düsseldorf', r'ulb\.hhu\.de$'), ('ub bern/zb zürich', r'zb\.uzh\.ch$'), ('uni-wisconsin', r'digital\.library\.wisc\.edu$')]
PAID = r'ezproxy|proquest|eebo|gale|ecco|chadwyck|jstor|ebsco|brill|degruyter|proxy\.|libproxy|primo|wileydigital'


def classify(uri):
    h = (urlparse(uri).hostname or '').lower()
    if re.search(PAID, h) or re.search(PAID, uri):
        return None, 'paid'
    for name, rx in BRIEF:
        if re.search(rx, h):
            return name, 'brief'
    for name, rx in EXTRA:
        if re.search(rx, h):
            return name, 'extra'
    return h, 'unknown'


cache = {}


def hathi_full(uri):
    m = re.search(r'oclc/(\d+)', uri)
    if not m:
        return None
    o = m.group(1)
    if o in cache:
        return cache[o]
    time.sleep(0.4)
    try:
        j = json.load(urllib.request.urlopen(f'https://catalog.hathitrust.org/api/volumes/brief/oclc/{o}.json', timeout=30))
        items = j.get('items') or []
        cache[o] = any('full view' in (i.get('usRightsString') or '').lower() for i in items) if items else None
    except Exception:
        cache[o] = None
    return cache[o]


works = {json.loads(l)['key']: json.loads(l) for l in open(f'{D}/queue-notheld.jsonl')}
bibs = {json.loads(l)['key']: json.loads(l) for l in open(f'{D}/queue-bibs.jsonl')}
out, stats = [], {'checked': 0, 'free': 0, 'paid_only': 0, 'no_uri': 0, 'unknown_only': 0, 'hathi_not_full': 0}
RANK = {'brief': 0, 'extra': 1}
for k, w in works.items():
    b = bibs.get(k)
    if not b:
        continue
    stats['checked'] += 1
    uris = [f['uri'] for f in b['free']] + [o['uri'] for o in b['other']]
    if not uris:
        stats['no_uri'] += 1
        continue
    best, kinds = None, set()
    for u in uris:
        name, kind = classify(u)
        kinds.add(kind)
        if kind not in RANK:
            continue
        verified = True
        if name == 'hathitrust':
            verified = hathi_full(u)
            if verified is False:
                stats['hathi_not_full'] += 1
                continue
        if name == 'google books':
            verified = None
        score = (RANK[kind], 0 if verified else 1)
        if best is None or score < best[0]:
            best = (score, u, name, kind, verified)
    if not best:
        stats['paid_only' if 'paid' in kinds else 'unknown_only'] += 1
        continue
    stats['free'] += 1
    _, u, name, kind, verified = best
    out.append(dict(w, host=name if verified is not None else f'{name} (view not checked)', host_list=kind, url=u,
                    work_id=b['work_id'], work_count=b['work_count']))
with open(f'{D}/queue-free.jsonl', 'w') as f:
    for w in out:
        f.write(json.dumps(w, ensure_ascii=False) + '\n')
print(stats)
