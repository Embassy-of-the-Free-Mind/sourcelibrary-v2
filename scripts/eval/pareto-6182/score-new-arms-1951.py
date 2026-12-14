#!/usr/bin/env python3
# PRIOR ART: scripts/eval/pareto-6182/score-xl.py (run_cli: the fidelity / reversal / omission / invention measures, the by-book
# bootstrap, the judge gate, and #6750's better / same / worse rule), which is bound to three arms and two full judges. This
# keeps its `decode` and `judge_gate` (imported, not copied) and its measures, over six arms with one judge on every item and a
# seeded quarter read by a second, and adds the anchor check against the 7 October scores. NUMBERS ONLY in the output.
"""
score-new-arms-1951.py — $0. Called as  python3 scripts/eval/tengyur-levers/score-ref.py --round q4g4xl1951
Reads $JOB_SCRATCH/xljudge/out-J{1,2s}-*.jsonl and results/pareto-6182/qwen4-gemma4-1951/key.json; writes scores.json beside the key.
Order of work (brief stage 4 before stage 5): the anchor check is computed and printed FIRST and is the first key in scores.json.
"""
import json, os, random, glob, sys, importlib.util
from math import sqrt

OUT = "scripts/eval/results/pareto-6182/qwen4-gemma4-1951"
S = os.environ["JOB_SCRATCH"]; B = 2000
spec = importlib.util.spec_from_file_location("p6182xl", "scripts/eval/pareto-6182/score-xl.py"); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
key = json.load(open(f"{OUT}/key.json")); items = key["items"]
J = {"J1": {}, "J2": {}}
for f in sorted(glob.glob(f"{S}/xljudge/out-J*-*.jsonl")):
    j = "J2" if "-J2" in f else "J1"
    for l in open(f):
        if l.strip(): o = json.loads(l); J[j][o["id"]] = o
assert all(i in J["J1"] for i in items), "J1 has not judged every item"
assert all(i in J["J2"] for i in key["J2_items"]), "J2 subset incomplete"
dec = {j: {i: m.decode(o, items[i]["labels"]) for i, o in J[j].items()} for j in J}
gate = m.judge_gate({i: items[i] for i in J["J1"]}, {"J1": dec["J1"]})
g2 = m.judge_gate({i: items[i] for i in J["J2"]}, {"J2": dec["J2"]})
gate["J2"] = g2["J2"]; gate["controls"] += g2["controls"]
assert gate["J1"]["pass"], "instrument failed: J1 did not pass the gate"
if not gate["J2"]["pass"]: dec["J2"] = {}; J["J2"] = {}   # PREREG: score only with the judge(s) that pass; J2's page rows then carry J1 only
NEW = ["Q35", "G31", "G26", "QMX"]; ARMS = ["G38", "L31"] + NEW
rows = []
for i, k in items.items():
    if k["kind"] != "ARMS": continue
    per = {j: dec[j][i] for j in J if i in dec[j]}
    rows.append({"id": i, "page_id": k["page_id"], "book": k["page_id"].split("_")[0], "lang": k["lang"], "J": per, "arms": [a for a in k["labels"].values()]})
FID = lambda r, a, js=None: (lambda v: sum(v) / len(v) if v else None)([r["J"][j][a]["fid"] for j in (js or r["J"]) if j in r["J"] and a in r["J"][j] and r["J"][j][a]["fid"] is not None])
EITHER = lambda r, a, f: int(any(r["J"][j][a][f] for j in r["J"] if a in r["J"][j]))


def boot(rs, stat, seed=1951):
    by = {}
    for r in rs: by.setdefault(r["book"], []).append(r)
    bks, rng, out = sorted(by), random.Random(seed), []
    for _ in range(B):
        d = []
        for b in (rng.choice(bks) for _ in bks):
            g = by[b]; d += [g[rng.randrange(len(g))] for _ in g]
        out.append(stat(d))
    out.sort(); return [round(out[int(0.025 * B)], 3), round(out[int(0.975 * B) - 1], 3)]


mean = lambda v: sum(v) / len(v)
# ---- stage 4: the anchor check (today's G38 and L31 against the 7 October scores, same pages) ----
old = json.load(open("scripts/eval/results/pareto-6182/xljudge/scores.json"))["rows"]
oldr = {r["page_id"]: r for r in old}
anchor = {}
for a in ("G38", "L31"):
    pages = [r for r in rows if a in r["arms"] and r["page_id"] in oldr and a in oldr[r["page_id"]]["arms"] and FID(r, a) is not None
             and FID({"J": oldr[r["page_id"]]["J"]}, a) is not None]
    o = lambda r, js=None: FID({"J": oldr[r["page_id"]]["J"]}, a, js)
    d = lambda r: FID(r, a) - o(r); d1 = lambda r: FID(r, a, ["J1"]) - o(r, ["J1"])
    anchor[a] = {"pages": len(pages), "today": round(mean([FID(r, a) for r in pages]), 3), "oct7": round(mean([o(r) for r in pages]), 3),
                 "delta": round(mean([d(r) for r in pages]), 3), "delta_ci_by_book": boot(pages, lambda v: mean([d(x) for x in v])),
                 "J1_only": {"today": round(mean([FID(r, a, ["J1"]) for r in pages]), 3), "oct7": round(mean([o(r, ["J1"]) for r in pages]), 3),
                             "delta": round(mean([d1(r) for r in pages]), 3), "delta_ci_by_book": boot(pages, lambda v: mean([d1(x) for x in v]))}}
anchor["held"] = all(abs(anchor[a]["delta"]) <= 0.10 and abs(anchor[a]["J1_only"]["delta"]) <= 0.10 for a in ("G38", "L31"))
print("ANCHOR CHECK", json.dumps(anchor, indent=1)); sys.stdout.flush()
if "--anchor-only" in sys.argv: sys.exit(0)

res = {"anchor_check": anchor, "gate": gate, "judge_gate_pass": all(g["pass"] for g in gate.values() if isinstance(g, dict) and "pass" in g)}
LANGS = sorted({r["lang"] for r in rows})
failed = key["failed_pages_by_arm"]


def block(rs, arms):
    """per-arm measures on the arm's own scored pages; paired differences on shared pages"""
    o = {"arms": {}, "paired": {}}
    for a in arms:
        ps = [r for r in rs if a in r["arms"] and FID(r, a) is not None]; n = len(ps)
        if not n: continue
        o["arms"][a] = {"pages": n, "fidelity": round(mean([FID(r, a) for r in ps]), 3), "fidelity_ci_by_book": boot(ps, lambda v: mean([FID(r, a) for r in v])),
                        "share_ge4": round(sum(FID(r, a) >= 4 for r in ps) / n, 3), "reversal_pages_per100": round(100 * sum(EITHER(r, a, "rev") for r in ps) / n, 1),
                        "omission_pages_per100": round(100 * sum(EITHER(r, a, "om") for r in ps) / n, 1), "invention_pages_per100": round(100 * sum(EITHER(r, a, "inven") for r in ps) / n, 1),
                        "failed_pages": sum(1 for r in rs if r["page_id"] in set(failed.get(a, [])))}
    for a in arms:
        for b in ("L31", "G38"):
            if a == b or a not in o["arms"]: continue
            ps = [r for r in rs if a in r["arms"] and b in r["arms"] and FID(r, a) is not None and FID(r, b) is not None]; n = len(ps)
            if not n: continue
            d = lambda r: FID(r, a) - FID(r, b); lo, hi = boot(ps, lambda v: mean([d(x) for x in v]))
            ra = sum(EITHER(r, a, "rev") for r in ps); rb = sum(EITHER(r, b, "rev") for r in ps)
            verdict = "worse" if hi < 0 else "worse (more reversals)" if ra > rb + 2 else "better" if lo > 0 else "same"
            o["paired"][f"{a}-{b}"] = {"pages": n, "mean": round(mean([d(r) for r in ps]), 3), "ci_by_book": [lo, hi], "pages_higher": sum(d(r) > 0 for r in ps),
                                       "pages_lower": sum(d(r) < 0 for r in ps), "reversal_pages": [ra, rb], "verdict": verdict}
    return o


QL = {"Latin", "Greek", "Chinese", "Hebrew"}
res["pooled_all_365"] = block(rows, ARMS)
res["pooled_QMX_languages"] = block([r for r in rows if r["lang"] in QL], ARMS)
res["by_language"] = {l: block([r for r in rows if r["lang"] == l], ARMS if l in QL else [a for a in ARMS if a != "QMX"]) for l in LANGS}
# judge agreement on the doubly read quarter
both = [r for r in rows if len(r["J"]) == 2]; xs, ys, rf = [], [], []
for r in both:
    for a in r["arms"]:
        if all(a in r["J"][j] and r["J"][j][a]["fid"] is not None for j in r["J"]):
            xs.append(r["J"]["J1"][a]["fid"]); ys.append(r["J"]["J2"][a]["fid"]); rf.append((r["J"]["J1"][a]["rev"], r["J"]["J2"][a]["rev"]))
mx, my = mean(xs), mean(ys); cov = sum((x - mx) * (y - my) for x, y in zip(xs, ys)); pe = sqrt(sum((x - mx) ** 2 for x in xs) * sum((y - my) ** 2 for y in ys))
pa = sum(a == b for a, b in rf) / len(rf); p1 = mean([a for a, _ in rf]); p2 = mean([b for _, b in rf]); pc = p1 * p2 + (1 - p1) * (1 - p2)
res["agreement"] = {"pages": len(both), "pairs": len(xs), "fid_exact": round(sum(x == y for x, y in zip(xs, ys)) / len(xs), 3), "fid_within_1": round(sum(abs(x - y) <= 1 for x, y in zip(xs, ys)) / len(xs), 3),
                    "fid_pearson": round(cov / pe, 3), "reversal_flag_agree": round(pa, 3), "reversal_flag_kappa": round((pa - pc) / (1 - pc), 3) if pc < 1 else None,
                    "reversal_flags": {"J1": sum(a for a, _ in rf), "J2": sum(b for _, b in rf), "both": sum(a and b for a, b in rf)}}
# J1-only sensitivity (what the first judge alone says)
res["J1_only_pooled_all_365"] = {a: round(mean([FID(r, a, ["J1"]) for r in rows if a in r["arms"] and FID(r, a, ["J1"]) is not None]), 3) for a in ARMS}
# cost and tokens from the usage records (billed usd.cost), failed attempts included in the total
use = {}
for a in NEW:
    rs = [json.loads(l) for l in open(f"{S}/arms/{a}.jsonl")]; ok = [r for r in rs if r.get("ok")]
    allusd = sum(x["usd"] for r in rs for x in r["attempts"]); attempts = sum(len(r["attempts"]) for r in rs)
    use[a] = {"model": rs[0]["model"], "endpoint_tag": rs[0]["tag"], "served_by": sorted({x["provider"] for r in rs for x in r["attempts"] if x.get("provider")}), "sampling": rs[0]["sampling"],
              "pages": len(rs), "ok_pages": len(ok), "failed_pages": [r["uid"] for r in rs if not r.get("ok")], "retried_pages": sum(len(r["attempts"]) > 1 for r in rs), "calls": attempts,
              "in_tokens_per_ok_page": round(mean([r["in"] for r in ok])), "out_tokens_per_ok_page": round(mean([r["out"] for r in ok])), "reasoning_tokens_total": sum(r["reasoning"] for r in ok),
              "usd_per_1k_ok_pages": round(1000 * mean([r["usd"] for r in ok]), 3), "usd_total_all_calls": round(allusd, 4), "usd_per_1k_ok_pages_counting_failed_calls": round(1000 * allusd / len(ok), 3),
              "first_attempt_finish_error_rows_replaced": sum(1 for _ in open(f"{S}/arms/{a}.first-attempt-error-rows.jsonl"))}
res["usage"] = use
res["rows"] = [{"id": r["id"], "page_id": r["page_id"], "lang": r["lang"], "J": {j: {a: {k: v for k, v in x.items()} for a, x in d.items()} for j, d in r["J"].items()}} for r in rows]
json.dump(res, open(f"{OUT}/scores.json", "w"), indent=1)
print("wrote", f"{OUT}/scores.json")
