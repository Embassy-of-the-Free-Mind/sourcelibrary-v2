"""#785 instrument 3, step 1: per-work catalogue lookups (no web search, no model).

For every sampled work, query keyless catalogue APIs by author (with LC name-authority variants) and title words,
and keep every English-language record returned, with its record id. A later step (judge) decides which records are
the same work.

Sources queried live, one work at a time (no bulk harvesting):
  - id.loc.gov names suggest2: the LC authorized heading and its variant forms (name variants only, no records kept)
  - Library of Congress catalogue, SRU (lx2.loc.gov:210/lcdb, MARCXML): author+title-words (the title index covers the
    240 uniform title, e.g. "Cour sainte. English"), author alone, or title words alone for anonymous works.
    English = MARC 008/35-37 'eng'.
  - Open Library search.json: author (and title words) with language:eng.
  - Library of Congress BIBFRAME works index (id.loc.gov/resources/works/suggest2, keyword search; --sources lcw).
    This REPLACED the SRU route for every work on 2026-11-24: under load the SRU proxy answered in ~4 s and reset
    connections in bursts (82 works in 6 min, 20+ h for the sample). The works index answers in 0.2-3 s, carries each
    work's languages (English = 'English' or 'mlang:eng'), contributors, dates and LCCN, and its keyword search covers
    the language, so "<surname> <forename> English" lists an author's English-language works.
HathiTrust, translation_catalogs and the staged Wikidata rows are matched locally by match_local.py.

PRIOR ART: scripts/translation-layer/ (phases 01-03 build translation_catalogs from LoC MARC/OL/Hathi dumps and match
at cluster level with a deterministic title scorer) — does not fit: it covers Latin only, matches by title score with no
same-work judgment, and we need a per-sampled-work lookup with record ids across seven languages.
scripts/analysis/siku-translation-census.mjs — Google Books via flash-lite, web-search based; not a catalogue instrument.

Usage: python3 -I harvest.py <sample-785.jsonl> <out-dir> [--workers 3] [--only LANG] [--sources lcw|ol|loc] [--merge]
Writes <out-dir>/harvest.jsonl (one row per work; resumable: keys already present are skipped).
"""
import json, sys, os, re, time, threading, unicodedata, urllib.request, urllib.parse, xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor

UA = 'SourceLibraryResearch/1.0 (translation census; catalogue lookups of sampled works)'
SAMPLE, OUT = sys.argv[1], sys.argv[2]
WORKERS = int(sys.argv[sys.argv.index('--workers') + 1]) if '--workers' in sys.argv else 3
ONLY = sys.argv[sys.argv.index('--only') + 1] if '--only' in sys.argv else None
# --sources loc|ol|all: LoC (with id.loc names) and Open Library run as two processes so the slow OL search
# (3-6 s a query, measured 2026-11-24) does not hold up LoC; --merge joins harvest-loc + harvest-ol into harvest.jsonl
SOURCES = sys.argv[sys.argv.index('--sources') + 1] if '--sources' in sys.argv else 'all'
os.makedirs(OUT, exist_ok=True)
HOUT = os.path.join(OUT, 'harvest.jsonl' if SOURCES == 'all' else f'harvest-{SOURCES}.jsonl')

class Rate:
    def __init__(self, per_s): self.gap = 1.0 / per_s; self.lock = threading.Lock(); self.next = 0.0
    def wait(self):
        with self.lock:
            now = time.time(); t = max(now, self.next); self.next = t + self.gap
        time.sleep(max(0, t - now))
RATES = {'lx2.loc.gov': Rate(2), 'id.loc.gov': Rate(3), 'openlibrary.org': Rate(2)}
# LoC's SRU proxy resets connections in bursts (measured 2026-11-23: 0.18 s resets, a retry a few seconds later
# succeeds); keep one connection open to it at a time and retry fast failures often.
SEMA = {'lx2.loc.gov': threading.Semaphore(1), 'id.loc.gov': threading.Semaphore(3), 'openlibrary.org': threading.Semaphore(3)}
FAILS = {'n': 0}

def get(url, tries=10):
    host = urllib.parse.urlparse(url).hostname
    for i in range(tries):
        RATES[host].wait()
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA})
            with SEMA[host]:
                with urllib.request.urlopen(req, timeout=60) as r: return r.read().decode('utf-8', 'replace')
        except Exception as e:
            err = str(e); FAILS['n'] += 1
            time.sleep(min(30, 2 * (i + 1)) * (4 if '429' in err else 1))
    return None

def fold(s):
    s = unicodedata.normalize('NFKD', s or '')
    return ''.join(c for c in s if not unicodedata.combining(c)).replace('ſ', 's').replace('æ', 'ae').replace('œ', 'oe')

STOP = set('''the and for with from that this which into upon unto also more than over under their there these those
le la les des une dans pour avec sont tome livre livres discours traicte traite traitte traicté sur par aux leur ses
il lo gli della delle degli dello nelle nella sopra con per che libro libri opera tutte dove come
el los las del una por con que para sobre libro libros tratado obra
der die das den dem des ein eine einer eines und von vom zum zur mit auf aus nach über wider sampt samt allen aller
het een van der den des ende met voor door ofte inde
de et in ad cum per pro sive seu atque quae quod qui libri liber libro opus opera tractatus tomus pars nova novus
omnia omnibus eius ejus suis ex ab sub super inter'''.split())

def title_words(title, n=3):
    t = fold(title).lower()
    t = re.split(r'[.:;(\[]| / ', t)[0] if len(t) > 40 else t
    ws = [w for w in re.findall(r"[a-z]{4,}", t) if w not in STOP]
    seen, out = set(), []
    for w in ws:
        if w not in seen: seen.add(w); out.append(w)
    # prefer the first distinctive words, longest first among the first eight
    head = out[:8]
    return sorted(head, key=lambda w: -len(w))[:n]

def split_author(a):
    a = re.sub(r'\(.*?\)', '', a or '').strip().strip(',')
    if not a: return None, None
    if ',' in a:
        s, f = a.split(',', 1); return s.strip(), f.strip()
    parts = a.split()
    return (parts[-1], ' '.join(parts[:-1])) if len(parts) > 1 else (a, '')

def name_variants(surname, forename):
    q = f'{surname}, {forename}' if forename else surname
    body = get('https://id.loc.gov/authorities/names/suggest2?' + urllib.parse.urlencode({'q': q, 'count': 5}))
    out = {'authorized': None, 'variants': [], 'uri': None}
    if not body: return out
    try: hits = json.loads(body).get('hits', [])
    except Exception: return out
    sf = fold(surname).lower(); fi = fold(forename or '')[:1].lower()
    for h in hits:
        labels = [h.get('aLabel') or ''] + list((h.get('more') or {}).get('variantLabels') or [])
        ok = False
        for lab in labels:
            s2, f2 = split_author(re.sub(r',?\s*\d{3,4}\??-.*$', '', lab))
            if s2 and fold(s2).lower() == sf and (not fi or fold(f2 or '')[:1].lower() == fi): ok = True; break
        if ok:
            out = {'authorized': h.get('aLabel'), 'variants': labels[1:][:12], 'uri': h.get('uri')}
            break
    return out

M = '{http://www.loc.gov/MARC21/slim}'
def sru(query, maxrec=50):
    if SOURCES == 'ol': return 'skip', []
    url = 'http://lx2.loc.gov:210/lcdb?' + urllib.parse.urlencode({'version': '1.1', 'operation': 'searchRetrieve', 'query': query,
                                                                  'maximumRecords': maxrec, 'recordSchema': 'marcxml'})
    body = get(url)
    if body is None: return None, []
    try: root = ET.fromstring(body)
    except Exception: return None, []
    n = root.find('{http://www.loc.gov/zing/srw/}numberOfRecords')
    recs = []
    for rec in root.iter(M + 'record'):
        cf = {c.get('tag'): c.text or '' for c in rec.findall(M + 'controlfield')}
        f008 = cf.get('008', '')
        lang = f008[35:38] if len(f008) >= 38 else ''
        df = {}
        for d in rec.findall(M + 'datafield'):
            txt = ' '.join((s.text or '') for s in d.findall(M + 'subfield') if s.get('code') not in ('6', '8', '0', '1', '2'))
            df.setdefault(d.get('tag'), []).append(txt.strip())
        langs041 = ' '.join(df.get('041', []))
        recs.append({'src': 'loc', 'id': 'lccn:' + (df.get('010', [''])[0].strip() or cf.get('001', '')), 'lc001': cf.get('001'), 'lang': lang,
                     'uniform': (df.get('240') or df.get('130') or [None])[0], 'title': (df.get('245') or [''])[0][:300],
                     'author': (df.get('100') or df.get('110') or [None])[0], 'imprint': ((df.get('264') or df.get('260') or [''])[0])[:160],
                     'year': f008[7:11] if len(f008) > 11 else None, 'lang041': langs041[:60], 'note500': ' | '.join(df.get('500', [])[:2])[:300]})
    return (int(n.text) if n is not None and n.text and n.text.isdigit() else None), recs

def lcw(qs, count=50):
    if SOURCES != 'lcw': return 'skip', []
    body = get('https://id.loc.gov/resources/works/suggest2?' + urllib.parse.urlencode({'q': qs, 'count': count, 'searchtype': 'keyword'}))
    if body is None: return None, []
    try: d = json.loads(body)
    except Exception: return None, []
    recs = []
    for h in d.get('hits', []):
        m = h.get('more') or {}
        langs = m.get('languages') or []
        recs.append({'src': 'lcw', 'id': 'lcw:' + str(h.get('token')), 'title': (h.get('aLabel') or '')[:300],
                     'variant_titles': [v[:150] for v in (m.get('varianttitles') or [])[:4]], 'author': '; '.join((m.get('contributors') or [])[:4])[:200],
                     'year': ', '.join((m.get('pubdates') or [])[:3]), 'langs': langs[:6], 'lccn': (m.get('identifiers') or [None])[0],
                     'subjects': '; '.join((m.get('subjects') or [])[:4])[:200], 'genres': (m.get('genres') or [])[:3],
                     'eng': any(x in ('English', 'mlang:eng') for x in langs)})
    return d.get('count'), recs

def ol(params):
    if SOURCES in ('loc', 'lcw'): return 'skip', []
    params = dict(params, fields='key,title,subtitle,author_name,first_publish_year,language,edition_count,publish_year', limit=params.get('limit', 50))
    body = get('https://openlibrary.org/search.json?' + urllib.parse.urlencode(params))
    if not body: return None, []
    try: d = json.loads(body)
    except Exception: return None, []
    recs = [{'src': 'ol', 'id': 'ol:' + x.get('key', ''), 'title': (x.get('title') or '') + ((': ' + x['subtitle']) if x.get('subtitle') else ''),
             'author': '; '.join(x.get('author_name') or [])[:200], 'year': x.get('first_publish_year'), 'langs': (x.get('language') or [])[:8],
             'en_years': sorted(set(x.get('publish_year') or []))[:6], 'editions': x.get('edition_count')} for x in d.get('docs', [])]
    return d.get('numFound'), recs

def q(s): return s.replace('"', ' ').strip()

def work_lookup(w):
    t0 = time.time()
    zh = w['lang'] == 'chinese'
    if zh:
        # Chinese: the catalogue key is the romanized title (LoC 240 "Shi tong. English"); author strings in the Zongmu
        # carry places and courtesy names, so the author is used only as a surname filter beside the title
        py = fold(w.get('author_pinyin') or '')
        surname, forename = (py.split()[0], ' '.join(py.split()[1:])) if py and not re.search(r'unknown|anonymous|bu zhu', py.lower()) else (None, None)
        kws = [x for x in fold(w.get('title_pinyin') or '').lower().split() if x][:5]
    else:
        surname, forename = split_author(w['author'])
        kws = title_words(w['title'])
    log = {'queries': []}
    recs = []
    names = {'authorized': None, 'variants': [], 'uri': None}
    surnames = []
    if surname:
        if not zh and SOURCES not in ('ol',): names = name_variants(surname, forename)
        surnames = [surname]
        for v in names['variants']:
            s2, _ = split_author(re.sub(r',?\s*\d{3,4}\??-.*$', '', v))
            if s2 and fold(s2).lower() not in [fold(x).lower() for x in surnames] and len(s2) > 2: surnames.append(s2)
        surnames = surnames[:4]
    def add(tag, n, rs):
        if n == 'skip': return
        log['queries'].append({'q': tag, 'n': n, 'eng': sum(1 for r in rs if r.get('lang') == 'eng' or r.get('eng') or 'eng' in (r.get('langs') or []))})
        recs.extend(rs)
    def by_author(rs, names_):
        ns = [fold(x).lower() for x in names_]
        return [r for r in rs if any(n in fold((r.get('author') or '') + ' ' + (r.get('title') or '')).lower() for n in ns)]
    if SOURCES == 'lcw':
        if zh:
            # the bare romanized title matches thousands of works (any two syllables); with 'English' the index
            # restricts to English-language works
            for kq in dict.fromkeys([' '.join(kws) + ' English', ''.join(kws) + ' English', ' '.join(kws)]):
                if kq.strip() and kq.strip() != 'English': n, rs = lcw(kq); add('lcw:' + kq, n, rs)
        elif surname:
            kq = ' '.join(kws[:2])
            heads = list(dict.fromkeys([surname] + surnames[1:2]))
            if kq:
                for s_ in heads: n, rs = lcw(f'{s_} {kq}'); add(f'lcw:{s_} {kq}', n, rs)
            fn = (forename or '').split()[0] if forename else ''
            for s_ in heads:
                qq = f'{s_} {fn} English'.replace('  ', ' '); n, rs = lcw(qq, 100); add('lcw:' + qq, n, by_author(rs, surnames))
        elif len(kws) >= 2:
            kq = ' '.join(kws); n, rs = lcw(kq); add('lcw:' + kq, n, rs)
            n, rs = lcw(kq + ' English'); add('lcw:' + kq + ' English', n, rs)
    elif zh:
        if kws:
            for kq in dict.fromkeys([' '.join(kws), ''.join(kws)]):
                qq = f'bath.title="{q(kq)}"'; n, rs = sru(qq, 100); add('loc:' + qq, n, rs)
            params = {'title': ' '.join(kws), 'language': 'eng', 'limit': 30}; n, rs = ol(params); add('ol:' + json.dumps(params, ensure_ascii=False), n, rs)
            params = {'title': ''.join(kws), 'language': 'eng', 'limit': 30}; n, rs = ol(params); add('ol:' + json.dumps(params, ensure_ascii=False), n, rs)
    elif surname:
        kq = ' '.join(kws[:2])
        if kq:
            for s_ in surnames[:3]:
                qq = f'bath.author="{q(s_)}" and bath.title="{q(kq)}"'; n, rs = sru(qq, 50); add('loc:' + qq, n, rs)
        head = names['authorized'] and re.sub(r',?\s*\d{3,4}\??-.*$', '', names['authorized']) or (f'{surname}, {forename}' if forename else surname)
        qq = f'bath.author="{q(head)}"'; n, rs = sru(qq, 100); add('loc:' + qq, n, by_author(rs, surnames))
        params = {'author': f'{forename} {surname}'.strip(), 'language': 'eng'}
        n, rs = ol(params); add('ol:' + json.dumps(params, ensure_ascii=False), n, by_author(rs, surnames))
        if kq:
            params = {'title': kq, 'author': surname, 'language': 'eng', 'limit': 30}; n, rs = ol(params); add('ol:' + json.dumps(params, ensure_ascii=False), n, rs)
    elif len(kws) >= 2:
        kq = ' '.join(kws)
        qq = f'bath.title="{q(kq)}"'; n, rs = sru(qq, 100); add('loc:' + qq, n, rs)
        params = {'title': kq, 'language': 'eng', 'limit': 30}; n, rs = ol(params); add('ol:' + json.dumps(params, ensure_ascii=False), n, rs)
    # keep English records only, deduplicated by id
    seen, keep = set(), []
    for r in recs:
        eng = r.get('lang') == 'eng' if r['src'] == 'loc' else r['eng'] if r['src'] == 'lcw' else 'eng' in (r.get('langs') or [])
        if not eng or r['id'] in seen: continue
        seen.add(r['id']); keep.append(r)
    return {'key': w['key'], 'lang': w['lang'], 'surname': surname, 'surnames': surnames, 'kws': kws, 'names': names,
            'queries': log['queries'], 'records': keep, 'secs': round(time.time() - t0, 1), 'date': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}

def merge():
    rows = {}
    for fn in ['harvest-lcw.jsonl', 'harvest-ol.jsonl']:
        p = os.path.join(OUT, fn)
        if not os.path.exists(p): continue
        for line in open(p):
            r = json.loads(line); k = r['key']
            cur = rows.get(k)
            part = fn[8:-6]
            if not cur: rows[k] = {**r, 'parts': [part]}; continue
            base = r if part == 'lcw' else cur
            other = cur if part == 'lcw' else r
            ids = {x['id'] for x in base['records']}
            rows[k] = {**base, 'queries': base['queries'] + other['queries'], 'records': base['records'] + [x for x in other['records'] if x['id'] not in ids],
                       'parts': sorted(set(cur['parts']) | {part})}
    full = [r for r in rows.values() if set(r['parts']) >= {'lcw', 'ol'}]
    with open(os.path.join(OUT, 'harvest-merged.jsonl'), 'w') as f:
        for r in full: f.write(json.dumps(r, ensure_ascii=False) + '\n')
    print('merged', len(full), 'of', len(rows))

def main():
    if '--merge' in sys.argv: return merge()
    done = set()
    for p in {HOUT, os.path.join(OUT, 'harvest.jsonl')}:
        if not os.path.exists(p): continue
        for line in open(p):
            try:
                r = json.loads(line)
                if all(q['n'] is not None for q in r['queries']): done.add(r['key'])
            except Exception: pass
    works = [json.loads(l) for l in open(SAMPLE)]
    todo = [w for w in works if w['key'] not in done and (not ONLY or w['lang'] == ONLY)]
    print(f'{len(todo)} to do, {len(done)} done', flush=True)
    lock = threading.Lock(); cnt = [0]
    f = open(HOUT, 'a')
    def run(w):
        try: r = work_lookup(w)
        except Exception as e: r = None; print('ERR', w['key'], e, flush=True)
        if r:
            with lock:
                f.write(json.dumps(r, ensure_ascii=False) + '\n'); f.flush(); cnt[0] += 1
                if cnt[0] % 50 == 0: print(time.strftime('%H:%M:%S'), cnt[0], flush=True)
    with ThreadPoolExecutor(WORKERS) as ex: list(ex.map(run, todo))
    f.close(); print('DONE', cnt[0], flush=True)

if __name__ == '__main__': main()
