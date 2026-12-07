"""#785 steps 4-7 glue: pick the works the Opus check reads, then fold its verdicts into one row per work for cr_fit.py,
and report the Index Translationum coverage and the first_translation_attempts overlap.

PRIOR ART: build_sample.py in this directory (the web instruments' rows and verified truth, read as-is);
scripts/analysis/translation-share-two-instrument.mjs (#783) owns the A/B histories and the final verdicts. No existing
script merges a catalogue instrument into those rows.

Usage:
  python3 -I build_works.py keys   <sample> <judge.jsonl> <keys-out> [--seeded 40]
  python3 -I build_works.py works  <sample> <judge.jsonl> <verify.jsonl> <ft-attempts.jsonl> <works-out> <report-out.json>

Rules (works mode):
  A = web instrument 1 claimed translated (w1); B = web instrument 2 (w2; None where it never read the work).
  C = the catalogue judge matched a full English edition ("translation" or "english_original"), and, where the Opus
      check read the work, at least one matched record is itself an English edition of this work.
  final: a work the web instruments called not_found becomes translated only when the Opus check says
      translated, relationship same_work or different_source_language, origin not X. Its origin comes from that check
      (Latin: the Opus V or E where Opus gives one, else the era rule of build_sample.py, #831; Chinese: N).
  --latin-origins <jsonl>: rows {key, origin} (#831 latin-origin-type.mjs) that replace the era-rule origin of the
      Latin WEB positives too, by the same rule (V or E from Opus wins; N keeps the era split into N/A).
"""
import json, sys, random
from collections import Counter, defaultdict

mode = sys.argv[1]
readj = lambda p: [json.loads(l) for l in open(p) if l.strip()]
sample = {w['key']: w for w in readj(sys.argv[2])}
judge = {r['key']: r for r in readj(sys.argv[3])}
bad = [k for k in sample if k not in judge or judge[k]['status'] not in ('ok', 'no_candidates')]
if bad: sys.exit(f'{len(bad)} works have no usable judge row (e.g. {bad[:5]}); re-run judge.mjs first')

if mode == 'keys':
    out = sys.argv[4]
    n_seed = int(sys.argv[sys.argv.index('--seeded') + 1]) if '--seeded' in sys.argv else 40
    cap = [k for k, j in judge.items() if j.get('capture')]
    # 'unsure' works (Latin containers, undecided reads) sit outside the capture-recapture tables, so they are not read
    novel = sorted(k for k in cap if sample[k]['final'] == 'not_found')
    pos = sorted(k for k in cap if sample[k]['final'] == 'translated')
    seeded = sorted(random.Random(785).sample(pos, min(n_seed, len(pos))))
    open(out, 'w').write('\n'.join(novel + seeded) + '\n')
    json.dump({'novel': novel, 'seeded': seeded, 'captures': len(cap), 'captures_on_positives': len(pos)}, open(out + '.json', 'w'), indent=1)
    print(f'captures {len(cap)}: on web positives {len(pos)}, elsewhere {len(novel)}; seeded draw {len(seeded)}; keys -> {out}')
    print('novel by lang/final', Counter((sample[k]['lang'], sample[k]['final']) for k in novel))
    sys.exit(0)

VER, FT, OUT, REP = sys.argv[4:8]
LATIN_OPUS = {}
if '--latin-origins' in sys.argv:
    for r in readj(sys.argv[sys.argv.index('--latin-origins') + 1]):
        if r.get('translation_verdict') != 'FAIL': LATIN_OPUS[r['key']] = r.get('origin')
ver = {}
for r in readj(VER):
    if r.get('translation_verdict') and r['translation_verdict'] != 'FAIL': ver[r['key']] = r
ft = {r['key']: r for r in readj(FT)}
rows, rep = [], {'verified': {}, 'judge_precision': {}, 'it_coverage': {}, 'ft_overlap': {}}
seeded = set(json.load(open(VER.replace('verify.jsonl', 'keys.txt.json'))).get('seeded', [])) if VER.endswith('verify.jsonl') else set()
vstat = Counter(); prec = Counter()
for k, w in sample.items():
    j = judge[k]; v = ver.get(k)
    cap = bool(j.get('capture')); final = w['final']; origin = w['origin']; how = None
    if v:
        rec_ok = any(x.get('same_work_english') is True for x in (v.get('records') or []) if isinstance(x, dict))
        v_tr = v['translation_verdict'] == 'translated' and v.get('relationship') in ('same_work', 'different_source_language') and v.get('origin') != 'X'
        if k in seeded: prec['seeded'] += 1; prec['seeded_record_ok'] += rec_ok
        if final == 'not_found':
            if v_tr:
                final = 'translated'; how = 'catalogue_then_opus'
                # #831: Latin takes the Opus origin when it says the English is not a version of this Latin text
                # (V: made from a third-language work; E: the English is the original). Only an Opus N falls back to
                # the era rule, which splits Latin N into Renaissance-composed (N) and ancient/medieval (A).
                if w['lang'] == 'latin':
                    origin = v.get('origin') if v.get('origin') in ('V', 'E') else ('N' if w.get('era') == 'renaissance_early_modern' else 'A')
                else:
                    origin = 'N' if w['lang'] == 'chinese' else v.get('origin')
            vstat[(w['lang'], w['final'], 'translated' if v_tr else v['translation_verdict'], 'record_ok' if rec_ok else 'record_not')] += 1
        cap = cap and rec_ok
    if w['lang'] == 'latin' and how is None and final == 'translated' and LATIN_OPUS.get(k) in ('V', 'E'):
        origin = LATIN_OPUS[k]
    rows.append({'key': k, 'lang': w['lang'], 'stratum': w.get('stratum'), 'weight': w.get('weight'), 'final': final, 'final_web': w['final'],
                 'origin': origin, 'A': bool(w['w1']), 'B': None if w['w2'] is None else bool(w['w2']), 'C': cap,
                 'judge_capture': bool(j.get('capture')), 'judge_partial': bool(j.get('partial')), 'verified': bool(v), 'added_by': how,
                 'capture_sources': j.get('capture_sources') or [], 'n_candidates': j.get('n_candidates', 0)})
with open(OUT, 'w') as f:
    for r in rows: f.write(json.dumps(r) + '\n')
rep['verified'] = {' / '.join(k): v for k, v in sorted(vstat.items())}
rep['judge_precision'] = {'seeded_read': prec['seeded'], 'record_confirmed': prec['seeded_record_ok']}

# capture by source family, on final positives
fam = lambda s: 'IT' if 'unesco' in s else s.split(':')[0] if not s.startswith('tc:') else 'tc-other'
by_src = defaultdict(Counter)
for r in rows:
    if r['final'] == 'translated':
        by_src[r['lang']]['positives'] += 1
        for s in {fam(s) for s in r['capture_sources']} if r['C'] else []: by_src[r['lang']][s] += 1
rep['capture_by_source_on_positives'] = {L: dict(c) for L, c in by_src.items()}

# Index Translationum coverage, Latin only (the IT rows in translation_catalogs are Latin-source): of the Latin works with
# a judged English edition dated 1979-2009 in ANY non-IT catalogue record, how many does IT also hold (any IT record matched)
cov = defaultdict(lambda: [0.0, 0.0, 0, 0])
for r in rows:
    if r['lang'] != 'latin' or not r['C']: continue
    j = judge[r['key']]; recs = j.get('matched_records') or {}
    full = {m['id'] for m in j['matches'] if m['relation'] in ('translation', 'english_original')}
    def yr(x):
        try: return int(str(x.get('year'))[:4])
        except Exception: return None
    other = [recs[i] for i in full if i in recs and 'unesco' not in recs[i]['src'] and (yr(recs[i]) or 0) in range(1979, 2010)]
    it = [recs[i] for i in full if i in recs and 'unesco' in recs[i]['src']]
    if other:
        c = cov[r['stratum']]; c[0] += r['weight']; c[2] += 1
        if it: c[1] += r['weight']; c[3] += 1
tot = [sum(c[i] for c in cov.values()) for i in range(4)]
rep['it_coverage'] = {'latin_by_stratum': {s: {'works_with_1979_2009_edition': c[2], 'of_which_in_IT': c[3]} for s, c in cov.items()},
                      'weighted_share_in_IT': tot[1] / tot[0] if tot[0] else None, 'n': tot[2], 'k': tot[3]}

# first_translation_attempts (Source Library FT badge searches) vs the three instruments
fo = Counter()
for r in rows:
    f = ft.get(r['key'])
    if not f: continue
    fo['works_with_sl_book'] += 1; fo['with_attempts'] += f['n_attempts'] > 0
    # a book's LATEST attempt is its standing verdict: older "found" claims (legacy gemini_verifier) were overturned by
    # later fresh searches (#7598), so "any attempt found" overstates; found = any linked book's latest attempt found
    last = {}
    for a in sorted(f.get('attempts') or [], key=lambda a: a['date']): last[a['book_id']] = a
    f['found_any_attempt'] = bool(f.get('found')); f['found'] = any(a.get('result') == 'found' for a in last.values())
    fo['found_by_any_attempt'] += f['found_any_attempt']
    if f.get('found'):
        fo['ft_found'] += 1; fo['ft_found_and_final_translated'] += r['final'] == 'translated'
        fo['ft_found_and_A'] += r['A']; fo['ft_found_and_B'] += bool(r['B']); fo['ft_found_and_C'] += r['C']
        fo['ft_found_and_none_of_ABC'] += not (r['A'] or r['B'] or r['C'])
    elif f['n_attempts'] > 0:
        fo['ft_none_found'] += 1; fo['ft_none_but_final_translated'] += r['final'] == 'translated'
        fo['ft_none_and_final_not_found'] += r['final'] == 'not_found'
rep['ft_overlap'] = dict(fo)
rep['ft_found_keys'] = [{'key': k, 'final': next(r['final'] for r in rows if r['key'] == k), **{x: next(r[x] for r in rows if r['key'] == k) for x in 'ABC'}}
                        for k, f in ft.items() if f.get('found') and k in sample]
json.dump(rep, open(REP, 'w'), indent=1)
print(json.dumps({k: rep[k] for k in ('verified', 'judge_precision', 'it_coverage', 'ft_overlap')}, indent=1))
print(Counter((r['lang'], r['final']) for r in rows if r['final'] == 'translated'))
