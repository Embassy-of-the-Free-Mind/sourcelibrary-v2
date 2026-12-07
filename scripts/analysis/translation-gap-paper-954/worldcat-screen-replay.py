#!/usr/bin/env python3
"""Replays the WorldCat screen stage (#954, #1217) offline, to see how much of it a rule can do and what the model
screen missed. Two questions, both answered from committed records, no network and no model:

  1. TRUNCATION. offline-probe.mjs --stage screen lists a work's records and cuts the list at 12,000 characters, so
     on a work with many records the screen never saw the later ones. How many works and records did that cut, and
     were any found translations, or likely ones, past the cut?
  2. RULE FILTER. Keep a record if it names the work's author (any author variant, by a five-letter prefix) or shares
     two title words with any title form (by five-letter prefix). Does that keep the record Opus judged to be the
     translation in every work where it found one? How many records, and how many works, does it leave for a model?

PRIOR ART: scripts/analysis/translation-gap-g-831/offline-probe.mjs (the screen being replayed: its record line format
and 12,000-character cut are copied here exactly) and worldcat-pooled-summary.mjs (the verdicts and answer key it reads).
Usage: python3 scripts/analysis/translation-gap-paper-954/worldcat-screen-replay.py
Writes eval-data/translation-gap-paper-954/worldcat-screen-replay/{summary.json,candidates-past-cut.jsonl}.
"""
import gzip, json, os, re, unicodedata
from collections import Counter
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
EV = os.path.join(REPO, 'scripts', 'analysis', 'eval-data', 'translation-gap-paper-954')
OUT = os.path.join(EV, 'worldcat-screen-replay')
CUT = 12000

def readj(p):
    if not os.path.exists(p) and os.path.exists(p + '.gz'):
        p += '.gz'
    op = gzip.open if p.endswith('.gz') else open
    with op(p, 'rt', encoding='utf-8') as f:
        return [json.loads(l) for l in f if l.strip()]

def line(i, r):   # offline-probe.mjs screen(): `[${i}] ${r.src} | ${r.title} | ${r.authors || ''} | ...`
    s = lambda x: '' if x in (None, '') else str(x)
    return f"[{i}] {s(r.get('src'))} | {s(r.get('title'))} | {s(r.get('authors'))} | {s(r.get('year'))} | {s(r.get('type'))} | {s(r.get('venue'))}"

def shown(recs):
    """Indices of the records the screen actually saw: JS joins with '\\n' and slices to 12,000 UTF-16 units."""
    text = '\n'.join(line(i, r) for i, r in enumerate(recs))
    units = 0; seen = 0; pos = 0
    for i, r in enumerate(recs):
        l = line(i, r)
        start = units + (1 if i else 0)
        if start >= CUT:
            break
        seen = i + 1                       # a line whose start is inside the cut was at least partly shown
        units = start + len(l.encode('utf-16-le')) // 2
    return seen

def norm(s):
    s = unicodedata.normalize('NFKD', str(s or '')).encode('ascii', 'ignore').decode().lower()
    return re.findall(r'[a-z]+', s)
STOP = set('''de del della di da van von der den het een la le les el los las du des und and the of for with from into
upon concerning about against sive seu vel cum per pro ad in ex et sancti sancto saint sainte santa santo libri libro
liber livre buch book books opera works work oeuvres werke treatise tractatus traite discourse discours history historia
histoire historie storia geschichte new nova novum nouveau neue first second third part pars teil tome tomus volume
anonymous anonym anonimo'''.split())
def toks(s, minlen):
    return {t[:5] for t in norm(s) if len(t) >= minlen and t not in STOP}

def work_keys(w):
    names = [w.get('surname'), w.get('author'), *(w.get('author_variants') or [])]
    au = set().union(*[toks(n, 4) for n in names if n]) if any(names) else set()
    titles = [w.get('short_title'), w.get('latin_title'), w.get('title'), *(w.get('english_titles') or []), ' '.join(w.get('keywords') or [])]
    ti = set().union(*[toks(t, 5) for t in titles if t])
    return au, ti

def keep(rec, au, ti):
    rt = toks(rec.get('title'), 5)
    ra = toks(f"{rec.get('authors') or ''} {rec.get('title') or ''}", 4)
    return bool(au & ra) or len(ti & rt) >= 2

def wave(d, label):
    works = {w['key']: w for w in json.load(open(os.path.join(EV, d, 'works.json')))}
    key = json.load(open(os.path.join(EV, d, 'answer-key.json')))
    search = {r['key']: r for r in readj(os.path.join(EV, d, 'search.jsonl'))}
    screen = {}
    for r in readj(os.path.join(EV, d, 'screen.jsonl')):
        if not r.get('fail'):
            screen[r['key']] = r
    verify = {}
    for r in readj(os.path.join(EV, d, 'verify.jsonl')):
        if r.get('verdict') and r['verdict'] != 'FAIL':
            verify[r['key']] = r
    rows = []
    for k, w in works.items():
        recs = search[k]['records']; hits = screen.get(k, {}).get('hits', [])
        v = verify.get(k)
        truth = None
        if v and v['verdict'] == 'translated':
            i = v.get('record_index')
            truth = hits[i]['id'] if isinstance(i, int) and 0 <= i < len(hits) else '?'
        n_seen = shown(recs)
        au, ti = work_keys(w)
        kept = [i for i, r in enumerate(recs) if keep(r, au, ti)]
        rows.append({'key': k, 'wave': label, 'lang': w['lang'], 'role': key[k], 'n_records': len(recs), 'n_seen': n_seen,
                     'hit_ids': [h['id'] for h in hits], 'verdict': v['verdict'] if v else 'not_translated', 'truth': truth,
                     'kept': kept, 'recs': recs, 'anonymous': not au})
    return rows

rows = wave('worldcat-api', 1) + wave('worldcat-api-wave2', 2)
os.makedirs(OUT, exist_ok=True)

cut_works = [r for r in rows if r['n_seen'] < r['n_records']]
past = sum(r['n_records'] - r['n_seen'] for r in cut_works)
tot = sum(r['n_records'] for r in rows)
# Records past the cut that the rule keeps: these the screen never saw and might have flagged.
past_rows = []
for r in cut_works:
    for i in r['kept']:
        if i >= r['n_seen']:
            rec = r['recs'][i]
            past_rows.append({'key': r['key'], 'wave': r['wave'], 'lang': r['lang'], 'role': r['role'], 'verdict': r['verdict'],
                              'index': i, 'n_seen': r['n_seen'], 'id': rec.get('id'), 'title': rec.get('title'), 'authors': rec.get('authors'),
                              'year': rec.get('year'), 'type': rec.get('type'), 'url': rec.get('url')})
with open(os.path.join(OUT, 'candidates-past-cut.jsonl'), 'w') as f:
    for p in past_rows:
        f.write(json.dumps(p, ensure_ascii=False) + '\n')

found = [r for r in rows if r['verdict'] == 'translated']
def truth_kept(r):
    if r['truth'] == '?':
        return any(i in r['kept'] for i, rec in enumerate(r['recs']) if rec['id'] in r['hit_ids'])
    return any(r['recs'][i]['id'] == r['truth'] for i in r['kept'])
lost = [r for r in found if not truth_kept(r)]
screened_hits = sum(len(r['hit_ids']) for r in rows)
hits_kept = sum(sum(1 for i in r['kept'] if r['recs'][i]['id'] in r['hit_ids']) for r in rows)
uncertain = [r for r in rows if r['verdict'] == 'uncertain']
kept_total = sum(len(r['kept']) for r in rows)
summary = {
    'issue': [954, 1217], 'works': len(rows), 'records': tot,
    'truncation': {'cut_chars': CUT, 'works_cut': len(cut_works), 'records_never_shown': past,
                   'share_records_never_shown': past / tot,
                   'works_cut_by_role': dict(Counter(r['role'] for r in cut_works)),
                   'rule_kept_records_past_cut': len(past_rows), 'works_with_rule_kept_past_cut': len({p['key'] for p in past_rows}),
                   'controls_missed_with_rule_kept_past_cut': sorted({p['key'] for p in past_rows if p['role'] == 'control' and p['verdict'] != 'translated'})},
    'rule_filter': {'records_kept': kept_total, 'share_kept': kept_total / tot,
                    'works_with_any_kept': sum(1 for r in rows if r['kept']), 'works_with_records': sum(1 for r in rows if r['n_records']),
                    'translated_verdicts': len(found), 'translated_truth_kept': len(found) - len(lost),
                    'lost': [{'key': r['key'], 'truth': r['truth'], 'title': next((x['title'] for x in r['recs'] if x['id'] == r['truth']), None)} for r in lost],
                    'screen_hits': screened_hits, 'screen_hits_kept': hits_kept,
                    'uncertain_works': len(uncertain), 'uncertain_with_a_hit_kept': sum(1 for r in uncertain if any(r['recs'][i]['id'] in r['hit_ids'] for i in r['kept'])),
                    'anonymous_works': sum(1 for r in rows if r['anonymous'])},
}
json.dump(summary, open(os.path.join(OUT, 'summary.json'), 'w'), indent=1, ensure_ascii=False)
print(json.dumps(summary, indent=1, ensure_ascii=False))
