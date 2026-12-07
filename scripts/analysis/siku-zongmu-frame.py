#!/usr/bin/env python3
"""
Siku Quanshu Zongmu frame (#784): every entry of the 四庫全書總目提要, from the 200 juan pages of
zh.wikisource (wikitext, action=raw), with title, juan count, source copy, part (經史子集), class (類),
copied vs 存目, the opening clause of the tiyao (which names dynasty and author), dynasty, author, pinyin.

PRIOR ART: scripts/analysis/siku-translation-census.mjs + siku-denominator.json — the June census over
the 58 Wikidata works with an English label; it has no frame of the whole Zongmu, so it cannot be sampled.

Usage:
  python3 -I scripts/analysis/siku-zongmu-frame.py <dir of j001.txt..j200.txt> <out frame.json>
  (fetch: curl -A <UA> -G https://zh.wikisource.org/w/index.php --data-urlencode "title=四庫全書總目提要/卷NNN" --data action=raw)
Needs pypinyin (a venv in $JOB_SCRATCH; it is not a repo dependency).
Asserts 10,254 entries in all (published: 3,461 copied + 6,793 存目, ±1%).
"""
import json, re, sys, os
from pypinyin import lazy_pinyin

SRC, OUT = sys.argv[1], sys.argv[2]

def strip(s):
    s = re.sub(r'\{\{\*\|.*', '', s)                                  # source copy note (handled separately)
    for _ in range(4):
        s = re.sub(r'\{\{(?:WavyBookMark|ProperNoun|PN|專名號|書名號)\|([^{}]*)\}\}', r'\1', s)
        s = re.sub(r'\[\[(?:[^\]|]*\|)?([^\]]*)\]\]', r'\1', s)
        s = re.sub(r'-\{([^}]*)\}-', r'\1', s)
    s = re.sub(r'\{\{[^{}]*\}\}', '', s)
    s = re.sub(r'<[^>]+>', '', s)
    return s.strip()

CN = {'一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9}
# Dynasty prefixes as the Zongmu writes them (longest first). 國朝 = Qing.
DYN = ['國朝', '後漢', '前漢', '東漢', '西漢', '東晉', '西晉', '北魏', '後魏', '東魏', '西魏', '北齊', '北周', '後周', '南齊',
       '後唐', '南唐', '後晉', '後梁', '後蜀', '前蜀', '吳越', '五代', '劉宋', '南宋', '北宋', '蕭梁',
       '周', '秦', '漢', '魏', '吳', '蜀', '晉', '宋', '齊', '梁', '陳', '隋', '唐', '遼', '金', '元', '明']
GROUP = {'國朝': 'Qing', '明': 'Ming', '元': 'Song-Yuan', '宋': 'Song-Yuan', '南宋': 'Song-Yuan', '北宋': 'Song-Yuan',
         '遼': 'Song-Yuan', '金': 'Song-Yuan'}
ORDER = {'周': 1, '秦': 2, '漢': 3, '前漢': 3, '西漢': 3, '後漢': 3, '東漢': 3, '魏': 4, '吳': 4, '蜀': 4, '晉': 5, '西晉': 5, '東晉': 5,
         '劉宋': 6, '南齊': 6, '齊': 6, '梁': 6, '蕭梁': 6, '陳': 6, '北魏': 6, '後魏': 6, '東魏': 6, '西魏': 6, '北齊': 6, '北周': 6,
         '後周': 6, '隋': 7, '唐': 8, '五代': 9, '後唐': 9, '南唐': 9, '後晉': 9, '後梁': 9, '後蜀': 9, '前蜀': 9, '吳越': 9,
         '宋': 10, '北宋': 10, '南宋': 10, '遼': 10, '金': 10, '元': 11, '明': 12, '國朝': 13}
VERB = r'(?:奉敕撰|奉勅撰|等撰|同撰|撰|編|輯|註|注|集|述|著|纂|錄|譯|選|刪定|校|訂|疏|評|傳|解|錄)'

def author_of(lead):
    """lead = first sentence of the tiyao. Returns (dynasty, author, attributed)."""
    t = lead
    attributed = False
    m = re.match(r'^(?:舊本|舊)?題(?:曰)?「?', t)
    if m and m.end() > 0:
        attributed = True; t = t[m.end():]
    t = t.lstrip('「')
    for d in DYN:
        if t.startswith(d):
            rest = t[len(d):]
            m2 = re.match(r'^([^，。、；「」（）]{1,12}?)' + VERB, rest)
            return d, (m2.group(1) if m2 else None), attributed
    for d in DYN:
        m3 = re.search('(?:^|[，、；」“”"])' + d + r'([^，。、；「」（）“”]{1,6}?)' + VERB, t)
        if m3 and d != '宋' or m3 and not re.search(r'[宋]$', t[:m3.start()]):
            return d, m3.group(1), attributed
    return None, None, attributed

# Surnames whose reading differs from the character's commonest reading (pypinyin reads 曾 as ceng, 樂 as le, ...),
# and compound surnames. A wrong surname can hide a translation from search (#784: 曾協 came out "Ceng Xie").
SURNAME = {'曾': 'zeng', '單': 'shan', '樂': 'yue', '解': 'xie', '查': 'zha', '區': 'ou', '仇': 'qiu', '繆': 'miao',
           '種': 'chong', '蓋': 'ge', '祭': 'zhai', '折': 'she', '召': 'shao', '員': 'yun', '覃': 'qin', '朴': 'piao',
           '翟': 'zhai', '賁': 'ben', '秘': 'bi', '隗': 'wei', '宿': 'su', '洗': 'xian', '冼': 'xian', '句': 'gou',
           '繁': 'po', '藏': 'zang', '長': 'chang', '万': 'wan', '尉': 'wei', '沈': 'shen', '葉': 'ye', '重': 'chong'}
COMPOUND = {'歐陽': 'ouyang', '司馬': 'sima', '諸葛': 'zhuge', '尉遲': 'yuchi', '上官': 'shangguan', '皇甫': 'huangfu',
            '東方': 'dongfang', '令狐': 'linghu', '長孫': 'zhangsun', '宇文': 'yuwen', '慕容': 'murong', '公孫': 'gongsun',
            '夏侯': 'xiahou', '万俟': 'moqi', '澹臺': 'tantai', '獨孤': 'dugu', '鮮于': 'xianyu', '申屠': 'shentu',
            '聞人': 'wenren', '呼延': 'huyan', '司空': 'sikong', '太史': 'taishi', '端木': 'duanmu', '南宮': 'nangong',
            '耶律': 'yelü', '完顏': 'wanyan', '拓跋': 'tuoba', '赫連': 'helian', '公羊': 'gongyang', '穀梁': 'guliang'}

def name_pinyin(a):
    """'曾協' -> 'zeng xie'; '呂種玉' -> 'lü zhongyu' (surname, then the given name as one word)."""
    if a[:2] in COMPOUND:
        sur, rest = COMPOUND[a[:2]], a[2:]
    else:
        sur, rest = SURNAME.get(a[0]) or lazy_pinyin(a[0], v_to_u=True)[0], a[1:]
    given = ''.join(lazy_pinyin(rest, v_to_u=True)) if rest else ''
    return f'{sur} {given}'.strip() if len(rest) <= 2 else ' '.join([sur] + lazy_pinyin(rest, v_to_u=True))

# Dynasty audit (#784): entries whose tiyao opens 舊本題 X carry the ATTRIBUTED dynasty; where the editors date the
# work otherwise, their dating wins. Built by an Opus read of the tiyao (eval-data/siku-census-784/dynasty-audit.json).
# Keyed by frame key (SK#####); value = the Zongmu dynasty prefix the editors assign.
_AUD = os.path.join(os.path.dirname(os.path.abspath(OUT)), 'dynasty-audit.json')
DYN_AUDIT = {r['frame_key']: r['siku_dynasty'] for r in json.load(open(_AUD, encoding='utf-8'))['rows']
             if r.get('changed')} if os.path.exists(_AUD) else {}

entries = []
for j in range(1, 201):
    p = os.path.join(SRC, f'j{j:03d}.txt')
    txt = open(p, encoding='utf-8').read()
    sec = re.search(r'\|section\s*=\s*卷\S+\s+(\S)部', txt)
    part = sec.group(1) if sec else None
    section, cunmu, last_real = None, False, None
    lines = txt.split('\n')
    for i, ln in enumerate(lines):
        h2 = re.match(r'^==([^=].*?)==\s*$', ln)
        if h2:
            name = strip(h2.group(1))
            if '附錄' in name or '校記' in name or '總敍' in name:
                section = last_real  # an appendix inherits the section it follows (copied or 存目)
                appendix = '附錄' in name
            else:
                section = name; last_real = name; appendix = False
            continue
        h3 = re.match(r'^===([^=].*?)===\s*$', ln)
        if not h3 or section is None and part is None:
            continue
        raw = h3.group(1)
        src = re.search(r'\{\{\*\|(.*)\}\}', raw)
        head = strip(raw)
        parts = re.split(r'[•·]', head, maxsplit=1)
        title = re.sub(r'[《》〈〉]', '', parts[0]).strip()
        juan = parts[1].strip() if len(parts) > 1 else ''
        body = ''
        for k in range(i + 1, min(i + 8, len(lines))):
            b = strip(lines[k])
            if b and not b.startswith('='):
                body = b; break
        lead = re.split(r'[。]', body, maxsplit=1)[0][:80]
        dyn, auth, attributed = author_of(lead)
        if not dyn and re.match(r'^(?:御|欽定)', title):
            dyn = '國朝'  # imperial compilation of the reigning (Qing) house
        sname = section or ''
        klass = re.sub(r'存目.*$|[一二三四五六七八九十]+$', '', re.sub(r'^.部[一二三四五六七八九十]*\s*', '', sname)).strip()
        entries.append({'juan': j, 'part': part, 'section': sname, 'class': klass, 'cunmu': '存目' in sname,
                        'title': title, 'juan_count': juan, 'source_copy': strip(src.group(1)) if src else None,
                        'lead': lead, 'dynasty': dyn, 'author': auth, 'attributed': attributed})

# 宋 between two pre-Tang neighbours in the same section (each section runs in date order) is Liu Song, not Zhao Song.
from itertools import groupby
for _, grp in groupby(range(len(entries)), key=lambda i: (entries[i]['juan'], entries[i]['section'])):
    idx = [i for i in grp if entries[i]['dynasty']]
    for a, i in enumerate(idx):
        if entries[i]['dynasty'] != '宋' or a == 0 or a == len(idx) - 1:
            continue
        prv, nxt = ORDER.get(entries[idx[a - 1]]['dynasty'], 0), ORDER.get(entries[idx[a + 1]]['dynasty'], 0)
        if 3 <= prv <= 6 and 6 <= nxt <= 8:
            entries[i]['dynasty'] = '劉宋'
for k, e in enumerate(entries):
    e['key'] = f'SK{k + 1:05d}'
    d = e['dynasty']
    e['dynasty_group'] = GROUP.get(d, 'pre-Song' if d else 'unknown')
    e['title_pinyin'] = ' '.join(lazy_pinyin(e['title'])).strip()
    e['author_pinyin'] = name_pinyin(e['author']) if e['author'] else None
    if e['key'] in DYN_AUDIT:  # Siku editors' own dating where the 舊本題 attribution differs (#784 inbox 14:11Z)
        e['dynasty_attributed'] = e['dynasty']; e['dynasty'] = DYN_AUDIT[e['key']]
        e['dynasty_group'] = GROUP.get(e['dynasty'], 'pre-Song' if e['dynasty'] else 'unknown')

n = len(entries); nc = sum(e['cunmu'] for e in entries)
print(f'entries {n}; copied {n - nc}; 存目 {nc}; parts', {p: sum(e["part"] == p for e in entries) for p in '經史子集'})
print('dynasty groups', {g: sum(e['dynasty_group'] == g for e in entries) for g in ['pre-Song', 'Song-Yuan', 'Ming', 'Qing', 'unknown']})
assert n == 10254, n
assert abs((n - nc) - 3461) <= 35 and abs(nc - 6793) <= 68, (n - nc, nc)
json.dump({'source': 'zh.wikisource 四庫全書總目提要 卷001–卷200 (action=raw), fetched 2026-11-23', 'issue': '#784',
           'n': n, 'n_copied': n - nc, 'n_cunmu': nc, 'works': entries}, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
