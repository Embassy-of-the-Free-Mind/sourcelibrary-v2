# PRIOR ART: scripts/eval/persian-ganjoor/persian_align.py (Persian fold: MAP/FOLD/LETTERS, page_text) — Persian-first
# letter set and a sqlite Ganjoor reader; this is the Arabic fold ACDC describes (short vowels removed, kaf/yeh variants
# merged) plus an offset map back to the raw text, which persian_align does not keep and the line labels need (#1771).
"""Arabic-script fold shared by the ACDC pilot scripts (#1771).

fold(s) -> folded string of the 28 Arabic base letters. Harakat, tatweel, hamza on its own, digits, spaces and
punctuation are dropped. Alif variants go to ا; ى ئ ی go to ي; ک ڪ go to ك; ة ۀ ھ ہ ۃ go to ه; ؤ goes to و; and the
Persian letters گ پ چ ژ go to ك ب ج ز (the same folds as persian_align, but kept in Arabic codepoints).
fold_map(s) -> (folded, offsets): offsets[i] is the index in s of folded letter i, so a folded span maps back to the
raw text.
codes(folded) -> numpy uint8 array of letter codes 1..28 (the 7-gram hashes in census.py are exact: 7 x 5 bits).
"""
import re
import unicodedata

import numpy as np

LETTERS = "ابتثجحخدذرزسشصضطظعغفقكلمنهوي"
MAP = {
    "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ٲ": "ا", "ٳ": "ا",
    "ى": "ي", "ئ": "ي", "ی": "ي", "ې": "ي", "ێ": "ي",
    "ک": "ك", "ڪ": "ك", "گ": "ك", "ګ": "ك",
    "ة": "ه", "ۀ": "ه", "ھ": "ه", "ہ": "ه", "ۃ": "ه", "ە": "ه",
    "ؤ": "و", "ۆ": "و", "ۇ": "و",
    "پ": "ب", "چ": "ج", "ژ": "ز", "ڤ": "ف", "ڨ": "ق", "ڭ": "ك",
}
_TABLE = {ord(k): v for k, v in MAP.items()}
_KEEP = set(LETTERS)
_CODE = {c: i + 1 for i, c in enumerate(LETTERS)}
_CODE_TABLE = bytes(_CODE.get(chr(i), 0) for i in range(0x0600, 0x0700))


def fold(s):
    s = unicodedata.normalize("NFC", s or "").translate(_TABLE)
    return "".join(c for c in s if c in _KEEP)


def fold_map(s):
    """Folded letters plus, for each, its index in the raw string s (s must already be NFC)."""
    out, off = [], []
    for i, c in enumerate(s):
        c = MAP.get(c, c)
        if c in _KEEP:
            out.append(c)
            off.append(i)
    return "".join(out), np.asarray(off, dtype=np.int64)


def codes(folded):
    b = np.frombuffer(folded.encode("utf-16-le"), dtype=np.uint16) - 0x0600
    return np.frombuffer(_CODE_TABLE, dtype=np.uint8)[b]


def grams7(c):
    """Exact 7-gram codes (uint64) of a code array, one per start position."""
    n = len(c) - 6
    if n <= 0:
        return np.zeros(0, dtype=np.uint64)
    c = c.astype(np.uint64)
    g = np.zeros(n, dtype=np.uint64)
    for k in range(7):
        g |= c[k:k + n] << np.uint64(5 * k)
    return g


META_TAGS = re.compile(r"<(scan-quality|language|script|page-type|warning|meta|image-desc|note|vocab|summary|keywords)[^>]*>[\s\S]*?</\1>", re.I)
TAG = re.compile(r"</?[a-zA-Z][^>]*>")


def page_body(raw):
    """Stored read -> text with metadata blocks removed; margins and body both kept (the census retrieves either)."""
    raw = META_TAGS.sub(" ", raw or "")
    return TAG.sub(" ", raw)


OPENITI_HEADER_END = "#META#Header#End#"
MILESTONE = re.compile(r"ms\d+|PageV\d+P\d+|Page[A-Za-z]*\d+")


def openiti_body(raw):
    """OpenITI mARkdown -> the raw text after the header. Milestone and page tags stay in place (they are Latin, so
    fold drops them and raw offsets stay valid); clean_label removes them from a span for display."""
    i = raw.find(OPENITI_HEADER_END)
    return raw[i + len(OPENITI_HEADER_END):] if i >= 0 else raw


_MARKUP = re.compile(r"ms\d+|PageV\d+P\d+|~~|[#|%@$]+|\bms[A-Z]?\d*\b")


def clean_label(raw_span):
    """An OpenITI span as a reader sees it: milestones, page tags and mARkdown marks removed, whitespace collapsed."""
    return re.sub(r"\s+", " ", _MARKUP.sub(" ", raw_span)).strip()
