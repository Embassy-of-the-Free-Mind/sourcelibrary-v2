#!/usr/bin/env python3
"""Scores the second WorldCat screen (worldcat-screen-v2.mjs: every record, full-record fields, Gemini Flash) against the
first (offline-probe.mjs: Sonnet, brief records, a 12,000-character cut) on the same 1,340 works (#954, #1217).

  1. RETENTION: of the works where Opus confirmed a translation after the first screen, in how many does the new screen
     also name the record Opus confirmed? (Can the cheaper screen replace the first one?)
  2. GAIN: works where the new screen names a record the first did not went to Opus again (verify-v2.jsonl). A work's
     verdict is then the union: translated if either verify says so; else uncertain if either does; else not.

PRIOR ART: worldcat-screen-replay.py (the first screen's truth records, read the same way) and worldcat-pooled-summary.mjs
(the counting rules). Writes worldcat-screen-v2/summary.json and verdicts-union.json (per work: verdict, which screen
found it, extent), which worldcat-recall-by-form.py reads with --union.
Usage: python3 scripts/analysis/translation-gap-paper-954/worldcat-screen-v2-summary.py
"""
import gzip, json, os
from collections import Counter, defaultdict
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
EV = os.path.join(REPO, 'scripts', 'analysis', 'eval-data', 'translation-gap-paper-954')
V2 = os.path.join(EV, 'worldcat-screen-v2')
FRAME = {'latin', 'german', 'french', 'italian', 'dutch', 'spanish'}

def readj(p):
    if not os.path.exists(p) and os.path.exists(p + '.gz'):
        p += '.gz'
    if not os.path.exists(p):
        return []
    op = gzip.open if p.endswith('.gz') else open
    with op(p, 'rt', encoding='utf-8') as f:
        return [json.loads(l) for l in f if l.strip()]

works, key, v1hits, v1ver, nrec = {}, {}, {}, {}, {}
for d in ['worldcat-api', 'worldcat-api-wave2']:
    for w in json.load(open(os.path.join(EV, d, 'works.json'))):
        works[w['key']] = w
    key.update(json.load(open(os.path.join(EV, d, 'answer-key.json'))))
    for r in readj(os.path.join(EV, d, 'search.jsonl')):
        nrec[r['key']] = len(r['records'])
    for r in readj(os.path.join(EV, d, 'screen.jsonl')):
        if not r.get('fail'):
            v1hits[r['key']] = [str(h['id']) for h in r.get('hits', [])]
    for r in readj(os.path.join(EV, d, 'verify.jsonl')):
        if r.get('verdict') and r['verdict'] != 'FAIL':
            v1ver[r['key']] = r

screen2 = defaultdict(set); chunks_done = Counter(); chunks_total = {}; fails = 0
for r in readj(os.path.join(V2, 'screen-v2.jsonl')):
    if r.get('fail'):
        fails += 1; continue
    chunks_done[r['key']] += 1; chunks_total[r['key']] = r['n_chunks']
    screen2[r['key']].update(str(h['id']) for h in r['hits'])
complete = {k for k in chunks_total if chunks_done[k] >= chunks_total[k]}
with_records = {k for k, n in nrec.items() if n}
v2ver = {}
for r in readj(os.path.join(V2, 'verify-v2.jsonl')):
    if r.get('verdict') and r['verdict'] != 'FAIL':
        v2ver[r['key']] = r

# 1. Retention of the first screen's confirmed records.
ret = []
for k, v in v1ver.items():
    if v['verdict'] != 'translated':
        continue
    hits = v1hits.get(k, [])
    i = v.get('record_index')
    truth = hits[i] if isinstance(i, int) and 0 <= i < len(hits) else None
    kept = (truth in screen2[k]) if truth else bool(set(hits) & screen2[k])
    ret.append({'key': k, 'role': key[k], 'truth': truth, 'kept': kept, 'screened': k in complete})
ret_done = [r for r in ret if r['screened']]

# 2. Union verdicts, with the adjudications of finds-v2.json applied (a Scots translation is not English; a find whose
# translation no opened page shows is uncertain), so this file and the paper count the same works.
fp = os.path.join(V2, 'finds-v2.json')
override = {k: v['override_verdict'] for k, v in (json.load(open(fp)) if os.path.exists(fp) else {}).items()
            if isinstance(v, dict) and v.get('override_verdict')}
union = {}
for k in works:
    a, b = v1ver.get(k), v2ver.get(k)
    vs = [x['verdict'] for x in (a, b) if x]
    verdict = 'translated' if 'translated' in vs else 'uncertain' if 'uncertain' in vs else 'not_translated'
    verdict = override.get(k, verdict)
    src = 'both' if a and b and a['verdict'] == b['verdict'] == 'translated' else 'v1' if a and a['verdict'] == verdict else 'v2' if b and b['verdict'] == verdict else 'none'
    pick = a if src in ('v1', 'both') else b
    union[k] = {'verdict': verdict, 'found_by': src, 'extent': (pick or {}).get('extent'), 'form': (pick or {}).get('form'),
                'english': (pick or {}).get('english'), 'source_url': (pick or {}).get('source_url'),
                'v1': a['verdict'] if a else None, 'v2': b['verdict'] if b else None}
json.dump(union, open(os.path.join(V2, 'verdicts-union.json'), 'w'), indent=1, ensure_ascii=False)

frame = [k for k in works if works[k]['lang'] in FRAME]
ctl = [k for k in frame if key[k] == 'control']; neg = [k for k in frame if key[k] == 'negative']
cnt = lambda ks, v, by=None: sum(1 for k in ks if union[k]['verdict'] == v and (by is None or union[k]['found_by'] == by))
summary = {
    'issue': [954, 1217], 'screen_v2': {'works_with_records': len(with_records), 'works_screened_completely': len(complete & with_records),
        'calls_failed': fails, 'hit_records': sum(len(v) for v in screen2.values()), 'works_with_a_hit': sum(1 for v in screen2.values() if v),
        'works_sent_to_verify_v2': len(v2ver), 'records_sent_to_verify_v2': sum(r.get('n_hits', 0) for r in v2ver.values())},
    'retention': {'confirmed_after_v1': len(ret), 'checked': len(ret_done), 'kept_by_v2': sum(r['kept'] for r in ret_done),
                  'lost': [r for r in ret_done if not r['kept']]},
    'frame_controls': {'n': len(ctl), 'found_v1': sum(1 for k in ctl if union[k]['v1'] == 'translated'), 'found_union': cnt(ctl, 'translated'),
                       'new_by_v2': [k for k in ctl if union[k]['verdict'] == 'translated' and union[k]['v1'] != 'translated']},
    'frame_negatives': {'n': len(neg), 'translated_v1': sum(1 for k in neg if union[k]['v1'] == 'translated'), 'translated_union': cnt(neg, 'translated'),
                        'new_by_v2': [k for k in neg if union[k]['verdict'] == 'translated' and union[k]['v1'] != 'translated'],
                        'uncertain_union': cnt(neg, 'uncertain')},
}
json.dump(summary, open(os.path.join(V2, 'summary.json'), 'w'), indent=1, ensure_ascii=False)
print(json.dumps(summary, indent=1, ensure_ascii=False))
