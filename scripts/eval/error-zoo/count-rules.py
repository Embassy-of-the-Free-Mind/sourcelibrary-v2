# PRIOR ART: scripts/eval/error-zoo/pooled-defects.py (the /quality map: one counting rule, each draw scaled to the
# 7866 figure) and scripts/eval/error-zoo/severity-v2-headline.mjs (the v2 uniform stratum restated on the rubric, one
# rule, v2 rows only, reads Mongo). Neither puts the rules side by side on the same pages, and neither compares check
# v2 with check v3 inside one language x kind cell, which is the question v3#811 asks: is the count too harsh?
"""What the paired-fifths uniform sample comes to under each rule for a counted error (v3#811).

Reads the error-zoo label rows (labels.mjs) and page texts (fetch-pages.mjs) and the #656 image calibration
(severity-v2-calibration-656.json: 240 stored findings graded by Opus with the scans open). Uniform books, served
pages, 20+ words. Rates are per 1,000 words of the transcription, words as pooled-defects.py counts them.

Rules:
  old                 misleads + wrong_text, the check's own label to 2026-11-20 (v2 rows only)
  old_wrong_text      wrong_text alone (v2 rows only)
  narrow              old label x the share a blind re-grade found to change what the page says: 3/51 misleads,
                      17/29 wrong_text (v3#627, 2026-11-20; v2 rows only)
  text_critical       the stored rubric grade as it stands: text-only back-score on v2, the check's own on v3
  critical            critical on the rubric, graded with the scan open: v3 as graded at check time; v2 through the
                      calibration (old label x layer x text grade -> share the image reader called critical)
  sure_critical       the same, critical and sure (scripts/lib/severity-rubric.mjs isSureCritical)
  critical_major      critical or major
  *_nofurn            the same without classes O8, O11 and E2 (normalised spelling, page furniture, instruments)

  python3 scripts/eval/error-zoo/count-rules.py scripts/eval/error-zoo/zoo-stats.py <zoo dir> \
      scripts/eval/error-zoo/severity-v2-calibration-656.json <out.json>
"""
import sys, re, json, random, collections as C
src_path, d, calib_path, out = sys.argv[1:5]
code = open(src_path).read().split("stats = dict(threshold_note")[0]
code = code.replace("recs.append(dict(src=r['source'], ",
                    "recs.append(dict(src=r['source'], meth=r.get('method'), exp=r.get('exposure'), bid=r.get('book_id'), notes=r.get('notes'), bstr=r.get('book_stratum'), cellx=r.get('book_cell'), jat=r.get('judged_at'), ")
sys.argv = [src_path, d]
g = {'__name__': 'zoo_stats_inline'}
exec(compile(code, src_path, 'exec'), g)
recs, pages = g['recs'], g['pages']

HAN = re.compile(r'[぀-ヿｦ-ﾟ㐀-鿿豈-﫿\U00020000-\U0002ffff]')
TIB = re.compile(r'[ཀ-ྼ]')
LET = re.compile(r'[^\W\d_]', re.U)
def words(t):
    if not t: return 0
    b = re.sub(r'<[^>]*>', ' ', str(t)); b = re.sub(r'^\s*#+\s*', ' ', b, flags=re.M).replace('|', ' ')
    han = len(HAN.findall(b)); tib = len(TIB.findall(b)); lat = len(LET.findall(b)) - han - tib
    if han > lat and han >= tib: return han / 1.5
    if tib > lat: return len([x for x in re.split(r'[་།༎\s]+', b) if TIB.search(x)])
    return len([x for x in b.split() if re.search(r'\w', x)])
FOLD = {'lat': 'Latin', 'la': 'Latin', 'de': 'German', 'fr': 'French', 'it': 'Italian', 'grc': 'Greek', 'zh': 'Chinese', 'nl': 'Dutch',
        'Latin-German': 'Latin', 'Greek-Latin': 'Greek', 'Middle Dutch': 'Dutch', 'Law French': 'French', 'Anglo-Saxon': 'English', 'Old English': 'English'}
SKIP = {'und', 'Unknown', 'Multiple', '?', None, ''}
V3_FROM = '2026-11-21'

# The calibration: what the image reader graded, given the old label, the pane and the text-only grade. Both book
# strata pooled (40 findings a cell; uniform and risk agree to within 2 of 20 in every cell).
cal = json.load(open(calib_path))
PRED = {'critical': lambda sev, sure: sev == 'critical',
        'sure_critical': lambda sev, sure: sev == 'critical' and sure is True,
        'critical_major': lambda sev, sure: sev in ('critical', 'major')}
def cells(pred):
    c = {}
    for old in ('wrong_text', 'misleads', 'cosmetic'):
        for lay in ('transcription', 'english'):
            rs = [r for r in cal if r['old'] == old and r['layer'] == lay]
            tc = [r for r in rs if pred(r['txt'], r['txt_sure'])]; tn = [r for r in rs if not pred(r['txt'], r['txt_sure'])]
            marg = sum(pred(r['img'], r['img_sure']) for r in rs) / len(rs)
            share = lambda xs: sum(pred(r['img'], r['img_sure']) for r in xs) / len(xs) if len(xs) >= 5 else marg
            c[(old, lay)] = dict(ppv=share(tc), fo=share(tn), marg=marg, n_tc=len(tc), n_tn=len(tn))
    return c
CAL = {k: cells(p) for k, p in PRED.items()}
NARROW = {'misleads': 3 / 51, 'wrong_text': 17 / 29, 'cosmetic': 0.0}
FURN = {'O8', 'O11', 'E2'}

def lay(n): return 'english' if n.get('layer') == 'english' else 'transcription'
def weight(n, rule, v3):
    """The expected count of one stored finding under a rule."""
    old, s2, sure = n.get('severity'), n.get('severity_v2'), n.get('severity_v2_sure')
    if rule == 'old': return 1.0 if old in ('misleads', 'wrong_text') else 0.0
    if rule == 'old_wrong_text': return 1.0 if old == 'wrong_text' else 0.0
    if rule == 'narrow': return NARROW.get(old, 0.0)
    if rule == 'text_critical': return 1.0 if s2 == 'critical' else 0.0
    base = rule.replace('_nofurn', '')
    if rule.endswith('_nofurn') and n.get('class') in FURN: return 0.0
    if v3: return 1.0 if PRED[base](s2, sure) else 0.0
    if old is None: return 0.0
    c = CAL[base][(old, lay(n))]
    return c['marg'] if s2 is None else c['ppv'] if PRED[base](s2, sure) else c['fo']
RULES = ['old', 'old_wrong_text', 'narrow', 'text_critical', 'critical', 'sure_critical', 'critical_major', 'critical_nofurn', 'sure_critical_nofurn']

rows, classes = [], {'v2': C.Counter(), 'v3': C.Counter()}
for x in recs:
    if x['exp'] != 'served' or x['meth'] != 'paired-fifths-check' or x.get('bstr') != 'uniform' or x.get('notes') is None: continue
    L = FOLD.get(x['lang'], x['lang'])
    if L in SKIP: continue
    w = words((pages.get(x['pid']) or {}).get('ocr_text'))
    if w < 20: continue
    notes = x['notes']
    v3 = (x.get('jat') or '') >= V3_FROM and not any(n.get('severity') for n in notes)
    r = dict(cell=x.get('cellx'), lang=L, bin=x['yb'] or 'date unknown', w=w, bid=x['bid'], v='v3' if v3 else 'v2')
    for rule in RULES:
        r[rule + '|t'] = sum(weight(n, rule, v3) for n in notes if lay(n) == 'transcription')
        r[rule + '|e'] = sum(weight(n, rule, v3) for n in notes if lay(n) == 'english')
    rows.append(r)
    for n in notes: classes[r['v']][(n.get('class'), lay(n), n.get('severity_v2'), n.get('severity_v2_sure'))] += 1

def rate(rs, key):
    W = sum(r['w'] for r in rs)
    return round(1000 * sum(r[key] for r in rs) / W, 2) if W else None
random.seed(811)
def boot(rs, key, B=2000):
    """95% interval, books resampled."""
    by = C.defaultdict(list)
    for r in rs: by[r['bid']].append(r)
    books, vals = list(by), []
    for _ in range(B):
        e = w = 0
        for b in random.choices(books, k=len(books)):
            for r in by[b]: e += r[key]; w += r['w']
        vals.append(1000 * e / w)
    vals.sort(); return [round(vals[int(.025 * B)], 2), round(vals[int(.975 * B)], 2)]
def block(rs, rules=RULES, ci=False):
    o = dict(pages=len(rs), books=len({r['bid'] for r in rs}), words=round(sum(r['w'] for r in rs)))
    for rule in rules:
        o[rule] = dict(transcription=rate(rs, rule + '|t'), english=rate(rs, rule + '|e'))
        if ci: o[rule].update(transcription_ci95=boot(rs, rule + '|t'), english_ci95=boot(rs, rule + '|e'))
    return o

res = dict(unit='per 1,000 words of the transcription; english = defects in the English over the same words',
           rows='paired-fifths-check, uniform book stratum, served pages with 20+ words',
           calibration={k: {f'{a}|{b}': {kk: (round(vv, 3) if isinstance(vv, float) else vv) for kk, vv in v.items()} for (a, b), v in c.items()} for k, c in CAL.items()})
res['overall'] = {v: block([r for r in rows if v == 'all' or r['v'] == v], ci=(v != 'all')) for v in ('all', 'v2', 'v3')}
res['by_language'] = {}
for L, _ in C.Counter(r['lang'] for r in rows).most_common(20):
    res['by_language'][L] = {v: block([r for r in rows if r['lang'] == L and r['v'] == v]) for v in ('v2', 'v3') if any(r['lang'] == L and r['v'] == v for r in rows)}
# The same language x kind cell under both versions of the check: different random books, same frame cell.
by_cell = C.defaultdict(list)
for r in rows: by_cell[(r['cell'], r['v'])].append(r)
res['same_cell'] = []
for cell in sorted({k[0] for k in by_cell if k[0]}):
    a, b = by_cell.get((cell, 'v2')), by_cell.get((cell, 'v3'))
    if a and b and len({r['bid'] for r in b}) >= 8:
        res['same_cell'].append(dict(cell=cell, v2=block(a, ['old', 'critical', 'sure_critical', 'narrow'], ci=True), v3=block(b, ['critical', 'sure_critical', 'critical_major'], ci=True)))
# Does the rule change which squares of the map are high? Rank agreement over squares with 8+ pages and 4+ books, v2 rows.
def spearman(a, b):
    def rk(x):
        o = sorted(range(len(x)), key=lambda i: x[i]); r = [0] * len(x)
        for i, j in enumerate(o): r[j] = i
        return r
    ra, rb = rk(a), rk(b); n = len(a); ma, mb = sum(ra) / n, sum(rb) / n
    return round(sum((x - ma) * (y - mb) for x, y in zip(ra, rb)) / (sum((x - ma) ** 2 for x in ra) * sum((y - mb) ** 2 for y in rb)) ** .5, 3)
sq = C.defaultdict(list)
for r in rows:
    if r['v'] == 'v2': sq[(r['lang'], r['bin'])].append(r)
solid = [rs for rs in sq.values() if len(rs) >= 8 and len({r['bid'] for r in rs}) >= 4]
res['rank_agreement_with_old'] = dict(squares=len(solid), **{rule: spearman([rate(rs, 'old|t') for rs in solid], [rate(rs, rule + '|t') for rs in solid])
                                                              for rule in ('old_wrong_text', 'narrow', 'text_critical', 'critical', 'sure_critical', 'critical_major')})
# What the check finds, by class and pane, with the grade it carries (v3: graded with the scan open; v2: text-only).
def tally(c):
    by = C.defaultdict(C.Counter)
    for (cl, la, s2, sure), n in c.items():
        by[(cl, la)]['findings'] += n
        if s2: by[(cl, la)][s2] += n
        if s2 == 'critical' and sure is True: by[(cl, la)]['sure_critical'] += n
    return [dict({'class': k[0], 'layer': k[1]}, **v) for k, v in sorted(by.items(), key=lambda kv: -kv[1]['findings'])]
res['classes'] = {v: tally(c) for v, c in classes.items()}
json.dump(res, open(out, 'w'), ensure_ascii=False, indent=1)
for v in ('all', 'v2', 'v3'):
    o = res['overall'][v]; print(v, o['pages'], 'pages', o['books'], 'books')
    for rule in RULES: print(f"   {rule:22s} transcription {o[rule]['transcription']}   english {o[rule]['english']}")
for c in res['same_cell']:
    print(c['cell'], '| v2 old', c['v2']['old']['transcription'], c['v2']['old']['transcription_ci95'], f"({c['v2']['books']} books)",
          '| v3 sure critical', c['v3']['sure_critical']['transcription'], c['v3']['sure_critical']['transcription_ci95'], f"({c['v3']['books']} books)")
print('rank agreement with the old label', res['rank_agreement_with_old'])
