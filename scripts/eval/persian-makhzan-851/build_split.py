#!/usr/bin/env python3
"""
PRIOR ART: scripts/eval/mongol-realpilot-5664/pilot_build.py (#5664: the leakage guard this follows — forbidden
works by id, then word 5-gram and 30-character overlap with the eval text, then a re-scan of the written labels).
That one keys on rKTs ids and Mongolian transliteration; this keys on MAKHZAN titles and Perso-Arabic folding.

Leakage guard + split for the #851 MAKHZAN reader.

  python3 -I build_split.py --lines <extract_lines.py out> --reads <dir with <page_id>.txt> [--reads ...] \
      --out <dir> [--persian-weight 2] [--val-share 0.05] [--seed 851]

1. Work-level drop: every line of a MAKHZAN work whose title matches a FORBIDDEN_WORKS pattern (a work that one of
   the 60 test books is, or comments on). Decided by hand from the metadata (prereg, #851): Gulistan, because the
   test print Khayaban (Arzu's commentary on the Gulistan, 6af72e27…) quotes its lemmata.
2. Text drop: any line (every language) that shares a folded word 5-gram, or a folded 25-letter run, with any
   earlier read of the 60 test pages (#864/#921 strips and two-read outputs: the best text of those pages we hold).
3. Validation: 5 % of the remaining Persian (LANG=fas) lines, by whole page, pages in sha256(seed:part) order.
4. Train mix: every remaining non-validation line (Arabic, Ottoman, Urdu, Malay and mixed pages train the script);
   Persian training lines repeated --persian-weight times.
5. Re-scan the written train labels: no validation page, no forbidden work, no overlap. Exit 1 on any violation.

Writes OUT/train.jsonl, OUT/val.jsonl, OUT/val-pages.jsonl, OUT/leakage.json. Files only.
"""
import argparse, collections, glob, hashlib, json, os, re, sys, unicodedata

FORBIDDEN_WORKS = [r'gul[ie]st[aā]n']

FOLD = str.maketrans({'ي': 'ی', 'ى': 'ی', 'ك': 'ک', 'ە': 'ه', 'ۀ': 'ه', 'ة': 'ه', 'أ': 'ا', 'إ': 'ا', 'آ': 'ا',
                      'ٱ': 'ا', 'ؤ': 'و', 'ئ': 'ی', '‌': ' ', '‍': '', 'ـ': ''})
DIGITS = str.maketrans('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')


def fold(s):
    s = unicodedata.normalize('NFC', s).translate(FOLD).translate(DIGITS)
    s = ''.join(c for c in s if unicodedata.category(c) not in ('Mn', 'Cf'))
    s = re.sub(r'<[^>]+>', ' ', s)            # tags in the reads
    s = re.sub(r'[^\w\s]', ' ', s)
    return re.sub(r'\s+', ' ', s).strip()


def grams(t, n=5):
    w = t.split()
    return {' '.join(w[i:i + n]) for i in range(len(w) - n + 1)}


def runs(t, n=25):
    s = t.replace(' ', '')
    return {s[i:i + n] for i in range(len(s) - n + 1)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--lines', required=True)
    ap.add_argument('--reads', action='append', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--persian-weight', type=int, default=2)
    ap.add_argument('--val-share', type=float, default=0.05)
    ap.add_argument('--seed', default='851')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    rows = [json.loads(l) for l in open(os.path.join(a.lines, 'lines.jsonl'), encoding='utf8')]
    for r in rows:
        r['image'] = os.path.abspath(os.path.join(a.lines, r['image']))

    test_g, test_r, n_reads = set(), set(), 0
    for d in a.reads:
        for f in glob.glob(os.path.join(d, '*.txt')):
            t = fold(open(f, encoding='utf8').read()); n_reads += 1
            test_g |= grams(t); test_r |= runs(t)

    leak = {'reads_files': n_reads, 'test_5grams': len(test_g), 'forbidden_work_patterns': FORBIDDEN_WORKS,
            'dropped_work': collections.Counter(), 'dropped_text': collections.Counter(), 'dropped_text_examples': []}
    keep = []
    for r in rows:
        if any(re.search(p, r['title'], re.I) for p in FORBIDDEN_WORKS):
            leak['dropped_work'][r['lang']] += 1; continue
        f = fold(r['text'])
        if grams(f) & test_g or runs(f) & test_r:
            leak['dropped_text'][r['lang']] += 1
            if len(leak['dropped_text_examples']) < 40:
                leak['dropped_text_examples'].append({'id': r['id'], 'title': r['title'], 'text': r['text']})
            continue
        keep.append(r)

    fa = [r for r in keep if r['lang'] == 'fas']
    by_part = collections.defaultdict(list)
    for r in fa:
        by_part[r['part']].append(r)
    order = sorted(by_part, key=lambda p: hashlib.sha256(f'{a.seed}:{p}'.encode()).hexdigest())
    want = a.val_share * len(fa)
    val_parts, n = set(), 0
    for p in order:
        if n >= want:
            break
        val_parts.add(p); n += len(by_part[p])
    val = [r for r in fa if r['part'] in val_parts]
    train = []
    for r in keep:
        if r['part'] in val_parts:
            continue
        train.extend([r] * (a.persian_weight if r['lang'] == 'fas' else 1))

    # 5. re-scan what is written
    bad = [r['id'] for r in train if r['part'] in val_parts or any(re.search(p, r['title'], re.I) for p in FORBIDDEN_WORKS)
           or grams(fold(r['text'])) & test_g or runs(fold(r['text'])) & test_r]
    with open(os.path.join(a.out, 'train.jsonl'), 'w', encoding='utf8') as fo:
        for r in train:
            fo.write(json.dumps({'id': r['id'], 'image': r['image'], 'text': r['text'], 'lang': r['lang']}, ensure_ascii=False) + '\n')
    with open(os.path.join(a.out, 'val.jsonl'), 'w', encoding='utf8') as fo:
        for r in val:
            fo.write(json.dumps({'id': r['id'], 'image': r['image'], 'text': r['text'], 'lang': r['lang'], 'part': r['part'],
                                 'script': r['script']}, ensure_ascii=False) + '\n')
    pages = [json.loads(l) for l in open(os.path.join(a.lines, 'pages.jsonl'), encoding='utf8')]
    with open(os.path.join(a.out, 'val-pages.jsonl'), 'w', encoding='utf8') as fo:
        for p in pages:
            if p['part'] in val_parts:
                fo.write(json.dumps(p, ensure_ascii=False) + '\n')
    cnt = lambda rs, k: dict(collections.Counter(r[k] for r in rs))
    leak.update({'dropped_work': dict(leak['dropped_work']), 'dropped_text': dict(leak['dropped_text']),
                 'lines_total': len(rows), 'lines_kept': len(keep), 'persian_kept': len(fa),
                 'val_pages': len(val_parts), 'val_lines': len(val), 'val_by_script': cnt(val, 'script'),
                 'train_rows': len(train), 'train_distinct_lines': len({r['id'] for r in train}),
                 'train_rows_by_lang': cnt(train, 'lang'), 'rescan_violations': len(bad)})
    json.dump(leak, open(os.path.join(a.out, 'leakage.json'), 'w'), ensure_ascii=False, indent=1)
    print(json.dumps({k: v for k, v in leak.items() if k != 'dropped_text_examples'}, ensure_ascii=False))
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
