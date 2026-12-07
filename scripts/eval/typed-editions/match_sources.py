#!/usr/bin/env python3
"""#1030 step 2: match each source's catalogue to our books; one JSONL of candidate matches per source.

PRIOR ART: scripts/eval/typed-refs-6012/match.mjs (DTA, CAMENA, EEBO; its kept pairs are imported by
import_prior.py, not redone here); match_lib.py (the shared catalogue matcher).

    python3 -I match_sources.py SCRATCH source [source ...]
Sources: wikisource wikisource_files gutenberg tcp openiti perseus gretil sefaria
Writes SCRATCH/matches/<source>.jsonl: one row per (our book, source record), best record per book.
"""
import csv, gzip, io, json, os, re, sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import match_lib as M  # noqa: E402

csv.field_size_limit(10**9)


def wikisource(dl):
    """Wikidata items with a Wikisource Index page (P1957): one transcribed scan = one edition."""
    rows = defaultdict(lambda: {'authors': set(), 'langs': set()})
    for r in csv.DictReader(open(f'{dl}/wikidata/p1957.csv', encoding='utf-8')):
        g = rows[(r['item'], r['idx'])]
        g['title'] = g.get('title') or r['title']
        g['date'] = g.get('date') or r['date']
        if r['authorLabel']:
            g['authors'].add(r['authorLabel'])
        if r['langcode']:
            g['langs'].add(r['langcode'])
    for (item, idx), g in rows.items():
        m = re.match(r'https://([a-z-]+)\.wikisource\.org/wiki/[^:]+:(.*)$', idx)
        if not m or not g.get('title'):
            continue
        wiki, fname = m.group(1), m.group(2)
        langs = set()
        for c in g['langs'] or {wiki}:
            langs |= M.EQUIV.get(c, {c})
        if wiki in ('mul', 'www', 'wikisource'):
            wiki = None
        stem = re.sub(r'\.(djvu|pdf|tif|tiff|jpg)$', '', fname, flags=re.I)
        scan_ids = set(re.findall(r'\(IA ([^)]+)\)', fname)) | {stem}
        yield {
            'source': 'wikisource', 'source_id': item.rsplit('/', 1)[-1], 'url': idx, 'title': g['title'],
            'authors': sorted(g['authors']), 'year': M.year_of(g.get('date')), 'langs': langs, 'wiki': wiki,
            'scan_ids': {s.lower().replace(' ', '_') for s in scan_ids}, 'edition_specific': True, 'page_markers': True,
        }


def wikisource_files(dl):
    """Every Index page on la/de/fr/en/it/es/nl/el Wikisource NOT reached through Wikidata, matched by its
    file name: a scan identifier in it, or author + title words in it ("Kepler Astronomia nova 1609.pdf")."""
    seen = set()
    for r in csv.DictReader(open(f'{dl}/wikidata/p1957.csv', encoding='utf-8')):
        seen.add(r['idx'])
    for fn in sorted(os.listdir(f'{dl}/wsindex')):
        d = json.load(open(f'{dl}/wsindex/{fn}'))
        w = d['wiki']
        for t in d['titles']:
            url = f"https://{w}.wikisource.org/wiki/{t.replace(' ', '_')}"
            if url in seen:
                continue
            fname = t.split(':', 1)[1]
            stem = re.sub(r'\.(djvu|pdf|tif|tiff|jpg)$', '', fname, flags=re.I)
            scan_ids = set(re.findall(r'\(IA ([^)]+)\)', stem)) | {stem} | set(re.findall(r'(bsb\d{8})', stem, flags=re.I))
            text = re.sub(r'\(IA [^)]+\)|[_\-–.,()]+', ' ', stem)
            yield {
                'source': 'wikisource', 'source_id': f'{w}:{fname}', 'url': url, 'title': text,
                'authors': [x for x in text.split() if len(x) >= 4], 'fname': True, 'year': M.year_of(stem),
                'langs': M.EQUIV.get(w, {w}), 'wiki': w,
                'scan_ids': {x.lower().replace(' ', '_') for x in scan_ids}, 'edition_specific': True, 'page_markers': True,
            }


def gutenberg(dl):
    with gzip.open(f'{dl}/gutenberg/pg_catalog.csv.gz', 'rt', encoding='utf-8') as f:
        for r in csv.DictReader(f):
            if r['Type'] != 'Text':
                continue
            names = [a.strip() for a in r['Authors'].split(';') if a.strip() and '[Translator]' not in a]
            names = [re.sub(r'\[[^\]]*\]', '', a).strip() for a in names]
            langs = set()
            for c in r['Language'].split(';'):
                c = c.strip()
                langs |= M.EQUIV.get(c, {c})
            yield {
                'source': 'gutenberg', 'source_id': r['Text#'], 'url': f"https://www.gutenberg.org/ebooks/{r['Text#']}",
                'title': r['Title'].split('\n')[0], 'authors': names, 'year': None, 'langs': langs,
                'edition_specific': False, 'page_markers': False,
            }


def tcp(dl):
    for r in csv.DictReader(open(f'{dl}/tcp/TCP.csv', encoding='utf-8')):
        tid = r['TCP']
        src = {'A': 'eebo-tcp', 'B': 'eebo-tcp', 'K': 'ecco-tcp', 'N': 'evans-tcp'}.get(tid[:1], 'tcp')
        names = [re.sub(r',?\s*\d{3,4}.*$', '', a).strip() for a in r['Author'].split(';') if a.strip()]
        yield {
            'source': src, 'source_id': tid, 'url': f'https://github.com/textcreationpartnership/{tid}',
            'title': r['Title'], 'authors': [n for n in names if n], 'year': M.year_of(r['Date']), 'langs': {'en', 'la'},
            'catalogue_numbers': r['STC'], 'status': r['Status'], 'edition_specific': True, 'page_markers': True,
        }


def openiti(dl):
    for r in csv.DictReader(open(f'{dl}/openiti/meta.csv', encoding='utf-8'), delimiter='\t'):
        if r.get('status') != 'pri':
            continue
        lang = {'ara': 'ar', 'per': 'fa', 'fas': 'fa'}.get(r['language'], r['language'])
        base = {
            'source': 'openiti', 'source_id': r['versionUri'], 'url': r['url'], 'year': None, 'ah_death': r['date'],
            'langs': {lang}, 'edition_specific': False, 'page_markers': True, 'ed_info': r.get('ed_info', '')[:200],
            'uncorrected_ocr': r.get('uncorrected_OCR') == 'True',
        }
        for title, names in ((r['title_ar'], [r['author_ar']]), (r['title_lat'], [r['author_lat'], r['author_lat_shuhra'], r['author_lat_full_name']])):
            if title:
                yield {**base, 'title': title, 'authors': [n for n in names if n]}


CTS_LANG = {'grc': 'grc', 'lat': 'la', 'eng': 'en', 'ger': 'de', 'deu': 'de', 'fre': 'fr', 'fra': 'fr', 'ita': 'it', 'heb': 'he', 'ara': 'ar'}


def perseus(dl):
    """PerseusDL canonical-greekLit / canonical-latinLit and OpenGreekAndLatin First1KGreek: CTS metadata
    (__cts__.xml) per work; one record per edition or translation, whose description names the printed
    edition it was keyed from (editor, place, year)."""
    import xml.etree.ElementTree as ET
    NS = '{http://chs.harvard.edu/xmlns/cts}'
    for repo in ('canonical-greekLit', 'canonical-latinLit', 'First1KGreek'):
        base = f'{dl}/perseus/{repo}/data'
        if not os.path.isdir(base):
            continue
        org = 'OpenGreekAndLatin' if repo == 'First1KGreek' else 'PerseusDL'
        for tg in sorted(os.listdir(base)):
            try:
                g = ET.parse(f'{base}/{tg}/__cts__.xml').getroot()
            except Exception:  # noqa: BLE001
                continue
            authors = [e.text.strip() for e in g.iter(f'{NS}groupname') if e.text]
            for wk in sorted(os.listdir(f'{base}/{tg}')):
                wp = f'{base}/{tg}/{wk}/__cts__.xml'
                if not os.path.exists(wp):
                    continue
                try:
                    w = ET.parse(wp).getroot()
                except Exception:  # noqa: BLE001
                    continue
                wtitles = [e.text.strip() for e in w.findall(f'{NS}title') if e.text]
                for ed in list(w.findall(f'{NS}edition')) + list(w.findall(f'{NS}translation')):
                    urn = ed.get('urn') or ''
                    lang = CTS_LANG.get(ed.get('{http://www.w3.org/XML/1998/namespace}lang') or '', None)
                    if not urn or not lang:
                        continue
                    label = ' '.join((e.text or '').strip() for e in ed.findall(f'{NS}label'))
                    desc = ' '.join(' '.join((e.text or '').split()) for e in ed.findall(f'{NS}description'))
                    tail = desc.rsplit(':', 1)[-1] if ':' in desc else desc
                    vid = urn.rsplit(':', 1)[-1]
                    fname = f'{tg}/{wk}/{vid}.xml'
                    base_rec = {
                        'source': 'first1k-greek' if repo == 'First1KGreek' else 'perseus', 'source_id': urn,
                        'url': f'https://github.com/{org}/{repo}/blob/master/data/{fname}', 'raw_path': f'{org}/{repo}/master/data/{fname}',
                        'authors': authors, 'year': M.year_of(tail), 'langs': M.EQUIV.get(lang, {lang}), 'edition_specific': True,
                        'page_markers': False, 'ed_info': desc[:200],
                    }
                    # the work's (English) uniform title, the edition's own label, and the description's title words
                    parts = [x.strip() for x in re.split(r'\.\s+', desc) if x.strip()]
                    if parts and len(parts[0].split()) <= 3 and len(parts) > 1:
                        parts = parts[1:]  # "Lysias. Lamb, W.R.M., editor." -> skip the author sentence
                    dtitle = re.split(r',\s*[^,]*\b(editor|translator|creator)\b', parts[0])[0] if parts else ''
                    dtitle = '' if re.search(r'\b(editor|translator|Press|London|Leipzig|Oxford)\b', dtitle) else dtitle
                    for t in {*wtitles, label, dtitle}:
                        if t and t.strip():
                            yield {**base_rec, 'title': t}


def gretil(dl):
    """GRETIL (Göttingen Register of Electronic Texts in Indian Languages): one record per entry of the
    index page that links a TEI file, "Author: Title (input by ...)"."""
    import html as H
    h = open(f'{dl}/gretil/gretil.html', encoding='utf-8', errors='replace').read()
    pat = r'<li>([^<]{3,400}?)\s*<span id="([^"]+)"></span>(.*?)(?=<li>[^<]{3,400}?\s*<span id=|\Z)'
    for m in re.finditer(pat, h, flags=re.S):
        head = H.unescape(m.group(1)).strip()
        xs = sorted(set(re.findall(r'href="(gretil/corpustei/[^"]+\.xml)"', m.group(3))))
        if not xs:
            continue
        clean = re.sub(r'\((input|by|revised)[^)]*\)?.*$', '', head).strip()
        clean = re.sub(r'\[[^\]]*\]|\(\s*=\s*[^)]*\)|\([^)]*\d{3,4}[^)]*\)', ' ', clean)
        author, title = (clean.split(':', 1) if ':' in clean else ('', clean))
        for x in xs[:4]:
            yield {
                'source': 'gretil', 'source_id': x.rsplit('/', 1)[-1][:-4], 'url': f'https://gretil.sub.uni-goettingen.de/{x}',
                'title': title.strip() + ' ' + re.sub(r'^sa_|[-_]', ' ', x.rsplit('/', 1)[-1][:-4]) if not title.strip() else title.strip(),
                'authors': [author.strip()] if author.strip() else [], 'year': None, 'langs': {'sa'}, 'work_title': True,
                'edition_specific': False, 'page_markers': False, 'ed_info': head[:200],
            }


def sefaria(dl):
    """Sefaria's table of contents (api/index): one record per text; English and Hebrew titles."""
    d = json.load(open(f'{dl}/sefaria/index.json'))

    def walk(n):
        if 'contents' in n:
            for c in n['contents']:
                yield from walk(c)
        elif n.get('title'):
            yield n
    for n in (x for top in d for x in walk(top)):
        base = {
            'source': 'sefaria', 'source_id': n['title'], 'url': 'https://www.sefaria.org/' + n['title'].replace(' ', '_'),
            'authors': [], 'year': None, 'langs': {'he', 'arc'}, 'work_title': True, 'edition_specific': False, 'page_markers': False,
            'ed_info': '/'.join(n.get('categories') or [])[:200],
        }
        for t in (n['title'], n.get('heTitle')):
            if t:
                yield {**base, 'title': t}


LOADERS = {'wikisource': wikisource, 'wikisource_files': wikisource_files, 'gutenberg': gutenberg, 'tcp': tcp, 'openiti': openiti,
           'perseus': perseus, 'gretil': gretil, 'sefaria': sefaria}


def run(scratch, names, corpus=None):
    dl = f'{scratch}/dl'
    os.makedirs(f'{scratch}/matches', exist_ok=True)
    c = corpus or M.Corpus(f'{scratch}/books.jsonl.gz', f'{scratch}/authors.jsonl.gz')
    for name in names:
        best = {}
        n = 0
        for rec in LOADERS[name](dl):
            n += 1
            hits = []
            # 1. the same scan, by identifier (Wikisource file names carry IA ids)
            for sid in rec.get('scan_ids') or ():
                i = c.by_ia.get(sid) if sid in c.by_ia else c.by_source_id.get(sid)
                if i is not None:
                    hits.append((1.0, i, 'scan-id'))
            # 2. catalogue
            hits += c.match(rec, langs=rec.get('langs'))
            for s, i, why in hits:
                b = c.books[i]
                r2 = dict(rec, scan_match=(why == 'scan-id'))
                conf, basis = M.confidence(r2, b, rec['edition_specific'])
                row = {
                    'book_id': b['id'], **M.book_brief(b), 'source': rec['source'], 'source_id': rec['source_id'],
                    'url': rec['url'], 'source_title': rec['title'][:300], 'source_authors': rec.get('authors', [])[:4],
                    'source_year': rec.get('year'), 'match_method': why, 'title_score': s, 'confidence': conf,
                    'basis': basis, 'page_markers': rec['page_markers'],
                    **{k: rec[k] for k in ('catalogue_numbers', 'ed_info', 'uncorrected_ocr', 'ah_death', 'wiki', 'raw_path') if k in rec},
                }
                rank = ({'same-edition': 2, 'same-work': 1}[conf], why == 'scan-id', s)
                key = (b['id'], rec['source'])
                if key not in best or rank > best[key][0]:
                    best[key] = (rank, row)
        rows = [r for _, r in best.values()]
        with open(f'{scratch}/matches/{name}.jsonl', 'w') as f:
            for r in sorted(rows, key=lambda r: (r['source'], r['book_id'])):
                f.write(json.dumps(r, ensure_ascii=False) + '\n')
        print(name, 'records', n, 'matched books', len(rows), 'same-edition', sum(r['confidence'] == 'same-edition' for r in rows), flush=True)
    return c


if __name__ == '__main__':
    run(sys.argv[1], sys.argv[2:])
