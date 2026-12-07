"""#785: reduce the public HathiTrust full hathifile (stdin, tab-separated, uncompressed) to English bib records.

One row per ht_bib_key (the first item seen), English = the hathifile `lang` column (MARC 008/35-37) == 'eng'.
Writes gzipped jsonl {bib, htid, oclc, title, author, imprint, year} to the path given.

PRIOR ART: scripts/translation-layer/ phase 01 reads Hathi through translation_catalogs (Latin-scope rows only); no
script here filters the full hathifile, and the catalogue/full-text search endpoints return 403 to the job boxes.

Usage: curl -s https://www.hathitrust.org/files/hathifiles/hathi_full_YYYYMMDD.txt.gz | gunzip | python3 -I hathi_filter.py out.jsonl.gz
"""
import sys, gzip, json
out = gzip.open(sys.argv[1], 'wt')
seen = set(); n = k = 0
for line in sys.stdin.buffer:
    n += 1
    f = line.decode('utf-8', 'replace').rstrip('\n').split('\t')
    if len(f) < 26 or f[18] != 'eng': continue
    bib = f[3]
    if bib in seen: continue
    seen.add(bib); k += 1
    out.write(json.dumps({'bib': bib, 'htid': f[0], 'oclc': f[7] or None, 'title': f[11], 'author': f[25], 'imprint': f[12],
                          'year': f[16] or None}, ensure_ascii=False) + '\n')
out.close()
print(f'items {n} english bib records {k}', file=sys.stderr)
