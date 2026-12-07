#!/usr/bin/env python3
"""
PRIOR ART: none — the inverse of make_rows.py: line reads back to one page text in kraken order (prereg arm (a));
the #921 arms' <page_id>.txt + .meta.json layout is what packet.mjs reads (persian-cell2-851/two-read.mjs write()).

  python3 -I assemble_pages.py --seg <segment.py test out> --reads <reads-ft-test.jsonl> --cell <dir with selection.json
      and img/> --out <arm dir> [--adapter <path>]
Writes OUT/<page_id>.txt (one read per kraken line, kraken order, no tags; empty reads dropped) and .meta.json.
"""
import argparse, glob, hashlib, json, os

ap = argparse.ArgumentParser()
ap.add_argument('--seg', required=True)
ap.add_argument('--reads', required=True)
ap.add_argument('--cell', required=True)
ap.add_argument('--out', required=True)
ap.add_argument('--adapter', default='')
a = ap.parse_args()
os.makedirs(a.out, exist_ok=True)
R = {r['id']: r for r in map(json.loads, open(a.reads, encoding='utf8'))}
sel = json.load(open(os.path.join(a.cell, 'selection.json')))
cell_of = {p['page_id']: c for c in ('print', 'manuscript') for p in sel[c]}
n = 0
for f in sorted(glob.glob(os.path.join(a.seg, '*.json'))):
    s = json.load(open(f))
    pid = s['page_id']
    ids = [f"{pid}_{int(l['n']):03d}" for l in s['lines']]
    missing = [i for i in ids if i not in R]
    lines = [R[i]['text'].strip() for i in ids if i in R and R[i]['text'].strip()]
    text = '\n'.join(lines)
    img = open(os.path.join(a.cell, 'img', f'{pid}.jpg'), 'rb').read()
    meta = {'page_id': pid, 'cell': cell_of.get(pid), 'exit': 0 if text and not missing else 1,
            'error_class': None if text and not missing else ('lines not read' if missing else 'empty'),
            'model': 'qwen2.5-vl-7b+lora:makhzan-851', 'adapter': a.adapter, 'segmenter': s.get('segmenter'),
            'kraken_lines': len(ids), 'lines_written': len(lines), 'missing': len(missing),
            'image_sha256': hashlib.sha256(img).hexdigest(), 'training_data': 'OpenITI MAKHZAN (CC BY-NC-SA 4.0)',
            'chars': len(text)}
    open(os.path.join(a.out, f'{pid}.txt'), 'w', encoding='utf8').write(text)
    json.dump(meta, open(os.path.join(a.out, f'{pid}.meta.json'), 'w'), ensure_ascii=False, indent=1)
    n += 1
print(f'{n} pages -> {a.out}')
