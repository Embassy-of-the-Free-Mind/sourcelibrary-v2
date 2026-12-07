#!/usr/bin/env python3
"""English share of the Japanese census (#1326): weighted shares over the NIJL frame, with intervals.

PRIOR ART: scripts/analysis/siku-census-estimate.mjs (the Chinese share: an unweighted simple random sample of a
fixed-size frame, so no weights and no frame-size draw) and scripts/analysis/translation-gap-paper-954/combined-n.py
(the six USTC rows this table compares with; it reads capture-adjusted counts from #783, not verdict files).
This census is stratified and its frame size is itself estimated, so it needs both weights and a frame draw.

Inputs (OUTDIR = the census scratch dir): frame/strata.json, frame/frame-estimate.json, frame/sample.jsonl,
frame/tags-sonnet.jsonl, verdicts-A.jsonl, verdicts-B.jsonl, verdicts-opus.jsonl.

Final verdict per work. A work Opus read (every positive, partial, unsure or disputed read) takes Opus's verdict.
A work both reads called untranslated with no partial is a negative. A work missing a read is left out (counted).
  complete  : Opus "translated", relationship same_work|different_source_language, origin not X
  any       : complete, or relationship "partial" (an English excerpt), origin not X
  N_complete: complete with origin N (composed in Japan) -- the unit of the European rows
  N_any     : any with origin N
A "container" verdict is counted apart and is not a positive.

Weights: w_h = Nhat_h / m_h, Nhat_h the stratum's estimated in-frame size (frame-estimate.json; L is exact),
m_h the stratum's works with a final verdict. Intervals: Wilson on the Kish effective size (frame size fixed),
and a stratified bootstrap (2,000; seed 1326) that redraws each stratum's in-frame rate from its detail sample
(binomial) and resamples the census works within each stratum.

Usage: estimate.py OUTDIR [--pilot] [--out FILE.json]
"""
import argparse, collections, json, math, os, random, sys

SEED = 1326
HERE = os.path.dirname(os.path.abspath(__file__))
EV = os.path.join(HERE, "..", "eval-data")


def rj(fn):
    return [json.loads(l) for l in open(fn) if l.strip()] if os.path.exists(fn) else []


def wilson(p, n, z=1.96):
    if not n:
        return [None, None]
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(max(p * (1 - p), 0) / n + z * z / (4 * n * n)) / d
    return [max(0.0, c - h), min(1.0, c + h)]


def binary(v):
    t = v.get("translation_verdict")
    return "translated" if t == "translated" else "not_found" if t == "untranslated" else "unsure"


def flagged(v):
    return binary(v) != "not_found" or v.get("relationship") in ("container", "partial")


def final(a, b, o):
    """-> dict of indicators, or None if the work lacks a read."""
    if o is not None and o.get("translation_verdict") != "FAIL":
        tv, rel, org = o.get("translation_verdict"), o.get("relationship"), o.get("origin")
        ok = org != "X"
        comp = tv == "translated" and rel in ("same_work", "different_source_language") and ok
        part = rel == "partial" and ok and tv != "uncertain"   # an unsure excerpt is not a find
        return {"complete": comp, "any": comp or part, "N_complete": comp and org == "N", "N_any": (comp or part) and org == "N",
                "container": rel == "container", "unsure": tv == "uncertain", "origin": org, "via": "opus",
                "first_english_year": o.get("first_english_year")}
    if a is None or b is None:
        return None
    if flagged(a) or flagged(b):
        return None  # should have gone to Opus; missing verify read
    return {"complete": False, "any": False, "N_complete": False, "N_any": False, "container": False, "unsure": False,
            "origin": None, "via": "both_negative", "first_english_year": None}


def century(y):
    if y is None:
        return "undated"
    return "1400s" if y < 1500 else "1500s" if y < 1600 else "1600s"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--pilot", action="store_true")
    ap.add_argument("--outfile")
    ap.add_argument("--boot", type=int, default=2000)
    a = ap.parse_args()
    S = a.out
    fe = json.load(open(f"{S}/frame/frame-estimate.json"))
    sample = rj(f"{S}/frame/sample.jsonl")
    if a.pilot:
        sample = [c for c in sample if c["pilot"]]
    tags = {r["id"]: r for r in rj(f"{S}/frame/tags-sonnet.jsonl")}
    A = {r["key"]: r for r in rj(f"{S}/verdicts-A.jsonl") if r.get("translation_verdict") != "FAIL"}
    B = {r["key"]: r for r in rj(f"{S}/verdicts-B.jsonl") if r.get("translation_verdict") != "FAIL"}
    O = {r["key"]: r for r in rj(f"{S}/verdicts-opus.jsonl") if r.get("translation_verdict") != "FAIL"}

    works, missing = [], collections.Counter()
    for c in sample:
        k = c["key"]
        f = final(A.get(k), B.get(k), O.get(k))
        if f is None:
            missing[c["stratum"]] += 1
            continue
        t = tags.get(k, {})
        works.append({"key": k, "h": c["stratum"], "rule_a": c["rule_a"], **f,
                      "script": t.get("script") or "unclear", "ephemeral": t.get("ephemeral") or "unclear",
                      "translation_into": t.get("translation_into") or "unclear",
                      "century": century(c.get("first_printed_year"))})

    st = fe["strata"]
    def nhat(h, p=None):
        s = st[h]
        if h == "L":
            return s["N_list"]
        return s["N_list"] * (s["share_in"] if p is None else p)

    by_h = collections.defaultdict(list)
    for w in works:
        by_h[w["h"]].append(w)
    strata = sorted(by_h)
    N0 = {h: nhat(h) for h in strata}
    frame_total = fe["frame_union_est"]
    covered = sum(N0.values())

    INDS = ["any", "complete", "N_any", "N_complete"]
    DOMAINS = {"all": lambda w: True, "strict_rule_a": lambda w: w["rule_a"],
               "kanbun": lambda w: w["script"] == "kanbun", "japanese": lambda w: w["script"] == "japanese",
               "script_unclear": lambda w: w["script"] == "unclear",
               "ephemeral": lambda w: w["ephemeral"] == "yes", "not_ephemeral": lambda w: w["ephemeral"] != "yes",
               "composed_in_japan_tag": lambda w: w["translation_into"] == "no",
               "1400s": lambda w: w["century"] == "1400s", "1500s": lambda w: w["century"] == "1500s",
               "1600s": lambda w: w["century"] == "1600s"}

    def est(groups, Nh):
        """groups: {h: [works]}; Nh: {h: size} -> {domain: {ind: share, '_N': weighted size}}"""
        res = {}
        for d, fn in DOMAINS.items():
            den = 0.0
            num = dict.fromkeys(INDS, 0.0)
            for h, ws in groups.items():
                if not ws:
                    continue
                wt = Nh[h] / len(ws)
                for w in ws:
                    if fn(w):
                        den += wt
                        for i in INDS:
                            num[i] += wt * w[i]
            res[d] = {i: (num[i] / den if den else None) for i in INDS}
            res[d]["_N"] = den
        return res

    point = est(by_h, N0)
    rng = random.Random(SEED)
    boots = []
    for _ in range(a.boot):
        Nh = {}
        for h in strata:
            s = st[h]
            if h == "L" or not s["fetched"]:
                Nh[h] = nhat(h)
            else:
                n = s["fetched"]
                k = sum(1 for _ in range(n) if rng.random() < s["share_in"]) if n < 400 else \
                    max(0, round(rng.gauss(n * s["share_in"], math.sqrt(n * s["share_in"] * (1 - s["share_in"])))))
                Nh[h] = nhat(h, k / n)
        g = {h: [rng.choice(by_h[h]) for _ in by_h[h]] for h in strata}
        boots.append(est(g, Nh))

    def pct(xs, q):
        xs = sorted(x for x in xs if x is not None)
        return xs[int(q * (len(xs) - 1))] if xs else None

    out = {"issue": 1326, "seed": SEED, "pilot_only": a.pilot, "n_works": len(works), "missing_reads": dict(missing),
           "n_by_stratum": {h: len(by_h[h]) for h in strata}, "Nhat_by_stratum": {h: round(N0[h]) for h in strata},
           "frame_union_est": frame_total, "frame_union_95": fe["frame_union_95"],
           "frame_strict_a_est": fe["frame_strict_a_est"], "frame_strict_a_95": fe["frame_strict_a_95"],
           "frame_covered_by_sampled_strata": round(covered),
           "counts": {i: sum(w[i] for w in works) for i in INDS + ["container", "unsure"]},
           "origin_of_any": dict(collections.Counter(w["origin"] for w in works if w["any"])),
           "via": dict(collections.Counter(w["via"] for w in works)),
           "domains": {}}
    for d, fn in DOMAINS.items():
        ws = [w for w in works if fn(w)]
        wts = [N0[w["h"]] / len(by_h[w["h"]]) for w in ws]
        neff = (sum(wts) ** 2 / sum(x * x for x in wts)) if wts else 0
        row = {"n": len(ws), "n_eff_kish": round(neff, 1), "N_frame_est": round(point[d]["_N"]),
               "N_frame_boot95": [round(pct([b[d]["_N"] for b in boots], .025) or 0), round(pct([b[d]["_N"] for b in boots], .975) or 0)]}
        for i in INDS:
            p = point[d][i]
            bs = [b[d][i] for b in boots]
            row[i] = {"k": sum(w[i] for w in ws), "share": p, "wilson_kish": wilson(p, neff) if p is not None else None,
                      "boot95": [pct(bs, .025), pct(bs, .975)],
                      "N_works": round(p * point[d]["_N"]) if p is not None else None,
                      "N_works_boot95": [round(pct([b[d][i] * b[d]["_N"] for b in boots if b[d][i] is not None], q) or 0) for q in (.025, .975)]}
        out["domains"][d] = row
    # capture of the two reads, on Opus-confirmed positives (any extent). Both reads are Sonnet (#1326 quota rule),
    # so their misses are correlated and Chapman understates the total; reported as a floor, not a correction.
    pos = [w["key"] for w in works if w["any"]]
    fa = sum(1 for k in pos if k in A and (flagged(A[k])))
    fb = sum(1 for k in pos if k in B and (flagged(B[k])))
    both = sum(1 for k in pos if k in A and k in B and flagged(A[k]) and flagged(B[k]))
    out["capture_any"] = {"confirmed": len(pos), "found_by_A": fa, "found_by_B": fb, "found_by_both": both,
                          "chapman_total": round((fa + 1) * (fb + 1) / (both + 1) - 1, 2) if pos else None}
    # instrument agreement (binary translated/not_found/unsure), as the European census reports it
    pairs = [(binary(A[k]), binary(B[k])) for k in A if k in B and k in {c["key"] for c in sample}]
    dec = [(x, y) for x, y in pairs if x != "unsure" and y != "unsure"]
    out["agreement"] = {"pairs": len(pairs), "disagree_3way": sum(x != y for x, y in pairs),
                        "decidable": len(dec), "disagree_binary": sum(x != y for x, y in dec),
                        "disagree_binary_share": (sum(x != y for x, y in dec) / len(dec)) if dec else None,
                        "flag_disagree": sum(flagged(A[k]) != flagged(B[k]) for k in A if k in B and k in {c["key"] for c in sample})}
    fn = a.outfile or f"{S}/estimate{'-pilot' if a.pilot else ''}.json"
    json.dump(out, open(fn, "w"), indent=1, ensure_ascii=False)
    d = out["domains"]["all"]
    print(json.dumps({k: out[k] for k in ("n_works", "missing_reads", "counts", "origin_of_any", "via", "capture_any", "agreement")}, ensure_ascii=False))
    for dn, r in out["domains"].items():
        print(f"{dn:22s} n={r['n']:4d} Nhat={r['N_frame_est']:6d} " + " ".join(
            f"{i}={r[i]['k']}:{100*(r[i]['share'] or 0):.2f}%[{100*(r[i]['boot95'][0] or 0):.2f}-{100*(r[i]['boot95'][1] or 0):.2f}]" for i in INDS))


if __name__ == "__main__":
    main()
