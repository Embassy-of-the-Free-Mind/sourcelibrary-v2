#!/usr/bin/env python3
"""Build the read manifest for the Yigdzin memorisation test (v3 #1985): leaf crops cut exactly as the leaf lane cuts
them (yig_leaf_worker.crops_for, partition mode, on the UNMASKED capture; the masked capture is cut at the same rows),
plus the whole capture (the September page-mode geometry). Every row is a local `path` row, so yig_leaf_worker.py reads
it as one image with the lane's prep (2400 px), prompt, DRY, loop retry and short-read re-decode.

PRIOR ART: scripts/gpu/yigdzin-vllm/yig_leaf_worker.py (crops_for, path rows: reused, not copied);
scripts/gpu/yigdzin-vllm/leafsplit.py (detect).
Usage: crops.py <maskdir> <imgdir> <outdir>  -> outdir/crops/*.jpg, outdir/todo.jsonl, outdir/crops.jsonl
Arms per page: U-leaf<i> (every leaf, unmasked), M-leaf<i> (the masked leaf), U-page, M-page.
"""
import json, os, sys
from PIL import Image
here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(here, "..", "..", "gpu", "yigdzin-vllm"))
from leafsplit import detect  # noqa: E402
Image.MAX_IMAGE_PIXELS = None


def crops_for(info, H):  # yig_leaf_worker.crops_for(info, H, "partition"), copied because importing it pulls in vLLM
    if info["path"] != "detected" or len(info["bands"]) < 2:
        return [(0, H)]
    b = info["bands"]
    cuts = [0] + [int((b[i][1] + b[i + 1][0]) / 2) for i in range(len(b) - 1)] + [H]
    return [(cuts[i], cuts[i + 1]) for i in range(len(b))]


def main():
    md, imgdir, out = sys.argv[1:4]
    os.makedirs(f"{out}/crops", exist_ok=True)
    todo = open(f"{out}/todo.jsonl", "w"); meta = open(f"{out}/crops.jsonl", "w")
    for l in open(f"{md}/masks.jsonl"):
        r = json.loads(l)
        if r["status"] != "masked":
            continue
        U = Image.open(f"{imgdir}/{r['id']}.jpg").convert("RGB"); M = Image.open(f"{md}/masked/{r['id']}.jpg").convert("RGB")
        info = detect(U.convert("L")); spans = crops_for(info, U.height)
        # which partition crop holds the masked line
        mid = (r["box"][1] + r["box"][3]) / 2
        mi = next(i for i, (a, b) in enumerate(spans) if a <= mid < b)
        rows = []
        for i, (a, b) in enumerate(spans):
            rows.append((f"{r['id']}__U-leaf{i}", U.crop((0, a, U.width, b))))
        a, b = spans[mi]
        rows.append((f"{r['id']}__M-leaf{mi}", M.crop((0, a, M.width, b))))
        rows += [(f"{r['id']}__U-page", U), (f"{r['id']}__M-page", M)]
        for stem, im in rows:
            p = f"{out}/crops/{stem}.jpg"; im.save(p, quality=95)
            todo.write(json.dumps({"id": stem, "path": p}) + "\n")
        meta.write(json.dumps({"id": r["id"], "spans": spans, "masked_crop": mi, "leaf_path": info["path"]}) + "\n")


if __name__ == "__main__":
    main()
