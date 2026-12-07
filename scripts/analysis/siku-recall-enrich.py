#!/usr/bin/env python3
"""
Siku census (#784) recall test for title and name variants: a seeded 200 of the works the main pass read as
untranslated, re-searched with an ENRICHED card. Older translations (Legge, Beal, Hirth, Giles, the Chinese
Repository) are catalogued under Wade-Giles or their own romanisations, and English titles are often descriptive,
so a pinyin-only card can miss them. The card adds:
  - title and author in Wade-Giles (deterministic, pypinyin Style.WADEGILES; author surname readings as the frame);
  - the author's 字/號 and the work's other titles (一名, 又名, 一作 ...) parsed from the Zongmu notice;
  - the Siku category in English.
The share of the 200 that the enriched read turns positive is a recall correction for the whole sample.

PRIOR ART: scripts/analysis/siku-census-sample.mjs (the blind card this extends; it has no variant fields) and
siku-zongmu-frame.py (surname table reused from it); no Wade-Giles or 字/號 helper exists elsewhere in scripts/.

Usage: <venv>/python -I scripts/analysis/siku-recall-enrich.py <dir of j001..j200.txt> [--n 200] [--seed 784]
  reads eval-data/siku-census-784/{siku-blind.json, siku-final-verdicts.jsonl}; writes siku-recall-blind.json.
"""
import json, os, random, re, sys
from pypinyin import lazy_pinyin, Style

SRC = sys.argv[1]
arg = lambda k, d: sys.argv[sys.argv.index(f'--{k}') + 1] if f'--{k}' in sys.argv else d
N, SEED = int(arg('n', 200)), int(arg('seed', 784))
DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'eval-data', 'siku-census-784')

# Surname readings as in siku-zongmu-frame.py, here in Wade-Giles.
SUR_WG = {'曾': 'Tseng', '單': 'Shan', '樂': 'Yüeh', '解': 'Hsieh', '查': 'Cha', '區': 'Ou', '仇': 'Ch\'iu', '繆': 'Miao',
          '種': 'Ch\'ung', '蓋': 'Ko', '祭': 'Chai', '翟': 'Chai', '沈': 'Shen', '葉': 'Yeh', '尉遲': 'Yü-ch\'ih',
          '歐陽': 'Ou-yang', '司馬': 'Ssu-ma', '諸葛': 'Chu-ko', '上官': 'Shang-kuan', '皇甫': 'Huang-fu', '長孫': 'Chang-sun',
          '令狐': 'Ling-hu', '宇文': 'Yü-wen', '耶律': 'Yeh-lü', '完顏': 'Wan-yen', '夏侯': 'Hsia-hou', '公孫': 'Kung-sun'}

def wg(s):
    return [x.replace('v', 'ü') for x in lazy_pinyin(s, style=Style.WADEGILES)]

def title_wg(t):
    return ' '.join(x.capitalize() for x in wg(t) if x.strip())

def author_wg(a):
    sur = next((a[:2] for k in [a[:2]] if k in SUR_WG), None) or a[0]
    s = SUR_WG.get(sur) or wg(sur)[0].capitalize()
    rest = wg(a[len(sur):])
    return f"{s} {'-'.join(rest).capitalize()}".strip() if len(rest) <= 2 else ' '.join([s] + [x.capitalize() for x in rest])

CLASS_EN = {'易': 'Book of Changes', '書類': 'Book of Documents', '詩類': 'Book of Odes', '禮': 'Rites', '春秋': 'Spring and Autumn Annals',
            '孝經': 'Classic of Filial Piety', '五經總義': 'general works on the Five Classics', '四書': 'Four Books', '樂類': 'music',
            '小學': 'philology (scripts, phonology, glosses)', '正史': 'standard histories', '編年': 'chronicles',
            '紀事本末': 'topical histories', '別史': 'unofficial histories', '雜史': 'miscellaneous histories',
            '詔令奏議': 'edicts and memorials', '傳記': 'biographies', '史鈔': 'historical excerpts', '載記': 'records of regional states',
            '時令': 'seasonal observances', '地理': 'geography and local gazetteers', '職官': 'official posts',
            '政書': 'institutions and administration', '目錄': 'bibliographies and epigraphy', '史評': 'historical criticism',
            '儒家': 'Confucian thinkers', '兵家': 'military treatises', '法家': 'Legalists', '農家': 'agriculture', '醫家': 'medicine',
            '天文算法': 'astronomy and mathematics', '術數': 'divination and numerology', '藝術': 'arts (painting, calligraphy, music, games)',
            '譜錄': 'catalogues of objects (tools, plants, food)', '雜家': 'miscellaneous writers', '類書': 'encyclopaedias',
            '小說家': 'anecdotes and tales', '釋家': 'Buddhism', '道家': 'Daoism', '楚辭': 'Chuci (Songs of the South)',
            '別集': "an individual author's collected works", '總集': 'anthologies', '詩文評': 'literary criticism',
            '詞曲': 'ci lyrics and dramatic songs'}
PART_EN = {'經': 'Classics', '史': 'Histories', '子': 'Masters', '集': 'Collections'}

def strip(s):  # as siku-zongmu-frame.py
    s = re.sub(r'\{\{\*\|.*', '', s)
    for _ in range(4):
        s = re.sub(r'\{\{(?:WavyBookMark|ProperNoun|PN|專名號|書名號)\|([^{}]*)\}\}', r'\1', s)
        s = re.sub(r'\[\[(?:[^\]|]*\|)?([^\]]*)\]\]', r'\1', s)
        s = re.sub(r'-\{([^}]*)\}-', r'\1', s)
    s = re.sub(r'\{\{[^{}]*\}\}', '', s); s = re.sub(r'<[^>]+>', '', s)
    return s.strip()

def tiyao(w):
    lines = open(os.path.join(SRC, f"j{w['juan']:03d}.txt"), encoding='utf-8').read().split('\n')
    for i, ln in enumerate(lines):
        m = re.match(r'^===([^=].*?)===\s*$', ln)
        if m and re.sub(r'[《》〈〉]', '', re.split(r'[•·]', strip(m.group(1)))[0]).strip() == w['title_zh']:
            return next((strip(l) for l in lines[i + 1:i + 8] if strip(l) and not strip(l).startswith('=')), '')
    return ''

def names(body, author):
    out = []
    if author:
        at = body.find(author)
        seg = body[at:at + 60] if at >= 0 else body[:80]
        for k, pat in (('字', r'字([^\s，,。；、]{1,3}?)[，,。；、號]'), ('號', r'(?:自號|號)([^\s，,。；、]{2,6}?)[，,。；、]')):
            m = re.search(pat, seg)
            if m: out.append(f'{k} {m.group(1)}')
    return out

def alt_titles(body, title):
    t = set()
    for m in re.finditer(r'(?:一名|又名|亦名|一作|或作|原名|本名|舊名|亦曰|一曰)《?([^，。；》《、\s]{2,14})》?', body):
        v = m.group(1)
        if v != title: t.add(v)
    return sorted(t)[:4]

blind = json.load(open(os.path.join(DIR, 'siku-blind.json'), encoding='utf-8'))
final = {}
for l in open(os.path.join(DIR, 'siku-final-verdicts.jsonl'), encoding='utf-8'):
    if l.strip():
        r = json.loads(l); final[r['key']] = r
pool = [w for w in blind['works'] if (final.get(w['key']) or {}).get('final') == 'not_found' and not (final[w['key']].get('tag') == 'partial')]
draw = sorted(random.Random(SEED).sample(pool, N), key=lambda w: w['key'])
works = []
for w in draw:
    body = tiyao(w)
    e = dict(w)
    e['title_wade_giles'] = title_wg(w['title_zh'])
    if w.get('author_zh'): e['author_wade_giles'] = author_wg(w['author_zh'])
    e['author_style_names'] = names(body, w.get('author_zh'))
    e['alt_titles'] = alt_titles(body, w['title_zh'])
    c = re.sub(r'類$', '', re.sub(r'[○《》\s]', '', w.get('class') or ''))  # exact class match ('類書類' must not hit '書類')
    cls = next((v for k, v in CLASS_EN.items() if k.rstrip('類') == c), None)
    e['category_en'] = f"{PART_EN.get(w.get('part'), '?')} · {cls or w.get('class')}"
    works.append(e)
json.dump({'issue': '#784', 'seed': SEED, 'pool': len(pool), 'n': len(works), 'frame_n': blind['frame_n'],
           'note': 'recall test: seeded draw of main-pass untranslated (not partial) works, enriched card', 'works': works},
          open(os.path.join(DIR, 'siku-recall-blind.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(f"pool {len(pool)} → drew {len(works)}; with 字/號 {sum(bool(w['author_style_names']) for w in works)}; "
      f"with alt titles {sum(bool(w['alt_titles']) for w in works)}; class unmapped {sum(bool(re.search(r'[\u4e00-\u9fff]', w['category_en'])) for w in works)}")
