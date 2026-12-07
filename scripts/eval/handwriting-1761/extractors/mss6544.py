"""#6544 manuscripts-thinking-gemini: Set A (76 dataset pages, expert refs) + Set B (40 own pages, model keys).
Per-page scores are NOT stored in the experiment's results dir (aggregates and 'worst' lists only). The only tracked
per-page CER is scripts/eval/estimator/ocr/results/arabic-rows.jsonl, which covers the WHOLE Arabic-script stratum
(all 18 RASAM pages of Set A; all 6 Arabic-script pages of Set B, KEY-O only). Those are used as scores for those pages."""
import json, os, collections

EXP = '2026-10-12-manuscripts-thinking-gemini-6544'
R = 'scripts/eval/results/mss-thinking-6544/'
ARABIC = 'scripts/eval/estimator/ocr/results/arabic-rows.jsonl'
ENG = {'gemini-3.1-flash-lite': 'lite', 'gemini-3.8-flash+antigravity-cli': 'f38l',
       'gemini-3.8-flash-high+antigravity-cli': 'f38h', 'gemini-3.1-pro+antigravity-cli': 'pro',
       'claude-opus-5-5': 'opus'}
DS = {'bentham-r0': ('en', 'Latn'), 'cremma-medii-aevi': ('la', 'Latn'),
      'htromance-modern': ('fr', 'Latn'), 'rasam': ('ar', 'Arab')}
LANG = {'Latin': 'la', 'German': 'de', 'French': 'fr', 'Dutch': 'nl', 'Persian': 'fa', 'Arabic': 'ar',
        'Malay': 'ms', 'Greek': 'grc', 'Syriac': 'syr', 'Hebrew': 'he', 'Chinese': 'zh',
        'New Persian; Parthian; Sogdian': 'fa;xpr;sog', 'Unknown': None, 'Middle Persian': 'pal',
        'Sogdian (script); Sogdian': 'sog', 'Hebrew and Judeo-Arabic': 'he;jrb',
        'Chinese; Sogdian (script); Sogdian; Chinese (script)': 'zh;sog'}
SCRIPT = {'latin': 'Latn', 'cjk': 'Hani', 'arabic': 'Arab', 'syriac': 'Syrc', 'hebrew': 'Hebr', 'greek': 'Grek'}
# Berlin Turfan fragments (record: five picks, script_family wrong). Identified by shelfmark-style titles.
TURFAN = {'M 746', 'M 66', 'M 37', 'So 10100k', 'Ch/So 13399a'}
EXCLUDED_A = {'cremma-medii-aevi|H318/10r', 'cremma-medii-aevi|H318/13v'}  # two-page spreads, not scored


def _arabic(repo):
    out = collections.defaultdict(dict)
    with open(os.path.join(repo, ARABIC)) as f:
        for line in f:
            r = json.loads(line)
            if r['panel'] not in ('rasam-6544', 'setb-6544'):
                continue
            key = r['page'].split('|', 1)[1]
            if r['scored'] and not r['failure']:
                out[key][ENG[r['engine']]] = r['cer']
            else:
                out[key].setdefault('_dnr', []).append(ENG[r['engine']])
    return out


def rows(repo):
    ar = _arabic(repo)
    res = []
    for p in json.load(open(os.path.join(repo, R + 'setA-pages.json'))):
        if p['uid'] in EXCLUDED_A:
            continue
        lang, scr = DS[p['dataset']]
        a = ar.get(p['uid'], {}) if p['dataset'] == 'rasam' else {}
        sc = {k: v for k, v in a.items() if k != '_dnr'}
        note = ('Set A, expert reference, folded-letter CER (score.py). Per-page CER only for the Arabic stratum, '
                'from estimator/ocr/results/arabic-rows.jsonl; arms missing = did not read'
                if p['dataset'] == 'rasam' else
                'Set A, expert reference. No per-page CER stored for this stratum (aggregates + worst lists only)')
        res.append(dict(experiment=EXP, issue=6544, page_key=p['uid'], language=lang, script=scr,
                        source='dataset', book_id=None, page_num=None, dataset=p['dataset'], shelfmark=p['work'],
                        evidence='human', metric='cer', scores=sc, note=note))
    for p in json.load(open(os.path.join(repo, R + 'setB-draw.json')))['picks']:
        a = ar.get(p['uid'], {}) if p['stratum'] == 'arabic' else {}
        sc = {k: v for k, v in a.items() if k != '_dnr'}
        turf = p['title'] in TURFAN
        note = 'Set B, own page; model-built keys (DIRECTIONAL). stratum=%s' % p['stratum']
        if turf:
            note += '; Berlin Turfan fragment, stored script_family/language wrong (record)'
        if p['stratum'] == 'arabic':
            note += '; CER vs KEY-O only, from estimator/ocr/results/arabic-rows.jsonl'
        else:
            note += '; no per-page CER stored'
        res.append(dict(experiment=EXP, issue=6544, page_key=p['uid'], language=LANG[p['language']],
                        script='Sogd/Mani' if turf else SCRIPT[p['stratum']], source='library',
                        book_id=p['book_id'], page_num=p['page_number'], dataset=None, shelfmark=None,
                        evidence='model-key', metric='cer', scores=sc, note=note))
    return res
