"""Build the unified #785 sample: every work read by the #783/#784/Latin-n1000 web instruments, with its capture
history from those two instruments, the verified final verdict, origin, and the Source Library books it links to.

PRIOR ART: scripts/analysis/translation-share-two-instrument.mjs (#783) — it computes the same per-work rows but only
writes positives; we re-run it with a row dump (rows-783.jsonl) rather than re-deriving its rules here.
scripts/analysis/eval-data/siku-census-784/siku-final-verdicts.jsonl and gap-validation-n250-results.json are read as-is.

Usage: python3 -I build_sample.py <rows-783.jsonl> <dir with <lang>-frame.json> <dir with work-graph-<lang>.jsonl> <repo> <out.jsonl>
"""
import json, sys, os
rows783, framedir, wgdir, repo, out = sys.argv[1:6]
E = os.path.join(repo, 'scripts/analysis/eval-data')
res = []
frames = {}
for L in ['german', 'french', 'italian', 'spanish', 'dutch']:
    frames[L] = {w['key']: w for w in json.load(open(os.path.join(framedir, f'{L}-frame.json')))['works']}
want = {L: {w['work'] for w in fr.values() if w.get('sl_books')} for L, fr in frames.items()}
slb = {}
for L, ws in want.items():
    for line in open(os.path.join(wgdir, f'work-graph-{L}.jsonl')):
        if not ws: break
        d = json.loads(line)
        if d['work'] in ws: slb[(L, d['work'])] = d.get('sl_books') or []; ws.discard(d['work'])
for line in open(rows783):
    r = json.loads(line); w = frames[r['lang']][r['key']]
    res.append({'key': r['key'], 'lang': r['lang'], 'author': w['author'], 'title': w['title'], 'titles': w.get('titles') or [w['title']],
                'print_year': w['print_year'], 'periodical_issue': bool(w.get('periodical_issue')), 'weight': None,
                'w1': r['gemini'] == 'translated', 'w2': (r['sonnet'] == 'translated') if r['sonnet'] else None,
                'w1_name': 'gemini-agy', 'w2_name': 'claude-sonnet', 'final': r['final'], 'origin': r['origin'],
                'first_english_year': r['first_english_year'], 'first_english': r['first_english'],
                'sl_books': slb.get((r['lang'], r['work']), [])})
# Chinese (#784)
blind = {w['key']: w for w in json.load(open(os.path.join(E, 'siku-census-784/siku-blind.json')))['works']}
for line in open(os.path.join(E, 'siku-census-784/siku-final-verdicts.jsonl')):
    r = json.loads(line); b = blind[r['key']]
    res.append({'key': r['key'], 'lang': 'chinese', 'author': b['author_zh'], 'author_pinyin': b.get('author_pinyin'), 'title': b['title_zh'],
                'title_pinyin': b.get('title_pinyin'), 'titles': [b['title_zh']], 'print_year': None, 'dynasty_group': r['dynasty_group'],
                'composition_year_est': r['composition_year_est'], 'periodical_issue': False, 'weight': None,
                'w1': r['agy'] == 'translated', 'w2': r['sonnet'] == 'translated', 'w1_name': 'gemini-agy', 'w2_name': 'claude-sonnet',
                'final': r['final'], 'origin': 'N' if r['final'] == 'translated' else None, 'partial': r['tag'] == 'partial',
                'first_english_year': r['first_english_year'], 'first_english': r.get('prior'), 'sl_books': []})
# Latin n=1,000 (#2684, translation-gap-paper §5): two-sided stratified; consensus = binary truth (None = container/unsure)
fr = json.load(open(os.path.join(E, 'gap-validation-n250-frame.json')))
fw = {w['key']: w for w in fr['works']}
pool, nstr = fr['pool_sizes'], fr['strata']
yrs = json.load(open(os.path.join(E, 'gap-validation-translation-years.json')))
yrs = yrs if isinstance(yrs, dict) else {}
for r in json.load(open(os.path.join(E, 'gap-validation-n250-results.json')))['rows']:
    w = fw[r['key']]
    final = 'translated' if r['consensus'] is True else 'not_found' if r['consensus'] is False else 'unsure'
    res.append({'key': r['key'], 'lang': 'latin', 'author': w['author'], 'title': w['title'], 'titles': [w['title']],
                'print_year': w['print_year_min'], 'periodical_issue': False, 'stratum': w['label'], 'weight': pool[w['label']] / nstr[w['label']],
                'era': r['era'], 'matched_sources': w.get('matched_sources') or [],
                'w1': r['gemini_v'] == 'translated' and r['gemini_rel'] != 'container', 'w2': r['claude_v'] == 'translated' and r['claude_rel'] != 'container',
                'w1_name': 'gemini-grounded', 'w2_name': 'claude-agent', 'final': final,
                'origin': ('N' if r['era'] == 'renaissance_early_modern' else 'A') if final == 'translated' else None,
                'first_english_year': None, 'first_english': None, 'sl_books': []})
with open(out, 'w') as f:
    for r in res: f.write(json.dumps(r, ensure_ascii=False) + '\n')
from collections import Counter
print(len(res), Counter(r['lang'] for r in res), Counter((r['lang'], r['final']) for r in res if r['final'] == 'translated'), sum(1 for r in res if r['sl_books']))
