#!/usr/bin/env python3
"""#1030 confirm step: is a catalogue match the same text? Read our stored OCR for up to 8 interior
pages and look for each page in the typed edition by word-4-gram containment. $0, no model call.

PRIOR ART: scripts/eval/typed-refs-6012/align.mjs (k-gram offset voting over a locally ingested
corpus; it needs the whole corpus downloaded and parsed, which this survey does not do for 8 sources)
and 2026-11-25-typed-gt-845 (anchors agreed by two reads, span confirmed by eye: that is the alignment
step, out of scope here). This only answers "is the edition's text the text on our pages", per book.

    python3 -I confirm.py SCRATCH SOURCE [N=12] [SEED=1030]
Writes SCRATCH/confirm/<SOURCE>.jsonl (scores only; the edition text stays in SCRATCH/cache).
A page is FOUND at containment >= 0.2 (share of its word 4-grams present in the edition text); a book
is CONFIRMED when at least 2 pages, or half its tested pages, are found.
"""
import gzip, hashlib, json, os, random, re, subprocess, sys, time, urllib.parse, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import match_lib as M  # noqa: E402

UA = 'SourceLibrary typed-edition survey (https://sourcelibrary.org)'
HERE = os.path.dirname(os.path.abspath(__file__))
FOUND, LAST = 0.2, {}


def fetch(url, cache, binary=False, polite=1.0):
    os.makedirs(os.path.dirname(cache), exist_ok=True)
    if os.path.exists(cache):
        return open(cache, 'rb').read()
    host = urllib.parse.urlparse(url).netloc
    wait = LAST.get(host, 0) + polite - time.time()
    if wait > 0:
        time.sleep(wait)
    data = b''
    for attempt in range(2):  # a source that refuses twice is recorded as unreachable
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=90) as r:
                data = r.read()
            break
        except Exception as e:  # noqa: BLE001
            print('  fetch failed', attempt, url[:120], e, file=sys.stderr)
            time.sleep(4)
    LAST[host] = time.time()
    if data:
        open(cache, 'wb').write(data)
    return data


def strip_xml(s):
    s = re.sub(r'<teiHeader.*?</teiHeader>', ' ', s, flags=re.S)
    s = re.sub(r'<(note|fw)\b.*?</\1>', ' ', s, flags=re.S)
    return re.sub(r'<[^>]+>', ' ', s)


WS_NS = {}


def ws_page_ns(wiki, cache):
    if wiki not in WS_NS:
        d = json.loads(fetch(f'https://{wiki}.wikisource.org/w/api.php?action=query&meta=proofreadinfo|siteinfo&siprop=namespaces&format=json', f'{cache}/ws-{wiki}-ns.json') or b'{}')
        pid = d['query']['proofreadnamespaces']['page']['id']
        WS_NS[wiki] = d['query']['namespaces'][str(pid)]['*']
    return WS_NS[wiki]


def wikisource_text(row, nums, cache):
    """Proofread Page: texts around our page numbers (same scan => same numbers), plus 50 spread pages."""
    m = re.match(r'https://([a-z-]+)\.wikisource\.org/wiki/[^:]+:(.*)$', row['url'])
    wiki, fname = m.group(1), urllib.parse.unquote(m.group(2)).replace('_', ' ')
    ns = ws_page_ns(wiki, cache)
    api = f'https://{wiki}.wikisource.org/w/api.php'
    info = json.loads(fetch(f'{api}?action=query&prop=imageinfo&iiprop=size&format=json&titles=' + urllib.parse.quote('File:' + fname), f'{cache}/ws/{hashlib.md5(fname.encode()).hexdigest()}-info.json') or b'{}')
    pc = 0
    for p in info.get('query', {}).get('pages', {}).values():
        pc = (p.get('imageinfo') or [{}])[0].get('pagecount') or 0
    want = set()
    for n in nums:
        want |= {k for k in range(n - 6, n + 7) if k >= 1 and (not pc or k <= pc)}
    if pc:
        want |= {max(1, round((j + 0.5) * pc / 50)) for j in range(50)}
    texts = {}
    want = sorted(want)
    for j in range(0, len(want), 50):
        chunk = want[j:j + 50]
        titles = '|'.join(f'{ns}:{fname}/{k}' for k in chunk)
        key = hashlib.md5(titles.encode()).hexdigest()
        d = json.loads(fetch(f'{api}?action=query&prop=revisions&rvprop=content&rvslots=main&format=json&formatversion=2&titles=' + urllib.parse.quote(titles), f'{cache}/ws/{key}.json') or b'{}')
        for p in d.get('query', {}).get('pages', []):
            if p.get('missing') or not p.get('revisions'):
                continue
            k = int(p['title'].rsplit('/', 1)[1])
            t = p['revisions'][0]['slots']['main']['content']
            t = re.sub(r'<noinclude>.*?</noinclude>', ' ', t, flags=re.S)
            texts[k] = re.sub(r'\{\{[^{}]*\}\}|<[^>]+>|\[\[[^\]|]*\|?|\]\]', ' ', t)
    # coverage: how much of the edition we fetched (a different scan is only partly sampled)
    texts['_coverage'] = (len(texts) / pc) if pc else None
    return texts


def edition_text(row, nums, cache):
    """{page_or_0: text}. Page keys only where the source has pages we fetched by number."""
    s, sid = row['source'], row['source_id']
    if s == 'gutenberg':
        b = fetch(f'https://gutenberg.pglaf.org/cache/epub/{sid}/pg{sid}.txt', f'{cache}/gutenberg/{sid}.txt')
        return {0: b.decode('utf-8', 'replace')}
    if s in ('eebo-tcp', 'ecco-tcp', 'evans-tcp'):
        b = fetch(f'https://raw.githubusercontent.com/textcreationpartnership/{sid}/master/{sid}.xml', f'{cache}/tcp/{sid}.xml')
        return {0: strip_xml(b.decode('utf-8', 'replace'))}
    if s == 'openiti':
        b = fetch(row['url'], f"{cache}/openiti/{hashlib.md5(row['url'].encode()).hexdigest()}.txt")
        return {0: b.decode('utf-8', 'replace')}
    if s == 'wikisource':
        return wikisource_text(row, nums, cache)
    fn = FETCHERS.get(s)
    return fn(row, nums, cache) if fn else {}


def perseus_text(row, nums, cache):
    rp = row.get('raw_path') or ''
    b = fetch(f'https://raw.githubusercontent.com/{rp}', f"{cache}/perseus/{hashlib.md5(rp.encode()).hexdigest()}.xml")
    return {0: strip_xml(b.decode('utf-8', 'replace'))}


def gretil_text(row, nums, cache):
    b = fetch(row['url'], f"{cache}/gretil/{row['source_id']}.xml")
    return {0: strip_xml(b.decode('utf-8', 'replace'))}


def sefaria_text(row, nums, cache):
    t = row['source_id']
    b = fetch(f"https://www.sefaria.org/download/version/{urllib.parse.quote(t + ' - he - merged.txt')}", f"{cache}/sefaria/{hashlib.md5(t.encode()).hexdigest()}.txt")
    return {0: b.decode('utf-8', 'replace')}


FETCHERS = {'perseus': perseus_text, 'first1k-greek': perseus_text, 'gretil': gretil_text, 'sefaria': sefaria_text}


HAN = re.compile(r'[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\U00020000-\U0002ffff]')


DEVA = re.compile(r'[\u0900-\u097f]')
_V = dict(zip('अआइईउऊऋॠऌएऐओऔ', ['a', 'ā', 'i', 'ī', 'u', 'ū', 'ṛ', 'ṝ', 'ḷ', 'e', 'ai', 'o', 'au']))
_M = dict(zip('ािीुूृॄॢेैोौ', ['ā', 'i', 'ī', 'u', 'ū', 'ṛ', 'ṝ', 'ḷ', 'e', 'ai', 'o', 'au']))
_C = dict(zip('कखगघङचछजझञटठडढणतथदधनपफबभमयरलवशषसहळ',
              'k kh g gh ṅ c ch j jh ñ ṭ ṭh ḍ ḍh ṇ t th d dh n p ph b bh m y r l v ś ṣ s h ḷ'.split()))


def deva_to_iast(t):
    """Devanagari -> IAST, enough to compare our Devanagari OCR with GRETIL's romanized TEI."""
    out, i = [], 0
    while i < len(t):
        ch = t[i]
        if ch in _C:
            out.append(_C[ch])
            nx = t[i + 1] if i + 1 < len(t) else ''
            if nx == '\u093c':  # nukta
                i += 1
                nx = t[i + 1] if i + 1 < len(t) else ''
            if nx == '\u094d':
                i += 1
            elif nx in _M:
                out.append(_M[nx])
                i += 1
            else:
                out.append('a')
        elif ch in _V:
            out.append(_V[ch])
        elif ch == 'ं':
            out.append('ṃ')
        elif ch == 'ः':
            out.append('ḥ')
        elif ch == 'ँ':
            out.append('m')
        elif ch == 'ऽ':
            out.append("'")
        elif '\u0966' <= ch <= '\u096f':
            out.append(str(ord(ch) - 0x966))
        elif ch in '।॥':
            out.append(' / ')
        else:
            out.append(ch)
        i += 1
    return ''.join(out)


def indic_grams(text, n=12):
    """Sanskrit: word division differs between prints and e-texts (sandhi, compounds), so compare
    letters only — character 12-grams of the deaccented romanization, spaces removed."""
    if DEVA.search(text):
        text = deva_to_iast(text)
    t = re.sub(r'[^a-z]', '', M.norm(text).replace(' ', ''))
    return {t[i:i + n] for i in range(len(t) - n + 1)}


def grams(text, n=4, indic=False):
    if indic:
        return indic_grams(text)
    han = HAN.findall(text)
    if len(han) > 0.3 * max(1, len(re.findall(r'\w', text))):  # CJK: character 4-grams of Han/kana
        return {''.join(han[i:i + n]) for i in range(len(han) - n + 1)}
    w = M.norm(text).split()
    return {' '.join(w[i:i + n]) for i in range(len(w) - n + 1)}


def score_book(row, pages, cache):
    nums = [p['n'] for p in pages]
    ed = edition_text(row, nums, cache)
    coverage = ed.pop('_coverage', 1.0) if isinstance(ed, dict) else 1.0
    if not ed or not any(len(t) > 200 for t in ed.values()):
        # Wikisource: the Index exists but no page is transcribed — not a typed edition (yet)
        return {'verdict': 'no-typed-text' if row['source'] == 'wikisource' else 'edition-unreachable', 'pages_tested': len(pages)}
    allg = set()
    pageg = {}
    indic = row['source'] == 'gretil'
    for k, t in ed.items():
        g = grams(t, indic=indic)
        allg |= g
        if k:
            pageg[k] = g
    res = []
    for p in pages:
        g = grams(p['text'], indic=indic)
        if len(g) < 20:
            continue
        c = len(g & allg) / len(g)
        best = None
        if pageg:
            sc = sorted(((len(g & pg) / len(g), k) for k, pg in pageg.items()), reverse=True)
            if sc and sc[0][0] >= FOUND:
                best = {'ed_page': sc[0][1], 'c': round(sc[0][0], 3), 'offset': sc[0][1] - p['n']}
        res.append({'n': p['n'], 'containment': round(c, 3), **({'best_page': best} if best else {})})
    found = sum(r['containment'] >= FOUND for r in res)
    tested = len(res)
    verdict = 'confirmed' if tested and (found >= 2 or found >= tested / 2) else ('not-found' if tested else 'no-usable-ocr')
    if verdict == 'not-found' and coverage is not None and coverage < 0.5 and not any(r.get('best_page') for r in res):
        verdict = 'inconclusive'  # only part of a different scan was fetched; the page may be in the rest
    offs = [r['best_page']['offset'] for r in res if 'best_page' in r]
    page_aligned = bool(offs) and max(set(offs), key=offs.count) is not None and offs.count(max(set(offs), key=offs.count)) >= max(2, len(offs) // 2)
    return {'verdict': verdict, 'pages_tested': tested, 'pages_found': found, 'pages': res, 'edition_coverage': coverage and round(coverage, 3),
            'page_offset': (max(set(offs), key=offs.count) if page_aligned else None)}


def main(scratch, source, n=12, seed=1030):
    rows = [json.loads(l) for l in open(f'{scratch}/matches/{source}.jsonl')]
    with_ocr = [r for r in rows if (r.get('pages_ocr') or 0) > 0]
    rnd = random.Random(seed)
    sample = rnd.sample(with_ocr, min(n, len(with_ocr)))
    os.makedirs(f'{scratch}/confirm', exist_ok=True)
    ids = [r['book_id'] for r in sample]
    inp, outp = f'{scratch}/confirm/{source}.ids.json', f'{scratch}/confirm/{source}.pages.json'
    json.dump(ids, open(inp, 'w'))
    subprocess.run(['node', '--env-file=/root/sourcelibrary/.env.production.local', f'{HERE}/dump-pages.mjs', inp, outp, '8'], check=True)
    pages = json.load(open(outp))
    out = []
    for r in sample:
        res = score_book(r, pages.get(r['book_id'], []), f'{scratch}/cache')
        row = {k: r[k] for k in ('book_id', 'title', 'language', 'source', 'source_id', 'url', 'confidence', 'match_method', 'title_score')}
        row['source_title'] = r.get('source_title')
        out.append({**row, **res})
        print(f"  {res['verdict']:20s} {res.get('pages_found', '-')}/{res.get('pages_tested', '-')} off={res.get('page_offset')} {r['confidence'][:9]} | {r['title'][:50]} || {r['source_title'][:40]}", flush=True)
    with open(f'{scratch}/confirm/{source}.jsonl', 'w') as f:
        for o in out:
            f.write(json.dumps(o, ensure_ascii=False) + '\n')
    judged = [o for o in out if o['verdict'] in ('confirmed', 'not-found')]
    conf = sum(o['verdict'] == 'confirmed' for o in judged)
    print(source, 'matched', len(rows), 'with OCR', len(with_ocr), 'sampled', len(sample), 'judged', len(judged), 'confirmed', conf)


if __name__ == '__main__':
    a = sys.argv[1:]
    main(a[0], a[1], int(a[2]) if len(a) > 2 else 12, int(a[3]) if len(a) > 3 else 1030)
