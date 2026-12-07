#!/usr/bin/env python3
"""Turn the harvested NIJL Kokusho work pages into a frame file and the #1310 scorecard numbers.

PRIOR ART: scripts/analysis/siku-census-784/ (builds the Zongmu frame from Wikisource; a different
source) and scripts/works-catalog/ (loads catalogues into the works tables; this writes no store).

  frame   PAGES_DIR OUT.jsonl.gz      one row per unique wid (title, author, era string, CE, genre, kansha)
  stats   OUT.jsonl.gz [DETAIL_DIR]   shares for the scorecard; DETAIL_DIR adds edition dates (syear)
  sample  OUT.jsonl.gz N SEED         print N seeded random wids (for nijl-harvest.py detail)
"""
import glob, gzip, json, random, sys, os, collections

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from nijl_era import parse_year  # noqa: E402

SHUBETSU = {"J": "Japanese (和書)", "C": "Chinese (漢籍)", "A": "Western/other"}


def frame(pages, out):
    seen = {}
    npages = 0
    for f in sorted(glob.glob(f"{pages}/*.json")):
        npages += 1
        for r in json.load(open(f))["data"]:
            w = r["wid"]
            if w in seen:
                continue
            y = parse_year(r.get("year") or "")
            seen[w] = {
                "id": f"NIJL-W{w}", "wid": w, "title": r.get("name"), "author": r.get("authorhead") or None,
                "authors": r.get("authorlist") or [], "year_raw": r.get("year") or None,
                "date_kind": y["kind"], "year_ce": y["ce"], "year_lo": y["lo"], "year_hi": y["hi"],
                "date_basis": y["basis"], "genre": r.get("keyword") or None, "shubetsu": r.get("shubetsu"),
                "in_kokusho_somokuroku": r.get("kokusho") == "K", "kokusho": r.get("kokusho"),
                "n_editions": int(r.get("bibliocount") or 0), "kansha": r.get("kansha") or [],
                "printed": "刊" in (r.get("kansha") or []), "manuscript": "写" in (r.get("kansha") or []),
            }
    with gzip.open(out, "wt") as g:
        for row in seen.values():
            g.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(f"{npages} pages, {len(seen)} unique works -> {out}")


def load(out):
    with gzip.open(out, "rt") as g:
        return [json.loads(l) for l in g]


def pct(a, b):
    return round(100 * a / b, 1) if b else None


def stats(out, detail=None):
    rows = load(out)
    n = len(rows)
    c = collections.Counter
    kind = c(r["date_kind"] for r in rows)
    basis = c(r["date_basis"] for r in rows if r["date_kind"] != "none")
    sh = c(r["shubetsu"] for r in rows)
    with_ed = [r for r in rows if r["n_editions"] > 0]
    pr = sum(r["printed"] for r in rows)
    ms = sum(r["manuscript"] for r in rows)
    both = sum(r["printed"] and r["manuscript"] for r in rows)
    in_range = sum(1 for r in rows if r["date_kind"] == "year" and 1400 <= r["year_ce"] <= 1700)
    in_range_any = sum(1 for r in rows if r["year_lo"] is not None and r["year_lo"] <= 1700 and r["year_hi"] >= 1400)
    pr_in = sum(1 for r in rows if r["printed"] and r["date_kind"] == "year" and 1400 <= r["year_ce"] <= 1700)
    cent = c((r["year_ce"] // 100) * 100 for r in rows if r["date_kind"] == "year")
    s = {
        "works": n,
        "works_with_holding_editions": len(with_ed), "editions_total": sum(r["n_editions"] for r in rows),
        "in_kokusho_somokuroku": sum(r["in_kokusho_somokuroku"] for r in rows),
        "date_kind": dict(kind), "share_dated_year_pct": pct(kind["year"], n),
        "share_dated_any_pct": pct(n - kind["none"], n), "date_basis_of_dated": dict(basis),
        "works_with_printed_edition": pr, "works_with_manuscript": ms, "works_with_both": both,
        "printed_pct_of_works_with_editions": pct(pr, len(with_ed)),
        "manuscript_pct_of_works_with_editions": pct(ms, len(with_ed)),
        "work_year_1400_1700": in_range, "work_year_1400_1700_pct": pct(in_range, n),
        "work_date_overlaps_1400_1700": in_range_any, "printed_and_work_year_1400_1700": pr_in,
        "by_century_of_work_year": dict(sorted(cent.items())),
        "shubetsu": {SHUBETSU.get(k, k): v for k, v in sh.items()},
        "top_genres": c(g for r in rows for g in (r["genre"] or "").split("　") if g).most_common(25),
    }
    if detail:
        wk = {"n": 0, "ed_1400_1700": 0, "printed_ed_1400_1700": 0, "ms_ed_1400_1700": 0, "with_dated_ed": 0,
              "editions": 0, "editions_dated": 0, "with_holdings": 0,
              # 国書総目録 holdings text (kokushoshozai): 【版】 printed, 【写】 manuscript, 【活】 movable type
              "kokushoshozai_present": 0, "kokushoshozai_printed": 0, "kokushoshozai_ms": 0,
              "printed_any_source": 0, "ms_any_source": 0, "work_year_ce_in_detail": 0,
              "dated_work_or_edition": 0, "work_or_edition_1400_1700": 0, "printed_work_or_edition_1400_1700": 0}
        rows_by = {str(r["wid"]): r for r in rows}
        for f in glob.glob(f"{detail}/*.json"):
            d = json.load(open(f))
            bl = d.get("bibliolist") or []
            z = d.get("kokushoshozai") or ""
            kp, km = ("【版】" in z or "【活】" in z), "【写】" in z
            wk["kokushoshozai_present"] += bool(z)
            wk["kokushoshozai_printed"] += kp
            wk["kokushoshozai_ms"] += km
            bp, bm = any(b.get("kansha") == "刊" for b in bl), any(b.get("kansha") == "写" for b in bl)
            wk["printed_any_source"] += kp or bp
            wk["ms_any_source"] += km or bm
            wk["with_holdings"] += bool(z or bl)
            wk["work_year_ce_in_detail"] += "（" in (d.get("year") or "")
            r0 = rows_by.get(str(d.get("wid")))
            wy = r0["year_ce"] if r0 and r0["date_kind"] == "year" else None
            eys = [int(b["syear"]) for b in bl if b.get("syear")]
            wk["dated_work_or_edition"] += bool(wy or eys)
            inw = (wy and 1400 <= wy <= 1700) or any(1400 <= y <= 1700 for y in eys)
            wk["work_or_edition_1400_1700"] += bool(inw)
            wk["printed_work_or_edition_1400_1700"] += bool(inw and (kp or bp))
            wk["n"] += 1
            wk["editions"] += len(bl)
            ys = [(b.get("syear"), b.get("kansha")) for b in bl if b.get("syear")]
            wk["editions_dated"] += len(ys)
            wk["with_dated_ed"] += bool(ys)
            r = [(y, k) for y, k in ys if 1400 <= int(y) <= 1700]
            wk["ed_1400_1700"] += bool(r)
            wk["printed_ed_1400_1700"] += any(k == "刊" for _, k in r)
            wk["ms_ed_1400_1700"] += any(k == "写" for _, k in r)
        s["detail_sample"] = wk
    print(json.dumps(s, ensure_ascii=False, indent=1))
    return s


if __name__ == "__main__":
    m = sys.argv[1]
    if m == "frame":
        frame(sys.argv[2], sys.argv[3])
    elif m == "stats":
        stats(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None)
    elif m == "sample":
        rows = load(sys.argv[2])
        random.seed(int(sys.argv[4]))
        for r in random.sample(rows, int(sys.argv[3])):
            print(r["wid"])
