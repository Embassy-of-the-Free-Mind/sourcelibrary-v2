#!/usr/bin/env python3
"""
Count entries per page in Aufrecht, Catalogus Catalogorum (1891, 1896, 1903), from the Internet Archive
djvu.xml text layer, for the Sanskrit census scoping in #1304 (part 2).

PRIOR ART: scripts/analysis/siku-zongmu-frame.py and scripts/analysis/eval-data/siku-census-784/ — the Siku frame
was parsed from a clean wikitext transcription; Aufrecht has none, and its headwords are printed in Devanagari,
which the IA OCR (English ABBYY) drops or garbles. So this script cannot read titles: it counts entries from
LINE GEOMETRY and recovers the Roman description of each entry (subject tag, author, date, commentary marker).

Layout rules (two columns per page; an entry = one Devanagari headword line):
  - continuation lines of an entry sit at a fixed hanging indent C (the densest start-x cluster in a column);
  - an entry line starts LEFT of C (an em-dash "— by X" entry = same title, another work; or a headword the OCR
    read as Latin garbage) or RIGHT of C (the Roman text after a Devanagari headword the OCR dropped);
  - "0:" / "a 0:" / "C:" is Aufrecht's commentary sign (OCR of a special glyph): the entry is a commentary;
  - a vertical gap > 1.6 line pitches is a line the OCR dropped whole (a headword alone on its line: an author
    heading with an indented list of his works beneath it, or a title wrapped to two lines);
  - a run of >= 2 lines at the same deeper indent under such a gap is an author's work list: 1 author entry,
    not one entry per listed work (each listed work has its own headword entry elsewhere).

Usage:
  python3 -I cc-entries.py <djvu.xml> <out.jsonl> [--pages 10-800]
Writes one JSON line per page: {leaf, entries, dash, sub, commentary, author_lists, inferred_missing, per_col, lines:[...]}.
Measured against a blind Opus count (#1304): +19% on Part I, +42% on Parts II-III. Not fit to build a frame.
"""
import json, re, sys, html
from collections import Counter

SRC, OUT = sys.argv[1], sys.argv[2]
rng = None
if '--pages' in sys.argv:
    a, b = sys.argv[sys.argv.index('--pages') + 1].split('-')
    rng = (int(a), int(b))

WORD = re.compile(r'coords="(\d+),(\d+),(\d+),(\d+)[^"]*"[^>]*>([^<]*)</WORD>')
COMM = re.compile(r'^(a\s+|an\s+)?[0OC]:')

def page_lines(obj):
    out = []
    for l in re.findall(r'<LINE>(.*?)</LINE>', obj, re.S):
        ws = WORD.findall(l)
        if not ws:
            continue
        x0 = int(ws[0][0]); y = int(ws[0][3])
        txt = html.unescape(' '.join(w[4] for w in ws))
        out.append({'x': x0, 'y': y, 'x1': int(ws[-1][2]), 't': txt})
    return out

def classify_column(lines):
    if len(lines) < 4:
        return [], 0, 0
    lines = sorted(lines, key=lambda l: l['y'])
    ys = [l['y'] for l in lines]
    gaps = sorted(b - a for a, b in zip(ys, ys[1:]) if b > a)
    pitch = gaps[len(gaps) // 4] if gaps else 60  # lower quartile = line pitch within an entry
    u = pitch / 61.0  # all offsets below are in Wellcome-scan pixels (pitch 61); u rescales them to this scan
    lo = min(l['x'] for l in lines)
    # C = the hanging indent: the start-x shared by most non-dash lines near the left edge (a sliding +-12 px
    # window; dash lines sit at the margin and would pull C onto it on pages with long runs of "— by X").
    # Known failure (#1304 parse test): a column whose Devanagari headwords the OCR read as Latin garbage, many
    # of them at the margin, can still pull C onto the margin.
    cand = [l['x'] for l in lines if l['x'] - lo < 120 * u and not l['t'].lstrip().startswith(('—', '–'))] or [lo]
    C = max(cand, key=lambda c: (sum(abs(x - c) <= 12 * u for x in cand), -c))
    near = [x for x in cand if abs(x - C) <= 12 * u]
    C = sorted(near)[len(near) // 2]
    # same-x runs (>= 3 lines within 4 px, right of C): a list of works under an author heading
    run_id = [0] * len(lines)
    i = 0
    while i < len(lines):
        j = i
        while j + 1 < len(lines) and abs(lines[j + 1]['x'] - lines[i]['x']) <= 4 * u:
            j += 1
        if j - i >= 2 and 60 * u <= lines[i]['x'] - C <= 105 * u:
            for k in range(i, j + 1):
                run_id[k] = 1
        i = j + 1
    ent = []
    prev = None
    under_head = False  # inside a block whose headword stood alone on a line the OCR dropped
    in_sub = False      # inside a sub-item (a commentary or variant listed under a headword)
    for i, l in enumerate(lines):
        dx = (l['x'] - C) / u
        gap = (l['y'] - prev['y']) if prev else 0
        missing = max(0, round(gap / pitch) - 1) if prev and gap > 1.6 * pitch else 0
        if missing:
            under_head = True
        t = l['t'].lstrip()
        is_sub_start = bool(COMM.match(t)) or t.startswith(('—', '–', 'and 0:', 'and C:'))
        if dx < -35:
            kind = 'dash' if t.startswith(('—', '-', '–')) else 'entry'
            under_head = in_sub = False
        elif 50 <= dx <= 105 and is_sub_start:
            kind = 'sub'
            in_sub = True
        elif in_sub and 110 <= dx <= 165:
            kind = 'cont'  # wrapped line of a sub-item
        elif dx <= 35:
            kind = 'cont'
        elif under_head and dx <= 110:
            kind = 'content'
        elif under_head and 115 <= dx <= 155:
            kind = 'cont'  # wrapped line of an indented item (hanging indent under it)
        elif run_id[i]:
            kind = 'listitem'
        else:
            kind = 'entry'
        if kind == 'entry':
            under_head = in_sub = False
        l.update(kind=kind, missing=missing, comm=bool(COMM.match(t)) or ' 0: ' in t[:12] or ', a 0:' in t)
        ent.append(l)
        prev = l
    return ent, C, pitch

def main():
    x = open(SRC, encoding='utf-8').read()
    objs = re.findall(r'<OBJECT.*?</OBJECT>', x, re.S)
    with open(OUT, 'w') as f:
        for leaf, obj in enumerate(objs):
            if rng and not (rng[0] <= leaf <= rng[1]):
                continue
            m = re.search(r'width="(\d+)"', obj)
            W = int(m.group(1)) if m else 2600
            ls = page_lines(obj)
            cols = [[l for l in ls if l['x'] < W * 0.47], [l for l in ls if l['x'] >= W * 0.47]]
            rec = {'leaf': leaf, 'entries': 0, 'dash': 0, 'commentary': 0, 'author_lists': 0,
                   'inferred_missing': 0, 'lines': []}
            for col in cols:
                ent, C, pitch = classify_column(col)
                for l in ent:
                    rec['sub'] = rec.get('sub', 0) + (l['kind'] == 'sub')
                    rec['sub_comm'] = rec.get('sub_comm', 0) + (l['kind'] == 'sub' and bool(COMM.match(l['t'].lstrip())))
                    if l['kind'] in ('entry', 'dash'):
                        rec['entries'] += 1
                        rec['dash'] += l['kind'] == 'dash'
                        rec['commentary'] += bool(l['comm'])
                    rec['inferred_missing'] += l['missing']
                    rec['entries'] += l['missing']
                    rec.setdefault('per_col', [0, 0])
                    rec['per_col'][cols.index(col)] += (l['kind'] in ('entry', 'dash')) + l['missing']
                    rec['lines'].append({'x': l['x'], 'y': l['y'], 'k': l['kind'], 'm': l['missing'], 't': l['t'][:90]})
                rec['author_lists'] += sum(1 for k, l in enumerate(ent) if l['kind'] == 'listitem' and (k == 0 or ent[k - 1]['kind'] != 'listitem'))
            f.write(json.dumps(rec, ensure_ascii=False) + '\n')

if __name__ == '__main__':
    main()
