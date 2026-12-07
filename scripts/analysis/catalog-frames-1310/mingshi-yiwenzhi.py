#!/usr/bin/env python3
"""Parse the 明史·藝文志 (Mingshi juan 96-99) from zh.wikisource wikitext into a work frame (#1310).

PRIOR ART: scripts/analysis/siku-zongmu-frame.py — parses the Siku Zongmu from the same
Wikisource wikitext; its entry shape (提要 with a lead line) differs from the yiwenzhi's
one-line "Author《Title》N卷" entries, so it is not reused, but the fetch is the same.

Fetch (polite, done once into RAW):
  curl -A <UA> -G https://zh.wikisource.org/w/index.php --data-urlencode "title=明史/卷96" --data action=raw
Text is public domain (Qing official history, 1739); Wikisource transcription CC BY-SA 4.0.

Each paragraph is one author line: 「Author《Title》N卷、《Title2》M卷 note」. A title is one work.
Each class closes with 「──右X類，N部，M卷」, used to check the parse.

  python3 -I mingshi-yiwenzhi.py RAW_DIR OUT_JSON
"""
import json, re, sys

NUM = {'〇': 0, '零': 0, '一': 1, '二': 2, '兩': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9}


def cn2int(s):
    if not s:
        return None
    total, sec, cur = 0, 0, 0
    for ch in s:
        if ch in NUM:
            cur = NUM[ch]
        elif ch == '十':
            sec += (cur or 1) * 10; cur = 0
        elif ch == '百':
            sec += (cur or 1) * 100; cur = 0
        elif ch == '千':
            sec += (cur or 1) * 1000; cur = 0
        elif ch == '萬':
            total += (sec + cur) * 10000; sec = cur = 0
        else:
            return None
    return total + sec + cur


def clean(s):
    s = re.sub(r'\{\{YL\|([^}]*)\}\}', r'\1', s)
    s = re.sub(r'\{\{[^}]*\}\}', '', s)
    s = re.sub(r'\[\[(?:[^|\]]*\|)?([^\]]*)\]\]', r'\1', s)
    s = re.sub(r"'''?", '', s)
    return s.strip().lstrip('　').strip()


PART = {'96': '經', '97': '史', '98': '子', '99': '集'}
TITLE = re.compile(r'《([^》]+)》\s*([〇零一二兩三四五六七八九十百千萬]+)?\s*(卷|冊|篇)?')


def main(raw, out):
    works, checks = [], []
    n = 0
    for j in ['96', '97', '98', '99']:
        txt = open(f'{raw}/juan{j}.wiki', encoding='utf-8').read()
        txt = txt.split('<onlyinclude>', 1)[-1]
        cls = None
        cls_count = 0
        for raw_line in txt.split('\n'):
            line = clean(raw_line)
            if not line:
                continue
            m = re.match(r'^=+\s*([^=]+?)\s*=+$', raw_line.strip())
            if m:
                name = clean(m.group(1))
                if raw_line.strip().startswith('===') or j in ('97', '98', '99') and raw_line.strip().startswith('=='):
                    cls = name; cls_count = 0
                if name == '序' or name in ('經', '史', '子', '集'):
                    cls = None if name == '序' else cls
                continue
            t = re.match(r'^[─—]+\s*右(.+?)類[，,]?\s*([〇零一二兩三四五六七八九十百千萬]+)部', line)
            if t:
                checks.append({'juan': j, 'class': t.group(1).strip('《》'), 'stated': cn2int(t.group(2)),
                               'parsed': cls_count, 'section': cls})
                cls_count = 0
                continue
            if '《' not in line or cls is None:
                continue
            author = line.split('《', 1)[0].strip('　 、，')
            for tm in TITLE.finditer(line):
                n += 1
                cls_count += 1
                works.append({'key': f'MS{n:05d}', 'juan': int(j), 'part': PART[j], 'class': cls,
                              'title': tm.group(1), 'juan_count': cn2int(tm.group(2)) if tm.group(2) else None,
                              'author': author or None, 'dynasty': '明', 'era': '1368-1644'})
    # Titles inside a note (「又名《X》」, 「X注《Y》」) are counted too; the per-class check shows the excess.
    stated = sum(c['stated'] or 0 for c in checks)
    json.dump({'source': 'zh.wikisource 明史 卷96-99 藝文志一至四 (action=raw), fetched 2026-11-28',
               'issue': '#1310', 'n_titles_parsed': len(works), 'n_stated_by_classes': stated,
               'class_checks': checks, 'works': works}, open(out, 'w'), ensure_ascii=False, indent=0)
    print(f'parsed {len(works)} titles; classes state {stated} 部 over {len(checks)} classes')
    for c in checks:
        flag = '' if c['stated'] and abs(c['parsed'] - c['stated']) <= max(3, 0.05 * c['stated']) else '  <-- off'
        print(f"  {c['juan']} {c['class']}: stated {c['stated']} parsed {c['parsed']}{flag}")


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
