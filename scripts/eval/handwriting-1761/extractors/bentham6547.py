"""#6547 replicate-published: Bentham R0 test set, 33 handwritten pages (manifest). The German city directories
(Greif, 30 print pages) are skipped. No per-page score is stored (bentham-score.json is aggregates; the anchoring
'detail' lists cover only 10 pages and are about planted errors, not CER)."""
import json, os

EXP = '2026-10-12-replicate-published-llm-transcription-6547'


def rows(repo):
    m = json.load(open(os.path.join(repo, 'scripts/eval/replicate-6547/manifest.json')))['bentham']
    return [dict(experiment=EXP, issue=6547, page_key=u, language='en', script='Latn', source='dataset',
                 book_id=None, page_num=None, dataset='bentham-r0', shelfmark=u.rsplit('_', 1)[0],
                 evidence='human', metric='cer', scores={},
                 note='Bentham R0 ICFHR-2014 Test partition (6544 Set A used Validation); no per-page score stored; '
                      'shelfmark = box_folio work id (first two fields)')
            for u in m['pages']]
