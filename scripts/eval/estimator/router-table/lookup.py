#!/usr/bin/env python3
# PRIOR ART: build.py (same dir) — it POOLS a route's evidence files into one posterior and decides; this tool must print
# one row per source and decide nothing, so it reads rules.json itself and imports none of build.py's pooling.
# scripts/lib/router-binding.mjs / route-evidence.mjs servedCell — name the cell a LANE or a served page lands in, not
# every measured route on it; LANG_PREFIX is read from route-evidence.mjs so the two cannot drift.
# production-pairs.json (same dir) is route-evidence.mjs's dated export of the pairs; lookup reads the verdict rows live.
# scripts/lib/route-stages.mjs (#2166) — the stage table, generated from the gates; lookup prints it, never recomputes it.
"""Router lookup (#2143): a book's cells, every measured route on them, and the cost, in one command.

Run this before naming a route or answering "is model X good enough for Y". It decides nothing: it prints what the
evidence says, ONE ROW PER SOURCE (pages differ between sources, so rows are never pooled), from four places:
  1. router cell tests: rules.json cells -> evidence/*.score.json and the score files they cite
  2. production pairs: the evaluation store eval_judgments (#2151; evidence 'production-pairs', refreshed daily from
     lane_judge_verdicts, which is read directly until the store rows carry it), by cell and arm, with the paired
     split, and the defect rates of route-evidence's export (production-pairs.json, same dir)
  3. experiment write-ups that hold k/n by language: extra-evidence.json (same dir, kept by hand)
  4. rules.json: each cell's current route and why, stage costs, off-menu stages; production-pairs withdrawals
Then the QA stages each matching live route runs and skips, with the reason and file:line (#2166; scripts/lib/route-stages.mjs
generates them from the gates and crontabs: seam pass, notes step, script guard, boundary detector, nightly seam repair,
lane judge, production pairs, paired fifths, quality score).
Each row: accept k/n, wrong text k/n, books, how the pages were drawn, the judge, and SELF when the judge is the same
model family as the arm it judged (an Opus judge on a Claude arm).

  python3 scripts/eval/estimator/router-table/lookup.py --book 6a491646ae20621d947e73b4
  python3 scripts/eval/estimator/router-table/lookup.py --language latin --task translation
  python3 scripts/eval/estimator/router-table/lookup.py --language latin --route 'haiku|sonnet'
  python3 scripts/eval/estimator/router-table/lookup.py --cell '^latin-lite$' [--json] [--full] [--no-mongo]
  python3 scripts/eval/estimator/router-table/lookup.py --stages          every live route x stage, nothing else

Mongo (the book's pages for --book; the production-pair rows) is read through node + the repo's mongodb driver, with
MONGODB_URI from the environment or the nearest .env.production.local above this checkout. Without it (or --no-mongo)
production pairs come from the dated export, which says so.
"""
import argparse, gzip, json, os, re, subprocess, sys
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '../../../..'))
RULES = os.path.join(HERE, 'rules.json')
PAIRS = os.path.join(REPO, 'scripts/lib/production-pairs.json')
PAIRS_EXPORT = os.path.join(HERE, 'production-pairs.json')
EXTRA = os.path.join(HERE, 'extra-evidence.json')
COSTS = os.path.join(REPO, 'scripts/eval/estimator/ocr/route-costs.json')
LIVE = os.path.join(REPO, 'scripts/lib/ocr-routing-table.json')
LIVE_TR = os.path.join(REPO, 'scripts/lib/translation-routing-table.json')
CURRENT = os.path.join(HERE, 'current.json')
ROUTE_EVIDENCE = os.path.join(REPO, 'scripts/eval/route-evidence.mjs')
ROUTE_STAGES = os.path.join(REPO, 'scripts/lib/route-stages.mjs')

# A route id's engine in route-costs.json (first match wins). Draft engines name the stored text, not a call.
ENGINE_OF = [(r'opus', 'claude-opus-5-5'), (r'sonnet', 'claude-sonnet-5-5'), (r'haiku', 'claude-haiku-5-5'),
             (r'h4|hydrogen', 'gemini-4-hydrogen-low+antigravity-cli'), (r'agy-flash-low|agy', 'gemini-3.8-flash+antigravity-cli'),
             (r'^3flash$', 'gemini-3-flash-preview'), (r'^lite$', 'gemini-3.1-flash-lite')]
FLASH3_MODELS = ('gemini-3-flash-preview',)
# A cell id's first token, where it is not the language's own name.
LANG_ALIAS = {'zh': 'chinese', 'tengyur': 'tibetan', 'mhg': 'middle high german', 'ottoman': 'ottoman turkish'}


def load(path):
    op = gzip.open if path.endswith('.gz') else open
    with op(path, 'rt') as f:
        return json.load(f)


# ---- families, draws, judges ---------------------------------------------------------------------------------------

def family(s):
    """The model family of a route, an engine or a judge: claude, gemini, or other (GPU engines, CER, people)."""
    s = (s if isinstance(s, str) else json.dumps(s, default=str) if s else '').lower()
    if re.search(r'opus|sonnet|haiku|fable|claude', s):
        return 'claude'
    if re.search(r'gemini|agy|flash|lite|h4|hydrogen|argon', s):
        return 'gemini'
    return 'other'


def arm_family(route):
    """A route's writer: the last stage of a chain (lite>opus is written by Opus)."""
    return family(re.split(r'>', route or '')[-1])


def judge_short(s):
    s = s if isinstance(s, str) else json.dumps(s, default=str) if s else ''
    if re.search(r'\bCER\b', s):
        return 'CER'
    for k in ('opus', 'sonnet', 'haiku', 'fable'):
        if k in s.lower():
            return k.capitalize()
    if 'gemini' in s.lower():
        return 'Gemini'
    return s[:10] or '?'


def draw_of(text):
    """How the pages were chosen, from a source's frame / description: random queue, fixed panel, one-off draw, or ?."""
    t = (text if isinstance(text, str) else json.dumps(text, default=str) if text else '').lower()
    if 'production pair' in t:
        return 'prod pairs'
    if re.search(r'test-set|panel|sealed frame|fixed set|reference set', t):
        return 'fixed panel'
    if re.search(r'\blane\b|wrote|queue|waiting|census|served|processed', t):
        return 'random queue'
    if re.search(r'random|seed|one (interior |body )?page (per|a|of a) book|fresh .* books|per book', t):
        return 'one-off draw'
    return '?'


def selfflag(judge, route):
    j = family(judge)
    return j != 'other' and j == arm_family(route)


# ---- 1. router cell tests (rules.json -> score files) --------------------------------------------------------------

_files, _dates = {}, {}


def score_file(rel):
    if rel not in _files:
        try:
            _files[rel] = load(os.path.join(REPO, rel))
        except (OSError, ValueError) as e:
            _files[rel] = {'_error': str(e)}
    return _files[rel]


def file_date(rel):
    """The evidence's date: its generated_at, else a date in its generated_by / source, else its last commit."""
    if rel in _dates:
        return _dates[rel]
    d = score_file(rel)
    for k in ('generated_at', 'generated_by', 'source', 'as_of'):
        m = re.search(r'\d{4}-\d{2}-\d{2}', str(d.get(k, '')))
        if m:
            _dates[rel] = m.group(0); return _dates[rel]
    try:
        _dates[rel] = subprocess.run(['git', 'log', '-1', '--format=%cs', '--', rel], cwd=REPO, capture_output=True,
                                     text=True, timeout=20).stdout.strip() or '?'
    except Exception:
        _dates[rel] = '?'
    return _dates[rel]


def evidence_row(ev, route_id):
    """One evidence entry {score, cell, route} -> the measured numbers in that file, unpooled."""
    d = score_file(ev['score'])
    fc = ((d.get('cells') or {}).get(ev['cell']) or {})
    r = (fc.get('routes') or {}).get(ev['route'])
    base = os.path.basename(ev['score'])
    if base in ('score.json', 'score.json.gz'):  # name a results dir's score file by its dir
        base = os.path.basename(os.path.dirname(ev['score'])) + '/' + base
    judge = d.get('judge') or fc.get('judge') or ''
    judge = judge if isinstance(judge, str) else json.dumps(judge, default=str)
    if not judge and re.search(r'opus', str(d.get('generated_by', '')) + str(d.get('source', '')), re.I):
        judge = 'Opus (named in generated_by / source)'
    judge = judge or 'Opus (rules.json evidence_rules: Opus judge, image open)'
    frame = fc.get('frame') or d.get('frame') or ' '.join(str(d.get(k, '')) for k in ('generated_by', 'source'))
    out = dict(source='cell test', file=base, path=ev['score'], file_cell=ev['cell'], file_route=ev['route'],
               date=file_date(ev['score']), accept=None, wrong_text=None, n=None, books=None, notes=[],
               judge=judge, draw=draw_of(frame), frame=str(frame)[:300], self=selfflag(judge, route_id))
    if '_error' in d:
        out['notes'].append('unreadable: ' + d['_error'][:60])
    elif not r:
        out['notes'].append('not in file (k/n from defect-rates.json, see rules.json route_evidence)')
    else:
        out.update(accept=r.get('accept'), wrong_text=r.get('wrong_text_pages'), n=r.get('n'), books=r.get('books'))
        if r.get('not_delivered'):
            out['notes'].append(f"not delivered {r['not_delivered']}")
    for k in ('written_of_drawn', 'weight', 'book_group', 'use'):
        if k in ev:
            out['notes'].append(f'{k}={ev[k]}')
    return out


def withdrawn_map(pairs):
    """route id -> {cell/script: why} from production-pairs.json challengers' withdrawn_from."""
    m = {}
    for c in pairs.get('challengers', []):
        for rid in {c.get('table_route'), c.get('route'), c.get('id')} - {None}:
            for cell, w in (c.get('withdrawn_from') or {}).items():
                m.setdefault(rid, {})[cell] = f"{w.get('on')} #{w.get('issue')}: {w.get('why', '')}"
    return m


def engine_of(route_id):
    last = route_id.split('>')[-1]
    for pat, eng in ENGINE_OF:
        if re.search(pat, last):
            return eng
    return None


def lang_prefix():
    """books.language -> cell prefix, parsed from route-evidence.mjs LANG_PREFIX (the served-page mapping)."""
    src = open(ROUTE_EVIDENCE).read()
    body = re.search(r'LANG_PREFIX = Object\.freeze\(\{(.*?)\}\)', src, re.S).group(1)
    return {k.strip("'\""): v for k, v in re.findall(r"('[^']+'|\w+):\s*'([^']+)'", body)}


def cell_language(cid):
    """A cell id's language (latin-tr-first, latin-cli-agy4, latin-lite -> latin; zh-lite -> chinese)."""
    for p in sorted(set(lang_prefix().values()) | set(LANG_ALIAS), key=len, reverse=True):
        if cid == p or cid.startswith(p + '-'):
            return LANG_ALIAS.get(p, p)
    return cid.split('-')[0]


def cell_task(cid, fn=None):
    if fn:
        return 'translation' if fn.startswith('transl') else 'ocr'
    return 'translation' if re.search(r'-tr(-|$)|-cli-', cid) else 'ocr'


def norm_language(s):
    s = (s or '').lower().strip()
    return LANG_ALIAS.get(s, s)


# ---- Mongo (book facts, production-pair rows) ----------------------------------------------------------------------

MONGO_JS = r"""
import { MongoClient, ObjectId } from 'mongodb';
const { verdictQuery } = await import(new URL('scripts/eval/lib/judge-rows.mjs', `file://${process.cwd()}/`).href);
const want = JSON.parse(process.argv[1]);
const c = await MongoClient.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
const db = c.db(process.env.MONGODB_DB || 'bookstore');
const out = {};
if (want.book) {
  const id = want.book;
  const book = await db.collection('books').findOne({ $or: [{ id }, ...(/^[0-9a-f]{24}$/.test(id) ? [{ _id: new ObjectId(id) }] : [])] },
    { projection: { id: 1, title: 1, language: 1, original_language: 1, year: 1, published: 1, pages_count: 1, publisher: 1, 'image_source.provider': 1 } });
  const bid = book ? (book.id || String(book._id)) : id;
  const groups = await db.collection('pages').aggregate([{ $match: { book_id: bid } },
    { $group: { _id: { model: '$ocr.model', pipeline: '$ocr.pipeline', script: '$script_type', blank: { $eq: ['$page_type', 'blank'] },
        text: { $gt: [{ $strLenCP: { $ifNull: ['$ocr.data', ''] } }, 0] } }, n: { $sum: 1 } } }]).toArray();
  out.book = { book, groups: groups.map((g) => ({ ...g._id, n: g.n })) };
}
if (want.pairs) {
  // The evaluation store (#2151) first: one row per judged page and arm, refreshed daily from lane_judge_verdicts.
  // Until its rows carry `evidence` (the first build after #2151's lookup PR), read lane_judge_verdicts as before.
  const proj = { _id: 0, cell: '$stratum', test: '$test_id', arm: 1, route: 1, task: 1, page: '$page_id', book: '$book_id',
    accept: '$verdict.accept', wrong: '$verdict.wrong_text', judge: '$judge.model', at: '$judged_at', run: '$source_ref.id' };
  const S = db.collection('eval_judgments');
  out.pairs = await S.find({ source: 'lane_judge', grain: 'page', evidence: 'production-pairs', dup_of: null }, { projection: proj }).toArray();
  out.pairs_source = 'eval_judgments';
  if (!out.pairs.length) {
    out.pairs = await db.collection('lane_judge_verdicts').find(verdictQuery({ 'test.evidence': 'production-pairs' }, { tests: true }), { projection: { _id: 0,
      cell: '$test.stratum', test: '$test.id', arm: '$test.arm', route: 1, task: 1, page: '$page_id', book: '$book_id',
      accept: '$outcome.accept', wrong: '$outcome.wrong_text', judge: '$judge.model', at: '$test.judged_at', run: '$test.verdict_id' } }).toArray();
    out.pairs_source = 'lane_judge_verdicts';
  }
  const chk = await db.collection('eval_judgments_checks').find({}, { projection: { at: 1, counts: 1 } }).sort({ at: -1 }).limit(1).next();
  if (chk) out.store_check = { at: chk.at, failed: Object.entries(chk.counts || {}).filter(([, v]) => !['ok', 'frozen'].includes(v.status)).map(([k, v]) => `${k}: ${v.status}`) };
}
console.log(JSON.stringify(out));
await c.close();
"""


def find_env_file():
    d = REPO
    while True:
        p = os.path.join(d, '.env.production.local')
        if os.path.exists(p):
            return p
        if os.path.dirname(d) == d:
            return None
        d = os.path.dirname(d)


def mongo(want):
    """Run MONGO_JS; returns its JSON, or raises RuntimeError with the reason."""
    env = dict(os.environ)
    if not env.get('MONGODB_URI'):
        f = find_env_file()
        if not f:
            raise RuntimeError('no MONGODB_URI (no .env.production.local found above this checkout)')
        for line in open(f):
            m = re.match(r'\s*(MONGODB_URI|MONGODB_DB)\s*=\s*"?([^"\n]*)"?', line)
            if m:
                env[m.group(1)] = m.group(2)
    p = subprocess.run(['node', '--input-type=module', '-e', MONGO_JS, json.dumps(want)], cwd=REPO, env=env,
                       capture_output=True, text=True, timeout=120)
    if p.returncode:
        raise RuntimeError('Mongo read failed: ' + p.stderr.strip()[-300:])
    return json.loads(p.stdout.strip().splitlines()[-1])


ENGINES_JS = r'''
import { loadEngines, routeStatus } from './scripts/lib/engines.mjs';
const t = loadEngines();
const out = {};
for (const r of JSON.parse(process.argv[1])) { const st = routeStatus(t, r); if (!st.available) out[r] = st.unavailable.map((e) => e.id); }
console.log(JSON.stringify(out));
'''


def engines_off(route_ids):
    """{route id: [engine ids infrastructure/engines.json marks unavailable]} for the routes whose engine cannot run today
    (#2182 step 2); {} when the file cannot be read. A route marked off still matches its books: they wait."""
    if not route_ids:
        return {}
    try:
        p = subprocess.run(['node', '--input-type=module', '-e', ENGINES_JS, json.dumps(sorted(route_ids))], cwd=REPO,
                           capture_output=True, text=True, timeout=60)
        return json.loads(p.stdout.strip().splitlines()[-1]) if p.returncode == 0 else {}
    except (subprocess.TimeoutExpired, ValueError, IndexError):
        return {}


def route_stages(book=None, language=None, fmt='--json'):
    """scripts/lib/route-stages.mjs's table (#2166): {stages, routes, book_row?}; fmt '--markdown' / '' returns text."""
    argv = ['node', ROUTE_STAGES] + ([fmt] if fmt else [])
    if book:
        argv.append('--book-json=' + json.dumps({k: book.get(k) for k in ('language', 'title', 'publisher', 'image_source') if book.get(k)}))
    elif language:
        argv.append('--language=' + language)
    p = subprocess.run(argv, cwd=REPO, capture_output=True, text=True, timeout=120)
    if p.returncode:
        raise RuntimeError('route-stages.mjs failed: ' + p.stderr.strip()[-300:])
    return json.loads(p.stdout) if fmt == '--json' else p.stdout


def stage_routes(table, lang=None, task=None, cell_re=None, book_hit=None):
    """The table's routes a lookup names: the book's own (its translation row, its OCR cells), else by language / task / cell."""
    row = (table.get('book_row') or {}).get('row')
    out = []
    for r in table['routes']:
        if task and r['task'] != task:
            continue
        if cell_re and not cell_re.search(r['id']):
            continue
        if book_hit is not None:  # --book: exactly the routes its pages take
            if not (r['id'] == row if r['task'] == 'translation' else r['id'] in book_hit):
                continue
        elif lang:
            langs = [norm_language(x) for x in r.get('languages', [])]
            if r['kind'] == 'routing row' or r['kind'] == 'default':
                if r['id'] != row and lang not in langs:
                    continue
            elif cell_language(r['id'].split('/')[0]) != lang:
                continue
        out.append(dict(r, book_row=r['id'] == row))
    return out


def book_cells(facts, prefixes, cells=None):
    """Which cells this book's pages fall in: (prefix, {cell/script: pages}, unmapped {reason: pages}).
    cells: the rules.json cell ids; a cell the table does not have is reported unmapped, never named."""
    b = facts['book'] or {}
    lang = b.get('language')
    p = prefixes.get(lang)
    hit, other = {}, {}
    for g in facts['groups']:
        script = {'handwritten': 'manuscript', 'manuscript': 'manuscript'}.get(g.get('script'), 'print' if g.get('script') else 'unknown')
        model = (g.get('model') or '').lower()
        if not p:
            other[f'language {lang!r} has no cell prefix'] = other.get(f'language {lang!r} has no cell prefix', 0) + g['n']; continue
        if g.get('blank'):
            k = 'blank leaves (page_type blank)'; other[k] = other.get(k, 0) + g['n']; continue
        if not g.get('text'):
            cell = f'{p}-blank'
        elif g.get('pipeline'):
            k = f"written by lane {g['pipeline']} ({model or 'no model'})"; other[k] = other.get(k, 0) + g['n']; continue
        elif 'flash-lite' in model:
            cell = f"{'zh' if p == 'chinese' else p}-lite"
        elif model in FLASH3_MODELS:
            cell = f'{p}-flash3'
        else:
            k = f"read by {model or 'unknown model'} (no cell: already corrected or another reader)"; other[k] = other.get(k, 0) + g['n']; continue
        if cells is not None and cell not in cells:
            k = f'{cell} (no such cell in rules.json: untested)'; other[k] = other.get(k, 0) + g['n']; continue
        key = f'{cell}/{script}'
        hit[key] = hit.get(key, 0) + g['n']
    return p, hit, other


# ---- 2. production pairs ---------------------------------------------------------------------------------------------

def pair_summary(rows, export, wd):
    """Verdict rows -> per cell: {arms: [{arm, route, accept, wrong_text, n, books, judge, dates}], paired: {...}}.
    The latest verdict per (cell, test, page, arm) counts; the paired split is over pages both arms were judged on."""
    last = {}
    for r in rows:
        k = (r.get('cell'), r.get('test'), r.get('page'), r.get('arm'))
        if k not in last or str(r.get('at') or '') >= str(last[k].get('at') or ''):
            last[k] = r
    cells = {}
    for (cell, test, page, arm), r in last.items():
        c = cells.setdefault(cell, {'test': test, 'arms': {}, 'pages': {}})
        a = c['arms'].setdefault((arm, r.get('route')), {'k': 0, 'w': 0, 'n': 0, 'books': set(), 'judges': set(), 'dates': set()})
        a['n'] += 1; a['k'] += bool(r.get('accept')); a['w'] += bool(r.get('wrong'))
        a['books'].add(r.get('book')); a['judges'].add(r.get('judge') or '?'); a['dates'].add(str(r.get('at') or '')[:10])
        c['pages'].setdefault(page, {})[arm] = bool(r.get('accept'))
    out = {}
    for cell, c in cells.items():
        arms = []
        for (arm, route), a in sorted(c['arms'].items()):
            ds = sorted(x for x in a['dates'] if x)
            judge = ', '.join(sorted(a['judges']))
            fl = [f'withdrawn {cell} ({wd[route][cell][:80]})'] if route in wd and cell in wd[route] else []
            arms.append(dict(source='production pairs', arm=arm, route=route, accept=f"{a['k']}/{a['n']}", wrong_text=f"{a['w']}/{a['n']}",
                             n=a['n'], books=len(a['books']), judge=judge, draw='prod pairs', self=selfflag(judge, route),
                             date=(ds[0] + '..' + ds[-1]) if len(ds) > 1 else (ds[0] if ds else ''), notes=fl))
        both = [p for p in c['pages'].values() if 'live' in p and 'challenger' in p]
        paired = dict(n=len(both), both=sum(p['live'] and p['challenger'] for p in both),
                      live_only=sum(p['live'] and not p['challenger'] for p in both),
                      challenger_only=sum(p['challenger'] and not p['live'] for p in both),
                      neither=sum(not p['live'] and not p['challenger'] for p in both))
        ex = (export.get('cells') or {}).get(cell, {})
        per_1k = {k: {'live': v.get('a', {}).get('per_1k'), 'challenger': v.get('b', {}).get('per_1k'), 'n': v.get('n')}
                  for k, v in (ex.get('paired') or {}).items()}
        out[cell] = dict(cell=cell, test=c['test'], fn=ex.get('fn') or ('translation' if 'translation' in (c['test'] or '') else 'ocr'),
                         arms=arms, paired=paired, defects_per_1k=per_1k, defects_as_of=export.get('generated_at'))
    return out


def pair_summary_from_export(export, wd):
    """No Mongo: the dated export's paired counts (arm k/n follow from both / a_only / b_only)."""
    out = {}
    for cell, ex in (export.get('cells') or {}).items():
        for key, v in (ex.get('paired') or {}).items():
            live, chal = v.get('routes') or key.split('|')
            n = v['n']
            arms = [dict(source='production pairs (export)', arm='live', route=live, accept=f"{v['both'] + v['a_only']}/{n}",
                         wrong_text=None, n=n, books=v.get('books'), judge='Opus (paired-fifths check)', draw='prod pairs',
                         self=selfflag('opus', live), date=str(export.get('generated_at', ''))[:10], notes=[]),
                    dict(source='production pairs (export)', arm='challenger', route=chal, accept=f"{v['both'] + v['b_only']}/{n}",
                         wrong_text=None, n=n, books=v.get('books'), judge='Opus (paired-fifths check)', draw='prod pairs',
                         self=selfflag('opus', chal), date=str(export.get('generated_at', ''))[:10],
                         notes=[f'withdrawn {cell}'] if chal in wd and cell in wd[chal] else [])]
            out.setdefault(cell, dict(cell=cell, test=None, fn=ex.get('fn'), arms=[], paired=dict(n=n, both=v['both'], live_only=v['a_only'],
                           challenger_only=v['b_only'], neither=v['neither']), defects_per_1k={key: {'live': v['a'].get('per_1k'),
                           'challenger': v['b'].get('per_1k'), 'n': n}}, defects_as_of=export.get('generated_at')))['arms'].extend(arms)
    return out


# ---- the report ------------------------------------------------------------------------------------------------------

def build_report(args):
    R = load(RULES)
    pairs, costs, live, cur, tr = load(PAIRS), load(COSTS), load(LIVE), load(CURRENT), load(LIVE_TR)
    export = load(PAIRS_EXPORT) if os.path.exists(PAIRS_EXPORT) else {}
    extra = load(EXTRA) if os.path.exists(EXTRA) else {'rows': []}
    off_menu = set((R.get('menu') or {}).get('off_menu_stages', []))
    wd = withdrawn_map(pairs)
    live_by = {}
    for x in live.get('router_cells', []) + tr.get('router_cells', []):
        live_by.setdefault(x['cell'].split('/')[0], []).append(x)
    rep = dict(book=None, cells=[], pairs=[], extra=[], stages={}, engines={}, warnings=[])
    cell_re = re.compile(args.cell) if args.cell else None
    route_re = re.compile(args.route) if args.route else None
    task = args.task
    use_mongo = not getattr(args, 'no_mongo', False)
    want = {'book': args.book, 'pairs': use_mongo}
    M = {}
    if use_mongo or args.book:
        try:
            M = mongo(want)
        except (RuntimeError, subprocess.TimeoutExpired, ValueError) as e:
            if args.book:
                sys.exit(f'lookup: --book needs Mongo: {e}')
            rep['warnings'].append(f'production pairs from the export of {export.get("generated_at")}, not live: {e}')
    sc = M.get('store_check')
    if sc:
        rep['store_check'] = sc
        age_h = (datetime.now(timezone.utc) - datetime.fromisoformat(str(sc['at']).replace('Z', '+00:00'))).total_seconds() / 3600
        if sc['failed'] or age_h > 48:
            rep['warnings'].append(f"evaluation store check {str(sc['at'])[:16]} ({age_h:.0f} h ago): "
                                   + ('; '.join(sc['failed']) if sc['failed'] else 'older than 48 h, the daily build has not run'))
    prefix, book_hit = None, {}
    if args.book:
        facts = M.get('book') or {}
        if not facts.get('book'):
            sys.exit(f'lookup: no book {args.book}')
        prefix, book_hit, other = book_cells(facts, lang_prefix(), {c['id'] for c in R['cells']})
        b = facts['book']
        rep['book'] = dict(id=b.get('id') or args.book, title=(b.get('title') or '')[:100], language=b.get('language'),
                           year=b.get('year') or b.get('published'), cells=book_hit, unmapped=other)
    lang = norm_language(args.language) or (norm_language(LANG_ALIAS.get(prefix, prefix)) if prefix else None)

    def keep_cell(cid, fn=None):
        if lang and cell_language(cid) != lang:
            return False
        if task and cell_task(cid, fn) != task:
            return False
        return not (cell_re and not cell_re.search(cid))

    def note_cost(route_id, stage=None):
        st = R['stages'].get(stage) if stage else None
        if st is not None:
            rep['stages'][stage] = {k: st.get(k) for k in ('label', 'channel', 'points', 'points_range', 'draw', 'agy_share', 'api_usd')}
        eng = engine_of(route_id or '')
        if eng:
            rep['engines'][eng] = next(({k: x.get(k) for k in ('route', 'kind', 'usd_per_page', 'agy_share_per_call',
                                        'claude_points_per_page', 'enabled')} for x in costs['routes'] if x['engine'] == eng), None)

    # 1 + 4: router cell tests, per rules.json cell
    for c in R['cells']:
        cid = c['id']
        if not keep_cell(cid):
            continue
        rows = []
        for r in c.get('routes', []):
            if route_re and not (route_re.search(r['id']) or route_re.search(r.get('stage', ''))):
                continue
            flags = []
            if r.get('stage') in off_menu:
                flags.append('off-menu')
            for wcell, why in (wd.get(r['id']) or {}).items():
                if wcell.split('/')[0] == cid:
                    flags.append(f'withdrawn {wcell} ({why[:90]})')
            if r['id'] == c.get('current'):
                flags.append('rules current')
            for lv in live_by.get(cid, []):
                if lv.get('route') == r['id']:
                    flags.append(f"LIVE {lv['cell']}")
            evs = [evidence_row(e, r['id']) for e in r.get('evidence', [])] or [dict(source='cell test', file='—', path=None, date='',
                   accept=None, wrong_text=None, n=None, books=None, judge='', draw='', self=False, notes=['no evidence (untested)'])]
            rows.append(dict(route=r['id'], stage=r.get('stage'), flags=flags, evidence=evs))
            note_cost(r['id'], r.get('stage'))
        if not rows:
            continue
        lv = [dict(cell=x['cell'], decision=x.get('decision'), route=x.get('route'), k_of_n=x.get('k_of_n'), table=x.get('table'),
                   set=x.get('set'), why=((cur.get('cells') or {}).get(x['cell']) or {}).get('why'))
              for x in live_by.get(cid, [])]
        tr_rows = []
        if cell_task(cid) == 'translation':  # the live translation router: rows for this language
            tr_rows = [dict(id=x['id'], engine=x.get('engine'), per_call=x.get('per_call'))
                       for x in tr.get('rows', []) if cell_language(cid) in ((x.get('match') or {}).get('language_prefix') or [])]
        rep['cells'].append(dict(id=cid, task=cell_task(cid), title=c.get('title'), current=c.get('current'), caveat=c.get('caveat'),
                                 translation_rows=tr_rows, this_book={k: v for k, v in book_hit.items() if k.split('/')[0] == cid},
                                 live=lv, routes=rows))

    # 2: production pairs
    ps = pair_summary(M['pairs'], export, wd) if M.get('pairs') is not None else pair_summary_from_export(export, wd)
    for cell, p in sorted(ps.items()):
        if not keep_cell(cell.split('/')[0], p.get('fn')):
            continue
        arms = [a for a in p['arms'] if not route_re or route_re.search(a['route'] or '')]
        if not arms:
            continue
        for a in arms:
            note_cost(a['route'])
        rep['pairs'].append(dict(p, arms=arms, live_source=M.get('pairs_source', 'lane_judge_verdicts') if M.get('pairs') is not None else 'export'))

    # 3: experiment write-ups
    for x in extra.get('rows', []):
        if lang and norm_language(x.get('language')) != lang:
            continue
        if task and x.get('task') != task:
            continue
        if cell_re and not cell_re.search(f"{x.get('language')}-{x.get('task')}"):
            continue
        if route_re and not (route_re.search(x.get('route', '')) or route_re.search(x.get('engine', ''))):
            continue
        rep['extra'].append(dict(x, self=selfflag(x.get('judge'), x.get('engine') or x.get('route'))))

    if args.book:  # the book's own cells first
        rep['cells'].sort(key=lambda x: not x['this_book'])

    # a route whose engine infrastructure/engines.json marks unavailable is flagged, not hidden (#2182 step 2)
    off = engines_off({r['route'] for c in rep['cells'] for r in c['routes']})
    for c in rep['cells']:
        for r in c['routes']:
            if r['route'] in off:
                r['flags'].append(f"ENGINE OFF: {', '.join(off[r['route']])} (infrastructure/engines.json)")

    # 5: the QA stages of the matching live routes (#2166); a --route query alone names no route of the live table
    narrowed = args.book or args.language or lang or task or cell_re
    try:
        if not narrowed:
            raise ValueError('skip')
        st = route_stages(book=rep['book'] and (M.get('book') or {}).get('book'), language=None if args.book else (args.language or lang))
        rep['stage_labels'] = {s['id']: s['label'] for s in st['stages']}
        rep['stage_book_row'] = st.get('book_row')
        rep['stage_language'] = args.language or lang
        rep['stage_routes'] = stage_routes(st, lang, task, cell_re, set(book_hit) if args.book else None)
    except (RuntimeError, subprocess.TimeoutExpired, ValueError) as e:
        if str(e) != 'skip':
            rep['warnings'].append(f'stage table unavailable: {e}')
    return rep


def kn(s):
    return s if s else '—'


HEAD = f"{'route':34} {'accept':>8} {'wrong':>8} {'books':>5} {'draw':12} {'judge':6}  {'source → its cell':52} {'date':10}  flags / notes"


def line(route, e, flags):
    fl = list(flags) + (['SELF (judge family = arm family)'] if e.get('self') else []) + list(e.get('notes', []))
    return (f"{route[:34]:34} {kn(e.get('accept')):>8} {kn(e.get('wrong_text')):>8} {str(e.get('books') or '—'):>5} {(e.get('draw') or ''):12}"
            f" {judge_short(e.get('judge')):6}  {(e.get('ref') or '')[:52]:52} {(e.get('date') or ''):10}  {'; '.join(fl)}")


def print_report(rep, full):
    for w in rep['warnings']:
        print('WARNING: ' + w)
    if rep['book']:
        b = rep['book']
        print(f"Book {b['id']} · {b['language']} · {b['year']} · {b['title']}")
        for k, v in sorted(b['cells'].items(), key=lambda kv: -kv[1]):
            print(f'  cell {k}: {v} pages')
        for k, v in sorted(b['unmapped'].items(), key=lambda kv: -kv[1]):
            print(f'  {k}: {v} pages')
        if sum(b['unmapped'].values()) > sum(b['cells'].values()):
            print(f"  NOTE: most pages are in no router cell; the '← this book' rows speak for the {sum(b['cells'].values())} pages above only.")
        print()
    if rep.get('store_check'):
        sc = rep['store_check']
        print(f"Evaluation store (eval_judgments): last check {str(sc['at'])[:16]}Z, {'FAILED: ' + '; '.join(sc['failed']) if sc['failed'] else 'counts match the sources'}")
    if not (rep['cells'] or rep['pairs'] or rep['extra']):
        print('No matching evidence.')
        print_stages(rep, full)
        return
    for c in rep['cells']:
        mark = '  ← this book: ' + ', '.join(f'{k} {v}p' for k, v in c['this_book'].items()) if c['this_book'] else ''
        print(f"== {c['id']} [{c['task']}] — {c['title']}{mark}")
        print(HEAD)
        for r in c['routes']:
            for i, e in enumerate(r['evidence']):
                e['ref'] = f"{re.sub(r'[./]score[.]json([.]gz)?$', '', e['file'])[:34]} → {e.get('file_cell', '')}" if e.get('path') else e['file']
                print(line(r['route'] if i == 0 else '  〃', e, r['flags'] if i == 0 else []))
                if full and e.get('frame'):
                    print(f"      drawn: {e['frame'][:200]}")
        print(f"  rules.json current: {c['current']}")
        for lv in c['live']:
            print(f"  LIVE {lv['cell']}: {lv['decision']} {lv['route']} ({lv['k_of_n']}; table {lv['table']}, set {lv['set']})")
            if lv['why']:
                print(f"    why: {lv['why'] if full else lv['why'][:240]}")
        for t in c.get('translation_rows', []):
            print(f"  LIVE translation row {t['id']}: {t['engine']}, {t['per_call']} a call (scripts/lib/translation-routing-table.json)")
        if full and c.get('caveat'):
            print(f"  caveat: {c['caveat']}")
        print()
    for p in rep['pairs']:
        src = f"{p['live_source']}, live" if p['live_source'] != 'export' else f"export {str(p['defects_as_of'])[:10]}"
        print(f"== production pairs: {p['cell']} [{p['fn']}] — pages a live lane wrote, the challenger read the same pages ({src})")
        print(HEAD)
        for a in p['arms']:
            a['ref'] = f"{a['arm']} arm · {p.get('test') or 'pp'}"
            print(line(re.sub(r'^[^:|>]+-cli-[^:]+:', '', a['route'] or '?'), a, []))
        q = p['paired']
        print(f"  paired on {q['n']} pages: both accepted {q['both']}, live only {q['live_only']}, challenger only {q['challenger_only']}, neither {q['neither']}")
        for k, v in (p.get('defects_per_1k') or {}).items():
            print(f"  defects per 1,000 words ({k}, {v.get('n')} pages, export {str(p['defects_as_of'])[:10]}): live {v.get('live')} · challenger {v.get('challenger')}")
        print()
    if rep['extra']:
        print('== experiment write-ups (extra-evidence.json; language × task, not a router cell)')
        print(HEAD)
        for x in rep['extra']:
            x['ref'] = f"#{x.get('issue')} {os.path.basename(x.get('source', ''))[:28]} → {x.get('language')} {x.get('task')}"
            print(line(f"{x.get('route')}", x, [x['note']] if x.get('note') and full else []))
        print()
    print('Cost per stage (rules.json stages: points = Claude weekly points per page, draw = rules.json call units per page,'
          ' agy_share = share of an agy account-week per call, api_usd = list $ per call; see each stage\'s basis in rules.json):')
    for k, s in sorted(rep['stages'].items()):
        q = (f"points {s['points']} {s.get('points_range') or ''}" if s.get('points') is not None else
             f"draw {s['draw']} agy_share {s.get('agy_share')}" if s.get('draw') is not None else 'unpriced')
        print(f"  {k:22} {str(s.get('channel') or '—'):7} {q}  api_usd {s.get('api_usd')}  — {(s.get('label') or '')[:70]}")
    print('Cost per engine (scripts/eval/estimator/ocr/route-costs.json):')
    for k, e in sorted(rep['engines'].items()):
        if e:
            v = e.get('usd_per_page') if e.get('usd_per_page') is not None else e.get('claude_points_per_page') or e.get('agy_share_per_call')
            unit = '$/page' if e.get('usd_per_page') is not None else 'claude points/page' if e.get('claude_points_per_page') else 'agy share/call' if e.get('agy_share_per_call') else ''
            print(f"  {k:40} {e['kind']:12} {v} {unit}{'' if e.get('enabled') else '  (disabled)'}")
    print_stages(rep, full)
    print('\nOne row per source, never pooled: pages differ between sources. accept / wrong = judged pages of n as each source'
          ' records them. draw: random queue (pages a lane wrote or will read) / fixed panel / one-off draw / prod pairs / ?'
          ' (not stated). SELF = the judge is the same model family as the arm (Opus judging a Claude arm). off-menu = never'
          ' picked (rules.json menu); withdrawn = scripts/lib/production-pairs.json withdrawn_from. --full for frames and whys.')


STAGE_MARK = {'yes': 'yes', 'partial': 'partial', 'no': 'SKIPPED', 'n/a': 'n/a', 'unknown': 'UNKNOWN'}


def print_stages(rep, full):
    routes = rep.get('stage_routes')
    if not routes:
        return
    br = rep.get('stage_book_row') or {}
    print('\n== QA stages per live route (scripts/lib/route-stages.mjs: generated from the gates and the crontab snapshots, #2166)')
    for r in routes:
        what = ', '.join(x for x in (r['task'], r.get('channel'), f"reader {r.get('reader') or 'none'}" if r['task'] == 'ocr' else None,
                                     r.get('engine') or r.get('route')) if x)
        mark = ('  ← this book\'s translation row' if rep.get('book') else f"  ← the row a {rep.get('stage_language') or ''} book takes") if r.get('book_row') and br else ''
        es = r.get('engine_status') or {}
        off = f"  ENGINE OFF: {', '.join(es.get('unavailable') or [])} (infrastructure/engines.json, #2182: its books wait)" if es and not es.get('available', True) else ''
        print(f"-- {r['id']} [{what}]{mark}{off}")
        for sid, c in r['stages'].items():
            if c['runs'] == 'n/a' and not full:
                continue
            why = c['why'] if full else c['why'][:170] + ('…' if len(c['why']) > 170 else '')
            print(f"   {rep['stage_labels'].get(sid, sid):20} {STAGE_MARK.get(c['runs'], c['runs']):8} {why}{'  (' + c['where'] + ')' if c.get('where') else ''}")
    print('   SKIPPED = the route does not get the stage; partial = a sample or a subset (the reason says which). --full for whole'
          ' reasons and n/a rows; --stages for every route.')


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--book', help='book id: its language and stored OCR name the cells')
    ap.add_argument('--cell', help='regex on cell id')
    ap.add_argument('--route', help='regex on route id or stage')
    ap.add_argument('--language', help='latin, german, chinese (zh), …: every cell of that language, whatever its name')
    ap.add_argument('--task', choices=('ocr', 'translation'))
    ap.add_argument('--json', action='store_true')
    ap.add_argument('--full', action='store_true', help='print frames, caveats and decision reasons in full')
    ap.add_argument('--no-mongo', action='store_true', help='production pairs from the dated export only')
    ap.add_argument('--stages', action='store_true', help='the QA stage table alone: every live route x stage (#2166)')
    args = ap.parse_args(argv)
    if args.stages and not (args.book or args.cell or args.route or args.language or args.task):
        print(route_stages(fmt='--json' if args.json else ''), end='')
        return
    if not (args.book or args.cell or args.route or args.language or args.task):
        ap.error('give --book, --language, --task, --cell, --route or --stages')
    rep = build_report(args)
    if args.json:
        print(json.dumps(rep, indent=1, ensure_ascii=False, default=str))
    else:
        print_report(rep, args.full)


if __name__ == '__main__':
    main()
