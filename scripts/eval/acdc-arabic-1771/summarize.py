# PRIOR ART: none — looked in scripts/eval/acdc-arabic-1771/ (census summary is per page match, not per line) and
# scripts/eval/lib/ (no line-label yield counter). Counts align.py's output against the prereg's yield, control and
# variety bars (#1771).
"""Yield, wrong-window control and variety for the ACDC pilot (#1771).

  python3 summarize.py --lines lines.jsonl.gz --books books.json --census census-summary.json --out yield.json
"""
import argparse, gzip, json, statistics
from collections import Counter, defaultdict

ap = argparse.ArgumentParser()
ap.add_argument("--lines", required=True)
ap.add_argument("--books", required=True)
ap.add_argument("--census", required=True, help="census-summary.json (matched pages per book)")
ap.add_argument("--out", required=True)
a = ap.parse_args()

books = {b["id"]: b for b in json.load(open(a.books))}
tested = ctrl_tested = 0
n = Counter(); ctrl = Counter()
per_page = defaultdict(Counter); per_book = defaultdict(Counter)
pages_aligned = set(); page_book = {}
for l in gzip.open(a.lines, "rt"):
    r = json.loads(l)
    pages_aligned.add(r["page_id"]); page_book[r["page_id"]] = r["book_id"]
    if r.get("skip"):
        continue
    tested += 1
    if "ctrl_match" in r:
        ctrl_tested += 1
        for k in ("ctrl_keep", "ctrl_in_order", "ctrl_secondary"):
            ctrl[k] += bool(r.get(k))
    for k in ("keep", "in_order", "secondary"):
        if r.get("keep") and (k == "keep" or r.get(k)):
            n[k] += 1; per_page[r["page_id"]][k] += 1; per_book[r["book_id"]][k] += 1


def century(y):
    return None if not isinstance(y, (int, float)) else int(y) // 100 + 1


cen = json.load(open(a.census))
matched = cen.get("matched_pages") or cen.get("pages_matched")
out = {"pages_aligned": len(pages_aligned), "lines_tested": tested, "ctrl_tested": ctrl_tested, "matched_pages": matched}
for rule, ck in (("primary", "keep"), ("in_order", "in_order"), ("secondary", "secondary")):
    vals = [per_page[p][ck] for p in pages_aligned]
    q = statistics.quantiles(vals, n=4) if len(vals) > 1 else [0, 0, 0]
    bk = {b: c[ck] for b, c in per_book.items() if c[ck]}
    big = [b for b, v in bk.items() if v >= 20]
    cent = Counter(century(books.get(b, {}).get("year")) for b in big)
    libs = Counter(books.get(b, {}).get("lib") for b in big)
    ctrl_key = {"keep": "ctrl_keep", "in_order": "ctrl_in_order", "secondary": "ctrl_secondary"}[ck]
    out[rule] = {
        "lines": n[ck], "books": len(bk), "books_ge20": len(big),
        "libraries_ge20": dict(libs.most_common()), "centuries_ge20": {str(k): v for k, v in cent.most_common()},
        "per_page_median": statistics.median(vals), "per_page_iqr": [q[0], q[2]],
        "per_page_mean": round(sum(vals) / len(vals), 2),
        "projected_over_matched": round(sum(vals) / len(vals) * matched) if matched else None,
        "ctrl_rate": round(ctrl[ctrl_key] / ctrl_tested, 4) if ctrl_tested else None,
        "ctrl_n": ctrl[ctrl_key],
        "by_book": dict(sorted(bk.items(), key=lambda kv: -kv[1])),
    }
json.dump(out, open(a.out, "w"), indent=1)
for rule in ("primary", "in_order", "secondary"):
    o = out[rule]
    print(rule, {k: o[k] for k in o if k != "by_book"})
print({k: out[k] for k in ("pages_aligned", "lines_tested", "ctrl_tested", "matched_pages")})
