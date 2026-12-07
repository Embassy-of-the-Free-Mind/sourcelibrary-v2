"""#831 part 4: the seeded draw for the offline-translation probe.

Works that EVERY instrument called untranslated: both web reads negative (A false, B false; works the second read never
saw are left out) and no catalogue capture (C false), final not_found. Per language: Latin 100 from the gap stratum,
25 each German, French, Italian, Dutch (periodical issues left out: a translation of a newspaper is a title question),
25 Chinese. Seed 831.

PRIOR ART: scripts/analysis/catalogue-instrument-785/build_works.py (the per-work A/B/C rows this draws from) and
scripts/analysis/translation-share-recall-cards.mjs (#783's recall draw: both-negative works by web reads only, no
catalogue, seed 783; this draw is over all three instruments, and adds Latin and Chinese).

Positive control (--control): the same languages and strata, works the panel CONFIRMED translated (final translated,
origin N), Latin 20 from the gap stratum and 5 per other language, seed 8310. Run through the same stages, it measures
the probe's recall: how often open-index search plus the screen surfaces an English translation that is known to exist.

Usage: python3 -I offline_probe_sample.py <works.jsonl> <sample-785.jsonl> <out.jsonl> [--control]
"""
import json, sys, random
works, sample, out = sys.argv[1:4]
CONTROL = '--control' in sys.argv
S = {json.loads(l)['key']: json.loads(l) for l in open(sample)}
W = [json.loads(l) for l in open(works)]
QUOTA = {'latin': 100, 'german': 25, 'french': 25, 'italian': 25, 'dutch': 25, 'chinese': 25}
if CONTROL: QUOTA = {'latin': 20, 'german': 5, 'french': 5, 'italian': 5, 'dutch': 5, 'chinese': 5}
rng = random.Random(8310 if CONTROL else 831)
res = []
for L, n in QUOTA.items():
    ok = (lambda r: r['final'] == 'translated' and r['origin'] == 'N') if CONTROL else \
         (lambda r: r['final'] == 'not_found' and r['A'] is False and r['B'] is False and r['C'] is False)
    pool = sorted(r['key'] for r in W if r['lang'] == L and ok(r) and not S[r['key']].get('periodical_issue')
                  and (L != 'latin' or r['stratum'] == 'gap'))
    pick = sorted(rng.sample(pool, n))
    print(L, 'eligible', len(pool), 'drawn', len(pick))
    for k in pick:
        s = S[k]
        res.append({'key': k, 'lang': L, 'pool': len(pool), 'author': s.get('author'), 'author_pinyin': s.get('author_pinyin'),
                    'title': s.get('title'), 'title_pinyin': s.get('title_pinyin'), 'titles': s.get('titles') or [s.get('title')],
                    'print_year': s.get('print_year'), 'dynasty_group': s.get('dynasty_group'), 'weight': s.get('weight')})
with open(out, 'w') as f:
    for r in res: f.write(json.dumps(r, ensure_ascii=False) + '\n')
