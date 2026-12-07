"""2026-10-02 loghi-vs-gemini-on-voc-handwriting-5648: 20 GLOBALISE VOC pages (Validation_All_Random_B2,
doi:10.34894/IQ0YMT). The results were never committed (the run lived in scratch on a deleted box), so no per-page
score exists. The record names 5 of the 20 page ids in its prose; the other 15 are returned as unnamed rows so the
date table counts them as tested and 'not recorded'."""

EXP = '2026-10-02-loghi-vs-gemini-on-voc-handwriting-5648'
NAMED = ['1391_0699', '2630_1220', '3283_0612', '3905_0580', '8970_1652']


def rows(repo):
    base = dict(experiment=EXP, issue=5648, language='nl', script='Latn', source='dataset', book_id=None, page_num=None,
                dataset='globalise-voc-validation', evidence='human', metric='best_line_cer', scores={})
    out = [dict(base, page_key=k, shelfmark=k, note='named in the record (an omission example)') for k in NAMED]
    out += [dict(base, page_key=f'unnamed-{i + 1:02d}', shelfmark='(other 15 of the 20 pages)',
                 note='page id not stored in the repo') for i in range(15)]
    return out
