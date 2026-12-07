#!/usr/bin/env python3
"""#1030: list every proofread Index page (one per transcribed scan) on the Wikisources we can match.

PRIOR ART: scripts/eval/harvest-wikisource-gt.mjs harvests proofread PAGES with their own scans as
an OCR test set; it never lists the Index namespace or ties a scan to one of our books. Wikidata
P1957 (fetched separately) covers only the indexes someone linked to an item; this lists them all.

Polite: one request a second, the survey User-Agent, maxlag. Titles only (no text).
    python3 -I fetch-wikisource-indexes.py OUT_DIR la de fr en it es nl el
"""
import json, sys, time, urllib.parse, urllib.request

UA = 'SourceLibrary typed-edition survey (https://sourcelibrary.org)'


def get(url):
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except Exception as e:  # noqa: BLE001 — record and retry, then give up
            print('retry', attempt, e, file=sys.stderr)
            time.sleep(5 * (attempt + 1))
    return None


def main(out, wikis):
    for w in wikis:
        api = f'https://{w}.wikisource.org/w/api.php'
        si = get(api + '?action=query&meta=proofreadinfo|siteinfo&siprop=namespaces&format=json')
        if not si:
            print(w, 'unreachable'); continue
        ns = si['query'].get('proofreadnamespaces', {}).get('index', {}).get('id')
        if ns is None:
            print(w, 'no index namespace'); continue
        titles, cont = [], {}
        while True:
            q = {'action': 'query', 'list': 'allpages', 'apnamespace': ns, 'aplimit': 500, 'format': 'json', 'maxlag': 5, **cont}
            d = get(api + '?' + urllib.parse.urlencode(q))
            if not d:
                break
            titles += [p['title'] for p in d['query']['allpages']]
            if 'continue' not in d:
                break
            cont = d['continue']
            time.sleep(1)
        with open(f'{out}/ws-index-{w}.json', 'w') as f:
            json.dump({'wiki': w, 'ns': ns, 'fetched': time.strftime('%Y-%m-%d'), 'titles': titles}, f)
        print(w, 'ns', ns, 'indexes', len(titles))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2:])
