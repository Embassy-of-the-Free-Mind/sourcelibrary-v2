#!/usr/bin/env python3
# PRIOR ART: scripts/eval/experiments/2026-10-12-paddle-zh-correct-vs-redo-6561.md scored Kanripo dice against Kanripo
# CER (the same reference on both sides). This scores the stored dice against the blind Opus verdicts of #7866 (truth
# from the image, not from Kanripo), both sides of each bar. Stdlib only, read-only.
"""score-zh.py zh-verdicts.json > zh-dice-vs-opus.json"""
import json, sys, math
from collections import Counter, defaultdict

def wil(k, n, z=1.96):
    if n == 0: return None
    p = k / n; d = 1 + z * z / n; c = p + z * z / (2 * n); h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return {'k': k, 'n': n, 'rate': round(p, 3), 'ci': [round((c - h) / d, 3), round((c + h) / d, 3)]}

rows = json.load(open(sys.argv[1]))
A = [r for r in rows if r['lane'] == 'confidence-7866' and r['route'] == 'paddle' and r['qa_screen'] and r['qa_screen'].get('dice') is not None
     and r['qa_screen'].get('status') == 'screened']
bad = lambda r: not r['accept']
out = {'frame': '#7866 draw: 5 pages a book, books stratified by a book-level confidence score (not by dice); Paddle text judged blind by Opus against the image',
       'n': len(A), 'books': len({r['book_id'] for r in A}), 'strata': dict(Counter(r['stratum'] for r in A)),
       'base_rejected': wil(sum(map(bad, A)), len(A)), 'base_wrong_text': wil(sum(r['wrong_text'] for r in A), len(A))}
out['bands'] = []
for lo, hi in [(0.6, 0.8), (0.8, 0.9), (0.9, 0.95), (0.95, 1.01)]:
    s = [r for r in A if lo <= r['qa_screen']['dice'] < hi]
    out['bands'].append({'dice': [lo, hi], 'rejected': wil(sum(map(bad, s)), len(s)), 'wrong_text': wil(sum(r['wrong_text'] for r in s), len(s))})
out['bars'] = []
for bar in (0.8, 0.9, 0.95):
    f = [r for r in A if r['qa_screen']['dice'] < bar]; u = [r for r in A if r['qa_screen']['dice'] >= bar]
    out['bars'].append({'flag_if_dice_below': bar, 'flag_rate': round(len(f) / len(A), 3), 'bad_among_flagged': wil(sum(map(bad, f)), len(f)), 'bad_among_unflagged': wil(sum(map(bad, u)), len(u)),
                        'share_of_bad_caught': [sum(map(bad, f)), sum(map(bad, A))]})
pos = [r['qa_screen']['dice'] for r in A if bad(r)]; neg = [r['qa_screen']['dice'] for r in A if not bad(r)]
out['auroc_low_dice_predicts_rejected'] = round(sum((a < b) + 0.5 * (a == b) for a in pos for b in neg) / (len(pos) * len(neg)), 3)
out['rejected_classes'] = Counter(c for r in A if bad(r) for c in set(r['classes'])).most_common(12)
out['by_han_chars'] = [{'han': [lo, hi], 'rejected': wil(sum(map(bad, s)), len(s))} for lo, hi in [(0, 40), (40, 150), (150, 400), (400, 99999)] for s in [[r for r in A if lo <= (r['han'] or 0) < hi]]]
# per-book clustering: is a bad page a bad book?
bk = defaultdict(list)
for r in A: bk[r['book_id']].append(bad(r))
out['books_by_rejected_pages'] = dict(sorted(Counter(sum(v) for v in bk.values()).items()))
# the router tests on dice < 0.90 pages: what each fixer leaves
T = defaultdict(lambda: [0, 0])
for r in rows:
    if r['cell'] in ('zh-dice', 'chinese-gemini-siku-matrix-7263', 'chinese-gemini-siku-7263') and r['accept'] is not None:
        T[f"{r['cell']} | {r['route']}"][0] += 1; T[f"{r['cell']} | {r['route']}"][1] += r['accept']
out['fixers_judged_same_rubric'] = {k: wil(v[1], v[0]) for k, v in sorted(T.items())}
print(json.dumps(out, indent=1, ensure_ascii=False))
