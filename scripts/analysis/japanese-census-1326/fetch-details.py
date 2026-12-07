#!/usr/bin/env python3
"""Fetch NIJL workDetail records for a list of work ids, one at a time (#1326).

PRIOR ART: scripts/analysis/catalog-frames-1310/nijl-harvest.py (`detail` mode; same endpoint, User-Agent and
two-refusals stop, reused via import). It sleeps 1.2 s AFTER each reply (~2.3 s a request at NIJL's ~1 s
latency); this paces request STARTS at least 1.2 s apart, still one request at a time.

  fetch-details.py WIDS.txt OUTDIR
"""
import importlib.util, os, sys, time

here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("h", os.path.join(here, "..", "catalog-frames-1310", "nijl-harvest.py"))
h = importlib.util.module_from_spec(spec)
spec.loader.exec_module(h)

wids = [w.strip() for w in open(sys.argv[1]) if w.strip()]
out = sys.argv[2]
os.makedirs(out, exist_ok=True)
bad = [0]
last = 0.0
for i, w in enumerate(wids):
    fn = f"{out}/{w}.json"
    if os.path.exists(fn):
        continue
    wait = h.GAP - (time.time() - last)
    if wait > 0:
        time.sleep(wait)
    last = time.time()
    body = h.get(f"{h.BASE}/workDetail/{w}", bad)  # exits after two 403/429
    if body is not None:
        open(fn, "wb").write(body)
    if i % 100 == 0:
        print(f"{time.strftime('%H:%M:%S')} detail {i}/{len(wids)}", flush=True)
print("DONE", flush=True)
