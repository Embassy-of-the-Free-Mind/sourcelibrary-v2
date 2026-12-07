#!/usr/bin/env python3
"""Draws the figures of paper-draft.md v1.3 as plain SVG (no plotting library needed).

Usage: python3 docs/translation-gap-census-paper/make-figures.py

Reads only committed files:
  (fig1 is a diagram of the method: no data)
  scripts/analysis/eval-data/translation-gap-paper-954/combined-n.json        (fig3: share in English by literature)
  scripts/eval/experiments/2026-11-23-chinese-siku-translation-census-784.md (fig2, fig3: Chinese eras and share)
  scripts/eval/experiments/2026-11-23-vernacular-translation-share-n1000-783.md (fig2: by century of first printing)
  scripts/analysis/eval-data/pace-supplement-832/results-832.json  (fig4: 1980-2025 pace; git show origin/main if absent)
  scripts/analysis/eval-data/translation-network-937/flows.csv     (fig5: draw-4-weighted flows)
  scripts/analysis/eval-data/translation-network-937/summary.json  (fig6: flow-specific weighting by period)
Values parsed from an experiment record are matched by regex and the script stops if a pattern is not found.
Writes figures/fig1-method.svg ... fig6-vernacular-into-latin.svg and figures/fig-data.json.
"""
import csv, json, os, subprocess
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..'))
EV = os.path.join(REPO, 'scripts', 'analysis', 'eval-data')
OUT = os.path.join(HERE, 'figures')
INK, INK2, GRID, SURF = '#0b0b0b', '#52514e', '#d9d8d3', '#fcfcfb'
BLUE, ORANGE = '#2a78d6', '#e8743b'
FONT = 'font-family="Helvetica, Arial, sans-serif"'

def read(rel):
    p = os.path.join(REPO, rel)
    if os.path.exists(p):
        return open(p).read()
    return subprocess.check_output(['git', '-C', REPO, 'show', f'origin/main:{rel}'], text=True)

def ramp(t):  # one hue, light -> dark (blue)
    a, b = (0xee, 0xf4, 0xfc), (0x0d, 0x3a, 0x73)
    return '#%02x%02x%02x' % tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))

def text(x, y, s, size=12, fill=INK, anchor='start', weight='normal'):
    return f'<text x="{x:.1f}" y="{y:.1f}" {FONT} font-size="{size}" fill="{fill}" text-anchor="{anchor}" font-weight="{weight}">{s}</text>'

data = {}

# ---------- fig1: weighted flows, source x target, 1450-1700 ----------
rows = list(csv.DictReader(open(os.path.join(EV, 'translation-network-937', 'flows.csv'))))
tot = defaultdict(float)
for r in rows:
    tot[(r['source'], r['target'])] += float(r['adjusted'])
langs = ['Latin', 'Greek', 'French', 'Italian', 'German', 'Spanish', 'Dutch', 'English']
mx = max(v for (s, t), v in tot.items() if s in langs and t in langs)
cw, ch, x0, y0 = 74, 34, 110, 92
W, H = x0 + cw * len(langs) + 20, y0 + ch * len(langs) + 70
svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}"><rect width="100%" height="100%" fill="{SURF}"/>',
       text(16, 26, 'Figure 5. Translations printed 1450–1700, by source and target language', 15, weight='bold'),
       text(16, 46, 'USTC editions; relations weighted by precision measured on a random draw (88.8%); n = 16,164 relations', 11, INK2),
       text(x0 + cw * len(langs) / 2, 66, 'target language →', 11, INK2, 'middle')]
fig1 = {}
for j, t in enumerate(langs):
    svg.append(text(x0 + cw * j + cw / 2, y0 - 4, t, 11, INK2, 'middle'))
for i, s in enumerate(langs):
    svg.append(text(x0 - 8, y0 + ch * i + ch / 2 + 4, s, 11, INK2, 'end'))
    for j, t in enumerate(langs):
        v = tot.get((s, t), 0.0)
        x, y = x0 + cw * j, y0 + ch * i
        if s == t:
            svg.append(f'<rect x="{x+1}" y="{y+1}" width="{cw-2}" height="{ch-2}" fill="#f0efec"/>')
            continue
        fig1[f'{s}->{t}'] = round(v, 1)
        tt = (v / mx) ** 0.5
        svg.append(f'<rect x="{x+1}" y="{y+1}" width="{cw-2}" height="{ch-2}" rx="2" fill="{ramp(tt)}"><title>{s} → {t}: {v:,.0f}</title></rect>')
        if v >= 0.5:
            svg.append(text(x + cw / 2, y + ch / 2 + 4, f'{v:,.0f}', 11, '#ffffff' if tt > 0.55 else INK, 'middle'))
svg.append(text(16, y0 + ch * len(langs) + 24, 'Row = language of the original; column = language of the translation. Cells are weighted by precision for each kind of evidence;', 10, INK2))
svg.append(text(16, y0 + ch * len(langs) + 38, 'the vernacular→Latin cells are less precise than that (70.4%, a separate draw), see Figure 6. Source: translation-network-937/flows.csv.', 10, INK2))
svg.append('</svg>')
open(os.path.join(OUT, 'fig5-flows.svg'), 'w').write('\n'.join(svg))
data['fig1_adjusted_flow_totals_1450_1700'] = fig1

# ---------- fig2: share of translations from a vernacular that went into Latin ----------
S = json.load(open(os.path.join(EV, 'translation-network-937', 'summary.json')))
bp_raw = {p['period']: p for p in S['by_period']}
adj = [p for p in S['vernacular_to_latin_adjusted']['by_period'] if p['period'] not in ('1450-1474', '1700-1724')]
periods = [p['period'] for p in adj]
def raw_share(per):
    p = bp_raw[per]
    for k in ('share_vernacular_into_latin', 'vernacular_to_latin_share', 'share'):
        if k in p:
            return p[k]['p'] if isinstance(p[k], dict) else p[k]
    raise KeyError(f'no raw share field in summary.json by_period: {list(p)}')
series = {'raw': [raw_share(p) for p in periods],
          'weighted': [p['share_vernacular_into_latin_adjusted'] for p in adj]}
W, H, L, R, T, B = 640, 360, 60, 120, 70, 60
pw, ph = W - L - R, H - T - B
X = lambda i: L + pw * i / (len(periods) - 1)
Y = lambda v: T + ph * (1 - v / 0.55)
svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}"><rect width="100%" height="100%" fill="{SURF}"/>',
       text(16, 26, 'Figure 6. Of translations made from a vernacular, the share that went into Latin', 15, weight='bold'),
       text(16, 46, 'USTC, by 25-year period of the translation; raw, and weighted by the flow\'s own precision (70.4%)', 11, INK2)]
for v in (0, .1, .2, .3, .4, .5):
    svg.append(f'<line x1="{L}" x2="{L+pw}" y1="{Y(v):.1f}" y2="{Y(v):.1f}" stroke="{GRID}" stroke-width="1"/>')
    svg.append(text(L - 8, Y(v) + 4, f'{v*100:.0f}%', 10, INK2, 'end'))
for i, p in enumerate(periods):
    svg.append(text(X(i), T + ph + 18, p.replace('-', '–'), 10, INK2, 'middle'))
for name, col in (('raw', ORANGE), ('weighted', BLUE)):
    vs = series[name]
    pts = ' '.join(f'{X(i):.1f},{Y(v):.1f}' for i, v in enumerate(vs))
    svg.append(f'<polyline points="{pts}" fill="none" stroke="{col}" stroke-width="2"/>')
    for i, v in enumerate(vs):
        svg.append(f'<circle cx="{X(i):.1f}" cy="{Y(v):.1f}" r="4" fill="{col}" stroke="{SURF}" stroke-width="2"><title>{periods[i]} {name}: {v*100:.1f}%</title></circle>')
    svg.append(text(X(len(vs) - 1) + 10, Y(vs[-1]) + 4 + (-8 if name == 'raw' else 8), f'{name} {vs[-1]*100:.1f}%', 11, INK))
svg.append(text(16, H - 14, 'Weighting assumes precision does not vary by period. Source: translation-network-937/summary.json.', 10, INK2))
svg.append('</svg>')
open(os.path.join(OUT, 'fig6-vernacular-into-latin.svg'), 'w').write('\n'.join(svg))
data['fig2_share_vernacular_into_latin'] = {'periods': periods, 'raw': [round(v, 4) for v in series['raw']], 'weighted': [round(v, 4) for v in series['weighted']]}

# ---------- fig3: pace 1980-2025 with intervals ----------
P = json.loads(read('scripts/analysis/eval-data/pace-supplement-832/results-832.json'))['strata']
items = [('Renaissance Latin, first estimate', P['latin']['before']),
         ('Renaissance Latin, revised (n = 3,000)', P['latin']['after']),
         ('Five vernaculars, first estimate', P['vernacular']['before']),
         ('Five vernaculars, revised', P['vernacular']['after']),
         ('Siku Zongmu (whole)', P['chinese']['after'])]
W, H, L, R, T = 780, 314, 270, 110, 70
pw = W - L - R
X = lambda v: L + pw * v / 55
svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}"><rect width="100%" height="100%" fill="{SURF}"/>',
       text(16, 26, 'Figure 4. First English translations a year, 1980–2025 (works, 95% interval)', 15, weight='bold'),
       text(16, 46, 'The series list plus the random samples (difference estimator); graph works for the vernaculars', 11, INK2)]
for v in range(0, 56, 10):
    svg.append(f'<line x1="{X(v):.1f}" x2="{X(v):.1f}" y1="{T-6}" y2="{T+len(items)*36}" stroke="{GRID}" stroke-width="1"/>')
    svg.append(text(X(v), T + len(items) * 36 + 16, str(v), 10, INK2, 'middle'))
fig3 = {}
for i, (lab, st) in enumerate(items):
    y = T + 18 + i * 36
    lo, hi = st['per_year_ci']
    svg.append(text(L - 10, y + 4, lab, 11, INK2, 'end'))
    svg.append(f'<line x1="{X(lo):.1f}" x2="{X(hi):.1f}" y1="{y}" y2="{y}" stroke="{BLUE}" stroke-width="2" stroke-linecap="round"/>')
    svg.append(f'<circle cx="{X(st["per_year"]):.1f}" cy="{y}" r="5" fill="{BLUE}" stroke="{SURF}" stroke-width="2"><title>{lab}: {st["per_year"]:.1f} [{lo:.1f}–{hi:.1f}]</title></circle>')
    svg.append(text(X(hi) + 6, y + 4, f'{st["per_year"]:.1f} [{lo:.1f}–{hi:.1f}]', 10, INK))
    fig3[lab] = {'per_year': round(st['per_year'], 1), 'ci': [round(lo, 1), round(hi, 1)], 'years_to_finish': round(st['years_to_finish'])}
svg.append(text(L + pw / 2, T + len(items) * 36 + 34, 'works a year', 10, INK2, 'middle'))
svg.append(text(16, H - 10, 'Source: pace-supplement-832/results-832.json (strata.*.per_year, per_year_ci).', 10, INK2))
svg.append('</svg>')
open(os.path.join(OUT, 'fig4-pace.svg'), 'w').write('\n'.join(svg))
data['fig3_pace'] = fig3

# ---------- shared helpers for figs 1-3 ----------
import math, re
def wilson(k, n, z=1.96):
    if n == 0: return (0.0, 0.0)
    p = k / n; d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d; h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (max(0.0, c - h), min(1.0, c + h))
def need(pattern, src, label):
    m = re.search(pattern, src)
    if not m: raise SystemExit(f'make-figures: pattern for {label} not found in its record; the record changed')
    return m
REC784 = read('scripts/eval/experiments/2026-11-23-chinese-siku-translation-census-784.md')
REC783 = read('scripts/eval/experiments/2026-11-23-vernacular-translation-share-n1000-783.md')

# ---------- fig1: the method ----------
steps = [('1  A catalogue of printed works', 'USTC editions 1400–1700 (six European languages); Siku Quanshu Zongmu, 1782 (Chinese)'),
         ('2  A random sample', '1,000 works per vernacular and 1,000 Chinese; 3,000 Latin clusters'),
         ('3  Two searches, blind to each other', 'Gemini and Claude Sonnet, each with web search, look for an English translation'),
         ('4  A third model opens the source', 'Claude Opus reads every claimed translation and every disagreement: verdict,'),
         ('5  What both searches missed', 'capture–recapture between the two searches (and a catalogue search as a third)'),
         ('6  Records to works', 'each record counted as m/k works, since famous works were split over more records'),
         ('7  Share in English, with an interval', 'sampling, capture–recapture and the split factor; not hidden translations or model error')]
extra = {3: 'origin (N written in the language, V a translation, E from English), year and type of the English'}
side = [('Checks on the instruments', ['recall tests: 100 negatives per', 'vernacular, 200 Chinese, searched', 'again with fuller names',
                                         'journal-index probe of 225', 'works every instrument missed']),
        ('Also from the step-4 verdicts', ['the pace, 1980–2025: first English', 'translations a year from lists of', 'translation series, plus the samples', 'for what the lists miss'])]
W, bw, gap, x0, y0 = 800, 470, 16, 24, 64
hts = [50 + (12 if i in extra else 0) for i in range(len(steps))]
ys = [y0 + sum(hts[:i]) + gap * i for i in range(len(steps))]
H = ys[-1] + hts[-1] + 30
svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}"><rect width="100%" height="100%" fill="{SURF}"/>',
       '<defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#52514e"/></marker></defs>',
       text(16, 26, 'Figure 1. How each share was measured', 15, weight='bold'),
       text(16, 46, 'The same steps for every literature; only the catalogue and the sample size differ', 11, INK2)]
for i, (head, body) in enumerate(steps):
    y, h = ys[i], hts[i]
    svg.append(f'<rect x="{x0}" y="{y}" width="{bw}" height="{h}" rx="4" fill="#ffffff" stroke="{GRID}"/>')
    svg.append(text(x0 + 12, y + 19, head, 12, INK, weight='bold'))
    svg.append(text(x0 + 12, y + 36, body, 10, INK2))
    if i in extra:
        svg.append(text(x0 + 12, y + 49, extra[i], 10, INK2))
    if i < len(steps) - 1:
        svg.append(f'<line x1="{x0+bw/2}" x2="{x0+bw/2}" y1="{y+h}" y2="{y+h+gap-1}" stroke="{INK2}" stroke-width="1.4" marker-end="url(#ar)"/>')
sx, sw = x0 + bw + 40, W - (x0 + bw + 40) - 20
for j, (head, lines) in enumerate(side):
    row = 4 if j == 0 else 6          # beside "what both searches missed", and beside the share
    hh = 26 + 14 * len(lines)
    cy = ys[row] + hts[row] / 2
    yy = cy - hh / 2
    svg.append(f'<rect x="{sx}" y="{yy:.1f}" width="{sw}" height="{hh}" rx="4" fill="#f4f7fc" stroke="{GRID}"/>')
    svg.append(text(sx + 10, yy + 18, head, 11, INK, weight='bold'))
    for k, l in enumerate(lines):
        svg.append(text(sx + 10, yy + 34 + 14 * k, l, 10, INK2))
    if j == 0:
        svg.append(f'<line x1="{sx}" x2="{x0+bw+4}" y1="{cy:.1f}" y2="{cy:.1f}" stroke="{INK2}" stroke-width="1" stroke-dasharray="3 3" marker-end="url(#ar)"/>')
svg.append('</svg>')
open(os.path.join(OUT, 'fig1-method.svg'), 'w').write('\n'.join(svg))

# ---------- fig2: share in English by literature ----------
C = json.loads(read('scripts/analysis/eval-data/translation-gap-paper-954/combined-n.json'))
m = need(r'capture-recapture adjusted \| ([\d.]+)% \[([\d.]+)–([\d.]+)\] \| (\d+) \[(\d+)–(\d+)\]', REC784, 'Chinese adjusted share')
zh = (float(m[1]) / 100, float(m[2]) / 100, float(m[3]) / 100)
mw = need(r'The 1368–1700 window: 0 of (\d+) \[0–([\d.]+)%\]', REC784, 'Chinese 1368-1700 window')
rows = []
for k, lab in (('german', 'German'), ('french', 'French'), ('italian', 'Italian'), ('spanish', 'Spanish'), ('dutch', 'Dutch')):
    L_ = C['langs'][k]; f = L_['frame_works']
    rows.append((lab, L_['N_works'] / f, L_['N_works_interval'][0] / f, L_['N_works_interval'][1] / f, False))
la = C['latin']; rows.append(('Latin, Renaissance-composed', la['N_works'] / la['frame_works'], la['interval'][0] / la['frame_works'], la['interval'][1] / la['frame_works'], False))
sx6 = C['six_languages']; rows.append(('Six European languages', sx6['N_works'] / sx6['frame_works'], sx6['interval'][0] / sx6['frame_works'], sx6['interval'][1] / sx6['frame_works'], True))
rows.append(('Chinese, whole Zongmu', zh[0], zh[1], zh[2], False))
rows.append((f'Chinese, written 1368–1700', 0.0, 0.0, float(mw[2]) / 100, False))
W, L, R, T, rh = 780, 230, 120, 70, 30
H = T + rh * len(rows) + 64
pw = W - L - R; XM = 0.045
X = lambda v: L + pw * v / XM
svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}"><rect width="100%" height="100%" fill="{SURF}"/>',
       text(16, 26, 'Figure 3. Share of works written in each language that exist in English (95% interval)', 15, weight='bold'),
       text(16, 46, 'Works printed 1400–1700 (Chinese: the 1782 imperial catalogue); any English translation, whole or substantial part', 11, INK2)]
for v in (0, .01, .02, .03, .04):
    svg.append(f'<line x1="{X(v):.1f}" x2="{X(v):.1f}" y1="{T-6}" y2="{T+rh*len(rows)}" stroke="{GRID}" stroke-width="1"/>')
    svg.append(text(X(v), T + rh * len(rows) + 16, f'{v*100:.0f}%', 10, INK2, 'middle'))
fig2 = {}
for i, (lab, p, lo, hi, bold) in enumerate(rows):
    y = T + 15 + i * rh
    if i in (7,):  # a rule between Europe and China
        svg.append(f'<line x1="16" x2="{W-16}" y1="{y-15}" y2="{y-15}" stroke="{GRID}" stroke-width="1"/>')
    col = INK if bold else BLUE
    svg.append(text(L - 10, y + 4, lab, 11, INK if bold else INK2, 'end', 'bold' if bold else 'normal'))
    svg.append(f'<line x1="{X(lo):.1f}" x2="{X(hi):.1f}" y1="{y}" y2="{y}" stroke="{col}" stroke-width="2" stroke-linecap="round"/>')
    svg.append(f'<circle cx="{X(p):.1f}" cy="{y}" r="5" fill="{col}" stroke="{SURF}" stroke-width="2"><title>{lab}: {p*100:.2f}% [{lo*100:.2f}–{hi*100:.2f}]</title></circle>')
    svg.append(text(X(hi) + 8, y + 4, f'{p*100:.2f}% [{lo*100:.2f}–{hi*100:.2f}]', 10, INK))
    fig2[lab] = [round(p * 100, 2), round(lo * 100, 2), round(hi * 100, 2)]
svg.append(text(16, H - 26, 'European rows: capture-adjusted, corrected from records to works, newspaper issues out; Latin extrapolated from the 1480–1620 window.', 10, INK2))
svg.append(text(16, H - 12, 'Intervals do not include translations no online index lists, or model error (§7). Sources: combined-n.json; Chinese census record.', 10, INK2))
svg.append('</svg>')
open(os.path.join(OUT, 'fig3-shares.svg'), 'w').write('\n'.join(svg))
data['fig3_share_pct_point_lo_hi'] = fig2

# ---------- fig3: the oldest layer ----------
cent = {}
for lab in ('German', 'French', 'Italian', 'Spanish', 'Dutch'):
    mm = need(rf'\| {lab} \| (\d+)/\d+/\d+ of (\d+) \| (\d+)/\d+/\d+ of (\d+) \| (\d+)/\d+/\d+ of (\d+) \|', REC783, f'{lab} by century')
    cent[lab] = {'1500s': (int(mm[3]), int(mm[4])), '1600s': (int(mm[5]), int(mm[6]))}
me = need(r'pre-Song classics and masters \((\d+)/(\d+), \d+%\); Song–Yuan (\d+)/(\d+), Ming (\d+)/(\d+), Qing (\d+)/(\d+)', REC784, 'Chinese eras')
eras = [('pre-Song', int(me[1]), int(me[2])), ('Song–Yuan', int(me[3]), int(me[4])), ('Ming', int(me[5]), int(me[6])), ('Qing', int(me[7]), int(me[8]))]
W, H, T, ph = 820, 380, 84, 220
svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}"><rect width="100%" height="100%" fill="{SURF}"/>',
       text(16, 26, 'Figure 2. What is in English is the older layer', 15, weight='bold'),
       text(16, 46, 'Share of sampled works with an English translation (origin N), 95% Wilson interval; raw sample counts, before any adjustment', 11, INK2)]
def panel(x0, pw, groups, ymax, title, ticks):
    out = [text(x0, T - 18, title, 12, INK, weight='bold')]
    Yp = lambda v: T + ph * (1 - v / ymax)
    for v in ticks:
        out.append(f'<line x1="{x0}" x2="{x0+pw}" y1="{Yp(v):.1f}" y2="{Yp(v):.1f}" stroke="{GRID}" stroke-width="1"/>')
        out.append(text(x0 - 6, Yp(v) + 4, f'{v*100:.0f}%', 10, INK2, 'end'))
    gw = pw / len(groups)
    for gi, (glab, bars) in enumerate(groups):
        bw_ = (gw - 14) / len(bars)
        for bi, (blab, k, n, col) in enumerate(bars):
            x = x0 + gi * gw + 7 + bi * bw_
            p = k / n; lo, hi = wilson(k, n)
            out.append(f'<rect x="{x+2:.1f}" y="{Yp(p):.1f}" width="{bw_-4:.1f}" height="{T+ph-Yp(p):.1f}" fill="{col}"><title>{glab} {blab}: {k}/{n} = {p*100:.1f}% [{lo*100:.1f}–{hi*100:.1f}]</title></rect>')
            out.append(f'<line x1="{x+bw_/2:.1f}" x2="{x+bw_/2:.1f}" y1="{Yp(min(hi,ymax)):.1f}" y2="{Yp(lo):.1f}" stroke="{INK}" stroke-width="1"/>')
            out.append(text(x + bw_ / 2, T + ph + 14, blab, 9, INK2, 'middle'))
        out.append(text(x0 + gi * gw + gw / 2, T + ph + 30, glab, 11, INK, 'middle'))
    return out
groups = [(lab, [('1500s', *cent[lab]['1500s'], BLUE), ('1600s', *cent[lab]['1600s'], ORANGE)]) for lab in cent]
svg += panel(56, 470, groups, 0.15, 'Five vernaculars, by century of first printing', (0, .05, .10, .15))
svg += panel(600, 200, [('Siku Zongmu', [(e, k, n, BLUE) for (e, k, n) in eras])], 0.45, 'Chinese, by era of writing', (0, .1, .2, .3, .4))
svg.append(text(16, H - 26, 'Vernacular samples of 1,000 per language, newspaper issues included; each bar is k of n works drawn from that century. 1400s and 1700 omitted (n ≤ 28).', 10, INK2))
svg.append(text(16, H - 12, 'Sources: vernacular census record (by century of first printing); Chinese census record (by era).', 10, INK2))
svg.append('</svg>')
open(os.path.join(OUT, 'fig2-periods.svg'), 'w').write('\n'.join(svg))
data['fig2_periods'] = {'vernacular_by_century_k_n': cent, 'chinese_by_era_k_n': {e: [k, n] for e, k, n in eras}}

json.dump(data, open(os.path.join(OUT, 'fig-data.json'), 'w'), indent=1, ensure_ascii=False)
print(json.dumps(data, indent=1, ensure_ascii=False))
