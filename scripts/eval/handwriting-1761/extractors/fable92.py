"""2026-11-13 fable-manuscripts-92: Set A 75 pages (=6544 Set A scored 76 minus rasam|BULAC_MS_ARA_417_0069),
Set B 39 pages (=6544 Set B 40 minus 699067ef...:260). Identities come from the 6544 draw files (the 92 score files
carry only aggregates, 'worst' and 'fable_vs_opus2_pages' top-15 lists, which are biased subsets and NOT used)."""
import json, os, importlib.util

EXP = '2026-11-13-fable-manuscripts-92'
DROP_A = 'rasam|BULAC_MS_ARA_417_0069'
DROP_B_PREFIX = '699067ef249ce014347d4e4f:'


def _m6544():
    s = importlib.util.spec_from_file_location('mss6544', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'mss6544.py'))
    m = importlib.util.module_from_spec(s)
    s.loader.exec_module(m)
    return m


def rows(repo):
    out = []
    for r in _m6544().rows(repo):
        if r['page_key'] == DROP_A or r['page_key'].startswith(DROP_B_PREFIX):
            continue
        r = dict(r, experiment=EXP, issue=92, scores={})
        r['note'] = ('Fable-92 ' + ('Set A, expert reference' if r['source'] == 'dataset' else 'Set B, model keys (DIRECTIONAL)')
                     + '; no per-page score stored (aggregates + top-15 lists only)'
                     + ('; Berlin Turfan fragment' if 'Turfan' in (r['note'] or '') else ''))
        out.append(r)
    return out
