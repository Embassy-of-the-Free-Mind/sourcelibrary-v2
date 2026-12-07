"""#1217: the seeded second draw for the WorldCat check of the census paper's blind spot.

The first draw (#831, 225 works every instrument called untranslated and 45 known translations) left the paper's
bound wide: 200 works and 40 controls in the frame's languages. This draws MORE works from the same pools, leaving out
every work the first draw took, so the two waves add up to one sample:

  negatives  200 per language in all: Latin 100 more, German, French, Italian and Dutch 175 more each, Spanish 200
             (Spanish is in the paper's six-language frame and was not in the first draw).
  controls   every eligible work the first draw did not take.
  Chinese    none: it is counted apart from the six-language frame.

Eligibility is the first draw's, unchanged: a negative has final not_found with both web reads and the catalogue
negative; a control has final translated and origin N; periodical issues are left out; Latin comes from the gap stratum.

PRIOR ART: scripts/analysis/translation-gap-g-831/offline_probe_sample.py — the first draw. Its quotas are fixed in
the file and it draws from the whole pool, so a second call cannot extend its sample; this file reuses its rules and row
shape. Before drawing, it checks that the first draw's works are all in the pools it computes, with the pool sizes the
first draw recorded: a different works file fails here, not silently later.

Usage: python3 -I worldcat-wave2-sample.py <works.jsonl[.gz]> <sample-785.jsonl[.gz]> <g-831 eval-data dir> <out dir>
Writes <out>/probe-sample.jsonl, <out>/control-sample.jsonl, and <out>/sample.jsonl (both, shuffled, no label: the
name-variants stage reads it).
"""
import gzip, json, os, random, sys

works_path, sample_path, g831, out = sys.argv[1:5]
opn = lambda p: gzip.open(p, 'rt', encoding='utf-8') if p.endswith('.gz') else open(p, encoding='utf-8')
readj = lambda p: [json.loads(l) for l in opn(p) if l.strip()]
S = {r['key']: r for r in readj(sample_path)}
W = readj(works_path)
first = {'negative': readj(os.path.join(g831, 'probe-sample.jsonl')), 'control': readj(os.path.join(g831, 'control-sample.jsonl'))}

TOTAL_NEG = 200
LANGS = ['latin', 'german', 'french', 'italian', 'dutch', 'spanish']
RULE = {
    'negative': lambda r: r['final'] == 'not_found' and r['A'] is False and r['B'] is False and r['C'] is False,
    'control': lambda r: r['final'] == 'translated' and r['origin'] == 'N',
}
rng = random.Random(1217)
res = {'negative': [], 'control': []}
for kind in ('negative', 'control'):
    for L in LANGS:
        pool = sorted(r['key'] for r in W if r['lang'] == L and RULE[kind](r) and not S[r['key']].get('periodical_issue')
                      and (L != 'latin' or r['stratum'] == 'gap'))
        taken = [r for r in first[kind] if r['lang'] == L]
        stray = [r['key'] for r in taken if r['key'] not in pool]
        if stray or any(r['pool'] != len(pool) for r in taken):
            sys.exit(f'{kind} {L}: the first draw does not fit this works file (pool {len(pool)}, '
                     f'recorded {sorted({r["pool"] for r in taken})}, {len(stray)} of its works not eligible here); nothing written')
        left = [k for k in pool if k not in {r['key'] for r in taken}]
        n = min(len(left), TOTAL_NEG - len(taken)) if kind == 'negative' else len(left)
        pick = sorted(rng.sample(left, n))
        print(f'{kind:8} {L:8} eligible {len(pool):4}  first draw {len(taken):3}  drawn now {len(pick):3}  total {len(taken) + len(pick)}')
        for k in pick:
            s = S[k]
            res[kind].append({'key': k, 'lang': L, 'pool': len(pool), 'wave': 2, 'author': s.get('author'), 'author_pinyin': s.get('author_pinyin'),
                              'title': s.get('title'), 'title_pinyin': s.get('title_pinyin'), 'titles': s.get('titles') or [s.get('title')],
                              'print_year': s.get('print_year'), 'dynasty_group': s.get('dynasty_group'), 'weight': s.get('weight')})

os.makedirs(out, exist_ok=True)
dump = lambda name, rows: open(os.path.join(out, name), 'w', encoding='utf-8').write(''.join(json.dumps(r, ensure_ascii=False) + '\n' for r in rows))
dump('probe-sample.jsonl', res['negative'])
dump('control-sample.jsonl', res['control'])
both = res['negative'] + res['control']
rng.shuffle(both)
dump('sample.jsonl', both)
print(f'{len(res["negative"])} negatives and {len(res["control"])} controls -> {out}')
