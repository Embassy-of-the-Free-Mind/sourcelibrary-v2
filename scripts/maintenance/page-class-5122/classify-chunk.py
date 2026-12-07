# PRIOR ART: scripts/eval/page-classifier-5122/{fetch,featurize,vlm-classify}.py — the pilot's image fetch, features
# and VLM prompt, IMPORTED or called unchanged here; score.py — scores the arms against labels, predicts nothing for
# unlabelled pages. This runs the fitted probe (train-probe.py) over one chunk of sampled pages (sample-pages.mjs)
# and joins it with the VLM answers into the predictions file write-page-class.mjs reads (#5122, `pages.page_class`).
# Writes files only; nothing touches Mongo.
#
#   fetch   MANIFEST IMGDIR FETCH.jsonl            fetch + resize (fetch.py policy), record sha256 of the fetched bytes;
#                                                  resumable; CPU/network only, needs no GPU lock
#   probe   MANIFEST IMGDIR MODEL.joblib PROBE.jsonl   so400m features + the four probes (DEVICE=cuda under the lock)
#   join    MANIFEST FETCH.jsonl VLM.jsonl PROBE.jsonl OUT.jsonl RUN
#                                                  one row per page: both arms' raw answers, no agreement rule applied
#                                                  (the rule lives in write-page-class.mjs, so it can change without a GPU)
import sys, os, json, importlib.util, collections, concurrent.futures as cf
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
EVAL = os.path.join(HERE, '..', '..', 'eval', 'page-classifier-5122')
def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(EVAL, f'{name}.py'))
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m
fetch = _load('fetch')
rows_of = lambda p: [json.loads(l) for l in open(p) if l.strip()]
img = lambda d, r: f"{d}/{fetch.key(r['image_url'])}.jpg"

def cmd_fetch(man, imgdir, outp):
    os.makedirs(imgdir, exist_ok=True)
    rows = rows_of(man); done = {}
    if os.path.exists(outp):
        for o in rows_of(outp):
            if o['status'] == 'ok': done[o['uid']] = o
    todo = []
    for r in rows:
        if r['uid'] in done: continue
        if os.path.exists(img(imgdir, r)): os.remove(img(imgdir, r))  # a file with no ledger row has no sha256: refetch
        todo.append(r)
    print('fetch todo', len(todo), 'done', len(done), flush=True)
    def one(r):
        st, info, sha = fetch.fetch_one(r['image_url'], img(imgdir, r))
        return {'uid': r['uid'], 'status': st, 'size' if st == 'ok' else 'error': info, 'image_sha256': sha}
    c = collections.Counter()
    with open(outp, 'a') as f, cf.ThreadPoolExecutor(int(os.environ.get('FETCH_THREADS', 16))) as ex:
        for o in ex.map(one, todo):
            f.write(json.dumps(o) + '\n'); c[o['status']] += 1
    print('fetch', dict(c), flush=True)

def cmd_probe(man, imgdir, modelp, outp):
    import joblib
    featurize = _load('featurize')
    M = joblib.load(modelp)
    rows = rows_of(man); paths = [img(imgdir, r) for r in rows]
    ok, S, E = featurize.featurize(paths, [M['embed_model']], dev=os.environ.get('DEVICE', 'cpu'), tiles=M['tiles'])
    X = np.nan_to_num(np.hstack([E['emb:' + M['embed_model']], S]))
    probs = {h: m.predict_proba(X) for h, m in M['heads'].items()}
    with open(outp, 'w') as f:
        for i, r in enumerate(rows):
            o = {'uid': r['uid'], 'ok': bool(ok[i])}
            if ok[i]:
                for h, m in M['heads'].items():
                    P = probs[h][i]; j = int(P.argmax())
                    o[h] = [str(m.classes_[j]), round(float(P[j]), 4)]
                o['aspect'] = round(float(S[i, 0]), 3)
            f.write(json.dumps(o) + '\n')
    print('probe', int(ok.sum()), 'of', len(rows), M['version'], flush=True)

def cmd_join(man, fetchp, vlmp, probep, outp, run):
    F ={o['uid']: o for o in rows_of(fetchp) if o['status'] == 'ok'}
    V = {}
    for o in rows_of(vlmp):
        if not o['raw'].startswith('ERROR'): V[o['uid']] = o
    P = {o['uid']: o for o in rows_of(probep) if o.get('ok')}
    meta = json.load(open(os.path.join(os.path.dirname(outp), 'RUN.json')))
    c = collections.Counter()
    with open(outp, 'w') as f:
        for r in rows_of(man):
            u = r['uid']
            if u not in F or u not in P: c['no-image'] += 1; continue
            v = V.get(u)
            f.write(json.dumps({'page_id': r['page_id'], 'book_id': r['book_id'], 'page_number': r['page_number'],
                                'catalogue_language': r.get('catalogue_language'), 'image_url': r['image_url'], 'image_sha256': F[u]['image_sha256'],
                                'probe': {h: P[u][h] for h in ('script', 'leaves', 'kind', 'medium')}, 'aspect': P[u].get('aspect'),
                                'vlm': (v or {}).get('pred') if v else None, 'vlm_raw': (v or {}).get('raw', '')[:200] if v else None,
                                'run': run, 'probe_version': meta['probe_version'], 'vlm_model': meta['vlm_model'],
                                'at': meta['at']}, ensure_ascii=False) + '\n')
            c['vlm-answered' if v else 'vlm-missing'] += 1
    print('join', dict(c), '->', outp, flush=True)

if __name__ == '__main__':
    cmd, a = sys.argv[1], sys.argv[2:]
    {'fetch': cmd_fetch, 'probe': cmd_probe, 'join': cmd_join}[cmd](*a)
