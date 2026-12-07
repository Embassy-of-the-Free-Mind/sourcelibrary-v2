# PRIOR ART: scripts/eval/experiments/2026-11-25-typed-gt-845.md (page-level CER of stored reads against a typed
# edition, page mapping known in advance) and scripts/eval/kraken-ft-5730/align_lines.py (line labels, global edlib);
# neither takes ACDC line labels as the key. This scores the stored read of a page against its own labels (#1771).
"""Step 5 (#1771; prereg 2026-12-03-acdc-arabic-labels-prereg-1771.md): the labels used once as a key.

  venv/bin/python cer_reads.py --lines lines.jsonl.gz --texts line-texts.jsonl.gz --reads reads.jsonl.gz \
      --books books.json --out cer.json

For each page with at least MIN_LABELS labels (primary rule plus in_order), each label is folded and aligned infix
(edlib HW) into the page's folded stored read. Per line: ed / label letters. Pooled per page (sum ed / sum letters),
then summarised per book and per model (median of pages, and pooled). The edition floor (a label is the edition's
wording) is stated by the caller beside every figure.
"""
import argparse, gzip, json, os, statistics, sys
from collections import defaultdict

import edlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from arfold import fold  # noqa: E402

MIN_LABELS = 3

ap = argparse.ArgumentParser()
ap.add_argument("--lines", required=True)
ap.add_argument("--texts", required=True)
ap.add_argument("--reads", required=True)
ap.add_argument("--books", required=True)
ap.add_argument("--rule", default="in_order", choices=["in_order", "secondary"])
ap.add_argument("--out", required=True)
a = ap.parse_args()

labs = defaultdict(list)
keys = set()
for l in gzip.open(a.lines, "rt"):
    r = json.loads(l)
    if r.get("keep") and r.get(a.rule):
        keys.add((r["page_id"], r["line_id"]))
for l in gzip.open(a.texts, "rt"):
    r = json.loads(l)
    if (r["page_id"], r["line_id"]) in keys:
        f = fold(r["label"])
        if f:
            labs[r["page_id"]].append(f)
pages = {p: v for p, v in labs.items() if len(v) >= MIN_LABELS}
reads = {}
for l in gzip.open(a.reads, "rt"):
    r = json.loads(l)
    if r["id"] in pages:
        reads[r["id"]] = r
books = json.load(open(a.books))
bmeta = books if isinstance(books, dict) else {b.get("id") or b.get("_id"): b for b in books}

rows = []
for pid, ls in pages.items():
    rd = reads.get(pid)
    if not rd:
        continue
    t = fold(rd.get("ocr") or "")
    ed = sum(edlib.align(x, t, mode="HW")["editDistance"] if t else len(x) for x in ls)
    n = sum(len(x) for x in ls)
    rows.append({"page_id": pid, "book_id": rd["book_id"], "model": rd.get("model") or "unknown",
                 "labels": len(ls), "letters": n, "ed": ed, "cer": ed / n})


def summ(group):
    out = {}
    for k, v in sorted(group.items(), key=lambda kv: -len(kv[1])):
        out[k] = {"pages": len(v), "letters": sum(r["letters"] for r in v),
                  "cer_pooled": round(sum(r["ed"] for r in v) / sum(r["letters"] for r in v), 4),
                  "cer_median_page": round(statistics.median(r["cer"] for r in v), 4)}
    return out


by_book, by_model = defaultdict(list), defaultdict(list)
for r in rows:
    by_book[r["book_id"]].append(r); by_model[r["model"]].append(r)
res = {"rule": a.rule, "min_labels": MIN_LABELS, "pages": len(rows), "books": len(by_book),
       "all": summ({"all": rows})["all"] if rows else None,
       "by_model": summ(by_model), "by_book": summ(by_book),
       "book_meta": {b: {k: bmeta.get(b, {}).get(k) for k in ("title", "lib", "year")} for b in by_book}}
json.dump(res, open(a.out, "w"), ensure_ascii=False, indent=1)
print(json.dumps({k: res[k] for k in ("pages", "books", "all", "by_model")}, ensure_ascii=False, indent=1))
