#!/usr/bin/env python3
# PRIOR ART: evidence/derive_hydrogen_218.py — the same cut (judge verdicts -> score.json + by-script file, split_evidence
# agg()) for one route-judge source; it reads a route-judge results folder with cell/route already in its key, and
# #1476's judge (gemini4-1476/judge-tr.mjs) keys items by arm and language instead, so the mapping below is new.
"""#1476 translation evidence for the router table (#1525). Stdlib only.

  python3 scripts/eval/estimator/router-table/evidence/derive_gemini4_1476.py            (repo root)
  python3 .../derive_gemini4_1476.py --from=/root/jobs/gemini4-1476 --script-type=FILE   (once: writes the pages file)

#1476 judged flash-low's stored #1380 English and four Gemini 4 arms' English of the SAME 70 pages in ONE blind
shuffled Opus stream on 2026-12-01 (route-judge judgePrompt, image and transcription open). Two arms enter:
flash-low (agy-flash-low@1, its 12-01 verdicts only) and Hydrogen low (agy-h4-low@1, the model every agy lane runs
since #1510). Same pages, same day, same stream, so the pair enters as PAIRED evidence. #1380's 11-30 verdicts on the
same flash-low English (49/70, against 55/70 on 12-01) are another judge day: they are not entered at all, so the same
pages never count twice and no cross-day difference is read as a paired one.

Writes evidence/gemini4-1476-tr.pages.json.gz (per page: arm, language, book, accept, wrong text, classes, script type),
evidence/gemini4-1476.score.json and evidence/by-script/gemini4-1476.score.json, and checks the totals against
scripts/eval/gemini4-1476/results/scores.json.
"""
import collections, gzip, importlib.util, json, re, sys

E = 'scripts/eval/estimator/router-table/evidence/'
PAGES = E + 'gemini4-1476-tr.pages.json.gz'
CELL = {'Latin': 'latin-tr-first', 'German': 'german-tr-first', 'French': 'french-tr-first', 'Italian': 'italian-tr-first', 'Pali': 'pali-tr'}
ROUTE = {'flash-low': 'agy-flash-low@1', 'gemini-4-hydrogen-low': 'agy-h4-low@1'}
PAIR = 'agy-h4-low@1|agy-flash-low@1'
# a cell whose other evidence has no by-script cut (pali-cell-1395 enters pali-tr/unknown whole): ours goes there too,
# so the cell's sources are not split across variants
WHOLE_TO_UNKNOWN = {'pali-tr'}
spec = importlib.util.spec_from_file_location('split', 'scripts/eval/router-next-7263/split_evidence.py')
split = importlib.util.module_from_spec(spec); spec.loader.exec_module(split)
arg = lambda k: next((a.split('=', 1)[1] for a in sys.argv if a.startswith(f'--{k}=')), None)


def cls(d):
    m = re.match(r'^[IOTDE]\d+', str(d.get('class') or '').upper())
    return m.group(0) if m else 'E2'


def from_scratch(base, st):
    key = json.load(open(base + '/tr-judge/key.json'))
    V = {}
    for line in open(base + '/tr-judge/verdicts.jsonl'):
        r = json.loads(line)
        if r.get('verdict'): V[r['id']] = r['verdict']
    script = json.load(open(st))
    rows = []
    for k in key:
        if k['kind'] != 'item' or k['arm'] not in ROUTE: continue
        v = V.get(k['id'])
        rows.append(dict(arm=k['arm'], page_id=k['page_id'], book_id=k['book_id'], lang=k['lang'], judged=bool(v),
                         accept=bool(v and v.get('accept')), wrong_text=bool(v) and any(d.get('severity') == 'wrong_text' for d in v.get('defects') or []),
                         classes=sorted({cls(d) for d in (v or {}).get('defects') or []}), script=script.get(k['page_id'], 'unknown')))
    with gzip.open(PAGES, 'wt') as f: json.dump(rows, f)
    print(f'wrote {PAGES}: {len(rows)} rows')


def cut(rs, books):
    d = split.agg(rs, books, len({r['book_id'] for r in rs})); d.pop('name_check', None); return d


def paired(rs):
    a = {r['page_id']: r['accept'] for r in rs if r['arm'] == 'gemini-4-hydrogen-low'}
    b = {r['page_id']: r['accept'] for r in rs if r['arm'] == 'flash-low'}
    sh = sorted(set(a) & set(b)); c = collections.Counter((a[p], b[p]) for p in sh)
    bk = len({r['book_id'] for r in rs if r['page_id'] in set(sh)})
    return dict(n=len(sh), books=bk, both=c[True, True], a_only=c[True, False], b_only=c[False, True], neither=c[False, False])


def main():
    if arg('from'): from_scratch(arg('from'), arg('script-type'))
    rows = json.load(gzip.open(PAGES, 'rt'))
    # an item no verdict came back for would be not accepted; #1476 had none unjudged
    assert all(r['judged'] for r in rows), 'unjudged item'
    S = json.load(open('scripts/eval/gemini4-1476/results/scores.json'))['tasks']['translation']['arms']
    for arm in ROUTE:
        k, n = sum(r['accept'] for r in rows if r['arm'] == arm), sum(r['arm'] == arm for r in rows)
        if (k, n) != (S[arm]['k'], S[arm]['n']): raise SystemExit(f'{arm}: pages {k}/{n} != scores.json {S[arm]["k"]}/{S[arm]["n"]}')
    whole, by = {}, collections.defaultdict(lambda: {'routes': {}})
    for lang, cell in CELL.items():
        rl = [r for r in rows if r['lang'] == lang]
        whole[cell] = {'task': 'translation', 'lang': lang, 'routes': {}, 'paired': {PAIR: paired(rl)}}
        for arm, route in ROUTE.items():
            rs = [r for r in rl if r['arm'] == arm]
            b = len({r['book_id'] for r in rs})
            whole[cell]['routes'][route] = cut(rs, b)
            for sc in split.SCRIPTS:
                part = [r for r in rs if r['script'] == sc or cell in WHOLE_TO_UNKNOWN and sc == 'unknown']
                if part and not (cell in WHOLE_TO_UNKNOWN and sc != 'unknown'): by[f'{cell}|{sc}']['routes'][route] = cut(part, b)
        for sc in split.SCRIPTS:
            part = [r for r in rl if r['script'] == sc or cell in WHOLE_TO_UNKNOWN and sc == 'unknown']
            if part and f'{cell}|{sc}' in by: by[f'{cell}|{sc}']['paired'] = {PAIR: paired(part)}
    about = ('#1476 (job gemini4-1476, 2026-12-01): one interior page of a random visible book per language (capacity-1380/draw.mjs, '
             'the #1380 items), translated from the stored transcription one page a call; flash-low = its stored #1380 English, '
             'Hydrogen low = gemini-4-hydrogen-low through claude-translate.mjs --cli=agy. Both judged in ONE blind shuffled Opus '
             'stream on 2026-12-01 (route-judge judgePrompt, image + transcription open; wrong-page controls 15/15, repeats 8/8), '
             'so the pair is paired evidence. Greek (5) and Spanish (5) pages have no router translation cell and are not entered. '
             'Written by evidence/derive_gemini4_1476.py from ' + PAGES)
    json.dump({'generated_by': about, 'judge': 'claude-opus-5-5 via route-judge-6740 judge.mjs opusCall, blind', 'cells': whole},
              open(E + 'gemini4-1476.score.json', 'w'), indent=1)
    json.dump({'generated_by': about + '; cut by the page script type (script-type.mjs classifyPages, read 2026-12-01)', 'cells': dict(by)},
              open(E + 'by-script/gemini4-1476.score.json', 'w'), indent=1)
    for c, x in whole.items(): print(c, {r: v['accept'] for r, v in x['routes'].items()}, x['paired'][PAIR])


if __name__ == '__main__':
    main()
