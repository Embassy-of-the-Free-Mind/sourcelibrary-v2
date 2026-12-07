#!/usr/bin/env python3
"""Harvest the work (著作) authority records of the NIJL Kokusho Database (#1310).

PRIOR ART: scripts/works-catalog/ (ingest-* scripts load other catalogues into the works
tables; none reads NIJL, and this job writes no store) and scripts/analysis/sanskrit-census-1304/
(page-image frame for Aufrecht; a different source and method) — neither fits.

Source: https://kokusho.nijl.ac.jp/api/workAdvanceSearch (the JSON endpoint behind the site's
work search). An advance search with no conditions lists every work, 100 per page.
Terms (https://kokusho.nijl.ac.jp/page/terms.html §6): authority data (著作・著者) made by NIJL
"ご自由にお使いいただけます" (free to use); credit 国書データベース.

Politeness: one request at a time, >= 1.2 s apart, honest User-Agent, stop after two 403/429.
Resumable: one JSON file per page under OUT/pages/.

Modes:
  works   [--from N --to M]  list pages (the frame)
  detail  --wids FILE        workDetail for a sample of works (editions with dates and kansha)
"""
import json, os, sys, time, urllib.request, urllib.error, argparse, random

UA = "SourceLibrary-catalog-frames/1.0 (+https://sourcelibrary.org; research census of catalogues)"
BASE = "https://kokusho.nijl.ac.jp/api"
GAP = 1.2


def get(url, bad):
    for attempt in range(4):
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (403, 429):
                bad[0] += 1
                print(f"HTTP {e.code} on {url} (strike {bad[0]})", flush=True)
                if bad[0] >= 2:
                    sys.exit(f"stopping: refused twice ({e.code})")
                time.sleep(60)
            else:
                print(f"HTTP {e.code} on {url}", flush=True)
                time.sleep(10 * (attempt + 1))
        except Exception as e:  # network
            print(f"error {e} on {url}", flush=True)
            time.sleep(10 * (attempt + 1))
    return None


def works(out, first, last):
    os.makedirs(f"{out}/pages", exist_ok=True)
    bad = [0]
    p = first
    while True:
        fn = f"{out}/pages/{p:05d}.json"
        if os.path.exists(fn):
            p += 1
            if last and p > last:
                break
            continue
        body = get(f"{BASE}/workAdvanceSearch?searchkbn=advance&keyword=&page={p}", bad)
        if body is None:
            print(f"giving up on page {p}", flush=True)
            p += 1
            continue
        d = json.loads(body)
        with open(fn, "w") as f:
            json.dump({"page": p, "total": d.get("total"), "data": d.get("data", [])}, f, ensure_ascii=False)
        if p % 50 == 0:
            print(f"page {p}/{d.get('last_page')} total={d.get('total')}", flush=True)
        lastp = d.get("last_page") or p
        p += 1
        if p > (last or lastp):
            break
        time.sleep(GAP)


def detail(out, widfile):
    os.makedirs(f"{out}/detail", exist_ok=True)
    bad = [0]
    wids = [w.strip() for w in open(widfile) if w.strip()]
    for i, w in enumerate(wids):
        fn = f"{out}/detail/{w}.json"
        if os.path.exists(fn):
            continue
        body = get(f"{BASE}/workDetail/{w}", bad)
        if body is not None:
            open(fn, "wb").write(body)
        if i % 50 == 0:
            print(f"detail {i}/{len(wids)}", flush=True)
        time.sleep(GAP)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["works", "detail"])
    ap.add_argument("--out", default="/root/data/catalog-frames/nijl")
    ap.add_argument("--from", dest="first", type=int, default=1)
    ap.add_argument("--to", dest="last", type=int, default=0)
    ap.add_argument("--wids")
    a = ap.parse_args()
    if a.mode == "works":
        works(a.out, a.first, a.last)
    else:
        detail(a.out, a.wids)
