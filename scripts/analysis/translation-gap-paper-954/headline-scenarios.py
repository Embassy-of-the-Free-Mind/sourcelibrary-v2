#!/usr/bin/env python3
"""What could move the paper's headline (8,932 works of 677,570, 1.32%): each scenario re-computed from committed
numbers, for the table in paper §4.5 (#954).

PRIOR ART: combined-n.py (the headline itself; this script reads its output and changes one input at a time).
Inputs not in combined-n.json, matched by regex so the script stops if a source changes:
  the Latin count with the November probe scaled up (4,977) and the vernacular recall-test bound (about 30 missed
  N works against 79 found) are read from paper-draft.md, where ledger.json ties each to its record;
  the hidden-translation rate bound (9.47%) is read from scripts/analysis/eval-data/translation-gap-g-831/tables.md,
  and the WorldCat pooled rate from scripts/analysis/eval-data/translation-gap-paper-954/worldcat-api-wave2/tables.md.
Usage: python3 scripts/analysis/translation-gap-paper-954/headline-scenarios.py
Writes scripts/analysis/eval-data/translation-gap-paper-954/headline-scenarios.json
"""
import json, os, re
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
EV = os.path.join(REPO, 'scripts', 'analysis', 'eval-data')
def rec(rel): return open(os.path.join(REPO, rel)).read()
def need(pat, src, label):
    m = re.search(pat, src)
    if not m: raise SystemExit(f'headline-scenarios: {label} not found; the record changed')
    return m

C = json.load(open(os.path.join(EV, 'translation-gap-paper-954', 'combined-n.json')))
frame = C['six_languages']['frame_works']; total = C['six_languages']['N_works']
lat = C['latin']['N_works']; ver = C['five_vernaculars']['N_works']

paper = rec('docs/translation-gap-census-paper/paper-draft.md')
lat_scaled = int(need(r'With the November probe scaled up \(§4\.2\.1\) the figure is ([\d,]+)', paper, 'Latin scaled').group(1).replace(',', ''))
m = need(r'allows about (\d+) missed N works against (\d+) found', paper, 'vernacular recall bound')
missed, found = int(m.group(1)), int(m.group(2))
hid = float(need(r'Hidden rate corrected for recall \(confirmed upper bound / recall lower bound\): ([\d.]+)%',
                 rec('scripts/analysis/eval-data/translation-gap-g-831/tables.md'), 'hidden rate').group(1)) / 100

# The WorldCat check, both waves pooled (2026-11-27, #954 and #1217): WorldCat alone for the recall (80 of 110 known
# translations) and the rate (origin-N finds among 1,200 works every instrument called untranslated, 200 per frame
# language), the rate weighted by each language's share of the frame's untranslated works, because that is the count it
# is multiplied by below. Chinese is in no part of it.
# The unrounded line, so the rows do not carry the two-decimal rounding of the prose line (11,406 vs 11,380).
# Since v1.6 the recall is not pooled: each find is divided by WorldCat's recall on known translations of its own form
# (a publication of its own, or printed inside another work) and language group (Latin, or the vernaculars), because
# four of the five finds are the form WorldCat finds least often (worldcat-recall-by-form.py).
# Since v1.7 every work went through a second screen (worldcat-screen-v2.mjs: every record, full catalogue fields), and a
# work's verdict is the union of both screens' Opus verdicts, for the controls and the negatives alike
# (worldcat-recall-by-form.py --union).
wc_tables = rec('scripts/analysis/eval-data/translation-gap-paper-954/worldcat-recall-by-form-union/tables.md')
n_finds = int(need(r'Of the (\d+) origin-N finds', wc_tables, 'WorldCat finds').group(1))
mw = need(r'Unrounded, for headline-scenarios\.py: by-form-and-language corrected point ([\d.]+)%, upper bound ([\d.]+)%', wc_tables, 'WorldCat hidden rate by form')
hid_point, hid_upper = float(mw.group(1)) / 100, float(mw.group(2)) / 100
# Sensitivity, not a headline row: every uncertain verdict counted as an origin-N find, each taken as printed inside another work.
hid_unc = float(need(r'\| every uncertain verdict a find, all taken as C \| [\d.]+% \| [\d.]+% \| [\d.]+%–([\d.]+)% \|', wc_tables, 'WorldCat uncertain-as-N').group(1)) / 100

def row(label, n, direction, note):
    return {'scenario': label, 'works': round(n), 'share_pct': round(100 * n / frame, 2), 'direction': direction, 'note': note}
ver_up = ver * (1 + missed / found)
rows = [
    row('as reported', total, '', 'combined-n.json'),
    row('Latin: November probe scaled up', total - lat + lat_scaled, 'up', f'Latin {lat:,} -> {lat_scaled:,}'),
    row('vernaculars: misses at the recall test upper bound', lat + ver_up, 'up', f'vernaculars x (1 + {missed}/{found})'),
    row('both of the above', lat_scaled + ver_up, 'up', ''),
    row('model verdicts: 10% of confirmed translations wrong', total * 0.9, 'down', 'illustrative; Opus error unmeasured'),
    row('translations no online index lists, at the probe 95% bound', total + hid * (frame - total), 'up',
        f'{hid*100:.2f}% of the works every instrument called untranslated; point estimate 0; superseded by the two rows below'),
    row('translations no online index lists, WorldCat pooled, point estimate', total + hid_point * (frame - total), 'up',
        f'{hid_point*100:.2f}% of the works every instrument called untranslated; {n_finds} origin-N translations found in 1,200 probed works of this frame, weighted by language, each corrected by the recall of its form and language group'),
    row('translations no online index lists, WorldCat pooled, 95% bound', total + hid_upper * (frame - total), 'up',
        f'{hid_upper*100:.2f}% of the works every instrument called untranslated'),    row('translations no online index lists, WorldCat pooled, 95% bound, every uncertain verdict counted as a find', total + hid_unc * (frame - total), 'up',
        f'{hid_unc*100:.2f}% of the works every instrument called untranslated; sensitivity only'),
]
out = {'issue': 954, 'frame_works': frame, 'rows': rows}
json.dump(out, open(os.path.join(EV, 'translation-gap-paper-954', 'headline-scenarios.json'), 'w'), indent=1, ensure_ascii=False)
for r in rows: print(f"{r['scenario']:<62} {r['works']:>7,} {r['share_pct']:>6.2f}%  {r['note']}")
