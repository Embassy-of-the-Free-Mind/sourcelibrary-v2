#!/usr/bin/env python3
"""Parse Kâtib Çelebi's Kashf al-ẓunūn (OpenITI 1067HajjiKhalifa.KashfZunun.JK000468-ara1) into entries (#1310).

PRIOR ART: scripts/works-catalog/ingest-openiti.mjs reads OpenITI *metadata* (one row per corpus
work), not the text of a bibliography; no parser of Kashf exists in the repo (git grep KashfZunun).

Source text: https://raw.githubusercontent.com/OpenITI/1075AH/master/data/1067HajjiKhalifa/
1067HajjiKhalifa.KashfZunun/1067HajjiKhalifa.KashfZunun.JK000468-ara1 (OpenITI, CC BY-NC-SA 4.0;
the 17th-century text is public domain). Each headword is a `### $ ` heading.

An entry is a headword. Commentaries and other works listed under it are counted (شرح / حاشية
mentions) but not split, so the work count is a lower bound. A death date is the first
"المتوفى [في] سنة N" (digits) in the entry; N is AH. Window 1400-1700 CE = death 803-1112 AH.

  python3 -I kashf-entries.py TEXT OUT_JSON
"""
import json, re, sys

DEATH = re.compile(r'المتوفى\s*(?:في\s*)?(?:سنة|سنه)?\s*(?:ms\d+\s*)?(?:PageV\d+P\d+\s*)?(\d{2,4})')
ANYYEAR = re.compile(r'سنة\s*(?:ms\d+\s*)?(\d{2,4})')


def main(src, out):
    t = open(src, encoding='utf-8').read()
    t = t.split('#META#Header#End#', 1)[-1]
    chunks = re.split(r'\n### \$ ', t)[1:]
    rows = []
    for i, c in enumerate(chunks, 1):
        c = re.sub(r'\n### \|[^\n]*', '', c)
        flat = re.sub(r'\s+', ' ', c.replace('~~', ' '))
        flat = re.sub(r'ms\d+|PageV\d+P\d+', ' ', flat)
        flat = re.sub(r'\s+', ' ', flat).strip()
        title = c.split('\n', 1)[0].strip()
        title = re.sub(r'ms\d+|PageV\d+P\d+', '', title).strip()
        d = DEATH.search(flat)
        y = ANYYEAR.search(flat)
        death = int(d.group(1)) if d else None
        rows.append({
            'key': f'KZ{i:05d}', 'title': title[:200],
            'death_ah': death if death and 1 <= death <= 1070 else None,
            'any_year_ah': int(y.group(1)) if y else None,
            'n_deaths_cited': len(DEATH.findall(flat)),
            'commentary_mentions': len(re.findall(r'\bشرح|\bحاشية|\bحواشي', flat)),
            'chars': len(flat),
        })
    n = len(rows)
    dated = sum(1 for r in rows if r['death_ah'])
    win = sum(1 for r in rows if r['death_ah'] and 803 <= r['death_ah'] <= 1112)
    summary = {'entries': n, 'with_death_date': dated, 'share_dated': round(dated / n, 4),
               'death_803_1112_ah': win, 'share_window_of_all': round(win / n, 4),
               'share_window_of_dated': round(win / dated, 4) if dated else None,
               'entries_mentioning_commentaries': sum(1 for r in rows if r['commentary_mentions']),
               'death_dates_cited_total': sum(r['n_deaths_cited'] for r in rows)}
    json.dump({'source': 'OpenITI 1067HajjiKhalifa.KashfZunun.JK000468-ara1, fetched 2026-11-28',
               'licence': 'CC BY-NC-SA 4.0 (OpenITI); text public domain', 'issue': '#1310',
               'summary': summary, 'entries': rows}, open(out, 'w'), ensure_ascii=False)
    print(json.dumps(summary, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
