#!/usr/bin/env python3
# PRIOR ART: ocr-prompt-paired.mjs (same dir) writes the replies this reads; no existing analysis compares the text
# OUTSIDE <image-desc> between two prompt arms against a same-prompt noise floor.
"""Step 5 of #1358: did the candidate OCR prompt leave the transcription alone and make descriptions name more?

  python3 -I scripts/eval/picture-derive-1358/ocr-prompt-paired.py scripts/output/picture-derive-1358/ocr-paired/replies.jsonl

Outside <image-desc>: character similarity (difflib ratio after whitespace folding) live vs candidate, and live vs
live_repeat on the first 10 pages (the noise floor). Inside: descriptions a page, characters, distinct words, and the
share of pages where the candidate's descriptions carry words the live ones do not.
"""
import difflib, json, re, statistics, sys
from collections import defaultdict

DESC = re.compile(r'<image-desc\b[^>]*>(.*?)</image-desc>', re.S)
rows = defaultdict(dict)
for line in open(sys.argv[1], encoding='utf-8'):
    j = json.loads(line)
    rows[j['page_id']][j['arm']] = j

def outside(t): return ' '.join(DESC.sub(' ', t).split())
def descs(t): return [' '.join(d.split()) for d in DESC.findall(t)]
def words(ds): return set(w for d in ds for w in re.findall(r'\w+', d.lower()) if len(w) > 2)
def ratio(a, b): return difflib.SequenceMatcher(None, a, b, autojunk=False).ratio()

pairs, noise, stats, problems = [], [], [], 0
for pid, arms in rows.items():
    if 'live' not in arms or 'candidate' not in arms: continue
    L, C = arms['live'], arms['candidate']
    if L['problem'] or C['problem']: problems += 1; continue
    pairs.append(ratio(outside(L['text']), outside(C['text'])))
    if 'live_repeat' in arms and not arms['live_repeat']['problem']:
        noise.append(ratio(outside(L['text']), outside(arms['live_repeat']['text'])))
    dl, dc = descs(L['text']), descs(C['text'])
    stats.append({'n_live': len(dl), 'n_cand': len(dc), 'ch_live': sum(map(len, dl)), 'ch_cand': sum(map(len, dc)),
                  'w_live': len(words(dl)), 'w_cand': len(words(dc)), 'new_words': len(words(dc) - words(dl)),
                  'lost_words': len(words(dl) - words(dc)), 'type': L['picture_type']})

med = lambda xs: round(statistics.median(xs), 4) if xs else None
print(f'pages with both arms clean: {len(pairs)}; skipped for a cut or unmarked reply: {problems}')
print(f'outside <image-desc>, similarity live vs candidate: median {med(pairs)}, min {round(min(pairs), 4)}, '
      f'pages >= 0.98: {sum(p >= 0.98 for p in pairs)}/{len(pairs)}')
print(f'noise floor, live vs live again (first 10 pages): median {med(noise)}, min {round(min(noise), 4) if noise else None}, n {len(noise)}')
s = stats
print(f"descriptions a page: live {sum(x['n_live'] for x in s)}, candidate {sum(x['n_cand'] for x in s)}")
print(f"characters of description a page: median live {med([x['ch_live'] for x in s])}, candidate {med([x['ch_cand'] for x in s])}")
print(f"distinct words in descriptions a page: median live {med([x['w_live'] for x in s])}, candidate {med([x['w_cand'] for x in s])}")
print(f"pages where the candidate's descriptions are longer: {sum(x['ch_cand'] > x['ch_live'] for x in s)}/{len(s)}")
print(json.dumps({'pairs': pairs, 'noise': noise, 'stats': s}), file=open(sys.argv[1].replace('replies.jsonl', 'analysis.json'), 'w'))
