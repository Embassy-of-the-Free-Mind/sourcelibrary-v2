# 2026-10-21-whish147-malayalam-palm-leaf-opus (#5935): per-page results are only in the record prose
# (whole-page read declined / not scorable; tile CER given as ranges), so scores are {} (never invent a value).
EXP = '2026-10-21-whish147-malayalam-palm-leaf-opus'
BOOK = '6ad845ec6037414ddef152af'

def rows(repo):
    spec = [
        (3, 'eye', 'contents leaf (large hand); Opus reads it, not scored against an edition; read by eye'),
        (5, 'edition', 'whole page declined by Opus and Fable; Opus half/quarter-leaf tiles CER 0.71-0.75 vs GRETIL Samkhyakarika (noise floor 0.74-0.78); Fable half-leaf tiles 0.64/0.71; per-tile values not stored as files, so no page score'),
        (6, 'eye', 'whole-page read not scorable (2 Malayalam chars, 22 unclear spans); no CER'),
    ]
    return [dict(experiment=EXP, issue=5935, page_key='%s_%d' % (BOOK, n), language='sa', script='Mlym',
                 source='library', book_id=BOOK, page_num=n, dataset=None, shelfmark='RAS Whish MS 147',
                 evidence=ev, metric='cer', scores={}, note='Malayalam-script Sanskrit palm leaf; ' + note)
            for n, ev, note in spec]
