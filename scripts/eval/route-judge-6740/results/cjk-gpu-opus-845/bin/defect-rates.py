# defect-rates.json in the cjk-gpu-cell-845 shape: per judge/cell and route, defects of severity misleads / wrong_text per
# 1,000 CHARACTERS of body text (letters and digits, tags removed; CJK has no word spaces), fidelity_mean, page counts.
import json, re, sys, collections
D, OUT = sys.argv[1], sys.argv[2]
key = json.load(open(f'{D}/key.json')); items = {it['id']: it for it in json.load(open(f'{D}/packet.json'))['items']}
HF = {'O1', 'O2', 'I1', 'I2', 'I6', 'T14', 'invented'}
def load(j):
    d = {}
    for l in open(f'{D}/verdicts-{j}.jsonl'):
        r = json.loads(l)
        if r.get('verdict') and r['id'] not in d: d[r['id']] = r['verdict']
    return d
def chars(t):
    t = re.sub(r'<(header|page-num|warning|meta|lang|columns|page-type)[^>]*>.*?</\1>', '', t, flags=re.S); t = re.sub(r'<[^>]+>', '', t)
    return len(re.findall(r'[\w]', t))
out = {'about': 'Defect rates by judge/cell and route, #845 GPU>Opus cell test (cjk-gpu-opus-845). CJK has no word spaces, so the unit is 1,000 CHARACTERS of body text (letters and digits in any script, metadata tags removed): fields named _per_1k are per 1,000 characters, not words. hard_floor_pages: pages with a class in rules.json hard_floor.classes.', 'unit': 'characters', 'cells': {}}
for j in ['opus', 'gemini']:
    V = load(j); g = collections.defaultdict(list)
    for k in key:
        if k['kind'] == 'item' and k['judged_as'] in V: g[(k['cell'], k['route'])].append((items[k['judged_as']]['text'], V[k['judged_as']]))
    for (cell, route), xs in sorted(g.items()):
        n = len(xs); c = sum(chars(t) for t, _ in xs)
        cnt = lambda s: sum(1 for _, v in xs for d in v['defects'] if d.get('severity') == s)
        out['cells'].setdefault(f'{j}/{cell}', {})[route] = {'n': n, 'characters': c, 'misleads_per_1k': round(1000 * cnt('misleads') / max(1, c), 2), 'wrong_text_per_1k': round(1000 * cnt('wrong_text') / max(1, c), 2),
            'fidelity_mean': round(sum(v['fidelity'] for _, v in xs) / n, 2), 'accept': f"{sum(v['accept'] for _, v in xs)}/{n}",
            'wrong_text_pages': f"{sum(any(d.get('severity') == 'wrong_text' for d in v['defects']) for _, v in xs)}/{n}",
            'hard_floor_pages': f"{sum(any(d.get('class') in HF for d in v['defects']) for _, v in xs)}/{n}"}
json.dump(out, open(OUT, 'w'), indent=1, ensure_ascii=False)
for k, v in out['cells'].items():
    for r, x in v.items(): print(k, r, x['accept'], x['wrong_text_per_1k'], x['misleads_per_1k'], x['characters'])
