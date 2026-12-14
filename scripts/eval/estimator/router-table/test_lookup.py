#!/usr/bin/env python3
# PRIOR ART: test_pick.py (same dir) — tests build.py's decision; nothing tested lookup.py's evidence rows.
"""lookup.py (#2143) prints one row per evidence file, unpooled, with off-menu and withdrawn marks.

  python3 -m unittest scripts/eval/estimator/router-table/test_lookup.py   (repo root)
"""
import argparse, importlib.util, os, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('lookup', os.path.join(HERE, 'lookup.py'))
L = importlib.util.module_from_spec(spec); spec.loader.exec_module(L)
# Stored OCR model ids, as fixtures of what pages carry (not records this test writes).
FLASH3, LITE, OPUS = 'gemini-3-flash-preview', 'gemini-3.1-flash-lite', 'claude-opus-5-5'


def report(**kw):
    a = dict(book=None, cell=None, route=None, language=None, task=None, json=False, full=False, no_mongo=True); a.update(kw)
    return L.build_report(argparse.Namespace(**a))


class KnownRow(unittest.TestCase):
    def test_haiku_latin_lite_1548_wrong_text_19_of_32(self):
        # #1548: Haiku, one page a call, Latin print Flash-Lite cell: accepted 11/32, wrong text on 19/32 pages.
        rep = report(cell='^latin-lite$', route='^haiku-read@1$')
        [cell] = rep['cells']; [route] = cell['routes']
        row = next(e for e in route['evidence'] if e['file_cell'] == 'latin-lite-1548')
        self.assertEqual((row['accept'], row['wrong_text'], row['books']), ('11/32', '19/32', 32))
        self.assertEqual(row['file'], 'haiku-cell-1548.score.json')
        self.assertIn('off-menu', route['flags'])

    def test_rows_are_not_pooled(self):
        # Haiku on latin-lite has two files (#1397 B2 and #1548): two rows, never one pooled k/n.
        [cell] = report(cell='^latin-lite$', route='^haiku-read@1$')['cells']
        self.assertEqual(len(cell['routes'][0]['evidence']), 2)

    def test_language_names_the_latin_cells(self):
        ids = {c['id'] for c in report(language='latin')['cells']}
        self.assertTrue({'latin-lite', 'latin-flash3', 'latin-blank', 'latin-tr-first'} <= ids)

    def test_withdrawn_from_production_pairs(self):
        self.assertIn('latin-blank/print', L.withdrawn_map(L.load(L.PAIRS)).get('haiku-read@1', {}))

    def test_book_cells_from_stored_model(self):
        facts = {'book': {'language': 'Latin'}, 'groups': [
            {'model': FLASH3, 'script': 'printed', 'text': True, 'n': 20},
            {'model': LITE, 'script': 'handwritten', 'text': True, 'n': 3},
            {'model': None, 'text': False, 'n': 5},
            {'model': OPUS, 'script': 'printed', 'text': True, 'n': 7}]}
        p, hit, other = L.book_cells(facts, L.lang_prefix())
        self.assertEqual(p, 'latin')
        self.assertEqual(hit, {'latin-flash3/print': 20, 'latin-lite/manuscript': 3, 'latin-blank/unknown': 5})
        self.assertEqual(sum(other.values()), 7)

    def test_book_never_names_a_cell_the_table_lacks(self):
        # Italian has no -blank cell: unread pages are reported unmapped, not as 'italian-blank'. Blank leaves are apart.
        cells = {c['id'] for c in L.load(L.RULES)['cells']}
        facts = {'book': {'language': 'Italian'}, 'groups': [{'model': None, 'text': False, 'n': 4},
                                                            {'model': None, 'text': False, 'blank': True, 'n': 2}]}
        _, hit, other = L.book_cells(facts, L.lang_prefix(), cells)
        self.assertEqual(hit, {})
        self.assertEqual(other.get('italian-blank (no such cell in rules.json: untested)'), 4)
        self.assertEqual(other.get('blank leaves (page_type blank)'), 2)


class AllSources(unittest.TestCase):
    """#2143 scope addition: every source, one row each; aliases by language and task; SELF when judge family = arm."""

    def test_language_and_task_find_every_latin_translation_source(self):
        rep = report(language='latin', task='translation')
        self.assertTrue({'latin-tr-first', 'latin-tr-image-106'} <= {c['id'] for c in rep['cells']})
        self.assertIn('latin-cli-agy4', {p['cell'] for p in rep['pairs']})   # production pairs, the live router's row name
        sonnet = next(x for x in rep['extra'] if x['route'] == 'Sonnet')      # #1380's Latin translation table
        self.assertEqual((sonnet['accept'], sonnet['n'], sonnet['self']), ('7/15', 15, True))
        self.assertTrue(all(c['task'] == 'translation' for c in rep['cells']))

    def test_cell_aliases(self):
        self.assertEqual([L.cell_language(c) for c in ('latin-cli-agy4', 'latin-tr-first', 'zh-lite', 'chinese-flash3')],
                         ['latin', 'latin', 'chinese', 'chinese'])
        self.assertEqual([L.cell_task(c) for c in ('latin-cli-agy4', 'latin-tr-first', 'latin-lite')], ['translation', 'translation', 'ocr'])

    def test_self_family(self):
        self.assertTrue(L.selfflag('claude-opus-5-5 (claude -p)', 'lite>opus'))
        self.assertTrue(L.selfflag('Opus', 'sonnet-translate@1'))
        self.assertFalse(L.selfflag('claude-opus-5-5', 'lite>agy-flash-low'))
        self.assertFalse(L.selfflag('CER against a typed reference', 'Opus read'))

    def test_pair_summary_latest_verdict_per_page_and_paired_split(self):
        rows = [dict(cell='c', test='t', arm='live', route='live-r', page='p1', book='b1', accept=True, wrong=False, judge='opus', at='2026-12-01'),
                dict(cell='c', test='t', arm='challenger', route='chal-r', page='p1', book='b1', accept=False, wrong=True, judge='opus', at='2026-12-01'),
                dict(cell='c', test='t', arm='challenger', route='chal-r', page='p1', book='b1', accept=True, wrong=False, judge='opus', at='2026-12-02'),
                dict(cell='c', test='t', arm='live', route='live-r', page='p2', book='b2', accept=False, wrong=False, judge='opus', at='2026-12-01'),
                dict(cell='c', test='t', arm='challenger', route='chal-r', page='p2', book='b2', accept=True, wrong=False, judge='opus', at='2026-12-01')]
        s = L.pair_summary(rows, {}, {'chal-r': {'c': '2026-12-03 #1: retired'}})['c']
        arms = {a['arm']: a for a in s['arms']}
        self.assertEqual((arms['challenger']['accept'], arms['challenger']['wrong_text'], arms['challenger']['books']), ('2/2', '0/2', 2))
        self.assertEqual(arms['live']['accept'], '1/2')
        self.assertEqual(s['paired'], dict(n=2, both=1, live_only=0, challenger_only=1, neither=0))
        self.assertTrue(arms['challenger']['notes'][0].startswith('withdrawn c'))


class Stages(unittest.TestCase):
    """#2166: lookup prints the stages of the routes it names, from scripts/lib/route-stages.mjs (generated, not kept)."""

    def test_language_names_the_row_a_book_takes_and_its_ocr_cells(self):
        rep = report(language='latin')
        ids = {r['id'] for r in rep['stage_routes']}
        row = rep['stage_book_row']['row']
        self.assertIn(row, ids)
        self.assertTrue(any(r['book_row'] for r in rep['stage_routes']))
        self.assertTrue(any(r['task'] == 'ocr' and r['id'].startswith('latin-') for r in rep['stage_routes']))
        self.assertTrue(all(L.cell_language(r['id'].split('/')[0]) == 'latin' for r in rep['stage_routes'] if r['task'] == 'ocr'))

    def test_book_takes_exactly_its_row_and_cells(self):
        table = {'book_row': {'row': 'r1'}, 'routes': [
            dict(id='r1', task='translation', kind='routing row', languages=['latin']),
            dict(id='r2', task='translation', kind='routing row', languages=['latin']),
            dict(id='latin-lite/print', task='ocr', kind='router cell', languages=['latin']),
            dict(id='latin-flash3/print', task='ocr', kind='router cell', languages=['latin'])]}
        got = [r['id'] for r in L.stage_routes(table, 'latin', None, None, {'latin-lite/print'})]
        self.assertEqual(got, ['r1', 'latin-lite/print'])

    def test_every_stage_cell_is_decided(self):
        for r in L.route_stages()['routes']:
            for sid, c in r['stages'].items():
                self.assertIn(c['runs'], ('yes', 'partial', 'no', 'n/a'), f"{r['id']} {sid}: {c['why']}")


if __name__ == '__main__':
    unittest.main()
