# PRIOR ART: scripts/eval/route-judge-6740/paired-arm.mjs + judge.mjs (the instrument; this is a one-off driver over it, not a new judge) and scripts/eval/router-confirm/confirm.mjs (draws fresh books and runs new OCR; this run reuses page_revisions, so no new reads).
# Analysis for #383: paired lite vs agy on Latin print. Reads RUN/{sample,sample-targeted,key,verdicts-opus,verdicts-pairs,frame-books}.
import json, re, sys, os, random, math, difflib, collections
RUN = os.environ['JOB_SCRATCH'] + '/run'
J = lambda f: json.load(open(f'{RUN}/{f}'))
jl = lambda f: [json.loads(l) for l in open(f'{RUN}/{f}') if l.strip()] if os.path.exists(f'{RUN}/{f}') else []
key = J('key.json'); V = {}
for r in jl('verdicts-opus.jsonl'):
    if r.get('verdict'): V[r['id']] = r['verdict']
pages = {p['page_id']: p for p in J('sample.json')['pages']}
for p in J('sample-targeted.json')['pages']: pages.setdefault('T' + p['page_id'], p)
def wilson(k, n, z=1.96):
    if n == 0: return (None, None)
    p = k / n; d = 1 + z*z/n; c = (p + z*z/(2*n)) / d; m = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n)) / d
    return (round(c-m, 3), round(c+m, 3))
wt = lambda v: any(d.get('severity') == 'wrong_text' for d in v.get('defects') or [])
def strip(t): return re.sub(r'<[^>]+>', ' ', t or '')
def words(t): return strip(t).split()
out = {}
# rows per cell/page
rows = collections.defaultdict(dict)
for k in key:
    v = V.get(k['judged_as'])
    if k['kind'] == 'item' and v: rows[(k['cell'], k['page_id'])][k['route']] = v
def summarise(cell, filt=lambda pid: True, label=None):
    P = [(pid, r) for (c, pid), r in rows.items() if c == cell and 'lite' in r and 'agy' in r and filt(pid)]
    n = len(P)
    if not n: return None
    s = {'n': n}
    for arm in ('lite', 'agy'):
        a = sum(r[arm]['accept'] for _, r in P); w = sum(wt(r[arm]) for _, r in P)
        s[arm] = {'accept': a, 'accept_ci': wilson(a, n), 'wrong_text': w, 'wrong_text_ci': wilson(w, n), 'fid': round(sum(float(r[arm]['fidelity']) for _, r in P)/n, 2)}
    gain = sum(r['agy']['accept'] and not r['lite']['accept'] for _, r in P); loss = sum(r['lite']['accept'] and not r['agy']['accept'] for _, r in P)
    better = sum((r['agy']['accept'], float(r['agy']['fidelity'])) > (r['lite']['accept'], float(r['lite']['fidelity'])) for _, r in P)
    worse = sum((r['agy']['accept'], float(r['agy']['fidelity'])) < (r['lite']['accept'], float(r['lite']['fidelity'])) for _, r in P)
    m = gain + loss; p = min(1, 2*sum(math.comb(m, i) for i in range(0, min(gain, loss)+1)) / 2**m) if m else 1
    rnd = random.Random(383); diffs = [int(r['agy']['accept']) - int(r['lite']['accept']) for _, r in P]
    bs = sorted(sum(rnd.choice(diffs) for _ in diffs)/n for _ in range(4000))
    s.update({'accept_gain': gain, 'accept_loss': loss, 'mcnemar_p': round(p, 4), 'diff': round(sum(diffs)/n, 3), 'diff_ci': (round(bs[100], 3), round(bs[3899], 3)), 'better': better, 'worse': worse, 'same': n-better-worse,
              'wt_gain': sum(wt(r['lite']) and not wt(r['agy']) for _, r in P), 'wt_loss': sum(wt(r['agy']) and not wt(r['lite']) for _, r in P)})
    return s
out['blanket'] = summarise('latin-blanket'); out['targeted'] = summarise('latin-targeted')
leaf = lambda pid, f: (rows[('latin-blanket', pid)].get('agy', {}).get(f) or rows[('latin-blanket', pid)].get('lite', {}).get(f) or '?')
for dim, fn in [('stratum', lambda pid: pages[pid]['stratum']), ('tier', lambda pid: pages[pid]['tier']), ('typeface', lambda pid: leaf(pid, 'typeface')), ('scan', lambda pid: leaf(pid, 'scan'))]:
    vals = sorted({fn(pid) for (c, pid) in rows if c == 'latin-blanket'})
    out['by_' + dim] = {x: summarise('latin-blanket', lambda pid, x=x: fn(pid) == x) for x in vals}
# frame weighting by century of the remaining queue (pages)
fb = jl('frame-books.jsonl'); st = lambda y: None if y is None else 'c15' if y <= 1500 else 'c16' if y <= 1600 else 'c17' if y <= 1700 else 'c18' if y <= 1800 else 'c19+'
fw = collections.Counter(); fwt = collections.Counter()
for b in fb: fw[st(b['year'])] += b['n']; fwt[b['tier']] += b['n']
out['frame'] = {'books_counted': len(fb), 'pages_by_stratum': dict(fw), 'pages_by_tier': dict(fwt)}
tot = sum(v for k, v in fw.items() if k)
if tot:
    W = {k: v/tot for k, v in fw.items() if k}
    bys = out['by_stratum']
    out['weighted'] = {arm: round(sum(W[s]*bys[s][arm]['accept']/bys[s]['n'] for s in W if bys.get(s)), 3) for arm in ('lite', 'agy')}
    out['weighted']['wrong_text'] = {arm: round(sum(W[s]*bys[s][arm]['wrong_text']/bys[s]['n'] for s in W if bys.get(s)), 3) for arm in ('lite', 'agy')}
    # stratified bootstrap of the weighted difference
    rnd = random.Random(7); per = {s: [int(r['agy']['accept'])-int(r['lite']['accept']) for (c, pid), r in rows.items() if c == 'latin-blanket' and 'lite' in r and 'agy' in r and pages[pid]['stratum'] == s] for s in W}
    bs = sorted(sum(W[s]*sum(rnd.choice(per[s]) for _ in per[s])/len(per[s]) for s in W if per.get(s)) for _ in range(4000))
    out['weighted']['diff'] = round(out['weighted']['agy'] - out['weighted']['lite'], 3); out['weighted']['diff_ci'] = (round(bs[100], 3), round(bs[3899], 3))
# controls and noise floor
ctl = collections.defaultdict(lambda: [0, 0])
for k in key:
    v = V.get(k['judged_as'])
    if k['kind'] == 'wrong_page' and v: ctl[k['route']][0] += v['accept']; ctl[k['route']][1] += 1
out['wrong_page_accepted'] = {a: f'{x[0]}/{x[1]}' for a, x in ctl.items()}
first = {(k['route'], k['page_id']): V.get(k['judged_as']) for k in key if k['kind'] == 'item' and k['cell'] == 'latin-blanket'}
fl = collections.defaultdict(lambda: [0, 0, 0])
for k in key:
    v = V.get(k['judged_as']); f = first.get((k['route'], k['page_id']))
    if k['kind'] == 'repeat' and v and f: fl[k['route']][0] += v['accept'] != f['accept']; fl[k['route']][1] += abs(float(v['fidelity'])-float(f['fidelity'])); fl[k['route']][2] += 1
out['repeat_flips'] = {a: f'{x[0]}/{x[2]} accept flips, mean |Δfidelity| {x[1]/x[2]:.2f}' for a, x in fl.items() if x[2]}
# pre-read signals from the lite text: does any pick the pages where agy wins?
def feats(p):
    t = strip(p['lite']); w = t.split(); n = max(1, len(w))
    junk = sum(1 for x in w if re.search(r'[^A-Za-zÀ-ÿĀ-ſ.,;:!?()\[\]\'"&-]', x) or len(x) == 1) / n
    lines = [l for l in t.split('\n') if l.strip()]
    tag = lambda k: (re.search(rf'<{k}>([^<]*)', p['lite']) or [None, '?'])[1].strip().lower()
    return {'lite_words': len(w), 'lite_junk_share': round(junk, 3), 'lite_words_per_line': round(len(w)/max(1, len(lines)), 1), 'year': p['year'] or 0,
            'lite_scan_tag': tag('scan-quality'), 'lite_pagetype': tag('page-type'), 'words_changed': round(1-difflib.SequenceMatcher(None, words(p['lite']), words(p['agy']), autojunk=False).ratio(), 3)}
sig = []
for (c, pid), r in rows.items():
    if c != 'latin-blanket' or 'lite' not in r or 'agy' not in r: continue
    f = feats(pages[pid]); win = r['agy']['accept'] and not r['lite']['accept']; lose = r['lite']['accept'] and not r['agy']['accept']
    better = (r['agy']['accept'], float(r['agy']['fidelity'])) > (r['lite']['accept'], float(r['lite']['fidelity']))
    sig.append({'page_id': pid, 'book_id': pages[pid]['book_id'], 'stratum': pages[pid]['stratum'], 'tier': pages[pid]['tier'], **f, 'typeface': leaf(pid, 'typeface'), 'scan': leaf(pid, 'scan'),
                'lite_accept': r['lite']['accept'], 'agy_accept': r['agy']['accept'], 'lite_fid': r['lite']['fidelity'], 'agy_fid': r['agy']['fidelity'], 'lite_wt': wt(r['lite']), 'agy_wt': wt(r['agy']), 'agy_win': win, 'agy_loss': lose, 'agy_better': better})
def auc(xs, ys):
    pos = [x for x, y in zip(xs, ys) if y]; neg = [x for x, y in zip(xs, ys) if not y]
    if not pos or not neg: return None
    return round(sum((p > q) + 0.5*(p == q) for p in pos for q in neg) / (len(pos)*len(neg)), 3)
out['signal_auc_agy_better'] = {f: auc([s[f] for s in sig], [s['agy_better'] for s in sig]) for f in ('lite_words', 'lite_junk_share', 'lite_words_per_line', 'year', 'words_changed')}
out['signal_auc_lite_rejected'] = {f: auc([s[f] for s in sig], [not s['lite_accept'] for s in sig]) for f in ('lite_words', 'lite_junk_share', 'lite_words_per_line', 'year', 'words_changed')}
json.dump(sig, open(f'{RUN}/signals.json', 'w'), indent=0)
# break view
PV = {r['id']: r for r in jl('pair-verdicts.jsonl') if r.get('verdict')}
pairs = J('pairs.json'); br = collections.defaultdict(lambda: collections.Counter())
for p in pairs:
    r = PV.get(p['id'])
    if not r: continue
    v = r['verdict']; c = br[p['arm']]; c['pairs'] += 1
    mat = [d for b in v['breaks'] for d in (b.get('defects') or []) if d.get('material') is True and d.get('layer', 'transcription') != 'english']
    c['break_defect_pairs'] += bool(mat)
    for d in mat: c['kind:' + str(d.get('kind'))] += 1
    c['pages_accepted'] += sum(pg['accept'] for pg in v['pages'])
out['breaks'] = {a: dict(c) for a, c in br.items()}
# break findings paired by book
bb = collections.defaultdict(dict)
for p in pairs:
    r = PV.get(p['id'])
    if r: bb[p['book_id']][p['arm']] = any(d.get('material') is True and d.get('layer', 'transcription') != 'english' for b in r['verdict']['breaks'] for d in (b.get('defects') or []))
out['breaks_paired'] = {'both': sum(1 for x in bb.values() if x.get('lite') and x.get('agy')), 'lite_only': sum(1 for x in bb.values() if x.get('lite') and not x.get('agy')), 'agy_only': sum(1 for x in bb.values() if x.get('agy') and not x.get('lite')), 'neither': sum(1 for x in bb.values() if 'lite' in x and 'agy' in x and not x['lite'] and not x['agy'])}
out['judged'] = len(V)
json.dump(out, open(f'{RUN}/analysis.json', 'w'), indent=1, default=str)
print(json.dumps(out, indent=1, default=str)[:6000])
