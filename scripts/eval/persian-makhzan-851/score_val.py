#!/usr/bin/env python3
"""
PRIOR ART: scripts/eval/mongol-realpilot-5664/ (#5664 scored its reader's CER inline in the pilot notebook, with no
reusable scorer); build_split.py fold() is the fold the preregistration names. Nothing else here scores line reads
against MAKHZAN polygons.

Validation measures of the #851 test 3 preregistration (reported; no route rides on them).

  python3 -I score_val.py --run <run dir> --split <build_split.py out> --seg <segment.py val out> [--out score-val.json]

1. Line CER on the validation lines (MAKHZAN polygons): reads-base.jsonl and reads-ft-val.jsonl, folded and raw NFC.
2. Page CER on the validation pages with kraken lines (reads-ft-valseg.jsonl): the reads joined in kraken order
   against the page's MAKHZAN lines in file order, folded, line breaks as spaces.
3. Matched-line CER: each kraken line matched to the MAKHZAN line of highest polygon IoU, kept when IoU >= 0.5.
CER = Levenshtein distance / reference letters, summed over items (micro), and the per-script split.
"""
import argparse, collections, json, os, sys, unicodedata

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_split import fold  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument('--run', required=True)
ap.add_argument('--split', required=True)
ap.add_argument('--seg', required=True)
ap.add_argument('--out')
a = ap.parse_args()


def lev(x, y):
    if len(x) < len(y):
        x, y = y, x
    prev = list(range(len(y) + 1))
    for i, cx in enumerate(x, 1):
        cur = [i]
        for j, cy in enumerate(y, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (cx != cy)))
        prev = cur
    return prev[-1]


def fold_conv(s):
    """NOT preregistered (sensitivity only): fold() plus MAKHZAN's heh-goal (ہ ۂ ۃ -> ه) and its ؍ verse marker."""
    return fold(s.replace('ہ', 'ه').replace('ۂ', 'ه').replace('ۃ', 'ه').replace('؍', ' '))


def nfc(s):
    return ' '.join(unicodedata.normalize('NFC', s).split())


def cer(pairs, norm):
    e = n = 0
    for hyp, ref in pairs:
        r, h = norm(ref), norm(hyp)
        e += lev(h, r)
        n += len(r)
    return {'cer': round(e / max(n, 1), 4), 'edits': e, 'ref_chars': n, 'items': len(pairs)}


def reads(name):
    p = os.path.join(a.run, name)
    return {r['id']: r for r in map(json.loads, open(p, encoding='utf8'))} if os.path.exists(p) else {}


val = [json.loads(l) for l in open(os.path.join(a.split, 'val.jsonl'), encoding='utf8')]
out = {'line': {}, 'page': {}, 'matched_line': {}}
for tag, f in (('base', 'reads-base.jsonl'), ('ft', 'reads-ft-val.jsonl')):
    R = reads(f)
    pairs = [(R[v['id']]['text'], v['text']) for v in val if v['id'] in R]
    by = collections.defaultdict(list)
    for v in val:
        if v['id'] in R:
            by[v['script']].append((R[v['id']]['text'], v['text']))
    out['line'][tag] = {'missing': len(val) - len(pairs), 'folded': cer(pairs, fold), 'nfc': cer(pairs, nfc), 'folded_conv_not_prereg': cer(pairs, fold_conv),
                        'by_script_folded': {s: cer(p, fold) for s, p in sorted(by.items())}}

# Pages: kraken lines read by the trained reader vs the MAKHZAN lines of the same page.
from PIL import Image, ImageDraw  # noqa: E402


def mask(poly, W, H, k=4):
    im = Image.new('1', (W // k + 1, H // k + 1), 0)
    pts = [(x / k, y / k) for x, y in poly]
    if len(pts) >= 3:
        ImageDraw.Draw(im).polygon(pts, fill=1)
    return im


def iou(m1, m2):
    import numpy as np
    x, y = np.asarray(m1, bool), np.asarray(m2, bool)
    u = (x | y).sum()
    return float((x & y).sum() / u) if u else 0.0


R = reads('reads-ft-valseg.jsonl')
pages = {p['part']: p for p in map(json.loads, open(os.path.join(a.split, 'val-pages.jsonl'), encoding='utf8'))}
page_pairs, matched, per_page = [], [], []
for f in sorted(os.listdir(a.seg)):
    if not f.endswith('.json'):
        continue
    s = json.load(open(os.path.join(a.seg, f)))
    part = s['page_id'].split('_')[-1]
    mp = pages.get(part)
    if not mp:
        continue
    W, H = s['width'], s['height']
    hyp_lines = [R.get(f"{s['page_id']}_{int(l['n']):03d}", {}).get('text', '') for l in s['lines']]
    ref_text = '\n'.join(l['text'] for l in mp['lines'])
    page_pairs.append(('\n'.join(hyp_lines), ref_text))
    mm = [mask(l['poly'], W, H) for l in mp['lines']]
    hit = 0
    for l, h in zip(s['lines'], hyp_lines):
        km = mask(l['boundary'], W, H)
        best = max(((iou(km, m), j) for j, m in enumerate(mm)), default=(0, -1))
        if best[0] >= 0.5:
            matched.append((h, mp['lines'][best[1]]['text']))
            hit += 1
    one = cer([page_pairs[-1]], fold)
    per_page.append({'page': s['page_id'], 'kraken_lines': len(s['lines']), 'makhzan_lines': len(mp['lines']),
                     'matched': hit, 'page_cer_folded': one['cer']})
out['page'] = {'folded': cer(page_pairs, fold), 'nfc': cer(page_pairs, nfc), 'folded_conv_not_prereg': cer(page_pairs, fold_conv), 'pages': per_page}
out['matched_line'] = {'iou_min': 0.5, 'folded': cer(matched, fold), 'nfc': cer(matched, nfc), 'folded_conv_not_prereg': cer(matched, fold_conv)}
b, t = out['line'].get('base', {}).get('folded', {}).get('cer'), out['line'].get('ft', {}).get('folded', {}).get('cer')
if b is not None and t is not None:
    out['descriptive_bar'] = {'base': b, 'ft': t, 'met': t <= b / 2 and t <= 0.15,
                              'rule': 'trained line CER <= half the base CER and <= 15% (folded)'}
s = json.dumps(out, ensure_ascii=False, indent=1)
if a.out:
    open(a.out, 'w', encoding='utf8').write(s)
print(s if len(s) < 6000 else s[:6000])
