"""#1030: catalogue matching of typed-edition records to our books (title + author + date, language-gated).

PRIOR ART: scripts/eval/typed-refs-6012/match.mjs (surname + title tokens + year, then reading the
texts; DTA/CAMENA/EEBO only, books with stored OCR only); scripts/lib/name-equivalence.mjs
(sameNameForm: pairwise, too slow to run 571K x 100K, and it is JS — the variant expansion here uses
the authors thesaurus instead, which is what it reads for a book with author_id). This module is the
catalogue step only; matches are confirmed afterwards by comparing stored page text (confirm.py).

Run with `python3 -I`. Reads the scratch exports written by export-books.mjs.
"""
import gzip, json, math, re, unicodedata
from collections import Counter, defaultdict

# Our `language` names (the EDITION's language, language-fields.md) -> ISO 639-1/3 codes.
LANG = {
    'latin': 'la', 'german': 'de', 'english': 'en', 'french': 'fr', 'italian': 'it', 'spanish': 'es', 'dutch': 'nl',
    'greek': 'grc', 'ancient greek': 'grc', 'modern greek': 'el', 'hebrew': 'he', 'arabic': 'ar', 'persian': 'fa',
    'sanskrit': 'sa', 'sanskrita': 'sa', 'chinese': 'zh', 'classical chinese': 'zh', 'japanese': 'ja', 'korean': 'ko',
    'tibetan': 'bo', 'syriac': 'syc', 'coptic': 'cop', 'armenian': 'hy', 'danish': 'da', 'swedish': 'sv',
    'norwegian': 'no', 'portuguese': 'pt', 'polish': 'pl', 'russian': 'ru', 'tamil': 'ta', 'pali': 'pi',
    'urdu': 'ur', 'hindi': 'hi', 'ottoman turkish': 'ota', 'turkish': 'tr', 'czech': 'cs', 'hungarian': 'hu',
    'icelandic': 'is', "ge'ez": 'gez', 'geez': 'gez', 'ethiopic': 'gez', 'church slavonic': 'cu', 'old church slavonic': 'cu',
    'nahuatl': 'nah', 'welsh': 'cy', 'irish': 'ga', 'catalan': 'ca', 'middle english': 'en', 'old english': 'en',
    'aramaic': 'arc', 'judeo-arabic': 'jrb', 'yiddish': 'yi', 'bengali': 'bn', 'javanese': 'jv', 'mongolian': 'mn',
    'manchu': 'mnc', 'punjabi': 'pa', 'finnish': 'fi', 'romanian': 'ro', 'croatian': 'hr', 'slovenian': 'sl',
}
EQUIV = {'grc': {'grc', 'el'}, 'el': {'grc', 'el'}, 'he': {'he', 'arc'}, 'arc': {'he', 'arc'}, 'no': {'no', 'da', 'nb'}, 'da': {'da', 'no', 'nb'}}


def lang_codes(book):
    names = [book.get('language')] + list(book.get('languages') or [])
    out = set()
    for n in names:
        if not n:
            continue
        for part in re.split(r'[;,/]| and ', str(n).lower()):
            c = LANG.get(part.strip())
            if c:
                out |= EQUIV.get(c, {c})
    return out


FOLD = str.maketrans({'ſ': 's', 'æ': 'ae', 'œ': 'oe', 'ß': 'ss', 'ø': 'o', 'đ': 'd', 'ł': 'l', 'þ': 'th', 'ð': 'd', 'ı': 'i'})


def norm(s):
    s = unicodedata.normalize('NFKD', str(s or '').lower().translate(FOLD))
    s = ''.join(ch for ch in s if not unicodedata.combining(ch))
    s = s.replace('v', 'u').replace('j', 'i')
    return re.sub(r'[^\w]+', ' ', s).strip()


STOP = set(norm(w) for w in (
    'the of and in a an to for on with by from at as or his her their this that is be which into upon'
    ' de la le les des du et en un une sur par pour au aux dans ou avec'
    ' der die das des dem den und ein eine einer eines von vom zu zur zum im in mit auf aus fur uber nach bey bei oder'
    ' et in ad de cum ex ab per pro sub super sive seu siue vel ac atque quae qui quod quibus eius suis sua libri liber'
    ' libro libros tomus tomi pars partes opera omnia editio nova noua cura studio'
    ' il lo gli della delle dei degli di da del al alla nel nella con per che e'
    ' el los las y con por su sus del'
    ' het een van en der voor met op uit'
    ' book books works volume vol part first second third new edition'
    ' cap capitulum primus secundus tertius'
).split())
GENERIC_NAME = set(norm(w) for w in (
    'von van de der den la le du des di da del della dos das ibn bin ben al el abu saint sankt st sir lord'
    ' anonymous anon unknown various collective author auteur autor auctor ed editor hrsg'
    ' johannes ioannes johann jean john giovanni juan jan hans franciscus francois francesco georg george georgius'
    ' petrus pierre peter pietro paulus paul jacobus jacques james jakob guilielmus william wilhelm guillaume'
    ' carolus charles karl henricus henri heinrich henry thomas antonius antoine anton antonio andreas andre'
    ' christian christianus friedrich fridericus frederick ludwig ludovicus louis michael michel martin martinus'
    ' joseph josephus nicolaus nicolas nikolaus samuel daniel david gottfried philipp philippus philip robert'
    ' richard edward edmund matthaeus matthias caspar gaspard benedictus albertus albert marcus marc mark'
    ' lucius gaius caius quintus publius titus'
).split())


def tokens(s):
    return [t for t in norm(s).split() if len(t) >= 3 and t not in STOP and not t.isdigit()]


def name_keys(name):
    """The SURNAME-like tokens of a personal name: before the comma in "Surname, Forename", else the last
    distinctive token (a shared forename made Pluquet match Helvetius). Length >= 4, not a particle."""
    raw = re.sub(r'\(.*?\)|\b\d{3,4}\b.*$|\bd\.\s*$', '', str(name or ''))
    raw = re.sub(r'\b(sir|saint|st|lord|ed|hrsg|bp|abp|earl of|duke of)\b\.?', ' ', raw, flags=re.I)
    if ',' not in raw and re.search(r'\s+of\s+', raw):  # "Numenius of Apamea", "Lucian of Samosata": the name is before "of"
        raw = re.split(r'\s+of\s+', raw)[0]
        toks = norm(raw).split()
    elif ',' in raw:
        toks = norm(raw.split(',')[0]).split()
    else:
        toks = norm(raw).split()
        toks = toks[-1:] if len(toks) > 1 and toks[-1] not in GENERIC_NAME else toks
    out = {t for t in toks if len(t) >= 4 and t not in GENERIC_NAME and not t.isdigit()}
    if not out:  # "Albertus, Magnus": the surname slot holds a forename; take every distinctive token
        out = {t for t in norm(raw).split() if len(t) >= 4 and t not in GENERIC_NAME and not t.isdigit()}
    return out


def year_of(s):
    m = re.search(r'\b(1[0-9]{3}|[5-9][0-9]{2})\b', str(s or ''))
    return int(m.group(1)) if m else None


class Corpus:
    def __init__(self, books_path, authors_path):
        self.authors = {}
        self.author_by_qid = defaultdict(set)
        for l in gzip.open(authors_path, 'rt'):
            a = json.loads(l)
            self.authors[a['_id']] = a
            if a.get('wikidata_id'):
                self.author_by_qid[a['wikidata_id']].add(a['_id'])
        self.books = []
        self.by_name = defaultdict(list)
        self.by_title_tok = defaultdict(list)
        self.by_author_id = defaultdict(list)
        self.by_ia = {}
        self.by_source_id = {}
        df = Counter()
        for l in gzip.open(books_path, 'rt'):
            b = json.loads(l)
            i = len(self.books)
            b['_codes'] = lang_codes(b)
            b['_tt'] = set(tokens(b.get('title_raw') or b.get('title')) + tokens(b.get('title')))
            names = [b.get('author') or '']
            a = self.authors.get(b.get('author_id') or '')
            if a:
                names += [a['name']] + list(a.get('variants') or [])[:40]
                self.by_author_id[a['_id']].append(i)
            keys = set()
            for n in names:
                keys |= name_keys(n)
            b['_nk'] = keys
            for k in keys:
                self.by_name[k].append(i)
            for t in b['_tt']:
                df[t] += 1
            if b.get('ia'):
                self.by_ia[str(b['ia']).lower()] = i
            if b.get('source_id'):
                self.by_source_id[str(b['source_id']).lower()] = i
            self.books.append(b)
        n = len(self.books)
        self.idf = {t: math.log(n / (1 + c)) for t, c in df.items()}
        self.maxidf = math.log(n)
        # title-token index only for distinctive tokens (keeps memory and fan-out bounded)
        for i, b in enumerate(self.books):
            for t in b['_tt']:
                if df[t] <= 3000:
                    self.by_title_tok[t].append(i)
        self.df = df

    def tidf(self, t):
        return self.idf.get(t, self.maxidf)

    def title_score(self, src_tokens, book):
        """Share of the SOURCE title's weight found in our title (a short uniform title inside a long imprint title)."""
        st = set(src_tokens)
        if not st:
            return 0.0, 0
        shared = st & book['_tt']
        w = sum(self.tidf(t) for t in st)
        return (sum(self.tidf(t) for t in shared) / w if w else 0.0), len(shared)

    def candidates(self, author_names=(), author_qids=(), title=None, title_only=False, max_fanout=20000):
        cand = set()
        for q in author_qids or ():
            for aid in self.author_by_qid.get(q, ()):
                cand.update(self.by_author_id.get(aid, ()))
        for n in author_names or ():
            for k in name_keys(n):
                lst = self.by_name.get(k, ())
                if len(lst) <= max_fanout:
                    cand.update(lst)
        if title_only and title:
            toks = sorted(set(tokens(title)), key=lambda t: self.df.get(t, 0))[:3]
            for t in toks:
                cand.update(self.by_title_tok.get(t, ()))
        return cand

    def match(self, rec, min_score=0.6, title_only_min=0.85, langs=None, top=3):
        """rec: {title, authors:[...], author_qids:[...], year, lang (iso), title_only: bool}. Returns [(score, i, why)]."""
        st = tokens(rec.get('title'))
        if not st:
            return []
        title_only = rec.get('title_only') or not (rec.get('authors') or rec.get('author_qids'))
        cand = self.candidates(rec.get('authors'), rec.get('author_qids'), rec.get('title'), title_only=title_only)
        need = langs if langs is not None else ({rec['lang']} if rec.get('lang') else None)
        out = []
        src_keys = set()
        for n in rec.get('authors') or ():
            src_keys |= name_keys(n)
        nst = len(set(st))
        if nst < 2 and self.df.get(st[0], 0) > 40 and not rec.get('scan_ids'):
            return []  # one common word ("Diwan", "Hadith", "Opera") cannot name a work
        for i in cand:
            b = self.books[i]
            if need and not (b['_codes'] & need):
                continue
            if rec.get('fname'):  # a file name carries the author too: score the title on the rest
                stb = [t for t in st if t not in b['_nk']]
                s, k = self.title_score(stb, b) if len(stb) >= 2 else (0.0, 0)
            else:
                s, k = self.title_score(st, b)
            author_ok = bool(src_keys & b['_nk']) or any(i in self.by_author_id.get(a, ()) for q in rec.get('author_qids') or () for a in self.author_by_qid.get(q, ()))
            if author_ok:
                if s < min_score or k < min(2, len(set(st))):
                    continue
            elif rec.get('work_title') and nst >= 2:
                # a canonical work title ("Matsya Purana", "Sefer Yetzirah"): every distinctive word in our title
                if s < 0.999 or k < 2:
                    continue
            else:
                if nst < 3 or s < max(title_only_min, 0.9) or k < 3:
                    continue
            out.append((round(s, 3), i, 'author+title' if author_ok else 'title-only'))
        out.sort(key=lambda x: (-x[0], x[1]))
        return out[:top]


def book_brief(b):
    return {k: b.get(k) for k in ('id', 'title', 'author', 'year', 'language', 'ms', 'live', 'held', 'visible', 'pages_count', 'pages_ocr', 'provider', 'work_id')}


def confidence(rec, b, edition_specific):
    """same-edition (catalogue): the record is one printed edition and our date equals it; same-work otherwise."""
    if rec.get('scan_match'):
        return 'same-edition', 'same scan identifier'
    if edition_specific and rec.get('year') and b.get('year') and rec['year'] == b['year']:
        return 'same-edition', f"edition year {rec['year']} = ours"
    if edition_specific and rec.get('year') and b.get('year') and abs(rec['year'] - b['year']) <= 1:
        return 'same-work', f"year {rec['year']} vs ours {b['year']} (reissue or misdated?)"
    return 'same-work', 'catalogue: author + title' + (f"; years {rec.get('year')} vs {b.get('year')}" if rec.get('year') or b.get('year') else '')
