#!/usr/bin/env python3
# PRIOR ART: scripts/eval/estimator/ocr/build-ocr-table.py — one row per (page, engine) of the Pareto charts with a
# catalogue period; it covers the chart panels, not the #1761 experiments (route-judge cells, typed-edition tests,
# the expert-keyed sets), keeps CER only (no judge verdicts) and dates dataset pages not at all.
# scripts/eval/build-ocr-pareto.mjs — the charts themselves. Neither dates open-dataset manuscripts.
"""Dates of every tested handwritten page, and the per-page scores re-cut by language and century (#1761).

  python3 scripts/eval/handwriting-1761/build.py pages     # run every extractor -> pages.jsonl.gz
  node --env-file=<main>/.env.production.local scripts/eval/handwriting-1761/book-dates.mjs   # -> book-dates.json
  python3 scripts/eval/handwriting-1761/build.py table     # -> date-table.tsv, recut.json, summary.json

extractors/<slug>.py: one module per experiment record, `rows(repo)` -> one dict per tested handwritten page, read from
that experiment's committed results (notes/<slug>.md says which files, and checks a headline against the record).
dataset-dates.json: the date of each open-dataset manuscript from the dataset's own metadata, with the URL it was read
at (notes/dataset-dates.md). Library pages take the catalogue date of their book from book-dates.json.

Date rules. A date that cannot be sourced is 'not recorded', never a guess. Library: year_earliest/year_latest, else
year, else a 3-4 digit year in `published`. Persian, Arabic and Turkish: a year under 1400 counts only when `published`
says CE or AD, because Hijri years have been stored as CE (#851; every AH year of a manuscript is under 1400).
Century of a page: the century of the midpoint of its range when the range is at most 100 years wide; otherwise
'range over a century'.

Re-cut. Per experiment, per arm, per (language, century): n and, for 1/0 scores, k with a Wilson 95% interval; for
continuous scores (CER, identity, accuracy), the median and a page-bootstrap 95% interval of the mean (seed 1761).
A cell under 10 pages reports counts or the values themselves, never a rate.
"""
import collections, csv, glob, gzip, importlib.util, json, math, os, random, re, statistics, sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
HIJRI = {'fa', 'ar', 'ota', 'tr', 'per', 'ara', 'fas'}
CE = re.compile(r'\b(CE|AD|A\.D\.?|C\.E\.?)(?!\w)')  # '1650 A.D.' too: a \b after a final dot never matches
# Extractor (dataset, shelfmark) -> dataset-dates.json (dataset, work), where the two name the same manuscript differently.
ALIAS = {
    ('syriac-htr-ws', 'Jerusalem, MS SMMJ 36'): ('htr-winter-school-syriac', "jerusalem36 (MS Jerusalem, Saint Mark's Monastery 36 / SMMJ 00036)"),
    ('syriac-htr-ws', 'ÖNB Cod. Syr. 1'): ('htr-winter-school-syriac', 'onb-syr1 (Vienna, ÖNB Cod. Syr. 1)'),
}
MIN_RATE_N = 10


def load_extractors():
    for p in sorted(glob.glob(os.path.join(HERE, 'extractors', '*.py'))):
        slug = os.path.basename(p)[:-3]
        if slug.startswith('_'):
            continue
        spec = importlib.util.spec_from_file_location(slug, p)
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        yield slug, m


def cmd_pages():
    out, counts = [], {}
    for slug, m in load_extractors():
        rows = m.rows(REPO)
        keys = [r['page_key'] for r in rows]
        assert len(keys) == len(set(keys)), f'{slug}: duplicate page_key'
        for r in rows:
            r['extractor'] = slug
        out += rows
        counts[slug] = len(rows)
    with gzip.open(os.path.join(HERE, 'pages.jsonl.gz'), 'wt', compresslevel=9) as f:
        for r in out:
            f.write(json.dumps(r, ensure_ascii=False, sort_keys=True) + '\n')
    print(json.dumps(counts, indent=1), '\n', len(out), 'rows')


def first_int(*vals):
    for v in vals:
        if isinstance(v, int) and not isinstance(v, bool):
            return v
        if isinstance(v, float) and v.is_integer():
            return int(v)
    return None


CENT_WORD = re.compile(r'centur|jh\b|jahrh|siècle|s\.\s*[xvi]', re.I)


def centuries_in(pub):
    """'Late 15th century' -> (1401, 1500); '10th–11th century', '10./11. Jh.' -> (901, 1100). Whole centuries only: an
    'early' or 'late' qualifier is not narrowed. None when the text names no century."""
    if not CENT_WORD.search(pub):
        return None
    cs = [int(x) for x in re.findall(r'(?<!\d)(\d{1,2})\s*(?:st|nd|rd|th|\.)', pub, re.I) if 1 <= int(x) <= 20]
    if not cs:
        return None
    return (min(cs) - 1) * 100 + 1, max(cs) * 100


FACSIMILE = re.compile(r'facsimil|faksimil|fac-simil|reproduction', re.I)
MODEL_YEAR = {'gemini', 'ocr-titlepage'}


def published_spans(pub):
    """Every year span `published` names, as (lo, hi): a year (y, y), a range '1500–1825', a century it names, and
    catalogue partial years '12uu', '[18--?]' (a century) and '[189-?]' (a decade)."""
    spans = [(int(a), int(b or a)) for a, b in re.findall(r'(?<!\d)(\d{3,4})(?!\d)(?:\s*[-–]\s*(\d{3,4})(?!\d))?', pub)]
    spans += [(int(c) * 100, int(c) * 100 + 99) for c in re.findall(r'(?<!\d)(\d{2})(?:uu|--)', pub)]
    spans += [(int(d) * 10, int(d) * 10 + 9) for d in re.findall(r'(?<!\d)(\d{3})(?:u|-)(?![\d-])', pub)]
    cr = centuries_in(pub)
    return spans + ([cr] if cr else [])


def near(yf, spans, slack):
    return any(lo - slack <= yf <= hi + slack for lo, hi in spans)


def library_date(b, lang):
    """(year_from, year_to, date_source) from the catalogue, or (None, None, 'not recorded: why').
    A catalogue year is NOT used when (review of PR #1762): the book is a facsimile or reproduction (its year is the
    reproduction's); the year is before 1 CE (a work's date, not the copy's: Euclid's palimpsest is catalogued -300);
    the year came from a model (`year_source` gemini or ocr-titlepage) and `published` does not name a year within 25
    of it; or `published` names years and the catalogue year is more than 100 from all of them (Hesiod Grec 2771: published
    '950-1000', year 1983). A Hijri year with its CE equivalent ('908 AH (1502 CE)') passes, because 1502 is named."""
    if b is None:
        return None, None, 'not recorded: book not found in the catalogue'
    pub = str(b.get('published') or '')
    if FACSIMILE.search(str(b.get('title') or '')):
        return None, None, f"not recorded: a facsimile; its catalogue year is the reproduction's (title {b.get('title')!r})"
    yf = first_int(b.get('year_earliest'), b.get('year'))
    src = 'catalogue year_earliest' if first_int(b.get('year_earliest')) is not None else 'catalogue year'
    yt_pub = None
    if yf is None:
        m = re.search(r'(?<!\d)(\d{3,4})(?!\d)(?:\s*[-–]\s*(\d{3,4})(?!\d))?', pub)
        if m:
            yf, src = int(m.group(1)), 'catalogue published'
            yt_pub = int(m.group(2)) if m.group(2) else None
        elif (cr := centuries_in(pub)):
            yf, yt_pub, src = cr[0], cr[1], 'catalogue published, century'
    if yf is None:
        return None, None, f'not recorded (catalogue published: {pub!r})' if pub else 'not recorded'
    yt = first_int(b.get('year_latest')) or yt_pub or yf
    if yt < yf:
        yt = yf
    if yf < 1:
        return None, None, f'not recorded: catalogue year {yf} is the work\'s date, not the copy\'s'
    pys = published_spans(pub)
    if src.startswith('catalogue year') and b.get('year_source') in MODEL_YEAR and not near(yf, pys, 25):
        return None, None, f"not recorded: catalogue year {yf} came from a model ({b.get('year_source')}), published {pub!r}"
    if src.startswith('catalogue year') and pys and not near(yf, pys, 100):
        return None, None, f'not recorded: catalogue year {yf} and published {pub!r} disagree by more than a century'
    if (lang or '').lower() in HIJRI and yf < 1400 and not CE.search(pub):
        return None, None, f'not recorded: AH or CE unclear (#851; catalogue year {yf}, published {pub!r})'
    if not src.startswith('catalogue published') and first_int(b.get('year_latest')) is not None:
        src += '/year_latest'
    return yf, yt, f'{src} (published {pub!r})' if pub else src


def century(yf, yt):
    if yf is None:
        return 'not recorded'
    if yt - yf > 100:
        return 'range over a century'
    mid = (yf + yt) / 2
    c = int(math.floor((mid - 1) / 100)) + 1 if mid > 0 else 0
    if c <= 0:
        return 'BCE'
    suf = 'th' if 10 <= c % 100 <= 20 else {1: 'st', 2: 'nd', 3: 'rd'}.get(c % 10, 'th')
    return f'{c}{suf} c.'


def wilson(k, n, z=1.96):
    p, d = k / n, 1 + z * z / n
    c, h = (p + z * z / (2 * n)) / d, z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return [round(max(0, c - h), 3), round(min(1, c + h), 3)]


def boot_mean(vals, rng, b=2000):
    ms = sorted(statistics.fmean(rng.choices(vals, k=len(vals))) for _ in range(b))
    return [round(ms[int(0.025 * b)], 4), round(ms[int(0.975 * b) - 1], 4)]


def cmd_table():
    rows = [json.loads(l) for l in gzip.open(os.path.join(HERE, 'pages.jsonl.gz'), 'rt')]
    bd = json.load(open(os.path.join(HERE, 'book-dates.json')))['books']
    dd = {(d['dataset'], d['work']): d for d in json.load(open(os.path.join(HERE, 'dataset-dates.json')))}
    table = []
    for r in rows:
        if r['source'] == 'library':
            yf, yt, src = library_date(bd.get(str(r['book_id'])), r['language'])
        else:
            key = ALIAS.get((r['dataset'], r['shelfmark']), (r['dataset'], r['shelfmark']))
            d = dd.get(key)
            if d is None:
                yf, yt, src = None, None, 'not recorded: dataset metadata not found'
            elif d['year_from'] is None:
                yf, yt, src = None, None, f"not recorded ({d['date_source_url'] or 'no source'})"
            else:
                yf, yt, src = d['year_from'], d['year_to'], f"{d['date_source_url']}: {d['date_quote']}"
        r.update(year_from=yf, year_to=yt, date_source=src, century=century(yf, yt))
        table.append(r)

    for r in table:
        r['book_class'] = (bd.get(str(r['book_id'])) or {}).get('book_class') if r['source'] == 'library' else 'dataset'
    cols = ['experiment', 'issue', 'page_key', 'language', 'script', 'source', 'book_id', 'dataset', 'shelfmark',
            'book_class', 'evidence', 'year_from', 'year_to', 'century', 'date_source']
    with open(os.path.join(HERE, 'date-table.tsv'), 'w', newline='') as f:
        w = csv.writer(f, delimiter='\t', lineterminator='\n')
        w.writerow(cols)
        for r in table:
            w.writerow(['' if r.get(c) is None else str(r.get(c)).replace('\t', ' ').replace('\n', ' ') for c in cols])

    # Per-experiment summary: pages, dated, not recorded, by century.
    summ = collections.OrderedDict()
    for r in table:
        s = summ.setdefault(r['experiment'], {'issue': r['issue'], 'pages': 0, 'dated': 0, 'not_recorded': 0,
                                              'library': 0, 'dataset': 0, 'centuries': collections.Counter()})
        s['pages'] += 1
        s[r['source']] += 1
        s['dated' if r['year_from'] is not None else 'not_recorded'] += 1
        s['centuries'][r['century']] += 1
    # Unique pages across experiments (the same page is often tested by several).
    uniq = {}
    for r in table:
        k = ('lib', str(r['book_id']), str(r.get('page_num'))) if r['source'] == 'library' and r.get('page_num') is not None else (r['extractor'], r['page_key']) if r['source'] == 'library' else (r['dataset'], r['page_key'].split('|')[-1])
        uniq.setdefault(k, r['year_from'] is not None)
    out = {'pages': len(table), 'dated': sum(r['year_from'] is not None for r in table),
           'experiments': {k: dict(v, centuries=dict(v['centuries'])) for k, v in summ.items()},
           'unique_pages_approx': {'pages': len(uniq), 'dated': sum(uniq.values())},
           # The records chose these pages as manuscript pages; the book-level image class can disagree (a printed
           # volume with handwritten leaves, or a class never set). Counted, not filtered.
           'library_page_tests_by_book_class': dict(collections.Counter(
               str(r['book_class']) for r in table if r['source'] == 'library'))}
    json.dump(out, open(os.path.join(HERE, 'summary.json'), 'w'), indent=1, ensure_ascii=False)

    # Re-cut by language and century.
    rng = random.Random(1761)
    recut = []
    by = collections.defaultdict(list)
    books = collections.defaultdict(set)  # pages of one book are not independent: report the book count beside n
    for r in table:
        for arm, v in (r.get('scores') or {}).items():
            if isinstance(v, bool):
                v = int(v)
            if isinstance(v, (int, float)) and not (isinstance(v, float) and math.isnan(v)):
                key = (r['experiment'], r['issue'], r['evidence'], r['metric'], arm, r['language'], r['century'])
                by[key].append(v)
                books[key].add(str(r['book_id']) if r['source'] == 'library' else f"{r['dataset']}|{r['shelfmark']}")
    for (exp, issue, ev, metric, arm, lang, cen), vals in sorted(by.items(), key=lambda kv: tuple(str(x) for x in kv[0])):
        n = len(vals)
        binary = all(v in (0, 1) for v in vals) and metric not in ('cer', 'line_cer', 'seq_acc', 'identity', 'syllable_err')
        cell = {'experiment': exp, 'issue': issue, 'evidence': ev, 'metric': metric, 'arm': arm, 'language': lang,
                'century': cen, 'n': n, 'books': len(books[(exp, issue, ev, metric, arm, lang, cen)])}
        if binary:
            k = int(sum(vals))
            cell['k'] = k
            if n >= MIN_RATE_N:
                cell.update(rate=round(k / n, 3), ci95=wilson(k, n))
        elif n >= MIN_RATE_N:
            cell.update(median=round(statistics.median(vals), 4), mean=round(statistics.fmean(vals), 4),
                        mean_ci95=boot_mean(vals, rng))
        else:
            cell['values'] = sorted(round(v, 4) for v in vals)
        recut.append(cell)
    json.dump(recut, open(os.path.join(HERE, 'recut.json'), 'w'), indent=0, ensure_ascii=False)
    print(json.dumps({k: v for k, v in out.items() if k != 'experiments'}), len(recut), 'recut cells')
    for k, v in out['experiments'].items():
        print(f"{v['issue']:>5} {k[:60]:60} pages {v['pages']:4} dated {v['dated']:4} not {v['not_recorded']:4}")


if __name__ == '__main__':
    {'pages': cmd_pages, 'table': cmd_table}[sys.argv[1]]()
