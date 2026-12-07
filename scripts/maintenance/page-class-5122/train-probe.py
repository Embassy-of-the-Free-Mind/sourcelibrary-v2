# PRIOR ART: scripts/eval/page-classifier-5122/score.py — fits the same probes, but only to SCORE them (CV + check set),
# and keeps nothing; scripts/eval/page-classifier-5122/featurize.py + fetch.py — the feature and image code, IMPORTED
# here unchanged (not forked) so production features are the pilot's. This fits the production probes (#5122,
# `pages.page_class`) and saves them.
#
# Fits the four logistic-regression probes of the pilot's best arm (SigLIP2-so400m 384 px, full page + 2x2 tile mean,
# + 19 image statistics; StandardScaler → PCA 256 → LR C=0.5 balanced) on ALL held labels except the Opus check set,
# exactly as score.py fits its train-on-all → check-set models, then reports the check-set accuracy and SAVES the
# models (joblib) under the version id below. It refuses to save if the check set does not reproduce the experiment
# (script ≥ 0.95, leaves ≥ 0.93; the experiment measured 0.98 and 0.96).
# Reads the committed labels and fetches their images (read only; writes only under OUT). Needs the GPU for speed
# (DEVICE=cuda), so run it under `flock /root/gpu.lock`.
#
# Usage: DEVICE=cuda /root/bench/vl/bin/python -I train-probe.py OUT_DIR
#   → OUT_DIR/img/, OUT_DIR/feat-train.npz, OUT_DIR/page-classifier-5122-v1.joblib, OUT_DIR/check-report.json
import sys, os, json, gzip, hashlib, importlib.util, collections, concurrent.futures as cf
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
EVAL = os.path.join(HERE, '..', '..', 'eval', 'page-classifier-5122')
def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(EVAL, f'{name}.py'))
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m
featurize = _load('featurize'); fetch = _load('fetch')

VERSION = 'page-classifier-5122-v1'
MODEL = 'google/siglip2-so400m-patch14-384'
LABELS = os.path.join(HERE, '..', '..', 'eval', 'results', 'page-classifier-5122', 'labels.jsonl.gz')
SCRIPTS_MAIN = {'Latn', 'Grek', 'Hani', 'Jpan', 'Arab', 'Hebr', 'Syrc', 'Tibt', 'Armn', 'Deva', 'Cyrl', 'Mong'}
def fold_script(v): return v if v in SCRIPTS_MAIN else ('none' if v == 'none' else 'other')

def lab(r, h):
    """the training label for head h — score.py's lab(), with its script_train / kind_train folding"""
    L = r['labels']
    if h == 'medium':
        sc = L.get('script_class') or ''
        return 'manuscript' if sc.startswith('manuscript') else ('print' if sc in ('woodblock', 'typeset', 'typeset-print', 'rubbing') else None)
    if h == 'script':
        v = L.get('script') or L.get('script_silver')
        return fold_script(v) if v else None
    v = L.get(h)
    if v is None: return None
    if h == 'kind': return {'diagram': 'plate', 'mixed': 'table'}.get(v, v)
    if h == 'leaves': return '1' if int(v) <= 1 else ('2' if int(v) == 2 else '3+')
    return v

def check_truth(r, h):
    """the check-set truth score.py scores against: gold script folded, Opus kind as is, leaves folded"""
    L = r['labels']
    if h == 'script': return fold_script(L['script']) if L.get('script') else None
    if h == 'kind': return L.get('kind')
    if h == 'leaves': return lab(r, 'leaves')
    return None

def fit(X, y):
    from sklearn.linear_model import LogisticRegression
    from sklearn.preprocessing import StandardScaler
    from sklearn.pipeline import make_pipeline
    from sklearn.decomposition import PCA
    steps = [StandardScaler()] + ([PCA(256, random_state=0)] if X.shape[1] > 256 else [])
    return make_pipeline(*steps, LogisticRegression(C=0.5, max_iter=3000, class_weight='balanced')).fit(X, y)

def features(paths, dev):
    ok, S, E = featurize.featurize(paths, [MODEL], dev=dev, tiles=True)
    return ok, np.nan_to_num(np.hstack([E['emb:' + MODEL], S]))

if __name__ == '__main__':
    out = sys.argv[1]; os.makedirs(f'{out}/img', exist_ok=True)
    rows = [json.loads(l) for l in gzip.open(LABELS, 'rt')]
    paths = [f"{out}/img/{fetch.key(r['image_url'])}.jpg" for r in rows]
    with cf.ThreadPoolExecutor(16) as ex:
        st = collections.Counter(s for s, _, _ in ex.map(lambda a: fetch.fetch_one(*a), zip([r['image_url'] for r in rows], paths)))
    print('fetch', dict(st), flush=True)
    fp = f'{out}/feat-train.npz'
    if os.path.exists(fp):
        F = np.load(fp); ok, X = F['ok'], F['X']
    else:
        ok, X = features(paths, os.environ.get('DEVICE', 'cpu')); np.savez_compressed(fp, ok=ok, X=X)
    is_check = np.array([r['set'] == 'check' for r in rows])
    models, report = {}, {'version': VERSION, 'n_rows': len(rows), 'n_images': int(ok.sum()), 'heads': {}}
    for h in ('script', 'leaves', 'kind', 'medium'):
        y = np.array([lab(r, h) for r in rows], dtype=object)
        tr = ok & ~is_check & np.array([v is not None for v in y])
        m = fit(X[tr], y[tr].astype(str)); models[h] = m
        rep = {'n_train': int(tr.sum()), 'classes': list(map(str, m.classes_)),
               'train_counts': dict(collections.Counter(y[tr].astype(str)))}
        t = np.array([check_truth(r, h) for r in rows], dtype=object)
        ci = np.where(ok & is_check & np.array([v is not None for v in t]))[0]
        if len(ci):
            P = m.predict_proba(X[ci]); pred = m.classes_[P.argmax(1)]
            rep['check_n'] = len(ci); rep['check_acc'] = round(float(np.mean(pred.astype(str) == t[ci].astype(str))), 3)
            rep['check_errors'] = [[rows[i]['uid'], str(t[i]), str(p)] for i, p in zip(ci, pred) if str(p) != str(t[i])]
        report['heads'][h] = rep
        print(h, json.dumps({k: v for k, v in rep.items() if k != 'check_errors'}), flush=True)
    good = report['heads']['script'].get('check_acc', 0) >= 0.95 and report['heads']['leaves'].get('check_acc', 0) >= 0.93
    report['reproduces'] = bool(good)
    json.dump(report, open(f'{out}/check-report.json', 'w'), indent=1)
    if not good:
        print('REFUSED: the check set does not reproduce the experiment (script 0.98, leaves 0.96); models NOT saved'); sys.exit(4)
    import joblib, sklearn
    mp = f'{out}/{VERSION}.joblib'
    joblib.dump({'version': VERSION, 'embed_model': MODEL, 'tiles': True, 'n_stats': 19, 'heads': models,
                 'sklearn': sklearn.__version__, 'labels_sha256': hashlib.sha256(open(LABELS, 'rb').read()).hexdigest(),
                 'check': {h: report['heads'][h].get('check_acc') for h in report['heads']}}, mp)
    print('saved', mp, hashlib.sha256(open(mp, 'rb').read()).hexdigest()[:16])
