#!/usr/bin/env python3
# PRIOR ART: scripts/eval/estimator/router-table/typed_edition_sources.py (converts a committed per-page file to the router's
# evidence shape; it reads a committed file and does not choose what of a job's scratch to commit) and
# scripts/eval/typed-refs-1043/results/ (the #1043 shape: ids, offsets and span hashes, no edition text). This writes that
# committed per-page file for #1026.
"""export.py: the #1026 results that last, from a job's scratch dir into the repo (stdlib only).

  python3 scripts/eval/greek-cer-1026/export.py --dir=$JOB_SCRATCH

Writes scripts/eval/route-judge-6740/results/greek-cer-1026/:
  scores.json.gz      one row a page x route: raw folded CER (cer_fold), marks kept (cer_kept), corrected CER
                      (cer_corrected: only spans the image judge put on the route count, span-judge.mjs), invented lines
                      after the by-eye check (eye-invented.json), the work and its source.
  references.jsonl.gz one row a bench page: status, source, work, edition, URL, span length, the first and last 60
                      characters and the sha256 of the span. The span text itself is not committed.
  gate.json           gate.py output (raw and corrected).
  span-score.json     span-judge.mjs score (edition quality per source, controls, repeats), without the per-page list.
"""
import gzip, hashlib, json, os, sys

args = dict(a[2:].split('=', 1) for a in sys.argv[1:] if a.startswith('--') and '=' in a)
D = args['dir']
OUT = 'scripts/eval/route-judge-6740/results/greek-cer-1026/'
os.makedirs(OUT, exist_ok=True)

loc = [json.loads(l) for l in open(f'{D}/loc-all.jsonl')]
src = {r['page_id']: r.get('source') for r in loc}
eye = {(e['page_id'], e['route']) for e in json.load(open(f'{OUT}eye-invented.json')) if e['verdict'] in ('printed', 'cut')}
span = json.load(open(f'{D}/sj/span-score.json'))
corr = {(r['page_id'], r['route']): r['cer_corrected'] for r in span['routes']}

rows = []
for s in json.load(open(f'{D}/scores.json')):
    k = (s['page_id'], s['route'])
    rows.append(dict(page_id=s['page_id'], book_id=s['book_id'], cell=s['cell'], frame=s['frame'], route=s['route'],
                     source=src.get(s['page_id']), work=s['work'], ref_letters=s['ref_letters'], hyp_letters=s['hyp_letters'],
                     cer_fold=s['cer_fold'], cer_kept=s['cer_kept'], cer_corrected=corr.get(k),
                     invented_lines_raw=s['invented_lines'], invented_lines=0 if k in eye else s['invented_lines'],
                     invented_off_edition=s['invented_off_edition'], lines=s['lines']))
with gzip.GzipFile(OUT + 'scores.json.gz', 'wb', mtime=0) as fh:
    fh.write(json.dumps(rows, ensure_ascii=False).encode())

KEEP = ('page_id', 'book_id', 'page_number', 'frame', 'period', 'year', 'title', 'status', 'why', 'source', 'work',
        'work_title', 'edition', 'url', 'overlap', 'span_letters')
with gzip.GzipFile(OUT + 'references.jsonl.gz', 'wb', mtime=0) as fh:
    for r in loc:
        o = {k: r[k] for k in KEEP if k in r}
        if r.get('span'):
            o.update(span_head=r['span'][:60], span_tail=r['span'][-60:], span_sha256=hashlib.sha256(r['span'].encode()).hexdigest())
        fh.write((json.dumps(o, ensure_ascii=False) + '\n').encode())

json.dump(json.load(open(f'{D}/gate.json')), open(OUT + 'gate.json', 'w'), indent=1)
json.dump({k: v for k, v in span.items() if k != 'routes'}, open(OUT + 'span-score.json', 'w'), indent=1, ensure_ascii=False)
print(len(rows), 'score rows;', len(loc), 'reference rows;', sum(1 for r in rows if r['cer_corrected'] is None), 'rows without corrected CER')
