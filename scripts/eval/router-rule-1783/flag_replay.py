#!/usr/bin/env python3
# PRIOR ART: scripts/eval/estimator/router-table/build.py --off hard-floor (turns the floor off entirely, not "ignore one
# or two flags"); decision_diff.py (diffs two tables, used below on the output). Neither asks whether a decision turned on
# one or two flagged pages. Nothing in scripts/eval/{estimator,router-*} replays a build at an older commit.
"""Step 0 of v3 #1783: which router decisions turned on one or two flagged pages. Stdlib only, no model calls, no Mongo.

  python3 scripts/eval/router-rule-1783/flag_replay.py --root <tree> --variant <v> --out <dir> [--name <name>]

--root: a checkout (or `git archive <commit> scripts/eval` extract) whose build.py and rules.json are replayed as they
were. The variant changes only the zero-tolerance counts, nothing else:
  base   the rules as written at that commit
  hf2    hard floor (and the served-sample floor, which reads the same min_pages): one flagged page cannot block
  hf3    the same, for one or two flagged pages (min_pages = 3)
  cer1   typed-edition CER rule: one invented line does not fail a route (invented_lines <= 1 counts as 0)
  cer2   the same for two
  all2   hf2 + cer1 (one flag nowhere decides)
  all3   hf3 + cer2 (one or two flags nowhere decide)
  binom  step 1 (prereg 2026-12-03-router-rule-prereg-1783): hard floor, served floor and CER invented lines block only
         when an exact one-sided binomial test rejects "rate <= hard_floor.rate" at --alpha (0.10): P(X >= k | n, t) <= alpha,
         on the book-scaled k and n (CER: invented lines over edition-matched pages). In this variant's output the
         p_inv_over_floor fields hold the test's p-value P(X >= k | n, t), not a posterior probability
  eb     step 1: the rules as written with hard_floor.prior replaced by --prior a,b (a beta-binomial fit, step1.py)
A cell whose decision, bound route or served-sample hold differs between base and a variant turned on those flags.
"""
import glob, importlib.util, json, os, shutil, sys, tempfile

a = lambda f, d=None: sys.argv[sys.argv.index(f) + 1] if f in sys.argv else d
root, variant, out = os.path.abspath(a('--root')), a('--variant'), os.path.abspath(a('--out'))
name = a('--name', variant)
HF = {'hf2': 2, 'hf3': 3, 'all2': 2, 'all3': 3}.get(variant)
CER = {'cer1': 1, 'cer2': 2, 'all2': 1, 'all3': 2}.get(variant)
ALPHA = float(a('--alpha', 0.10))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rate_test import binom_block  # noqa: E402

os.chdir(root)
src = 'scripts/eval/estimator/router-table/'
tmp = tempfile.mkdtemp(prefix='flag-replay-', dir=os.environ.get('TMPDIR')) + '/'
for f in glob.glob(src + '*.json'): shutil.copy(f, tmp)
P = json.load(open(src + 'rules.json'))
if HF and P.get('hard_floor'): P['hard_floor']['min_pages'] = max(P['hard_floor']['min_pages'], HF)
if variant == 'eb': P['hard_floor']['prior'] = [float(x) for x in a('--prior').split(',')]
json.dump(P, open(tmp + 'rules.json', 'w'))

sys.path.insert(0, src)
spec = importlib.util.spec_from_file_location('build', src + 'build.py')
B = importlib.util.module_from_spec(spec); spec.loader.exec_module(B)
B.D = tmp
if CER and hasattr(B, 'cer_pass'):
    orig = B.cer_pass
    def cer_pass(st, TE, margin=None):
        s = dict(st)
        if s.get('invented_lines') is not None and s['invented_lines'] <= CER: s['invented_lines'] = 0
        return orig(s, TE, margin)
    B.cer_pass = cer_pass
if variant == 'binom':
    def hard_floor_block(r, P, seed):
        H = P.get('hard_floor') or {}
        if not H or r.get('inv') is None: return False, None
        k_raw = int(r['inv'].split('/')[0]); ke, ne = r['inv_eff'], r['eff'][1]
        blk, pv = binom_block(ke, ne, H['rate'], ALPHA)
        return k_raw >= H['min_pages'] and blk, round(pv, 3)
    def served_floor(s, H, seed):
        n, k, b = s['pages'], s['inv'], s['books']
        sc = min(1, b / n) if n else 0
        blk, pv = binom_block(k * sc, n * sc, H['rate'], ALPHA)
        return k >= H['min_pages'] and blk, round(pv, 3)
    B.hard_floor_block, B.served_floor = hard_floor_block, served_floor
    if hasattr(B, 'cer_pass'):
        orig_c = B.cer_pass
        def cer_pass(st, TE, margin=None):
            s = dict(st); k, n = s.get('invented_lines'), s.get('floor_pages') or 0
            if k and n and not binom_block(min(k, n), n, P['hard_floor']['rate'], ALPHA)[0]: s['invented_lines'] = 0
            return orig_c(s, TE, margin)
        B.cer_pass = cer_pass
os.makedirs(out, exist_ok=True)
sys.argv = ['build.py', '--name', name, '--out-dir', out + '/']
devnull = open(os.devnull, 'w'); so = sys.stdout; sys.stdout = devnull
try: B.main()
finally: sys.stdout = so
shutil.rmtree(tmp, ignore_errors=True)
print(out + '/' + name + '.json')
