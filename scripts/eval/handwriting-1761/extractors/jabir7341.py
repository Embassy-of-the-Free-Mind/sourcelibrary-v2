import json, os, re

EXP = '2026-10-25-arabic-manuscript-ocr-gate-jabir-7341'
ARM = {'gemini-3.1-flash-lite': 'lite', 'gemini-3.8-flash+antigravity-cli': 'agy-flash-low', 'claude-opus-5-5': 'opus'}
USABLE = ('USABLE', 'NOTICEABLE')


def rows(repo):
    p = os.path.join(repo, 'scripts/eval/results/arabic-mss-gate-7341/gate-rows.jsonl')
    pages, order = {}, []
    for line in open(p):
        if not line.strip():
            continue
        r = json.loads(line)
        if r['kind'] != 'manuscript':
            continue  # skip the 4 Kraus print pages
        k = r['page']
        if k not in pages:
            pages[k] = {'r': r, 'scores': {}}
            order.append(k)
        a = ARM[r['engine']]
        s = pages[k]['scores']
        # usable = USABLE or NOTICEABLE (the record's "usable"); worse = stricter of the two judges
        s['strict:' + a] = 1 if r['usability_worse'] in USABLE else 0
        if r['usability_claude'] is not None:
            s['opus-judge:' + a] = 1 if r['usability_claude'] in USABLE else 0
        if r['usability_gemini'] is not None:
            s['gemini-judge:' + a] = 1 if r['usability_gemini'] in USABLE else 0
        s['misleading-strict:' + a] = 1 if r['usability_worse'] == 'MISLEADING' else 0
        if r['cer'] is not None:
            s['skelcer-key-o:' + a] = r['cer']  # model-built key, DIRECTIONAL; unread pages (filter cut) have none
    out = []
    for k in order:
        r = pages[k]['r']
        m = re.match(r'^jabir-7341\|([0-9a-f]+)_(\d+)(?:_([rl]))?$', k)
        bid, pn, leaf = (m.group(1), int(m.group(2)), m.group(3)) if m else (r['work'].replace('book:', ''), None, None)
        out.append(dict(experiment=EXP, issue=7341, page_key=k, language='ar', script='Arab', source='library',
                        book_id=bid, page_num=pn, dataset=None, shelfmark=None, evidence='judge',
                        metric='usable (USABLE or NOTICEABLE) 1/0 per judge and under the stricter judge; skeleton CER vs model-built KEY-O (directional)',
                        scores=pages[k]['scores'],
                        note='period %s, year %s, leaf %s; agy arm has no CER where Gemini filter-cut/refused (judged FAILED=0)' % (r['period'], r['year'], leaf)))
    return out
