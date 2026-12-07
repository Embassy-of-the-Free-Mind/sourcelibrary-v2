#!/usr/bin/env python3
"""
PRIOR ART: scripts/eval/mongol-realgt-5664/crop_cols.py (column crops for the Mongolian reader; one script, no ALTO)
and scripts/eval/mongol-synth-5664/train.py's labels.jsonl format, which this writes. Nothing in the repo reads
OpenITI MAKHZAN or any ALTO line polygons; kraken's own ketos compile does, but writes arrow files for a CTC model,
not image + text rows for a VLM.

OpenITI MAKHZAN (doi 10.5334/johd.465; Zenodo 16410105, version 2026.1.2; CC BY-NC-SA 4.0) -> line crops (#851).

  python3 -I extract_lines.py --data <dir of unzipped Doc*/> --meta <Metadata.tsv> --out <dir>

Writes OUT/lines/<part>_<n>.png (the polygon's bounding box, padded 4 px, pixels outside the polygon set to white,
height capped at 2x the median line height of the page) and OUT/lines.jsonl, one row per transcribed line:
  {id, image, text, lang, doc, part, script, type, title, author, call_no, repository, source, line_no, poly}
Also OUT/pages.jsonl: {part, doc, lang, image, width, height, lines:[{id, text, poly, hpos, vpos}]} in file order.
Crops, texts and pages stay in job scratch on gex45 (licence: internal training only, Derek 2026-11-25).
"""
import argparse, csv, glob, json, os, re, statistics
from multiprocessing import Pool
import xml.etree.ElementTree as ET
from PIL import Image, ImageDraw

NS = '{http://www.loc.gov/standards/alto/ns-v4#}'
LANG = {'fas': 'Persian', 'ara': 'Arabic', 'ota': 'Ottoman Turkish', 'urd': 'Urdu', 'msa': 'Malay', 'mul': 'mixed'}


def line_text(tl):
    out = []
    for el in tl.iter():
        if el.tag == NS + 'String':
            c = (el.get('CONTENT') or '').strip()
            if c:
                out.append(c)
    return ' '.join(out).strip()


META = {}
OUT = None


def do_page(xf):
    """One ALTO page -> (page row or None, line rows). Runs in a worker process."""
    stem = os.path.basename(xf)[:-4]
    m = re.match(r'(\d+)_(\d+)$', stem)
    if not m:
        return None, []
    doc, part = m.groups()
    r = META.get((doc, part)) or {}
    root = ET.parse(xf).getroot()
    page = root.find(f'.//{NS}Page')
    lang = page.get('LANG') if page is not None else None
    fn = root.find(f'.//{NS}fileName')
    img_path = os.path.join(os.path.dirname(xf), fn.text if fn is not None else '')
    if not os.path.exists(img_path):
        cands = [p for p in glob.glob(os.path.join(os.path.dirname(xf), stem + '.*')) if not p.endswith('.xml')]
        if not cands:
            return None, []
        img_path = cands[0]
    lines = []
    for tl in root.iter(NS + 'TextLine'):
        t = line_text(tl)
        poly = tl.find(f'{NS}Shape/{NS}Polygon')
        if not t or poly is None:
            continue
        pts = [int(float(v)) for v in poly.get('POINTS').split()]
        xy = list(zip(pts[0::2], pts[1::2]))
        if len(xy) < 3:
            continue
        lines.append({'text': t, 'poly': xy, 'hpos': int(float(tl.get('HPOS', 0))), 'vpos': int(float(tl.get('VPOS', 0))),
                      'h': int(float(tl.get('HEIGHT', 0)))})
    if not lines:
        return None, []
    im = Image.open(img_path)
    im.load()
    im = im.convert('RGB')
    W, H = im.size
    med_h = statistics.median([max(1, l['h']) for l in lines])
    prow = {'part': part, 'doc': doc, 'lang': lang, 'image': os.path.abspath(img_path), 'width': W, 'height': H, 'lines': []}
    rows = []
    for i, l in enumerate(lines):
        xs = [p[0] for p in l['poly']]; ys = [p[1] for p in l['poly']]
        x0, y0, x1, y1 = max(0, min(xs) - 4), max(0, min(ys) - 4), min(W, max(xs) + 4), min(H, max(ys) + 4)
        if x1 - x0 < 8 or y1 - y0 < 8:
            continue
        if y1 - y0 > 3 * med_h:   # a polygon that swallowed several lines: not a line
            continue
        crop = im.crop((x0, y0, x1, y1))
        mask = Image.new('L', crop.size, 0)
        ImageDraw.Draw(mask).polygon([(x - x0, y - y0) for x, y in l['poly']], fill=255)
        crop = Image.composite(crop, Image.new('RGB', crop.size, (255, 255, 255)), mask)
        lid = f'{part}_{i:03d}'
        rel = os.path.join('lines', lid + '.png')
        crop.save(os.path.join(OUT, rel), compress_level=1)
        g = lambda k: (r.get(k) or '').strip()
        rows.append({'id': lid, 'image': rel, 'text': l['text'], 'lang': lang, 'doc': doc, 'part': part, 'line_no': i,
                     'script': g('Script'), 'type': g('Type'),
                     'title': ' / '.join(x for x in [g('Title of Volume'), g('Title of Text')] if x),
                     'author': ' / '.join(x for x in [g('Author/Compiler of Volume'), g('Author of Text')] if x),
                     'call_no': g('Call No'), 'repository': g('Repository'), 'source': g('Dataset Source'), 'date': g('Volume Date')})
        prow['lines'].append({'id': lid, 'text': l['text'], 'poly': l['poly'], 'hpos': l['hpos'], 'vpos': l['vpos']})
    return prow, rows


def main():
    global OUT
    ap = argparse.ArgumentParser()
    ap.add_argument('--data', required=True)
    ap.add_argument('--meta', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--workers', type=int, default=12)
    a = ap.parse_args()
    for r in csv.DictReader(open(a.meta, encoding='utf8'), delimiter='\t'):
        META[(r['Doc ID'].strip(), r['Doc Part ID'].strip())] = r
    OUT = a.out
    os.makedirs(os.path.join(a.out, 'lines'), exist_ok=True)
    xfs = sorted(x for x in glob.glob(os.path.join(a.data, 'Doc*', '*.xml')) if not x.endswith('METS.xml'))
    nometa = sum(1 for x in xfs if re.match(r'(\d+)_(\d+)$', os.path.basename(x)[:-4]) and
                 tuple(os.path.basename(x)[:-4].split('_')) not in META)
    fl = open(os.path.join(a.out, 'lines.jsonl'), 'w', encoding='utf8')
    fp = open(os.path.join(a.out, 'pages.jsonl'), 'w', encoding='utf8')
    n_lines = n_pages = 0
    with Pool(a.workers) as pool:
        for prow, rows in pool.imap(do_page, xfs, chunksize=2):
            if prow is None:
                continue
            for row in rows:
                fl.write(json.dumps(row, ensure_ascii=False) + '\n')
            fp.write(json.dumps(prow, ensure_ascii=False) + '\n')
            n_pages += 1; n_lines += len(rows)
    fl.close(); fp.close()
    print(json.dumps({'pages': n_pages, 'lines': n_lines, 'pages_without_metadata_row': nometa}))


if __name__ == '__main__':
    main()
