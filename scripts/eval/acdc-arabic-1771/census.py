# PRIOR ART: scripts/eval/nalanda-readiness/indic_align.py `retrieve` (and persian_align, which imports it) retrieves
# within one small reference (Ganjoor, one poet) by word anchors; ACDC (OpenITI/acdc_train, passim seriatim) retrieves
# over a whole corpus by character 7-grams (n=7, m=5) but needs Spark/Scala, which this box does not run. This is that
# retrieval in numpy, blind over all of OpenITI, with reversed-page decoys for the chance floor (#1771).
"""Step 2 census (#1771): which stored reads of our Arabic manuscript pages contain a passage of an OpenITI text?

  venv/bin/python census.py --reads $JOB_SCRATCH/census/reads.jsonl.gz --zip $JOB_SCRATCH/openiti/pri.zip \
      --meta $JOB_SCRATCH/openiti/meta.tsv --out $JOB_SCRATCH/census/hits.jsonl.gz

Per page: the stored read (pages.ocr.data, metadata blocks removed, margins kept) is folded (arfold.fold) and cut into
exact character 7-grams. Grams found on more than DF_MAX of our pages are dropped (formulae). Every OpenITI text is
streamed once; a (text, page) pair is a candidate when at least M_MIN of the page's distinct grams occur in the text.
For candidates, the densest window of the text of length WIN_X x the page's letter count is found, and `cov` = the
share of the page's distinct grams that fall in it. Each page keeps its best three texts by cov. A pair is windowed
only if its upper bound (hits in the whole text / page grams) is at least UB_MIN and could enter the page's top three.

Decoys: every 10th page is also queried REVERSED (same letters, same lengths, no real text). Their best cov is the
chance floor printed beside the result; the match bar is set from it before the alignment step (prereg).
"""
import argparse, csv, gzip, json, sys, zipfile, time
from collections import defaultdict

import numpy as np

sys.path.insert(0, __file__.rsplit("/", 1)[0])
from arfold import fold, codes, grams7, page_body, openiti_body  # noqa: E402

DF_MAX, M_MIN, UB_MIN, WIN_X, MIN_LETTERS = 40, 12, 0.05, 2.0, 120

ap = argparse.ArgumentParser()
ap.add_argument("--reads", required=True)
ap.add_argument("--zip", required=True)
ap.add_argument("--meta", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--limit-texts", type=int, default=0)
ap.add_argument("--shard", default="0/1", help="i/n: this process takes every n-th text from i (merge with merge_census.py)")
a = ap.parse_args()

# ---- query side
pages, qcodes, qpage = [], [], []
skipped = 0
with gzip.open(a.reads, "rt") as f:
    for ln in f:
        r = json.loads(ln)
        fo = fold(page_body(r["ocr"]))
        if len(fo) < MIN_LETTERS:
            skipped += 1
            continue
        for decoy in ((False, True) if len(pages) % 10 == 0 else (False,)):
            s = fo[::-1] if decoy else fo
            g = np.unique(grams7(codes(s)))
            idx = len(pages)
            pages.append({"id": r["id"], "book_id": r["book_id"], "pn": r["pn"], "decoy": decoy, "n": len(s), "ng": int(len(g))})
            qcodes.append(g)
            qpage.append(np.full(len(g), idx, dtype=np.int32))
qcodes = np.concatenate(qcodes); qpage = np.concatenate(qpage)
o = np.argsort(qcodes, kind="stable"); qcodes = qcodes[o]; qpage = qpage[o]
uniq, start, cnt = np.unique(qcodes, return_index=True, return_counts=True)
keep = cnt <= DF_MAX
print(f"pages {sum(not p['decoy'] for p in pages)} (+{sum(p['decoy'] for p in pages)} decoys), skipped short {skipped}; "
      f"grams {len(uniq)}, dropped as formulae (df>{DF_MAX}) {int((~keep).sum())}", flush=True)
mask = np.repeat(keep, cnt)
qcodes, qpage = qcodes[mask], qpage[mask]
uniq, start, cnt = np.unique(qcodes, return_index=True, return_counts=True)
ng = np.array([p["ng"] for p in pages], dtype=np.float64)
plen = np.array([p["n"] for p in pages], dtype=np.int64)

# ---- corpus side
meta = {}
csv.field_size_limit(10**9)
with open(a.meta) as f:
    for r in csv.DictReader(f, delimiter="\t"):
        meta[r["local_path"].split("/")[-1]] = r
floor3 = np.zeros(0)
best = defaultdict(list)  # page idx -> [(cov, hits, uri, wstart, wend)]
t0 = time.time()
z = zipfile.ZipFile(a.zip)
names = [n for n in z.namelist() if not n.endswith("/") and n.split("/")[-1] in meta]
if a.limit_texts:
    names = names[: a.limit_texts]
si, sn = (int(x) for x in a.shard.split("/"))
names = names[si::sn]
print(f"texts in zip with metadata: {len(names)}", flush=True)
for ti, name in enumerate(names):
    uri = name.split("/")[-1]
    raw = z.read(name).decode("utf-8", "replace")
    tc = codes(fold(openiti_body(raw)))
    g = grams7(tc)
    if len(g) == 0:
        continue
    pos_in_u = np.searchsorted(uniq, g)
    pos_in_u[pos_in_u >= len(uniq)] = 0
    hit = uniq[pos_in_u] == g
    if not hit.any():
        continue
    hpos = np.nonzero(hit)[0]               # text positions with a query gram
    # one position per distinct gram (its first occurrence in the text): counts become exact distinct-gram counts
    hu, fi = np.unique(pos_in_u[hit], return_index=True)
    hpos = hpos[fi]
    reps = cnt[hu]
    offs = np.repeat(start[hu] - np.cumsum(np.concatenate([[0], reps[:-1]])), reps) + np.arange(reps.sum())
    pg = qpage[offs]
    pc = np.bincount(pg, minlength=len(pages))
    # cov <= pc/ng, so a page whose upper bound cannot enter its top three (or is under UB_MIN) is not windowed
    ub = pc / ng
    if ti % 50 == 0 or len(floor3) == 0:
        floor3 = np.array([best[q][2][0] if len(best.get(q, ())) >= 3 else 0.0 for q in range(len(pages))])
    cand = np.nonzero((pc >= M_MIN) & (ub >= UB_MIN) & (ub > floor3))[0]
    if len(cand) == 0:
        continue
    tpos = np.repeat(hpos, reps)
    gid = np.repeat(hu, reps)
    sel = np.isin(pg, cand)
    pg, tpos, gid = pg[sel], tpos[sel], gid[sel]
    order = np.lexsort((tpos, pg))
    pg_s, tp_s, gid_s = pg[order], tpos[order], gid[order]
    bounds = np.searchsorted(pg_s, np.stack([cand, cand + 1]))
    for p, lo, hi in zip(cand, bounds[0], bounds[1]):
        tp, gg = tp_s[lo:hi], gid_s[lo:hi]
        W = int(WIN_X * plen[p])
        # densest window of width W (by hit positions; distinct grams are then counted inside it)
        js = np.searchsorted(tp, tp - W, side="left")
        k = int(np.argmax(np.arange(len(tp)) - js))
        bs, be = int(tp[js[k]]), int(tp[k])
        sel = (tp >= bs) & (tp <= be)
        dist = len(np.unique(gg[sel]))
        cov = dist / ng[p]
        lst = best[p]
        lst.append((round(float(cov), 4), int(dist), uri, bs, be + 7))
        lst.sort(reverse=True)
        del lst[3:]
    if ti % 500 == 0:
        print(f"  {ti}/{len(names)} texts, {time.time()-t0:.0f}s, pages with a candidate {len(best)}", flush=True)

with gzip.open(a.out, "wt") as f:
    for i, p in enumerate(pages):
        p = dict(p)
        p["best"] = [{"cov": c, "hits": h, "uri": u, "ws": s, "we": e} for c, h, u, s, e in best.get(i, [])]
        f.write(json.dumps(p, ensure_ascii=False) + "\n")
print("done", time.time() - t0)
