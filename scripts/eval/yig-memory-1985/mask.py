#!/usr/bin/env python3
"""Mask one interior text line per page image for the Yigdzin memorisation test (v3 #1985).

PRIOR ART: scripts/gpu/yigdzin-vllm/leafsplit.py (the lane's leaf detector; reused here unchanged for the leaves);
scripts/gpu/yigdzin-vllm/leafsplit.py has no line finder, and yig_vllm.py's bands() cuts a page into N thirds, not
lines. The line finder below is new: horizontal-gradient energy per row inside one leaf (the same signal leafsplit
uses for leaves), Otsu threshold, runs = text lines.

Rule (preregistered, PREREG.md): leaves from leafsplit.detect(); among leaves with >= 4 detected lines, all of even height
(0.6-1.6x the leaf's median line), and a count within 1 of the page's lower-median count (a colour chart or ruler band gives an odd count) pick one, then
one line that is not the first or last of that leaf, both by a seeded RNG (seed = sha256("1985:mask:"+id)). The white
box spans the full image width and runs between the two cut rows (profile minima in the inter-line gaps) around the line.
Usage: mask.py <sample.jsonl> <imgdir> <outdir>   -> outdir/masked/<id>.jpg, outdir/masks.jsonl, outdir/sheet*.jpg
"""
import hashlib, json, os, random, sys
import numpy as np
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "gpu", "yigdzin-vllm"))
from leafsplit import detect, otsu, _runs  # noqa: E402

Image.MAX_IMAGE_PIXELS = None


def lines_in(gray, y0, y1):
    """Text lines inside one leaf: the text block is the span of rows above an Otsu cut on gradient energy; the
    line pitch is the autocorrelation peak of the energy profile inside the block; cuts sit at the profile minimum
    near each multiple of the pitch. Returns [(top, bottom)] per line, top/bottom = the cut rows around it."""
    a = np.asarray(gray.crop((0, y0, gray.width, y1)), dtype=np.float32)
    h, w = a.shape
    g = np.abs(np.diff(a[:, int(w * 0.12):int(w * 0.88)], axis=1)).mean(axis=1)
    k = max(3, h // 150); g = np.convolve(g, np.ones(k) / k, mode="same")
    lg = np.log1p(g); on = np.where(lg > otsu(lg))[0]
    if len(on) < 10: return []
    b0, b1 = int(on[0]), int(on[-1]) + 1; bh = b1 - b0
    x = g[b0:b1] - g[b0:b1].mean()
    ac = np.correlate(x, x, mode="full")[len(x) - 1:]
    lo, hi = max(2, bh // 12), max(3, bh // 3)
    if hi <= lo + 1: return []
    p = lo + int(np.argmax(ac[lo:hi]))
    n = int(round(bh / p))
    if n < 2: return []
    p = bh / n
    cuts = [b0]
    for i in range(1, n):
        c = b0 + i * p; wlo, whi = int(c - p / 3), int(c + p / 3)
        cuts.append(wlo + int(np.argmin(g[wlo:whi])))
    cuts.append(b1)
    pad = int(p * 0.15)
    out = [(cuts[i], cuts[i + 1]) for i in range(n)]
    out[0] = (max(0, out[0][0] - pad), out[0][1]); out[-1] = (out[-1][0], min(h, out[-1][1] + pad))
    return [(y0 + t, y0 + b) for t, b in out]


def main():
    sample, imgdir, out = sys.argv[1:4]
    os.makedirs(f"{out}/masked", exist_ok=True)
    rows = [json.loads(l) for l in open(sample)]
    mf = open(f"{out}/masks.jsonl", "w"); thumbs = []
    for r in rows:
        im = Image.open(f"{imgdir}/{r['id']}.jpg").convert("RGB"); gray = im.convert("L")
        info = detect(gray)
        leaves = [(i, b, lines_in(gray, *b)) for i, b in enumerate(info["bands"])]
        def even(ls):  # a wrong pitch shows as one line far shorter or taller than the rest
            hs = sorted(b - a for a, b in ls); m = hs[len(hs) // 2]
            return all(0.6 * m <= h <= 1.6 * m for h in hs)
        cand = [x for x in leaves if len(x[2]) >= 4 and even(x[2])]
        med = sorted(len(x[2]) for x in cand)[(len(cand) - 1) // 2] if cand else 0
        ok = [x for x in cand if abs(len(x[2]) - med) <= 1]  # a colour chart or ruler band gives an odd line count
        rng = random.Random(int(hashlib.sha256(f"1985:mask:{r['id']}".encode()).hexdigest(), 16))
        rec = {"id": r["id"], "stratum": r["stratum"], "leaf_path": info["path"],
               "leaves": [{"band": b, "n_lines": len(ls), "lines": ls} for _, b, ls in leaves]}
        if not ok:
            rec["status"] = "no-leaf-with-4-lines"; mf.write(json.dumps(rec) + "\n"); continue
        li, band, ls = ok[rng.randrange(len(ok))]
        k = rng.randrange(1, len(ls) - 1)  # 0-based, never first or last
        top, bot = ls[k]
        m = im.copy(); ImageDraw.Draw(m).rectangle([0, top, im.width, bot], fill="white")
        m.save(f"{out}/masked/{r['id']}.jpg", quality=95)
        rec.update(status="masked", leaf=li, line=k + 1, n_lines=len(ls), box=[0, top, im.width, bot],
                   line_rows=ls[k], leaf_line_rows=ls)
        mf.write(json.dumps(rec) + "\n")
        t = m.copy(); d = ImageDraw.Draw(t)
        for a, b in ls: d.line([(0, a), (30, a)], fill="red", width=6); d.line([(0, b), (30, b)], fill="blue", width=6)
        t.thumbnail((700, 700)); thumbs.append((r["id"], t))
    per, cols = 6, 2
    for si in range(0, len(thumbs), per):
        ch = thumbs[si:si + per]; th = max(t.height for _, t in ch)
        sheet = Image.new("RGB", (cols * 700, ((len(ch) + 1) // 2) * (th + 20)), "white"); d = ImageDraw.Draw(sheet)
        for i, (iid, t) in enumerate(ch):
            x, y = (i % cols) * 700, (i // cols) * (th + 20); sheet.paste(t, (x, y + 20)); d.text((x + 4, y + 4), iid, fill="black")
        sheet.save(f"{out}/sheet{si // per}.jpg", quality=80)


if __name__ == "__main__":
    main()
