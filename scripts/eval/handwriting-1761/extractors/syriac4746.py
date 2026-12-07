"""#4746 Syriac retest: 40 manuscript pages (HTR Winter School: Jerusalem SMMJ 36 x20, ONB Cod. Syr. 1 x20), per-page
order-free line CER for 6 engines in score.json['syriac-gt']['pages']. The 8 print pages are skipped."""
import json, os

EXP = '2026-09-16-syriac-retest-do-the-beth-mardutho-kraken-models-read-4746'
D = 'scripts/eval/results/benchmark/syriac-retest-2026-09-16/'
SHELF = {'jerusalem36': 'Jerusalem, MS SMMJ 36', 'onb-syr1': 'ÖNB Cod. Syr. 1'}


def rows(repo):
    sc = json.load(open(os.path.join(repo, D + 'score.json')))['syriac-gt']['pages']
    man = json.load(open(os.path.join(repo, D + 'gt-manifest.json')))
    out = []
    for m in man:
        arms = sc[m['slug']]
        out.append(dict(experiment=EXP, issue=4746, page_key=m['slug'], language='syr', script='Syrc',
                        source='dataset', book_id=None, page_num=None, dataset='syriac-htr-ws',
                        shelfmark=SHELF[m['set']], evidence='human', metric='line_cer',
                        scores={e: v['line_cer'] for e, v in arms.items()},
                        note='order-free line-level CER vs published PAGE-XML GT; gemini-3.1-flash-lite empty read '
                             'counted as 1.0 (as in record medians); stem=%s' % m['stem']))
    return out
