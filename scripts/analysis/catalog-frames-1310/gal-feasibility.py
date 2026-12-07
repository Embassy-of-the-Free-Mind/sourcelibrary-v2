#!/usr/bin/env python3
"""Parse-feasibility read of Brockelmann's GAL (1898-1902) from the Internet Archive OCR (#1310).

PRIOR ART: scripts/analysis/sanskrit-census-1304/cc-entries.py — the line-geometry parser for
Aufrecht, whose OCR lost the Devanagari headwords; GAL is romanised, so a text regex is tried
here instead and checked against the page images (read by eye, recorded in the experiment note).

Item: archive.org geschichtederar01brocgoog ("1898-1902", both volumes in one scan, NOT_IN_COPYRIGHT).
Draws 10 leaves (seed 1310) from the leaves with a printed page number, writes each leaf's OCR and
the regex counts, and downloads the leaf image for the eye check.

An entry is a numbered author paragraph ("12. Name b. Name ..."). A death date is
"starb ... [J.] NNN/NNNN" (AH/CE) or "gest. NNN/NNNN".

  python3 -I gal-feasibility.py RAW_DIR
"""
import gzip, json, random, re, sys, time, urllib.request

UA = "SourceLibrary-catalog-frames/1.0 (+https://sourcelibrary.org; research census of catalogues)"
ID = "geschichtederar01brocgoog"
ENTRY = re.compile(r'(?m)^\s*(\d{1,3})\.\s+[A-ZÄÖÜ\'‘’`ʿ][^\n]{3,}')
DEATH = re.compile(r'(?:starb|gest\.|f)\s[^\n]{0,60}?(\d{2,4})\s*/\s*(\d{3,4})')
AHCE = re.compile(r'\b(\d{2,4})\s*/\s*(\d{3,4})\b')


def main(raw):
    text = gzip.open(f'{raw}/{ID}_hocr_searchtext.txt.gz', 'rt', encoding='utf-8', errors='replace').read()
    idx = json.load(gzip.open(f'{raw}/{ID}_hocr_pageindex.json.gz'))
    pn = json.load(open(f'{raw}/{ID}_page_numbers.json'))['pages']
    numbered = [p['leafNum'] for p in pn if p.get('pageNumber')]
    random.seed(1310)
    draw = sorted(random.sample(numbered, 10))
    out = []
    for leaf in draw:
        s, e = idx[leaf][0], idx[leaf][1]
        t = text[s:e]
        entries = ENTRY.findall(t)
        deaths = DEATH.findall(t)
        pairs = AHCE.findall(t)
        plausible = [p for p in pairs if 1 <= int(p[0]) <= 1320 and abs(int(p[0]) * 0.97 + 622 - int(p[1])) < 8]
        rec = {'leaf': leaf, 'page': next(p['pageNumber'] for p in pn if p['leafNum'] == leaf),
               'chars': len(t), 'entries_regex': len(entries), 'death_regex': len(deaths),
               'ah_ce_pairs': len(pairs), 'ah_ce_pairs_consistent': len(plausible)}
        out.append(rec)
        open(f'{raw}/leaf{leaf:04d}.txt', 'w').write(t)
        img = f'{raw}/leaf{leaf:04d}.jpg'
        url = f'https://archive.org/download/{ID}/page/n{leaf}_w1000.jpg'
        req = urllib.request.Request(url, headers={'User-Agent': UA})
        try:
            open(img, 'wb').write(urllib.request.urlopen(req, timeout=60).read())
        except Exception as ex:
            rec['image_error'] = str(ex)
        print(json.dumps(rec))
        time.sleep(1.5)
    json.dump(out, open(f'{raw}/feasibility.json', 'w'), indent=1)


if __name__ == '__main__':
    main(sys.argv[1])
