#!/usr/bin/env python3
# PRIOR ART: scripts/eval/route-judge-6740/judge.mjs `packet` — builds the blind packet from a drawn sample of library
# pages (Mongo ids, R2 images); it has no path for an outside reference set. This builds the same packet.json/key.json
# from #6544/#92 Set A (expert transcriptions) so the two judges of #1752 can be checked against CER: the positive control.
"""python3 build-control.py --stored <_shared-6544/mss-thinking-6544> --out <dir with the four *-d1.jsonl> --dir <control dir> --cer setA-score.json"""
import argparse, hashlib, importlib.util, json, os

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('sc', os.path.join(HERE, '..', '..', '..', 'mss-thinking-6544', 'score.py'))
sc = importlib.util.module_from_spec(spec); spec.loader.exec_module(sc)
ARMS = ['FABLECORR-d1', 'FABLEREAD-d1', 'OPUSCORR-d1', 'OPUSREAD-d1']
STRATA = {'medieval-latin', 'non-latin'}

ap = argparse.ArgumentParser()
for k in ('stored', 'out', 'dir', 'cer'):
    ap.add_argument('--' + k, required=True)
a = ap.parse_args()
P = [json.loads(l) for l in open(os.path.join(a.stored, 'setA', 'pages.jsonl'), encoding='utf-8') if l.strip()]
cer = json.load(open(a.cer))['page_cer']
uids = [r['uid'] for r in P if r['stratum'] in STRATA and r['uid'] not in sc.EXCLUDE_A]
T = {n: sc.reads('x', sc.load(os.path.join(a.out, n + '.jsonl')), uids)[0] for n in ARMS}
items, key = [], []
for r in P:
    u = r['uid']
    if u not in uids or not all(u in T[n] for n in ARMS):
        continue
    img = r['image'].replace('/mnt/HC_Volume_105839809/jobs', os.path.dirname(os.path.dirname(a.stored.rstrip('/'))) if False else a.stored.rsplit('/mss-thinking-6544', 1)[0])
    if not os.path.exists(img) or os.path.getsize(img) < 100000 and 'BULAC_MS_ARA_417_0069' in u:
        continue
    for n in ARMS:
        i = 'c' + hashlib.sha1(f'{u}|{n}|1752'.encode()).hexdigest()[:10]
        items.append({'id': i, 'task': 'ocr', 'lang': r['language'], 'text': T[n][u], 'image_file': img})
        key.append({'id': i, 'judged_as': i, 'cell': 'setA-' + r['stratum'], 'route': n, 'kind': 'item', 'page_id': u,
                    'book_id': r['dataset'] + '/' + r['work'], 'cer': cer[n].get(u)})
items.sort(key=lambda x: x['id'])
os.makedirs(a.dir, exist_ok=True)
json.dump({'items': items}, open(os.path.join(a.dir, 'packet.json'), 'w'), ensure_ascii=False)
json.dump(key, open(os.path.join(a.dir, 'key.json'), 'w'), ensure_ascii=False, indent=1)
print(len(items), 'items on', len(items) // 4, 'pages')
