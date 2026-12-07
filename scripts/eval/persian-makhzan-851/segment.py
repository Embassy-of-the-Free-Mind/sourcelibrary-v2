#!/usr/bin/env python3
"""
PRIOR ART: the whish147-kraken task (gpu-queue 071-whish147-kraken-v2, #7119) trains kraken recognisers on lines it
was given and segments nothing; scripts/eval/mongol-synth-5664/segment.py cuts Mongolian columns by projection
profile (vertical script, no baselines). Nothing in the repo runs kraken's baseline segmenter on page images.

Line segmentation for the #851 MAKHZAN reader: kraken 7.1.1 `blla.segment` with its default model (blla.mlmodel,
the segmenter eScriptorium ships, which produced MAKHZAN's line polygons before they were corrected by hand),
text_direction horizontal-rl, polygonal reading order, CPU. Then crops each line the way extract_lines.py crops a
MAKHZAN line (polygon bounding box + 4 px, outside the polygon white), so train and test crops are made alike.

  /root/bench/kraken/bin/python -I segment.py --images <img dir or list file> --out <dir> [--workers 4]

Writes OUT/<page_id>.json {page_id, width, height, segmenter, lines:[{n, boundary, baseline, crop}]} in kraken's
reading order, and OUT/crops/<page_id>_<n>.png.
"""
import argparse, glob, json, os, statistics
from multiprocessing import Pool
from PIL import Image, ImageDraw
Image.MAX_IMAGE_PIXELS = None
OUT = None


def crop_line(im, poly):
    W, H = im.size
    xs = [p[0] for p in poly]; ys = [p[1] for p in poly]
    x0, y0, x1, y1 = max(0, min(xs) - 4), max(0, min(ys) - 4), min(W, max(xs) + 4), min(H, max(ys) + 4)
    if x1 - x0 < 8 or y1 - y0 < 8:
        return None
    c = im.crop((x0, y0, x1, y1))
    m = Image.new('L', c.size, 0)
    ImageDraw.Draw(m).polygon([(x - x0, y - y0) for x, y in poly], fill=255)
    return Image.composite(c, Image.new('RGB', c.size, (255, 255, 255)), m)


def one(path):
    from kraken import blla
    pid = os.path.splitext(os.path.basename(path))[0]
    dst = os.path.join(OUT, pid + '.json')
    if os.path.exists(dst):
        return pid, 'cached'
    im = Image.open(path).convert('RGB')
    seg = blla.segment(im, text_direction='horizontal-rl')
    rows = []
    hs = [max(p[1] for p in l.boundary) - min(p[1] for p in l.boundary) for l in seg.lines if l.boundary]
    med = statistics.median(hs) if hs else 0
    for n, l in enumerate(seg.lines):
        if not l.boundary:
            continue
        poly = [(int(x), int(y)) for x, y in l.boundary]
        c = crop_line(im, poly)
        if c is None:
            continue
        rel = os.path.join('crops', f'{pid}_{n:03d}.png')
        c.save(os.path.join(OUT, rel), compress_level=1)
        rows.append({'n': n, 'boundary': poly, 'baseline': [(int(x), int(y)) for x, y in l.baseline], 'crop': rel,
                     'tall': bool(med and c.size[1] > 3 * med)})
    json.dump({'page_id': pid, 'width': im.size[0], 'height': im.size[1],
               'segmenter': 'kraken 7.1.1 blla default model, horizontal-rl, polygonal_reading_order, cpu', 'lines': rows},
              open(dst, 'w'))
    return pid, len(rows)


def main():
    global OUT
    ap = argparse.ArgumentParser()
    ap.add_argument('--images', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--workers', type=int, default=4)
    a = ap.parse_args()
    OUT = a.out
    os.makedirs(os.path.join(OUT, 'crops'), exist_ok=True)
    if os.path.isdir(a.images):
        paths = sorted(glob.glob(os.path.join(a.images, '*')))
    else:
        paths = [l.strip() for l in open(a.images) if l.strip()]
    with Pool(a.workers) as p:
        for pid, n in p.imap_unordered(one, paths):
            print(pid, n, flush=True)


if __name__ == '__main__':
    main()
