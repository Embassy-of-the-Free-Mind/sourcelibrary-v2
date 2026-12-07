# PRIOR ART: scripts/eval/lib/sampling.mjs (seeded page draws, not line crops) and scripts/eval/lib/plant-ocr-errors.mjs
# (plants character errors in page text, not wrong-line labels); the paired-arm-judge skill plants wrong-page controls
# at page level. None crops a line and pairs it with a label (#1771).
"""Precision sample for the ACDC pilot (#1771; prereg 2026-12-03-acdc-arabic-labels-prereg-1771.md).

  python3 judge_sample.py --lines lines.jsonl.gz --texts line-texts.jsonl.gz --img-dir kraken/img --out judge/

Two strata (prereg Amendment 1): N_SEC lines kept by the secondary rule, and N_PRI lines kept by the primary rule but
not the secondary, each at most PER_BOOK a book, spread in proportion to each book's lines in the stratum (seeded
`acdc-1771-judge`). Primary precision is the size-weighted mean of the two strata. N_CTRL planted controls: a kept line's crop shown with the label of another kept line of the
same book, from another page, whose letter count is within ±30%. Items are shuffled and numbered; the key is written
apart (key.json) and is not shown to judges. Crops: the line's box plus 35% of its height above and below, full width
of the box plus 2%, scaled so the crop is at most 1,600 px wide. Also writes eye.json: the 20 sampled real lines the
author opens by eye (seeded `acdc-1771-eye`).
"""
import argparse, gzip, hashlib, json, os, random, sys
from collections import defaultdict

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from arfold import clean_label  # noqa: E402

N_SEC, N_PRI, N_CTRL, PER_BOOK, N_EYE, BATCH = 120, 60, 30, 8, 20, 15

ap = argparse.ArgumentParser()
ap.add_argument("--lines", required=True)
ap.add_argument("--texts", required=True)
ap.add_argument("--img-dir", required=True)
ap.add_argument("--out", required=True)
a = ap.parse_args()
os.makedirs(os.path.join(a.out, "crops"), exist_ok=True)

texts = {}
for l in gzip.open(a.texts, "rt"):
    r = json.loads(l)
    texts[(r["page_id"], r["line_id"])] = clean_label(r["label"])
kept = [r for r in (json.loads(l) for l in gzip.open(a.lines, "rt")) if r.get("keep")]
rng = random.Random("acdc-1771-judge")


def draw(lines, n):
    by_book = defaultdict(list)
    for r in lines:
        by_book[r["book_id"]].append(r)
    for b in by_book:
        by_book[b].sort(key=lambda r: hashlib.sha256(f"acdc-1771-judge:{r['page_id']}:{r['line_id']}".encode()).hexdigest())
    total = len(lines)
    alloc = {b: min(PER_BOOK, int(n * len(v) / total)) for b, v in by_book.items()}
    order = sorted(by_book, key=lambda b: -(n * len(by_book[b]) / total - int(n * len(by_book[b]) / total)))
    room = min(n, sum(min(PER_BOOK, len(v)) for v in by_book.values()))
    while sum(alloc.values()) < room:
        for b in order:
            if sum(alloc.values()) >= room:
                break
            if alloc[b] < min(PER_BOOK, len(by_book[b])):
                alloc[b] += 1
    return [r for b, v in by_book.items() for r in v[: alloc[b]]], by_book


sec, by_book = draw([r for r in kept if r.get("secondary")], N_SEC)
pri, _ = draw([r for r in kept if not r.get("secondary")], N_PRI)
real = sec + pri
ctrl = []
books_cycle = [b for b in by_book if len({r["page_id"] for r in by_book[b]}) >= 2]
i = 0
while len(ctrl) < N_CTRL and books_cycle:
    b = books_cycle[i % len(books_cycle)]; i += 1
    v = by_book[b]
    r = v[rng.randrange(len(v))]
    cands = [x for x in v if x["page_id"] != r["page_id"] and 0.7 <= x["span_letters"] / max(1, r["span_letters"]) <= 1.3]
    if cands:
        d = rng.choice(cands)
        ctrl.append((r, d))
    if i > 50 * N_CTRL:
        break

items = [{"kind": "real", "stratum": "secondary" if r.get("secondary") else "primary-only", "line": r,
          "label": texts[(r["page_id"], r["line_id"])]} for r in real]
items += [{"kind": "control", "line": r, "label": texts[(d["page_id"], d["line_id"])], "label_from": [d["page_id"], d["line_id"]]} for r, d in ctrl]
rng.shuffle(items)
key, public = [], []
for n, it in enumerate(items, 1):
    r = it["line"]
    im = Image.open(os.path.join(a.img_dir, r["page_id"] + ".jpg"))
    x, y, w, h = r["bbox"]
    pad_y, pad_x = int(0.35 * h), int(0.02 * w)
    crop = im.crop((max(0, x - pad_x), max(0, y - pad_y), min(im.width, x + w + pad_x), min(im.height, y + h + pad_y)))
    if crop.width > 1600:
        crop = crop.resize((1600, max(1, int(crop.height * 1600 / crop.width))))
    elif crop.width < 900:
        s = 900 / crop.width
        crop = crop.resize((900, int(crop.height * s)))
    path = os.path.join(a.out, "crops", f"item{n:03d}.png")
    crop.save(path)
    public.append({"item": n, "crop": os.path.abspath(path), "label": it["label"]})
    key.append({"item": n, "kind": it["kind"], "stratum": it.get("stratum"), "page_id": r["page_id"], "line_id": r["line_id"], "book_id": r["book_id"],
                "match": r["match"], "max_gap": r["max_gap"], "in_order": r.get("in_order"), "label_from": it.get("label_from")})
json.dump(key, open(os.path.join(a.out, "key.json"), "w"), indent=1)
for bi in range(0, len(public), BATCH):
    json.dump(public[bi: bi + BATCH], open(os.path.join(a.out, f"batch{bi // BATCH + 1:02d}.json"), "w"), ensure_ascii=False, indent=1)
eye_rng = random.Random("acdc-1771-eye")
reals = [k["item"] for k in key if k["kind"] == "real"]
json.dump(sorted(eye_rng.sample(reals, min(N_EYE, len(reals)))), open(os.path.join(a.out, "eye.json"), "w"))
print(f"items {len(items)}: secondary {len(sec)}, primary-only {len(pri)} from {len({r['book_id'] for r in real})} books, "
      f"controls {len(ctrl)}; batches {((len(public) - 1) // BATCH) + 1}")
