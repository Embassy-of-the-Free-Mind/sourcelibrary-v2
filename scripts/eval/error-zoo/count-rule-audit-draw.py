# PRIOR ART: scripts/eval/error-zoo/severity-v2-calibration.mjs draws stored v2 findings by OLD label for the #656
# calibration; it has no stratum for findings the check graded itself (v3). This draws those, so its `judge` step can
# re-grade them blind: python3 count-rule-audit-draw.py <zoo dir> <out dir>, then
# node scripts/eval/error-zoo/severity-v2-calibration.mjs judge --dir=<out dir>.
"""Audit draw (v3#811): check-v3 findings, graded at check time with the scan open, for a blind re-grade.

36 findings the check counted (critical and sure) and 36 it did not count, the second group only from kinds where a
miss would change the figure (a misread, a number, an omission, invented or repeated text, a second script; any kind
in the English). One finding a book, taken in turn over the frame cells. Result: count-rule-audit-2026-11-24.json.
"""
import sys
D, OUT = sys.argv[1], sys.argv[2]
import json, random, collections as C
random.seed(811)
MEANING_T = {"O6", "O7", "O5", "O1", "O4", "O10"}
pool = C.defaultdict(list)
for l in open(D + "/labels.jsonl"):
    r = json.loads(l)
    if r.get("method") != "paired-fifths-check" or r.get("book_stratum") != "uniform" or r.get("exposure") != "served" or not r.get("notes") or r.get("stale"): continue
    ns = r["notes"]
    if r["judged_at"] < "2026-11-21" or any(n.get("severity") for n in ns): continue
    for di, n in enumerate(ns):
        if not n.get("quote") or not n.get("severity_v2"): continue
        lay = "english" if n.get("layer") == "english" else "transcription"
        s, sure = n["severity_v2"], n.get("severity_v2_sure")
        if s == "critical" and sure is True: g = "counted"
        elif s in ("major", "minor") and (lay == "english" or n.get("class") in MEANING_T): g = "not_counted"
        else: continue
        pool[(g, lay)].append(dict(key=f"{r['page_id']}:{di}", page_id=r["page_id"], book_id=r["book_id"], page_number=r["page_number"], run_id=r["run_id"],
                                   cell=r.get("book_cell"), lang=(r.get("book_cell") or "unknown").split("/")[0], layer=lay, **{"class": n.get("class")}, quote=n["quote"], what=n.get("what"),
                                   check_grade=s, check_sure=sure, group=g))
WANT = {("counted", "transcription"): 24, ("not_counted", "transcription"): 24, ("counted", "english"): 12, ("not_counted", "english"): 12}
used, picked = set(), []
for k, n in WANT.items():
    items = pool[k][:]; random.shuffle(items)
    # round-robin over cells so the big Latin cell does not take every slot
    by = C.defaultdict(list)
    for it in items: by[it["cell"]].append(it)
    cells = sorted(by, key=lambda c: -len(by[c])); got = 0
    while got < n and any(by.values()):
        for c in cells:
            while by[c]:
                it = by[c].pop()
                if it["book_id"] in used: continue
                used.add(it["book_id"]); picked.append(it); got += 1; break
            if got >= n: break
    print(k, "pool", len(pool[k]), "picked", got, C.Counter(p["cell"] for p in picked if (p["group"], p["layer"]) == k).most_common())
random.shuffle(picked)
pairs = [dict(id=f"a{i//2+1:03d}", keys=[picked[i]["key"], picked[i + 1]["key"]]) for i in range(0, len(picked) - 1, 2)]
open(OUT + "/calib/draw.jsonl", "w").write("".join(json.dumps(p, ensure_ascii=False) + "\n" for p in picked))
open(OUT + "/calib/pairs.jsonl", "w").write("".join(json.dumps(p) + "\n" for p in pairs))
print(len(picked), "findings", len(pairs), "calls")
