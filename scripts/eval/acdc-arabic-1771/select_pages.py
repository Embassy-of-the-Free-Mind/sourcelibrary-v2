# PRIOR ART: none — reads census.py's own output; scripts/eval/lib/sampling.mjs draws seeded pages from Mongo, not from
# a census file (#1771).
"""Census summary and the page draw for alignment (#1771, prereg 2026-12-03-acdc-arabic-labels-prereg-1771.md).

  python3 select_pages.py --hits hits.jsonl.gz --reads reads.jsonl.gz --books books.json --meta meta.tsv \
      --bar 0.10 --cap 30 --seed acdc-1771 --pages-out pages.jsonl --summary-out census-summary.json
"""
import argparse, csv, gzip, hashlib, json, re
from collections import Counter, defaultdict

ap = argparse.ArgumentParser()
for k in ("hits", "reads", "books", "meta", "pages-out", "summary-out"):
    ap.add_argument("--" + k, required=True)
ap.add_argument("--bar", type=float, default=0.10)
ap.add_argument("--cap", type=int, default=30)
ap.add_argument("--seed", default="acdc-1771")
a = ap.parse_args()

rows = [json.loads(l) for l in gzip.open(a.hits, "rt")]
decoy_max = max((r["best"][0]["cov"] if r["best"] else 0.0) for r in rows if r["decoy"])
bar = a.bar if decoy_max <= 0.05 else 2 * decoy_max
reads = {}
for l in gzip.open(a.reads, "rt"):
    r = json.loads(l)
    reads[r["id"]] = {k: r.get(k) for k in ("img", "w", "h", "model", "pt", "st")}
books = {b["id"]: b for b in json.load(open(a.books))}
csv.field_size_limit(10**9)
meta = {r["local_path"].split("/")[-1]: r for r in csv.DictReader(open(a.meta), delimiter="\t")}


def century(y):
    if y is None:
        return "not recorded"
    try:
        y = int(y)
    except (TypeError, ValueError):
        return "not recorded"
    return f"{(y // 100) * 100}s" if 500 <= y < 2000 else ("before 500" if y < 500 else "not recorded")


real = [r for r in rows if not r["decoy"]]
matched = [r for r in real if r["best"] and r["best"][0]["cov"] >= bar]
by_book = defaultdict(list)
for r in matched:
    by_book[r["book_id"]].append(r)
work_of_book = {}
for b, ps in by_book.items():
    work_of_book[b] = Counter(re.sub(r"\.[^.]+$", "", p["best"][0]["uri"].replace(".completed", "")) for p in ps).most_common(3)

summ = {
    "bar": bar, "decoy_max": decoy_max, "decoys": sum(r["decoy"] for r in rows),
    "pages_searched": len(real), "books_searched": len({r["book_id"] for r in real}),
    "pages_matched": len(matched), "books_matched": len(by_book),
    "by_library": Counter(), "by_century": Counter(), "books": [],
}
for b, ps in sorted(by_book.items(), key=lambda kv: -len(kv[1])):
    bk = books.get(b, {})
    lib, c = bk.get("lib") or "unknown", century(bk.get("year"))
    summ["by_library"][lib] += len(ps)
    summ["by_century"][c] += len(ps)
    summ["books"].append({"book_id": b, "title": bk.get("title"), "library": lib, "year": bk.get("year"), "century": c,
                          "pages_read": bk.get("ocr"), "pages_matched": len(ps),
                          "texts": [{"work": w, "pages": n} for w, n in work_of_book[b]]})
summ["by_library_books"] = Counter(x["library"] for x in summ["books"])
summ["by_century_books"] = Counter(x["century"] for x in summ["books"])

out = []
for b, ps in by_book.items():
    ps.sort(key=lambda p: hashlib.sha256(f"{a.seed}:{p['id']}".encode()).hexdigest())
    for p in sorted(ps[: a.cap], key=lambda p: p["pn"]):
        bst = p["best"][0]
        out.append({"id": p["id"], "book_id": b, "pn": p["pn"], "uri": bst["uri"], "ws": bst["ws"], "we": bst["we"],
                    "n": p["n"], "cov": bst["cov"], **reads[p["id"]]})
summ["pages_drawn"] = len(out)
with open(a.pages_out, "w") as f:
    for p in out:
        f.write(json.dumps(p, ensure_ascii=False) + "\n")
json.dump(summ, open(a.summary_out, "w"), ensure_ascii=False, indent=1)
print(json.dumps({k: summ[k] for k in ("bar", "decoy_max", "pages_searched", "books_searched", "pages_matched", "books_matched", "pages_drawn")}))
for x in summ["books"]:
    print(f"{x['pages_matched']:5d} {x['library'][:28]:28s} {str(x['year']):6s} {str(x['title'])[:50]:50s} {x['texts'][0]['work'][:45]}")
