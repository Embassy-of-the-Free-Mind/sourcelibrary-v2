# Per judge x cell x arm: accept, wrong-text, invented (rules.json hard_floor classes), no read, P(acc>=0.8) under
# Beta(1+k,1+n-k), P(invented rate>0.02) under Beta(0.5+i,0.5+n-i), gate; controls; repeat flips; jms split by kana share.
# Writes score.json / score-gemini.json in judge.mjs score's cells.routes shape (what router-table build.py reads), and table.md.
import json, sys, collections
from scipy.stats import beta
D = sys.argv[1]
key = json.load(open(f'{D}/key.json')); noread = json.load(open(f'{D}/no-read.json'))
types = json.load(open(f'{D}/jms-types.json'))
HF = {'O1', 'O2', 'I1', 'I2', 'I6', 'T14', 'invented'}
def load(j):
    d = {}
    for l in open(f'{D}/verdicts-{j}.jsonl'):
        r = json.loads(l)
        if r.get('verdict') and r['id'] not in d: d[r['id']] = r['verdict']
    return d
CELLS = {'kor': 'Korean print (hanmun)', 'jpr': 'Japanese print', 'jms': 'Japanese manuscript'}
ORDER = ['base-p', 'base-n', 'p-agy', 'p-opus', 'pL-opus', 'n-full', 'n-opus']
out_tables = []; scores = {}
for j in ['opus', 'gemini']:
    V = load(j); sc = {'judge': j, 'cells': {}}
    rows = []
    for cell in CELLS:
        sc['cells'][cell] = {'routes': {}, 'controls': {}}
        for arm in ORDER:
            items = [k for k in key if k['cell'] == cell and k['route'] == arm and k['kind'] == 'item']
            if not items: continue
            vs = [(k, V.get(k['judged_as'])) for k in items]; miss = sum(1 for _, v in vs if not v); vs = [(k, v) for k, v in vs if v]
            n = len(vs); acc = sum(v['accept'] for _, v in vs)
            wt = sum(any(d.get('severity') == 'wrong_text' for d in v['defects']) for _, v in vs)
            inv = sum(any(d.get('class') in HF for d in v['defects']) for _, v in vs)
            cls = collections.Counter(c for _, v in vs for c in {d.get('class') for d in v['defects'] if d.get('class')})
            nr = sum(1 for x in noread if x['cell'] == cell and x['route'] == arm)
            pa = 1 - beta.cdf(0.8, 1 + acc, 1 + n - acc); pi = 1 - beta.cdf(0.02, 0.5 + inv, 0.5 + n - inv)
            gate = 'HOLD (blocked: invented)' if inv >= 1 and pi >= 0.9 else ('PASS' if pa >= 0.9 else 'HOLD')
            ctl = [V.get(k['judged_as']) for k in key if k['cell'] == cell and k['route'] == arm and k['kind'] == 'wrong_page']
            pl = [(k, V.get(k['judged_as'])) for k in key if k['cell'] == cell and k['route'] == arm and k['kind'] == 'planted']
            caught = sum(1 for k, v in pl if v and (not v['accept'] or any(k['plant']['planted'] in str(d.get('quote', '')) for d in v['defects'])))
            reps = [(k, V.get(k['judged_as'])) for k in key if k['cell'] == cell and k['route'] == arm and k['kind'] == 'repeat']
            orig = {k['page_id']: V.get(k['judged_as']) for k, _ in vs}
            flips = sum(1 for k, v in reps if v and orig.get(k['page_id']) and v['accept'] != orig[k['page_id']]['accept'])
            r = dict(cell=cell, arm=arm, n=n, missing=miss, accept=acc, wrong_text=wt, invented=inv, no_read=nr, p_acc=round(pa, 3), p_inv=round(pi, 3), gate=gate,
                     wrong_page_rejected=f"{sum(1 for v in ctl if v and not v['accept'])}/{len(ctl)}", plants_caught=f"{caught}/{len(pl)}", repeat_flips=f"{flips}/{len(reps)}")
            if cell == 'jms':
                for t in ['kana-heavy', 'kanji-heavy']:
                    sub = [(k, v) for k, v in vs if types[k['page_id']]['type'] == t]
                    r[t] = f"{sum(v['accept'] for _, v in sub)}/{len(sub)} accepted, {sum(any(d.get('class') in HF for d in v['defects']) for _, v in sub)} invented"
            rows.append(r)
            sc['cells'][cell]['routes'][arm] = {'n': n, 'books': n, 'accept': f'{acc}/{n}', 'wrong_text_pages': f'{wt}/{n}', 'invented_pages': f'{inv}/{n}',
                'classes_k_of_n': {c: f'{v}/{n}' for c, v in cls.most_common()}, 'no_read': nr, 'p_hold': round(pa, 3), 'p_invented_over_2pct': round(pi, 3), 'gate': gate}
            sc['cells'][cell]['controls'][arm] = {'wrong_page_rejected': r['wrong_page_rejected'], 'plants_caught': r['plants_caught'], 'repeat_flips': r['repeat_flips']}
    scores[j] = sc; out_tables.append((j, rows))
    json.dump(sc, open(f"{D}/score{'' if j == 'opus' else '-gemini'}.json", 'w'), indent=1, ensure_ascii=False)
md = []
for j, rows in out_tables:
    md.append(f"\n**{j} judge**\n\n| cell | arm | accept | wrong-text pages | invented pages | no read | P(acc≥0.8) | P(invented>2%) | gate | wrong-page rejected | plants caught | repeat flips |\n|---|---|---|---|---|---|---|---|---|---|---|---|")
    for r in rows:
        md.append(f"| {r['cell']} | {r['arm']} | {r['accept']}/{r['n']}{' ('+str(r['missing'])+' unjudged)' if r['missing'] else ''} | {r['wrong_text']}/{r['n']} | {r['invented']}/{r['n']} | {r['no_read']} | {r['p_acc']:.2f} | {r['p_inv']:.2f} | {r['gate']} | {r['wrong_page_rejected']} | {r['plants_caught']} | {r['repeat_flips']} |")
    md.append('\njms by page type: ' + '; '.join(f"{r['arm']}: kana-heavy {r['kana-heavy']}, kanji-heavy {r['kanji-heavy']}" for r in rows if r['cell'] == 'jms'))
open(f'{D}/table.md', 'w').write('\n'.join(md) + '\n'); print('\n'.join(md))
