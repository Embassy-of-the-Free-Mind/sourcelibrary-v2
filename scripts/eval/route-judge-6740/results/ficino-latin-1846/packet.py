#!/usr/bin/env python3
# PRIOR ART: scripts/eval/route-judge-6740/judge.mjs `packet` (the file format this writes: packet.json items
# {id, task, lang, image_file, text, source} and key.json rows {id, judged_as, cell, route, kind, page_id, book_id});
# its packet stage is wired to its named cells' draws, so this builds the same files from this run's read directories.
"""Blind packet for #1846: every arm's output on every page, two wrong-page controls per arm, and repeat rows (the
same output judged a second time under another id) for the noise floor.

  packet.py ocr <scratch> <out dir>      arms agy-h4-low (armA) and pero>agy-h4-low (armB)
  packet.py tr  <scratch> <out dir>      arms latin-cli-agy4 (tr-live) and latin-cli-agy4+glossary (tr-gloss)
"""
import hashlib, json, os, sys

kind, S, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
h = lambda s: hashlib.sha256(s.encode()).hexdigest()
sample = json.load(open(os.path.join(S, 'sample-final.json')))
pages = [p for p in sample['pages'] if p['page_id'] not in set(sample.get('dropped_after_read', []))]
CELL = 'latin-blank' if kind == 'ocr' else 'latin-tr-first'
ARMS = {'ocr': [('agy-h4-low', 'armA'), ('pero>agy-h4-low', 'armB')], 'tr': [('latin-cli-agy4', 'tr-live'), ('latin-cli-agy4+glossary', 'tr-gloss')]}[kind]
src = json.load(open(os.path.join(S, 'tr-source.json'))) if kind == 'tr' else {}

def text(d, pid):
    f = os.path.join(S, d, pid + '.txt')
    return open(f).read().strip() if os.path.exists(f) else ''

items, key, seen = [], [], set()
def add(route, p, k, t, extra=None, salt=''):
    pid = p['page_id']
    jid = 'j' + h(f'{CELL}:{pid}:{h(t)}:{k}:{salt}')[:10]
    if jid not in seen:
        seen.add(jid)
        it = {'id': jid, 'task': 'ocr' if kind == 'ocr' else 'translation', 'lang': 'Latin', 'image_file': os.path.join(S, 'img30', pid + '.jpg'), 'text': t}
        if kind == 'tr': it['source'] = src[pid]
        items.append(it)
    key.append({'id': 'k' + h(f'{k}:{CELL}:{route}:{pid}:{salt}')[:10], 'judged_as': jid, 'cell': CELL, 'route': route, 'kind': k, 'page_id': pid, 'book_id': p['book_id'], 'page_number': p['page_number'], 'stratum': p['stratum'], 'year': p['year'], **(extra or {})})

skipped = []
for route, d in ARMS:
    ok = [p for p in pages if text(d, p['page_id']) and (kind == 'ocr' or p['page_id'] in src)]
    skipped += [{'route': route, 'page_id': p['page_id'], 'why': 'no output'} for p in pages if p not in ok]
    for p in ok:
        add(route, p, 'item', text(d, p['page_id']))
    # wrong-page controls: this page's image, the same arm's output for another book's page
    for i in range(2):
        p, o = ok[i], ok[(i + len(ok) // 2) % len(ok)]
        add(route, p, 'wrong_page', text(d, o['page_id']), {'other': o['page_id']})
    # repeats: the same output judged again under its own id (seeded pick, one a stratum where possible)
    picks = sorted(ok, key=lambda p: h('repeat:' + route + p['page_id']))[:3]
    for p in picks:
        add(route, p, 'repeat', text(d, p['page_id']), {'repeat_of': 'item'}, salt='r2')

order = sorted(items, key=lambda it: h('order:' + it['id']))
os.makedirs(OUT, exist_ok=True)
json.dump({'items': order}, open(os.path.join(OUT, 'packet.json'), 'w'), indent=1, ensure_ascii=False)
json.dump(key, open(os.path.join(OUT, 'key.json'), 'w'), indent=1)
json.dump(skipped, open(os.path.join(OUT, 'packet-skipped.json'), 'w'), indent=1)
from collections import Counter
print(len(items), 'judge calls;', Counter(f"{k['route']}/{k['kind']}" for k in key), 'skipped', len(skipped))
