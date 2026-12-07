#!/usr/bin/env python3
"""Japanese census frame (#1326): NIJL Kokusho works printed and print-dated 1400-1700.

PRIOR ART: scripts/analysis/catalog-frames-1310/ (nijl-harvest.py fetches workDetail politely and is
reused here unchanged; nijl-analyze.py's `sample` draws a uniform sample, which this replaces with a
stratified one because a uniform 12,000-detail draw yields ~216 frame works, under the brief's
300 floor) and scripts/analysis/siku-census-784/ (a non-European frame, but from Wikisource).

Frame rule. A work is IN if
  (a) a held printed copy (bibliolist kansha 刊) has its own year syear in 1400-1700, or
  (b) the work's own catalogue year is a printing date (era string ending 刊) in 1400-1700.
(a) is #1310's `syear` advice, with one correction: syear is the START of the copy's date range, and a copy dated
only "江戸" (Edo, undated) is stored as 1603-1868, so a copy counts only when its range is a year or one era (<= 20
years; copy_year()); (b) adds works such as 愛煙草詩歌 (元禄四刊, 1691) whose held copies
carry no syear. Both are printing dates; composition, preface and colophon years never count.
The strict (a)-only frame is reported too.

Strata (from the list record alone; seed 1326):
  L     work year is a printing date in 1400-1700          -> IN by rule (b); details for cards
  P_win printed held copy, work date within 1350-1750, not L
  P_und printed held copy, work undated
  P_out printed held copy, work dated outside 1350-1750
  NP    no printed held copy, not L -> can only be IN by (a) if the list's kansha misses a copy;
        a detail sample checks that it is ~0
Usage:
  frame.py strata FRAME.jsonl.gz OUTDIR [--plan L=1000,P_win=1500,P_und=1500,P_out=1500,NP=500]
  frame.py classify FRAME.jsonl.gz OUTDIR DETAILDIR      -> pool.jsonl, frame-estimate.json
"""
import argparse, collections, glob, gzip, json, math, os, random, sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "catalog-frames-1310"))
from nijl_era import parse_year  # noqa: E402

SEED = 1326
LO, HI = 1400, 1700


def load(fn):
    with gzip.open(fn, "rt") as g:
        return [json.loads(l) for l in g]


def wid(r):
    return str(r["id"]).replace("NIJL-W", "")


def stratum(r):
    y = parse_year(r.get("year_raw") or "")
    if y["kind"] == "year" and y["basis"] == "printed" and LO <= y["ce"] <= HI:
        return "L"
    if not r["printed"]:
        return "NP"
    lo, hi = r.get("year_lo"), r.get("year_hi")
    if lo is None:
        return "P_und"
    if lo <= 1750 and hi >= 1350:
        return "P_win"
    return "P_out"


def wilson(k, n, z=1.96):
    if n == 0:
        return (None, None, None)
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (p, max(0.0, c - h), min(1.0, c + h))


def strata(frame, out, plan):
    rows = load(frame)
    by = collections.defaultdict(list)
    for r in rows:
        by[stratum(r)].append(wid(r))
    rng = random.Random(SEED)
    os.makedirs(out, exist_ok=True)
    meta = {"seed": SEED, "N_h": {k: len(v) for k, v in by.items()}, "n_h": {}}
    order = []
    for h in ["L", "P_win", "P_und", "P_out", "NP"]:
        ids = sorted(by[h], key=int)
        rng.shuffle(ids)  # the full seeded order; a later top-up takes the next ids
        open(f"{out}/order-{h}.txt", "w").write("\n".join(ids) + "\n")
        n = min(plan.get(h, 0), len(ids))
        meta["n_h"][h] = n
        order.append(ids[:n])
    # interleave strata so a stopped fetch still has every stratum
    wl = []
    for i in range(max(len(o) for o in order)):
        for o in order:
            if i < len(o):
                wl.append(o[i])
    open(f"{out}/detail-wids.txt", "w").write("\n".join(wl) + "\n")
    json.dump(meta, open(f"{out}/strata.json", "w"), indent=1)
    print(json.dumps(meta, indent=1))


MAX_SPAN = 20  # a copy dated only "江戸" is stored as syear 1603, eyear 1868: its START year is not a printing date


def copy_year(b):
    """A held printed copy's own year: syear when its date range is a year or one era (<= 20 years), else None."""
    if b.get("kansha") != "刊" or not b.get("syear"):
        return None
    s = int(b["syear"])
    e = int(b.get("eyear") or s)
    return s if e - s <= MAX_SPAN else None


def in_a(d):
    return any(y is not None and LO <= y <= HI for y in map(copy_year, d.get("bibliolist") or []))


def card_fields(r, d):
    bl = d.get("bibliolist") or []
    pys = sorted(y for y in map(copy_year, bl) if y is not None)
    y = parse_year(r.get("year_raw") or "")
    first = None
    cands = [p for p in pys if p <= 1700]
    if y["kind"] == "year" and y["basis"] == "printed":
        cands.append(y["ce"])
    if cands:
        first = min(cands)
    # number of printed editions: distinct printed syear among held copies, plus the 国書総目録 版/活 flag
    z = d.get("kokushoshozai") or ""
    return {
        "wid": wid(r), "title_nijl": d.get("name") or r.get("title"), "year_raw": d.get("year") or r.get("year_raw"),
        "genre": d.get("keyword") or r.get("genre"), "shubetsu": d.get("shubetsu") or r.get("shubetsu"),
        "authors": [a.get("name") for a in (d.get("author") or [])], "besho": d.get("besho") or [],
        "first_printed_year": first, "printed_copy_years": pys,
        "n_printed_editions_dated": len(set(pys)), "n_printed_copies": sum(1 for b in bl if b.get("kansha") == "刊"),
        "kokushoshozai_printed": ("【版】" in z or "【活】" in z), "kokushoshozai": z[:300],
        "satsu": d.get("satsu"), "note": (d.get("note") or "")[:300],
    }


def classify(frame, out, ddir):
    rows = {wid(r): r for r in load(frame)}
    meta = json.load(open(f"{out}/strata.json"))
    st = collections.defaultdict(lambda: {"fetched": 0, "in_union": 0, "in_a": 0, "in_a_only": 0})
    pool = []
    for f in sorted(glob.glob(f"{ddir}/*.json")):
        w = os.path.basename(f)[:-5]
        if w not in rows:
            continue
        d = json.load(open(f))
        r = rows[w]
        h = stratum(r)
        a = in_a(d)
        u = a or h == "L"
        s = st[h]
        s["fetched"] += 1
        s["in_a"] += a
        s["in_union"] += u
        s["in_a_only"] += a and h != "L"
        if u:
            c = card_fields(r, d)
            c.update({"stratum": h, "rule_a": a, "rule_b": h == "L"})
            pool.append(c)
    est = {"seed": SEED, "rule": "printed held copy syear 1400-1700 OR work year is a printing date 1400-1700",
           "strata": {}}
    tot = tot_a = 0.0
    var = var_a = 0.0
    for h, N in meta["N_h"].items():
        s = st[h]
        n = s["fetched"]
        p, lo, hi = wilson(s["in_union"], n) if n else (None, None, None)
        pa, alo, ahi = wilson(s["in_a"], n) if n else (None, None, None)
        if h == "L":
            Nh = N  # all IN by rule (b)
            vh = 0.0
        else:
            Nh = N * (p or 0)
            vh = (N * N * (p or 0) * (1 - (p or 0)) / n * (1 - n / N)) if n else 0.0
        Nah = N * (pa or 0)
        vah = (N * N * (pa or 0) * (1 - (pa or 0)) / n * (1 - n / N)) if n else 0.0
        tot += Nh
        var += vh
        tot_a += Nah
        var_a += vah
        est["strata"][h] = {"N_list": N, **s, "share_in": p, "share_in_wilson": [lo, hi],
                            "share_in_a": pa, "share_in_a_wilson": [alo, ahi], "N_in_est": round(Nh)}
    est["frame_union_est"] = round(tot)
    est["frame_union_95"] = [round(tot - 1.96 * math.sqrt(var)), round(tot + 1.96 * math.sqrt(var))]
    est["frame_strict_a_est"] = round(tot_a)
    est["frame_strict_a_95"] = [round(tot_a - 1.96 * math.sqrt(var_a)), round(tot_a + 1.96 * math.sqrt(var_a))]
    est["pool"] = len(pool)
    est["pool_by_stratum"] = dict(collections.Counter(c["stratum"] for c in pool))
    with open(f"{out}/pool.jsonl", "w") as g:
        for c in pool:
            g.write(json.dumps(c, ensure_ascii=False) + "\n")
    json.dump(est, open(f"{out}/frame-estimate.json", "w"), indent=1, ensure_ascii=False)
    print(json.dumps(est, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["strata", "classify"])
    ap.add_argument("frame")
    ap.add_argument("out")
    ap.add_argument("detail", nargs="?")
    ap.add_argument("--plan", default="L=1000,P_win=1500,P_und=1500,P_out=1500,NP=500")
    a = ap.parse_args()
    if a.mode == "strata":
        strata(a.frame, a.out, {k: int(v) for k, v in (x.split("=") for x in a.plan.split(","))})
    else:
        classify(a.frame, a.out, a.detail)
