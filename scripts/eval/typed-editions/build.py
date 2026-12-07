#!/usr/bin/env python3
"""#1030: assemble matches.jsonl (one row per our book x typed source) and the per-source stats that
sources.json carries, from (a) this survey's catalogue matches + text checks and (b) the earlier
alignments that already hold rows per book (#6012 DTA/CAMENA/EEBO-TCP, #5935 Kanripo/CBETA/VRI,
#7503 Siku pilot, and every book whose work_id is a Kanripo id).

PRIOR ART: typed-refs-6012/summarise.mjs (stats of its own three sources only). This merges.

    python3 -I build.py SCRATCH
Writes scripts/eval/typed-editions/matches.jsonl and SCRATCH/stats.json. No edition text is written.
"""
import gzip, json, os, sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(f'{HERE}/../../..')
OUT_DIR = f'{ROOT}/scripts/eval/output'

# rank of a confidence when one book has several rows from one source
RANK = {'same-edition': 3, 'same-work': 2, 'partial': 1}


def status(b):
    return 'live' if b.get('live') else ('held' if b.get('held') else 'hidden')


def compact(b, src, sid, url, conf, basis, method, page_markers, verified, extra=None):
    row = {
        'book_id': b['id'], 'title': (b.get('title') or '')[:80], 'year': b.get('year'), 'language': b.get('language'),
        'ms': b.get('ms'), 'status': status(b), 'pages': b.get('pages_count'), 'pages_ocr': b.get('pages_ocr'),
        'work_id': b.get('work_id'), 'source': src, 'source_id': sid, 'url': url, 'confidence': conf, 'basis': basis,
        'method': method, 'page_markers': page_markers,
        'page_alignment_feasible': bool(page_markers and conf == 'same-edition'), 'verified': verified,
    }
    if extra:
        row.update(extra)
    return row


def main(scratch):
    books = {}
    for l in gzip.open(f'{scratch}/books.jsonl.gz', 'rt'):
        b = json.loads(l)
        books[b['id']] = b
        if b['_id'] != b['id']:
            books.setdefault(b['_id'], b)
    rows = {}

    def put(r):
        k = (r['book_id'], r['source'])
        old = rows.get(k)
        if not old or (RANK[r['confidence']], r['verified'] is not None) > (RANK[old['confidence']], old['verified'] is not None):
            rows[k] = r

    # (b1) #6012: kept pairs, decided by reading both texts (k-gram offset voting), kind from page breaks
    for src in ('dta', 'camena', 'eebo-tcp'):
        for l in gzip.open(f'{OUT_DIR}/typed-refs-6012-2026-10-06.{src}.pairs.jsonl.gz', 'rt'):
            p = json.loads(l)
            if p.get('verdict') != 'text-found' or p['book_id'] not in books:
                continue
            conf = 'same-edition' if p['kind'] == 'same-edition' else 'same-work'
            url = {'dta': f"https://www.deutschestextarchiv.de/{p['source_id']}", 'camena': f"https://github.com/nevenjovanovic/camena-neolatinlit/search?q={p['source_id']}",
                   'eebo-tcp': f"https://github.com/textcreationpartnership/{p['source_id']}"}[src]
            put(compact(books[p['book_id']], src, p['source_id'], url, conf, 'page breaks (#6012)' if conf == 'same-edition' else 'text found, page breaks elsewhere (#6012)',
                        'prior:#6012', True, 'aligned', {'aligned_pages': p.get('aligned_pages')}))
    # (b2) #5935: scored books (aligned page by page)
    seen5935 = set()
    for l in gzip.open(f'{OUT_DIR}/ground-truth-5935-2026-10-06.jsonl.gz', 'rt'):
        r = json.loads(l)
        if r.get('status') != 'scored' or (r['book_id'], r['ref']) in seen5935 or r['book_id'] not in books:
            continue
        seen5935.add((r['book_id'], r['ref']))
        src = {'kanripo-wyg': 'kanripo', 'cbeta': 'cbeta', 'vri-cscd': 'vri'}[r['ref']]
        url = f"https://github.com/{r['ref_repo']}" if r.get('ref_repo') and '/' in r['ref_repo'] else r.get('ref_url') or ''
        put(compact(books[r['book_id']], src, r.get('ref_repo') or r.get('work_id'), url, 'same-edition' if src == 'kanripo' else 'same-work',
                    'aligned leaf by leaf (#5935)', 'prior:#5935', True, 'aligned'))
    # (b3) #7503 Siku pilot books (whole volumes aligned against Kanripo WYG)
    p7503 = f'{ROOT}/scripts/eval/siku-kanripo-7503/results/books.json'
    if os.path.exists(p7503):
        d = json.load(open(p7503))
        for bid in (d if isinstance(d, list) else d.keys()):
            bid = bid if isinstance(bid, str) else bid.get('book_id')
            if bid in books:
                b = books[bid]
                put(compact(b, 'kanripo', b.get('work_id'), f"https://github.com/kanripo/{(b.get('work_id') or '')[3:]}", 'same-edition', 'whole volume aligned (#7503)', 'prior:#7503', True, 'aligned'))
    # (b4) Kanripo by work id: the work is in Kanripo; the edition is only known where aligned above
    for b in list(books.values()):
        w = b.get('work_id') or ''
        if w.startswith('kr:') and b['id'] == (b.get('id') or b['_id']):
            put(compact(b, 'kanripo', w[3:], f'https://github.com/kanripo/{w[3:]}', 'same-work', 'work_id is a Kanripo id', 'id:work_id', True, None))

    # (a) this survey: catalogue matches + the text check on a sample
    confirm = {}
    for fn in os.listdir(f'{scratch}/confirm'):
        if fn.endswith('.jsonl'):
            for l in open(f'{scratch}/confirm/{fn}'):
                c = json.loads(l)
                confirm[(c['book_id'], c['source'], c['source_id'])] = c['verdict']
    only = [a[7:].split(',') for a in sys.argv if a.startswith('--only=')]
    for fn in sorted(os.listdir(f'{scratch}/matches')):
        if only and fn[:-6] not in only[0]:
            continue
        for l in open(f'{scratch}/matches/{fn}'):
            m = json.loads(l)
            b = books.get(m['book_id'])
            if not b:
                continue
            v = confirm.get((m['book_id'], m['source'], m['source_id']))
            verified = {'confirmed': 'text-confirmed', 'not-found': 'text-not-found'}.get(v)
            extra = {'source_title': m['source_title'][:120], 'source_year': m.get('source_year'), 'title_score': m['title_score']}
            if m.get('catalogue_numbers'):
                extra['catalogue_numbers'] = m['catalogue_numbers'][:80]
            r = compact(b, m['source'], m['source_id'], m['url'], m['confidence'], m['basis'], f"catalogue:{m['match_method']}", m['page_markers'], verified, extra)
            k = (r['book_id'], r['source'])
            if k in rows and rows[k]['method'].startswith('prior:'):
                rows[k]['also_catalogue'] = m['source_id']  # the survey re-found an aligned pair
                continue
            put(r)

    out = sorted(rows.values(), key=lambda r: (r['source'], r['language'] or '', r['book_id']))
    # Kanripo rows known only by work id (29K) go to their own gzipped file; matches.jsonl keeps the rest.
    def dump(r):
        return json.dumps({k: v for k, v in r.items() if v is not None}, ensure_ascii=False, separators=(',', ':')) + '\n'
    with open(f'{HERE}/matches.jsonl', 'w') as f, gzip.open(f'{HERE}/matches-kanripo-workid.jsonl.gz', 'wt') as g:
        for r in out:
            (g if r['method'] == 'id:work_id' else f).write(dump(r))
    st = defaultdict(Counter)
    for r in out:
        s = st[r['source']]
        s['books'] += 1
        s[f"conf:{r['confidence']}"] += 1
        s[f"status:{r['status']}"] += 1
        s['pages'] += r['pages'] or 0
        if r['page_alignment_feasible']:
            s['page_alignable_books'] += 1
        s[f"verified:{r['verified']}"] += 1
    json.dump({k: dict(v) for k, v in st.items()}, open(f'{scratch}/stats.json', 'w'), indent=1)
    for k, v in sorted(st.items()):
        print(k, dict(v))


if __name__ == '__main__':
    main(sys.argv[1])
